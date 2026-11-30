import { encodePacked, getAddress, isAddress, keccak256, type Address, type Hex } from "viem";
import { parseRuling, type AnswerInput } from "./answer-format.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { toIpfsPath } from "./ipfs.ts";

/**
 * What the vote flow keeps in the browser, and the two hashes it sends: the salt and the commit. Pure functions over a
 * storage passed in; every result is a value (no function here throws).
 *
 * M-CUT (both directions with the app in production today, origin/master 6df637a): the salt message, its storage
 * key `<EIP-55 account>-<message>`, the salt keccak256(encodePacked(bytes signature, uint256 disputeId, uint256
 * round)) and the committed vote's key `@kleros/court/<EIP-55 account>/<disputeId>/vote` (JSON) are today's. Keys are
 * written in the EIP-55 form and read in any letter case: the exact EIP-55 key first, then the all-lowercase key, then
 * any other stored key equal to it ignoring case, in storage order; a stored value that does not parse is skipped
 * (treated as missing).
 * - Salt secret (C1): a stored secret is used as found when it is 0x followed by an even number of hex digits (either
 *   case); anything else counts as missing (a new signature is asked).
 * - Commit (M-R3): keccak256(encodePacked(uint256 choice, uint256 salt)) over bigints only.
 * - Stored vote (C16): read through parseRuling (decimal text, the number 0, 0x + hex); written in today's form for
 *   that answer: decimal text for an option, Refuse or a reserved answer; 0x + 64 lowercase hex digits for a
 *   multiple-select set and typed answers. Written right before the commit request and when a recovery finds the
 *   value; never removed.
 * - Commit record (C2, S-B-freeze): `@@kleros/court/commit-record/v1/<chainId>/<EIP-55 account>/<disputeId>/<round>`,
 *   JSON {v: 1, caseFileUri (the /ipfs/ path of the case file the options came from), bindingStatus, realityQuestionId
 *   (registry Reality disputes)}, written once a commit is confirmed.
 * - Derived key (M-CUT, C1; master src/temp/web3-derive-account.js): the message verbatim, its storage key
 *   `<EIP-55 account>-<message>`; a stored secret is used as found when it is 0x followed by at least one byte of hex
 *   digits (the key is keccak256 of the secret, so an empty secret is never one); anything else counts as missing.
 * - Justification draft (M-CUT): `@kleros/court/<chainId>/<EIP-55 account>/<disputeId>/justification-draft`,
 *   the text as typed (not JSON); an empty text removes the key; read in any letter case.
 * - Storage (C19): a missing storage or a failed write is a warning value; it never stops a reveal, and stops a commit
 *   only when it is the salt just signed and that signature does not recover to the plan's account, or asked a second
 *   time does not come back as the same bytes (core/vote.ts `salt-not-stored`: signing again may not give the same
 *   salt).
 *
 * Exports and the screens that use them (spec):
 * - VoteStorage: core/vote.ts createVoteSession (the app passes window.localStorage).
 * - SALT_MESSAGE: the salt signature request (07.2, 07.3) and the D-12 vote check's signature notice.
 * - voteSalt, commitHash: core/vote.ts send step (07.2, 07.3) and the lab proof (M-CUT functions half).
 * - readStoredVote, StoredVote: the case page's recovery trigger ("committed, not voted, nothing stored", 07.3).
 * - readCommitRecord, committedCaseFile, CommitRecord, CommitRecordInput, CommittedCaseFile: the vote panel's choice
 *   of case file during the reveal period (S-B-freeze, 07.3).
 * - writeCommitRecord: core/vote.ts, and the page after a commit that came back pending is seen on chain (07.2).
 * - VoteWarning, StoredItem, StoredShape: core/vote.ts results.
 * - DERIVED_KEY_MESSAGE: the derived-key signature request (07.2, 07.3) and the D-12 vote check's notice (D-50).
 * - readJustificationDraft, writeJustificationDraft, clearJustificationDraft: the vote panel's justification box
 *   (07.2, 07.3): kept per chain, account and dispute as typed, cleared once the vote lands.
 * Internal to core (not re-exported by core/index.ts): readStoredSaltSecret, writeSaltSecret, isSecretShape,
 * writeStoredVote, storedVoteText, storedShapeOf, saltStorageKey, storedVoteKey, commitRecordKey,
 * readStoredDerivedSecret, writeDerivedSecret, isDerivedSecretShape, derivedKeyStorageKey, justificationDraftKey.
 */

/** The salt signature message, verbatim (master case-details-card.jsx VOTE_COMMIT_SALT_KEY). */
export const SALT_MESSAGE =
  "Please sign this message to secure your vote. This is unrelated from your main Ethereum account and will not be able to send any transactions.";

/** The derived-key signature message, verbatim (master src/temp/web3-derive-account.js derivedAccountKey). */
export const DERIVED_KEY_MESSAGE =
  "To keep your data safe and to use certain features of Kleros, we ask that you sign these messages to create a secret key for your account. This key is unrelated from your main Ethereum account and will not be able to send any transactions.";

const COMMIT_RECORD_PREFIX = "@@kleros/court/commit-record/v1";

const MAX_UINT256 = (1n << 256n) - 1n;

/** The get/set/remove part of the Web Storage API plus its key enumeration (case-insensitive reads, M-CUT). */
export interface VoteStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

export type StoredItem = "salt" | "vote" | "commit-record" | "derived-key" | "justification-draft";

/** Things that did not stop a vote but the page may show (C1, C19). */
export type VoteWarning =
  /** C1: the new salt signature recovers to another address (kept: the salt only has to be repeatable). */
  | { readonly kind: "salt-signer-mismatch"; readonly recovered: Address }
  /** C1: the new salt signature is not a recoverable 65-byte signature (kept as returned). */
  | { readonly kind: "salt-not-recoverable" }
  /** C19, D-60: a commit's new salt could not be stored, and the same signature asked a second time did not come back
   * as the same bytes: `different` (this wallet signs differently each time), or that request gave no signature
   * (`invalid-signature`: not 0x + even hex). The commit was not sent (core/vote.ts `salt-not-stored`). */
  | {
      readonly kind: "salt-not-repeated";
      readonly reason: "different" | "rejected" | "wallet-error" | "wallet-timeout" | "invalid-signature";
    }
  /** C1: the new derived-key signature recovers to another address (kept: the key only has to be repeatable). */
  | { readonly kind: "derived-key-signer-mismatch"; readonly recovered: Address }
  /** C1: the new derived-key signature is not a recoverable 65-byte signature (kept as returned). */
  | { readonly kind: "derived-key-not-recoverable" }
  | { readonly kind: "storage-unavailable"; readonly item: StoredItem }
  | { readonly kind: "storage-write-failed"; readonly item: StoredItem };

/** Form of a stored vote: decimal text, or 0x + 64 lowercase hex digits. */
export type StoredShape = "decimal" | "hex";

const SECRET = /^0x(?:[0-9a-fA-F]{2})*$/;

const isUint256 = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n && value <= MAX_UINT256;

const hex32 = (value: bigint): Hex => `0x${value.toString(16).padStart(64, "0")}`;

function checksummed(account: unknown): Address | undefined {
  return typeof account === "string" && isAddress(account, { strict: false }) ? getAddress(account) : undefined;
}

/**
 * The value under `key` in any letter case: the exact key, then the all-lowercase key, then any other key equal to it
 * ignoring case, in storage order; the first value `parse` accepts. Storage errors count as nothing stored.
 */
export function readAnyCase<T>(
  storage: VoteStorage | undefined,
  key: string,
  parse: (text: string) => T | undefined,
): T | undefined {
  if (storage === undefined) return undefined;
  const tried = new Set<string>();
  const attempt = (candidate: string): T | undefined => {
    if (tried.has(candidate)) return undefined;
    tried.add(candidate);
    try {
      const text = storage.getItem(candidate);
      return typeof text === "string" ? parse(text) : undefined;
    } catch {
      return undefined;
    }
  };
  const exact = attempt(key) ?? attempt(key.toLowerCase());
  if (exact !== undefined) return exact;
  const wanted = key.toLowerCase();
  try {
    const count = storage.length;
    for (let index = 0; index < count; index++) {
      const candidate = storage.key(index);
      if (typeof candidate === "string" && candidate.toLowerCase() === wanted) {
        const found = attempt(candidate);
        if (found !== undefined) return found;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function writeItem(
  storage: VoteStorage | undefined,
  key: string,
  text: string,
  item: StoredItem,
): VoteWarning | undefined {
  if (storage === undefined) return { kind: "storage-unavailable", item };
  try {
    storage.setItem(key, text);
    return undefined;
  } catch {
    return { kind: "storage-write-failed", item };
  }
}

/** C1: a salt secret as stored or returned by a wallet: 0x and an even number of hex digits (either case). */
export function isSecretShape(value: unknown): value is Hex {
  return typeof value === "string" && SECRET.test(value);
}

/** `<EIP-55 account>-<salt message>` (M-CUT); undefined for a value that is not an address. */
export function saltStorageKey(account: unknown): string | undefined {
  const address = checksummed(account);
  return address && `${address}-${SALT_MESSAGE}`;
}

/** The stored salt secret of `account` (any key casing); malformed or missing = undefined. */
export function readStoredSaltSecret(storage: VoteStorage | undefined, account: unknown): Hex | undefined {
  const key = saltStorageKey(account);
  if (key === undefined) return undefined;
  return readAnyCase(storage, key, (text) => (isSecretShape(text) ? text : undefined));
}

/** Stores a salt secret under the EIP-55 key, as returned (never normalised). */
export function writeSaltSecret(
  storage: VoteStorage | undefined,
  account: Address,
  secret: Hex,
): VoteWarning | undefined {
  return writeItem(storage, `${getAddress(account)}-${SALT_MESSAGE}`, secret, "salt");
}

/** C1 for the derived key: 0x and at least one byte of hex digits (either case). */
export function isDerivedSecretShape(value: unknown): value is Hex {
  return isSecretShape(value) && value.length > 2;
}

/** `<EIP-55 account>-<derived-key message>` (M-CUT); undefined for a value that is not an address. */
export function derivedKeyStorageKey(account: unknown): string | undefined {
  const address = checksummed(account);
  return address && `${address}-${DERIVED_KEY_MESSAGE}`;
}

/** The stored derived-key secret of `account` (any key casing); malformed or missing = undefined. */
export function readStoredDerivedSecret(storage: VoteStorage | undefined, account: unknown): Hex | undefined {
  const key = derivedKeyStorageKey(account);
  if (key === undefined) return undefined;
  return readAnyCase(storage, key, (text) => (isDerivedSecretShape(text) ? text : undefined));
}

/** Stores a derived-key secret under the EIP-55 key, as returned (never normalised). */
export function writeDerivedSecret(
  storage: VoteStorage | undefined,
  account: Address,
  secret: Hex,
): VoteWarning | undefined {
  return writeItem(storage, `${getAddress(account)}-${DERIVED_KEY_MESSAGE}`, secret, "derived-key");
}

/**
 * The salt (M-CUT): keccak256(encodePacked(bytes secret, uint256 disputeId, uint256 round)), round = the current
 * round's index (getDispute(id).votesLengths.length - 1).
 */
export function voteSalt(
  secret: unknown,
  disputeId: unknown,
  round: unknown,
):
  | { readonly ok: true; readonly salt: Hex }
  | { readonly ok: false; readonly error: "invalid-secret" | "invalid-number" } {
  if (!isSecretShape(secret)) return { ok: false, error: "invalid-secret" };
  if (!isUint256(disputeId) || !isUint256(round)) return { ok: false, error: "invalid-number" };
  return { ok: true, salt: keccak256(encodePacked(["bytes", "uint256", "uint256"], [secret, disputeId, round])) };
}

/** M-R3: keccak256(encodePacked(uint256 choice, uint256 salt)); the salt as 32-byte hex or a bigint. */
export function commitHash(
  choice: unknown,
  salt: unknown,
): { readonly ok: true; readonly commit: Hex } | { readonly ok: false; readonly error: "invalid-number" } {
  const saltValue = typeof salt === "string" && /^0x[0-9a-fA-F]{64}$/.test(salt) ? BigInt(salt) : salt;
  if (!isUint256(choice) || !isUint256(saltValue)) return { ok: false, error: "invalid-number" };
  return { ok: true, commit: keccak256(`0x${hex32(choice).slice(2)}${hex32(saltValue).slice(2)}`) };
}

/** `@kleros/court/<EIP-55 account>/<disputeId>/vote` (M-CUT); undefined for a value that is not an address. */
export function storedVoteKey(account: unknown, disputeId: bigint): string | undefined {
  const address = checksummed(account);
  return address && `@kleros/court/${address}/${disputeId}/vote`;
}

export interface StoredVote {
  /** The stored value as a ruling (parseRuling of the JSON value). */
  readonly ruling: bigint;
  /** The stored text as found. */
  readonly text: string;
}

function parseStoredVote(text: string): StoredVote | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = parseRuling(value);
  return parsed.ok ? { ruling: parsed.ruling, text } : undefined;
}

/**
 * The committed vote stored for `account` and the dispute (C16, any key casing): every stored form (decimal text,
 * the number 0, 0x + 64 hex digits), read through parseRuling; anything else = undefined. It carries no chain or
 * round: core/vote.ts compares it with the on-chain commit before using it (C4).
 */
export function readStoredVote(
  storage: VoteStorage | undefined,
  account: unknown,
  disputeId: unknown,
): StoredVote | undefined {
  if (!isUint256(disputeId)) return undefined;
  const key = storedVoteKey(account, disputeId);
  return key === undefined ? undefined : readAnyCase(storage, key, parseStoredVote);
}

/** The stored form for an answer kind (C16). */
export function storedShapeOf(kind: AnswerInput["kind"]): StoredShape {
  return kind === "option" || kind === "refuse" || kind === "reserved" ? "decimal" : "hex";
}

/** The JSON text of a stored vote: JSON.stringify of the decimal text or of 0x + 64 lowercase hex digits. */
export function storedVoteText(ruling: bigint, shape: StoredShape): string {
  return JSON.stringify(shape === "decimal" ? ruling.toString() : hex32(ruling));
}

export function writeStoredVote(
  storage: VoteStorage | undefined,
  account: Address,
  disputeId: bigint,
  ruling: bigint,
  shape: StoredShape,
): VoteWarning | undefined {
  return writeItem(
    storage,
    `@kleros/court/${getAddress(account)}/${disputeId}/vote`,
    storedVoteText(ruling, shape),
    "vote",
  );
}

/** What a commit record keeps (S-B-freeze). */
export interface CommitRecord {
  /** `/ipfs/<path>` of the case file the options came from. */
  readonly caseFileUri: string;
  /** The case file load's status (core/casefile.ts CaseFileStatus). */
  readonly bindingStatus: string;
  /** Registry Reality disputes: the question the options were derived from. */
  readonly realityQuestionId?: string;
}

/** The case file a commit is made against: the load's uri and status, and the derived question id when there is one. */
export interface CommitRecordInput {
  readonly uri: string;
  readonly status: string;
  readonly realityQuestionId?: string;
}

export function commitRecordKey(
  chainId: CourtChainId,
  account: unknown,
  disputeId: bigint,
  round: bigint,
): string | undefined {
  const address = checksummed(account);
  return address && `${COMMIT_RECORD_PREFIX}/${chainId}/${address}/${disputeId}/${round}`;
}

const ipfsPath = (uri: string) => `/ipfs/${toIpfsPath(uri)}`;

/** Writes the record of a confirmed commit (C2). An input that is not a case file reference is not written. */
export function writeCommitRecord(
  storage: VoteStorage | undefined,
  chainId: CourtChainId,
  account: unknown,
  disputeId: bigint,
  round: bigint,
  caseFile: CommitRecordInput,
): VoteWarning | undefined {
  try {
    const key =
      isCourtChainId(chainId) && isUint256(disputeId) && isUint256(round)
        ? commitRecordKey(chainId, account, disputeId, round)
        : undefined;
    const { uri, status, realityQuestionId } = caseFile;
    if (key === undefined || typeof uri !== "string" || typeof status !== "string") return undefined;
    const record = {
      v: 1,
      caseFileUri: ipfsPath(uri),
      bindingStatus: status,
      ...(typeof realityQuestionId === "string" ? { realityQuestionId } : {}),
    };
    return writeItem(storage, key, JSON.stringify(record), "commit-record");
  } catch {
    return undefined;
  }
}

/** The commit record of the account's commit in that round, when one parses (old-app commits have none). */
export function readCommitRecord(
  storage: VoteStorage | undefined,
  chainId: unknown,
  account: unknown,
  disputeId: unknown,
  round: unknown,
): CommitRecord | undefined {
  if (typeof chainId !== "number" || !isCourtChainId(chainId) || !isUint256(disputeId) || !isUint256(round))
    return undefined;
  const key = commitRecordKey(chainId, account, disputeId, round);
  if (key === undefined) return undefined;
  return readAnyCase(storage, key, (text) => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (value === null || typeof value !== "object") return undefined;
    const { v, caseFileUri, bindingStatus, realityQuestionId } = value as Record<string, unknown>;
    if (v !== 1 || typeof caseFileUri !== "string" || !caseFileUri.startsWith("/ipfs/")) return undefined;
    if (typeof bindingStatus !== "string") return undefined;
    if (realityQuestionId !== undefined && typeof realityQuestionId !== "string") return undefined;
    return { caseFileUri, bindingStatus, ...(realityQuestionId === undefined ? {} : { realityQuestionId }) };
  });
}

/**
 * Which case file the vote panel uses in the reveal period (S-B-freeze, C2): the current load, unless a commit record
 * names another one. A case file dispute: another /ipfs/ path = the recorded file. A registry Reality dispute (the
 * record holds a question id): the options come from the chain question, so only another question id counts, and it
 * is flagged; a current load with no question id (its lookup derived none: unavailable or invalid) is the current
 * load marked `question: "not-read"`, never another question. No record (a commit made in another app or browser) =
 * the current load.
 */
export type CommittedCaseFile =
  | { readonly source: "current"; readonly question?: "not-read" }
  | {
      readonly source: "recorded";
      readonly caseFileUri: string;
      readonly reason: "different-file" | "different-question";
    };

export function committedCaseFile(
  record: CommitRecord | undefined,
  current: { readonly uri?: unknown; readonly realityQuestionId?: unknown },
): CommittedCaseFile {
  try {
    return whichCaseFile(record, current);
  } catch {
    // Values that are not readCommitRecord's record and a load: as with no record.
    return { source: "current" };
  }
}

function whichCaseFile(
  record: CommitRecord | undefined,
  current: { readonly uri?: unknown; readonly realityQuestionId?: unknown },
): CommittedCaseFile {
  if (record === undefined) return { source: "current" };
  if (record.realityQuestionId !== undefined) {
    const questionId = current.realityQuestionId;
    if (typeof questionId !== "string") return { source: "current", question: "not-read" };
    return questionId === record.realityQuestionId
      ? { source: "current" }
      : { source: "recorded", caseFileUri: record.caseFileUri, reason: "different-question" };
  }
  return typeof current.uri === "string" && ipfsPath(current.uri) === record.caseFileUri
    ? { source: "current" }
    : { source: "recorded", caseFileUri: record.caseFileUri, reason: "different-file" };
}

/** `@kleros/court/<chainId>/<EIP-55 account>/<disputeId>/justification-draft`; undefined for values that are not. */
export function justificationDraftKey(chainId: unknown, account: unknown, disputeId: unknown): string | undefined {
  const address = checksummed(account);
  if (typeof chainId !== "number" || !isCourtChainId(chainId) || !isUint256(disputeId) || address === undefined)
    return undefined;
  return `@kleros/court/${chainId}/${address}/${disputeId}/justification-draft`;
}

/** The justification draft as typed (any key casing); "" when there is none. */
export function readJustificationDraft(
  storage: VoteStorage | undefined,
  chainId: unknown,
  account: unknown,
  disputeId: unknown,
): string {
  const key = justificationDraftKey(chainId, account, disputeId);
  if (key === undefined) return "";
  return readAnyCase(storage, key, (text) => text) ?? "";
}

/** Keeps the draft as typed under the EIP-55 key; an empty text removes it. */
export function writeJustificationDraft(
  storage: VoteStorage | undefined,
  chainId: unknown,
  account: unknown,
  disputeId: unknown,
  text: unknown,
): VoteWarning | undefined {
  const key = justificationDraftKey(chainId, account, disputeId);
  if (key === undefined || typeof text !== "string") return undefined;
  if (text === "") return clearJustificationDraft(storage, chainId, account, disputeId);
  return writeItem(storage, key, text, "justification-draft");
}

/** Removes the draft, under every letter case of its key (once the vote lands). */
export function clearJustificationDraft(
  storage: VoteStorage | undefined,
  chainId: unknown,
  account: unknown,
  disputeId: unknown,
): VoteWarning | undefined {
  const key = justificationDraftKey(chainId, account, disputeId);
  if (key === undefined) return undefined;
  if (storage === undefined) return { kind: "storage-unavailable", item: "justification-draft" };
  try {
    const wanted = key.toLowerCase();
    const keys = [key];
    for (let index = 0; index < storage.length; index++) {
      const candidate = storage.key(index);
      if (typeof candidate === "string" && candidate !== key && candidate.toLowerCase() === wanted)
        keys.push(candidate);
    }
    for (const candidate of keys) storage.removeItem(candidate);
    return undefined;
  } catch {
    return { kind: "storage-write-failed", item: "justification-draft" };
  }
}
