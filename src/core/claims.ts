import {
  concat,
  encodePacked,
  getAddress,
  isAddress,
  isAddressEqual,
  keccak256,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import bundledManifest from "../assets/snapshots.json" with { type: "json" };
import { merkleRedeemAbi } from "./abis.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { toHttpUrl } from "./ipfs.ts";

/**
 * Monthly juror reward claims: the snapshot manifest per chain, an account's entries in the snapshot files, their claim
 * status and merkle roots on MerkleRedeem, the per-week states, totals and predicates. The claim send is
 * core/claim-send.ts's. Amounts are wei (bigint). Weeks are manifest indexes: the array index of a chain's manifest
 * entry is the on-chain week.
 *
 * - Manifest: the bundled src/assets/snapshots.json (Kleros-made, trusted), parsed with scripts/emit-snapshots.js's
 *   rules: chain keys "1" and "100" only, each entry `<CID>/<file>.json` (its ENTRY pattern) whose file starts with the
 *   chain's prefix ("snapshot-", "xdai-snapshot-"). A list that breaks a rule is `invalid-manifest` for that chain.
 *   Chains 1 and 100 only (C14).
 * - Files (C8): `<gateway>/ipfs/<entry>` per week, each abandoned after 30 s, at most 6 in flight per session. A
 *   failed, non-2xx, non-JSON or malformed answer, or one past the time limit, leaves that week `unchecked`: never 0,
 *   never absent, never cached, fetched again on the next read. The entry is looked up under the EIP-55 account (C11);
 *   any letter case is accepted as input. An entry of null, false or "" names nothing (the week reads as one without an
 *   entry); an entry of 0 leaves the week `unchecked`.
 * - Chain (C6, C2): claimStatus(account, begin, end) and merkleRoots(begin, end), both ends inclusive, in chunks of
 *   CLAIM_READ_WEEKS weeks, every chunk at one block (eth_blockNumber first, uncached) on the court's read client. Any
 *   failed chunk, or one whose length differs from its range, fails the whole read (`read-failed`): no week is then
 *   claimed, unclaimed, seeded or absent (C9). The status is never cached. After a claim's receipt (core/claim-send.ts
 *   records its block per config, chain and account, noteClaimReceipt), that block is the floor: a head below it is
 *   asked again, at most CLAIM_HEAD_TRIES times CLAIM_HEAD_RETRY_MS apart, then the read is `read-failed`, never a
 *   state older than the receipt. With no receipt recorded, eth_blockNumber is asked once, as before.
 * - Pre-check (C2, T29#2): an entry counts only when its leaf keccak256(abi.encodePacked(account, value)) and its proof
 *   (sorted pairs) reach the on-chain root of its week, the file's own root equals that root, and the root is not zero.
 *   Otherwise the week is `unclaimable` with its reason, never in Unclaimed or a claim. Only an `unseeded` week (its
 *   on-chain root is zero) keeps the file's value as its amount, counted in Total Rewarded as a loaded week (C12); any
 *   other unclaimable week has no amount and counts in no total (C16).
 * - Cache (C7, T29#1, T01#7, T09#5): one record per chain and EIP-55 account, keyed inside by manifest entry, all in
 *   one storage key (CLAIM_CACHE_KEY; no other key is read or written): a list, most recently used first, of at most
 *   CLAIM_CACHE_LIMIT records. A record holds only entries that passed the pre-check, and `absent` only for a file
 *   whose root equals the on-chain root; never a failure. On every read each stored week is checked again against the
 *   fresh on-chain root before it counts (an entry: leaf and proof; an absent week: its file root), with no request
 *   beyond the roots read; one that fails is dropped and its file fetched again. A stored absent week counts as absent
 *   while its file root equals the on-chain root. Stored values are parsed field by field, and a read uses only what
 *   parses: not a list that does not parse; not a record with a field other than v, c, a and w or one that does not
 *   parse, a second record of one chain and account, or a record past the first CLAIM_CACHE_LIMIT; not a week with a
 *   field other than r, v and p or one that does not parse, or under a key that is not of the manifest entry form.
 *   Reading storage never writes it. Only a read whose status and roots read succeeds and that is not stopped writes,
 *   once, at its end: a list of its record first (served from memory, storage or files; its checked weeks only), then
 *   the other records as parsed, each rebuilt from what parsed, with the least recently used past the limit dropped,
 *   so one other account's read never drops the record of the account in use. It writes that list whenever its JSON
 *   text differs from the stored text (removing the key when the list is empty), so nothing else read from storage is
 *   ever written back and any other stored text is replaced. A failed or stopped read leaves storage as it was, and a
 *   write that fails never fails the read (caching is best-effort). The session also keeps the records in memory (at
 *   most CLAIM_CACHE_LIMIT, the least recently used dropped first), so a page session loads each file once per account
 *   and chain (C10). When the status and roots read fails (C9), what the files read say (an entry, or no entry) is
 *   kept in memory only, unverified: never stored, and checked against the next read's fresh on-chain roots like a
 *   stored week before it counts in any state, total or plan; one that fails is dropped and its file fetched again.
 * - Accounts (T29#0): the latest readClaims names the current account and chain. It stops a read in flight for any
 *   other one: that read's queued files never start, its files in flight are abandoned at once (their slots go to the
 *   next files), it records nothing, and it comes back `superseded`. A second read of the same chain and account
 *   shares the read in flight, unless a claim receipt was recorded for them after that read started: that read is
 *   then stopped the same way (`superseded`) and a new one starts, at the receipt's block or later. Every result names
 *   its chain and account.
 *
 * Exports and the screens that use them:
 * - CLAIM_CHAIN_IDS, isClaimChainId: the dashboard's claim window and Claim PNK button mount only on these (04.1.6,
 *   04.11; C14).
 * - createClaimSession, ClaimSession, ClaimSessionOptions, ClaimStorage, SnapshotFetch: one per page session (dashboard
 *   and claim window).
 * - readClaims, ClaimReadResult, ClaimView, ClaimWeek, ClaimWeekState, UnclaimableReason, UncheckedReason: the claim
 *   window's amounts (Total Rewarded, Unclaimed), its "could not be checked" notice (`incomplete`), the months it names
 *   as not claimable, and its Claim button (`canClaim`) (04.11); after a claim, read again (status and balances, C10):
 *   that read is at the claim's receipt block or later.
 * - showClaimButton: the dashboard's Claim PNK button (04.1.6, A4).
 * Internal to core (core/claim-send.ts and tests; core/apy.ts also uses snapshotManifest; not re-exported by
 * core/index.ts): CLAIM_MINIMUM, claimLeaf, verifyClaimProof, snapshotManifest, CLAIM_READ_WEEKS,
 * CLAIM_FETCH_TIMEOUT_MS, CLAIM_FETCH_CONCURRENCY, CLAIM_CACHE_LIMIT, CLAIM_CACHE_KEY, CLAIM_HEAD_TRIES,
 * CLAIM_HEAD_RETRY_MS, noteClaimReceipt, claimReadFloor, atLeastBlock.
 */

/** The chains with reward claims (C14). */
export const CLAIM_CHAIN_IDS = [1, 100] as const;

export type ClaimChainId = (typeof CLAIM_CHAIN_IDS)[number];

export function isClaimChainId(chainId: unknown): chainId is ClaimChainId {
  return chainId === 1 || chainId === 100;
}

/** The claim window's Claim button needs at least this unclaimed total: 0.5 PNK in wei (C12). */
export const CLAIM_MINIMUM = 5n * 10n ** 17n;

/** Weeks per claimStatus or merkleRoots call. */
export const CLAIM_READ_WEEKS = 16;

/** Per-file time limit (C8). */
export const CLAIM_FETCH_TIMEOUT_MS = 30_000;

/** Snapshot files in flight at once, per session (C8). */
export const CLAIM_FETCH_CONCURRENCY = 6;

/** Chain and account records kept, in storage and in the session's memory (T09#5). */
export const CLAIM_CACHE_LIMIT = 8;

/** Chain head asks at most, while the head is below the floor of a recorded claim receipt. */
export const CLAIM_HEAD_TRIES = 4;

/** Wait between those asks. */
export const CLAIM_HEAD_RETRY_MS = 1_000;

/** Longest proof read from a file or storage (a tree of 2^64 leaves); a longer one is an invalid entry. */
const MAX_PROOF_LENGTH = 64;

/** scripts/emit-snapshots.js CHAINS. */
const FILENAME_PREFIX: Readonly<Record<ClaimChainId, string>> = { 1: "snapshot-", 100: "xdai-snapshot-" };

/** scripts/emit-snapshots.js ENTRY. */
const ENTRY = /^[A-Za-z0-9]+\/[A-Za-z0-9._-]+\.json$/;

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const UINT_HEX = /^0x[0-9a-fA-F]{1,64}$/;
const ZERO_ROOT = `0x${"0".repeat(64)}` as Hex;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isBytes32 = (value: unknown): value is Hex => typeof value === "string" && BYTES32.test(value);

const lower = (value: Hex): Hex => value.toLowerCase() as Hex;

// ---------------------------------------------------------------------------------------------------------------
// Manifest

export interface SnapshotEntry {
  /** The manifest index: the on-chain week. */
  readonly week: number;
  /** `<CID>/<file>.json`. */
  readonly entry: string;
}

export type ManifestResult =
  | { readonly ok: true; readonly chainId: ClaimChainId; readonly entries: readonly SnapshotEntry[] }
  | { readonly ok: false; readonly error: "unsupported-chain" | "invalid-manifest" };

/** A chain's entries of `manifest` (default: the bundled one), by the rules above. Never throws. */
export function snapshotManifest(chainId: unknown, manifest: unknown = bundledManifest): ManifestResult {
  try {
    if (!isClaimChainId(chainId)) return { ok: false, error: "unsupported-chain" };
    if (!isRecord(manifest) || Object.keys(manifest).some((key) => key !== "1" && key !== "100"))
      return { ok: false, error: "invalid-manifest" };
    const list: unknown = manifest[String(chainId)];
    if (!Array.isArray(list)) return { ok: false, error: "invalid-manifest" };
    const entries: SnapshotEntry[] = [];
    for (let week = 0; week < list.length; week++) {
      const entry: unknown = list[week];
      if (
        typeof entry !== "string" ||
        !ENTRY.test(entry) ||
        !(entry.split("/")[1] ?? "").startsWith(FILENAME_PREFIX[chainId])
      )
        return { ok: false, error: "invalid-manifest" };
      entries.push({ week, entry });
    }
    return { ok: true, chainId, entries };
  } catch {
    return { ok: false, error: "invalid-manifest" };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Proofs (MerkleRedeem.verifyClaim: keccak256(abi.encodePacked(account, balance)); OpenZeppelin 3.4 MerkleProof.verify)

/** The leaf MerkleRedeem checks for `account` and `value`. */
export function claimLeaf(account: Address, value: bigint): Hex {
  return keccak256(encodePacked(["address", "uint256"], [account, value]));
}

/** Whether `proof` takes `leaf` to `root`: each step hashes the smaller of the two words first. A zero root never
 * verifies. */
export function verifyClaimProof(proof: readonly Hex[], root: Hex, leaf: Hex): boolean {
  const target = lower(root);
  if (target === ZERO_ROOT) return false;
  let computed = lower(leaf);
  for (const element of proof) {
    const word = lower(element);
    computed = lower(keccak256(computed <= word ? concat([computed, word]) : concat([word, computed])));
  }
  return computed === target;
}

// ---------------------------------------------------------------------------------------------------------------
// Receipt floor

/** Per config (one read client per config and chain, core/client.ts): the newest claim receipt block seen, by
 * `<chain>/<EIP-55 account>`. */
const receiptBlocks = new WeakMap<CourtConfig, Map<string, bigint>>();

/** Records a claim receipt's block for the chain and account (core/claim-send.ts, as soon as it has the receipt): every
 * later claim read and fresh check for them through `config` reads at that block or later. Never throws. */
export function noteClaimReceipt(
  config: CourtConfig,
  chainId: ClaimChainId,
  account: Address,
  blockNumber: bigint,
): void {
  try {
    let blocks = receiptBlocks.get(config);
    if (blocks === undefined) {
      blocks = new Map();
      receiptBlocks.set(config, blocks);
    }
    const key = `${chainId}/${getAddress(account)}`;
    const known = blocks.get(key);
    if (known === undefined || blockNumber > known) blocks.set(key, blockNumber);
  } catch {
    // Nothing recorded.
  }
}

/** The newest claim receipt block recorded for the chain and account through `config`; 0 when none. Never throws. */
export function claimReadFloor(config: CourtConfig, chainId: ClaimChainId, account: Address): bigint {
  try {
    return receiptBlocks.get(config)?.get(`${chainId}/${getAddress(account)}`) ?? 0n;
  } catch {
    return 0n;
  }
}

/** The first answer of `attempt` whose block (`blockOf`; undefined = an answer without one, returned as it is) is at
 * least `floor`, asked at most CLAIM_HEAD_TRIES times, `sleep(CLAIM_HEAD_RETRY_MS)` apart; undefined when every answer
 * is below it. A floor of 0 asks once. Rejects when `attempt` rejects. */
export async function atLeastBlock<T>(
  attempt: () => Promise<T>,
  blockOf: (answer: T) => bigint | undefined,
  floor: bigint,
  sleep: (ms: number) => Promise<void>,
): Promise<T | undefined> {
  for (let tries = 1; ; tries++) {
    const answer = await attempt();
    const block = blockOf(answer);
    if (block === undefined || block >= floor) return answer;
    if (tries >= CLAIM_HEAD_TRIES) return undefined;
    await sleep(CLAIM_HEAD_RETRY_MS);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Session

/** The get/set/remove part of the Web Storage API (the app passes window.localStorage). */
export interface ClaimStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A snapshot file GET (default: fetch). Only `ok` and json() of the answer are used. */
export type SnapshotFetch = (
  url: string,
  init: { readonly signal: AbortSignal },
) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>;

export interface ClaimSessionOptions {
  /** Absent = no storage cache (the session's memory still holds this page session's records). */
  readonly storage?: ClaimStorage;
  readonly fetch?: SnapshotFetch;
  /** Per-file time limit; default CLAIM_FETCH_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /** Files in flight at once; default and maximum CLAIM_FETCH_CONCURRENCY. */
  readonly concurrency?: number;
  /** The manifest; default the bundled src/assets/snapshots.json. */
  readonly manifest?: unknown;
  /** Time source of the file time limit; tests pass a fake one. */
  readonly clock?: { sleep(ms: number, signal?: AbortSignal): Promise<void> };
}

/** A week the session holds: an entry (value and proof) or a week whose file does not name the account (neither);
 * `root` is the file's root. Without `unverified` it passed the pre-check (an absent week: its file root was the
 * on-chain root) and may be stored. `unverified`: read from its file while the status and roots read failed; held in
 * memory only, never stored, until a read with roots checks it. */
interface HeldWeek {
  readonly root: Hex;
  readonly value?: bigint;
  readonly proof?: readonly Hex[];
  readonly unverified?: true;
}

/** A read in flight, the switch that stops it once another chain or account is read, and the receipt floor it reads
 * at (claimReadFloor when it started). */
interface PendingRead {
  readonly result: Promise<ClaimReadResult>;
  readonly stop: AbortController;
  readonly floor: bigint;
}

export interface ClaimSession {
  readonly storage?: ClaimStorage;
  readonly fetch: SnapshotFetch;
  readonly timeoutMs: number;
  readonly concurrency: number;
  readonly manifest: unknown;
  readonly clock: { sleep(ms: number, signal?: AbortSignal): Promise<void> };
  /** Internal: the current chain and account, records by chain and account (least recently used first, at most
   * CLAIM_CACHE_LIMIT), reads in flight, file slots. */
  readonly state: {
    current: string | undefined;
    readonly memory: Map<string, Map<string, HeldWeek>>;
    readonly reads: Map<string, PendingRead>;
    active: number;
    readonly waiting: (() => void)[];
  };
}

const systemClock = {
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      });
    }),
};

const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** One per page session. Options that are missing or not usable fall back to the defaults. Never throws. */
export function createClaimSession(options: ClaimSessionOptions = {}): ClaimSession {
  const read = <K extends keyof ClaimSessionOptions>(key: K): ClaimSessionOptions[K] | undefined => {
    try {
      return options[key];
    } catch {
      return undefined;
    }
  };
  const storage = read("storage");
  const fetchFn = read("fetch");
  const timeoutMs = read("timeoutMs");
  const concurrency = read("concurrency");
  const clock = read("clock");
  return {
    ...(typeof storage === "object" && storage !== null ? { storage } : {}),
    fetch: typeof fetchFn === "function" ? fetchFn : (url, init) => fetch(url, { signal: init.signal }),
    timeoutMs: positiveInteger(timeoutMs) ? timeoutMs : CLAIM_FETCH_TIMEOUT_MS,
    concurrency: positiveInteger(concurrency)
      ? Math.min(concurrency, CLAIM_FETCH_CONCURRENCY)
      : CLAIM_FETCH_CONCURRENCY,
    manifest: read("manifest") ?? bundledManifest,
    clock: typeof clock === "object" && clock !== null && typeof clock.sleep === "function" ? clock : systemClock,
    state: { current: undefined, memory: new Map(), reads: new Map(), active: 0, waiting: [] },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Results

export type ClaimWeekState =
  /** The entry passed the pre-check; claimStatus says claimed (by anyone, C13). */
  | "claimed"
  /** The entry passed the pre-check; claimStatus says not claimed. */
  | "unclaimed"
  /** The file names the account, but the entry cannot be claimed (`reason`). */
  | "unclaimable"
  /** The file could not be used (`reason`): nothing is known about the week. */
  | "unchecked"
  /** The file does not name the account (no entry, or an entry of null, false or ""). */
  | "absent";

export type UnclaimableReason =
  /** The week's on-chain root is zero. */
  | "unseeded"
  /** The file's root differs from the on-chain root. */
  | "root-mismatch"
  /** The proof does not take the leaf to the on-chain root. */
  | "proof-invalid"
  /** The entry lacks a value above 0 or a proof, or its node is not its leaf. */
  | "invalid-entry";

export type UncheckedReason =
  /** The file was not answered (failure, non-2xx, time limit). */
  | "unavailable"
  /** The answer is not JSON, or not a snapshot file (merkleTree.claims, merkleTree.root), or its entry for the account
   * is 0. */
  | "invalid-file"
  /** The file does not name the account and its root differs from the on-chain root. */
  | "root-mismatch";

export interface ClaimWeek {
  readonly week: number;
  /** The manifest entry, `<CID>/<file>.json`. */
  readonly entry: string;
  readonly state: ClaimWeekState;
  readonly reason?: UnclaimableReason | UncheckedReason;
  /** The entry's value in wei: always for claimed and unclaimed weeks; for an unclaimable one only when it is
   * `unseeded`. */
  readonly amount?: bigint;
  /** Unclaimed weeks: the proof the claim sends. */
  readonly proof?: readonly Hex[];
  /** claimStatus of the week at `blockNumber`. */
  readonly claimed: boolean;
}

export interface ClaimView {
  readonly chainId: ClaimChainId;
  /** EIP-55. */
  readonly account: Address;
  /** The block of the status and roots read. */
  readonly blockNumber: bigint;
  /** One per manifest entry, in week order. */
  readonly weeks: readonly ClaimWeek[];
  /** Total Rewarded: the sum over claimed, unclaimed and `unseeded` weeks. */
  readonly totalRewarded: bigint;
  /** Unclaimed: the sum over unclaimed weeks. */
  readonly unclaimed: bigint;
  /** The dashboard's Claim PNK button: a file names the account in at least one week, claimed or not (A4). */
  readonly hasEntries: boolean;
  /** Some week is unchecked: the amounts may be incomplete. */
  readonly incomplete: boolean;
  /** The claim window's Claim button: `unclaimed` is at least CLAIM_MINIMUM (C12, T29#0). */
  readonly canClaim: boolean;
}

export type ClaimReadResult =
  | { readonly ok: true; readonly view: ClaimView }
  | {
      readonly ok: false;
      /** `no-account`: none, or the zero address (no personal reads, P35); `invalid-account`: not an address;
       * `unsupported-chain`: not 1 or 100; `invalid-manifest`: the chain's manifest list breaks a rule; `failed`: an
       * unexpected failure. */
      readonly error: "no-account" | "invalid-account" | "unsupported-chain" | "invalid-manifest" | "failed";
    }
  | {
      readonly ok: false;
      /** A later readClaims named another chain or account (T29#0), or started after a claim receipt for this chain
       * and account that came while this read was in flight: drop this answer. */
      readonly error: "superseded";
      readonly chainId: ClaimChainId;
      readonly account: Address;
    }
  | {
      readonly ok: false;
      /** The status and roots read failed (C9): no totals, nothing claimable; show the failure with Retry. */
      readonly error: "read-failed";
      readonly chainId: ClaimChainId;
      readonly account: Address;
      /** A file names the account in at least one week (the dashboard button, A4). */
      readonly hasEntries: boolean;
    };

/** The dashboard's Claim PNK button (A4): a file names the account in at least one week, claimed or not. False for
 * every other result. Never throws. */
export function showClaimButton(result: ClaimReadResult): boolean {
  try {
    if (result.ok) return result.view.hasEntries === true;
    return result.error === "read-failed" && result.hasEntries === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Files

/** What one file says about the account. */
type FileFact =
  | { readonly kind: "unchecked"; readonly reason: "unavailable" | "invalid-file" }
  | { readonly kind: "absent"; readonly root: Hex }
  | { readonly kind: "invalid-entry"; readonly root: Hex }
  | { readonly kind: "entry"; readonly root: Hex; readonly value: bigint; readonly proof: readonly Hex[] };

/** A file slot: at once while fewer than `concurrency` are taken, else in turn. False, without a slot, once `signal`
 * aborts first (the read was stopped): the file then leaves the queue at once. */
function acquire(session: ClaimSession, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (session.state.active < session.concurrency) {
    session.state.active++;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const { waiting } = session.state;
    const leave = () => {
      const at = waiting.indexOf(take);
      if (at !== -1) waiting.splice(at, 1);
      resolve(false);
    };
    const take = () => {
      signal.removeEventListener("abort", leave);
      resolve(true);
    };
    waiting.push(take);
    signal.addEventListener("abort", leave, { once: true });
  });
}

/** Hands the slot to the next waiting file, else frees it. */
function release(session: ClaimSession): void {
  const next = session.state.waiting.shift();
  if (next !== undefined) next();
  else session.state.active--;
}

/** The value hex of a file or stored entry, read only when it is 0x + 1 to 64 hex digits. */
function readUint(value: unknown): bigint | undefined {
  return typeof value === "string" && UINT_HEX.test(value) ? BigInt(value) : undefined;
}

function readProof(value: unknown): Hex[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PROOF_LENGTH) return undefined;
  const proof = [...(value as unknown[])];
  return proof.every(isBytes32) ? proof.map(lower) : undefined;
}

/** The account's entry in a file's claims: { value: { hex }, proof, node? }; null, false or "" = no entry, 0 = an
 * unusable file. */
function readEntry(raw: unknown, account: Address, root: Hex): FileFact {
  if (raw === null || raw === false || raw === "") return { kind: "absent", root };
  if (raw === 0) return { kind: "unchecked", reason: "invalid-file" };
  if (!isRecord(raw)) return { kind: "invalid-entry", root };
  const value = isRecord(raw.value) ? readUint(raw.value.hex) : undefined;
  const proof = readProof(raw.proof);
  if (value === undefined || value === 0n || proof === undefined) return { kind: "invalid-entry", root };
  if (raw.node !== undefined && (!isBytes32(raw.node) || lower(raw.node) !== lower(claimLeaf(account, value))))
    return { kind: "invalid-entry", root };
  return { kind: "entry", root, value, proof };
}

/** One snapshot file (C8), then what it says about `account`; `unavailable` at once when `signal` aborts (the read was
 * stopped), in the queue or in flight. Never rejects. */
async function fetchFact(
  session: ClaimSession,
  config: CourtConfig,
  entry: string,
  account: Address,
  signal: AbortSignal,
): Promise<FileFact> {
  const unavailable: FileFact = { kind: "unchecked", reason: "unavailable" };
  const invalid: FileFact = { kind: "unchecked", reason: "invalid-file" };
  if (!(await acquire(session, signal))) return unavailable;
  const stop = new AbortController();
  const abandon = () => stop.abort();
  signal.addEventListener("abort", abandon, { once: true });
  try {
    const url = toHttpUrl(config, entry);
    if (url === undefined || signal.aborted) return unavailable;
    const answer = (async (): Promise<FileFact> => {
      const response = await session.fetch(url, { signal: stop.signal });
      if (response.ok !== true) return unavailable;
      let body: unknown;
      try {
        body = await response.json();
      } catch (cause) {
        return cause instanceof SyntaxError ? invalid : unavailable;
      }
      if (!isRecord(body) || !isRecord(body.merkleTree)) return invalid;
      const { claims, root } = body.merkleTree;
      if (!isRecord(claims) || !isBytes32(root)) return invalid;
      if (!Object.hasOwn(claims, account)) return { kind: "absent", root: lower(root) };
      return readEntry(claims[account], account, lower(root));
    })().catch(() => unavailable);
    const limit = session.clock.sleep(session.timeoutMs, stop.signal).then(() => unavailable);
    const abandoned = new Promise<FileFact>((resolve) =>
      stop.signal.addEventListener("abort", () => resolve(unavailable), { once: true }),
    );
    return await Promise.race([answer, limit, abandoned]);
  } catch {
    return unavailable;
  } finally {
    signal.removeEventListener("abort", abandon);
    stop.abort();
    release(session);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Chain

interface ChainState {
  readonly blockNumber: bigint;
  /** merkleRoots, lowercase, one per week. */
  readonly roots: readonly Hex[];
  /** claimStatus, one per week. */
  readonly status: readonly boolean[];
}

/** claimStatus and merkleRoots for weeks 0..weeks-1 at one block, at least `floor` (see the module comment); undefined
 * when any part fails or the head stays below `floor`. Never rejects. */
async function readChainState(
  config: CourtConfig,
  chainId: ClaimChainId,
  account: Address,
  weeks: number,
  floor: bigint,
  sleep: (ms: number) => Promise<void>,
): Promise<ChainState | undefined> {
  try {
    const client = readClient(config, chainId);
    const address = contractAddress(config, chainId, "merkleRedeem");
    const blockNumber = await atLeastBlock(
      () => client.getBlockNumber({ cacheTime: 0 }),
      (block) => block,
      floor,
      sleep,
    );
    if (blockNumber === undefined) return undefined;
    const ranges: [number, number][] = [];
    for (let begin = 0; begin < weeks; begin += CLAIM_READ_WEEKS)
      ranges.push([begin, Math.min(begin + CLAIM_READ_WEEKS, weeks) - 1]);
    const parts = await Promise.all(
      ranges.map(async ([begin, end]) => {
        const [status, roots] = await Promise.all([
          client.readContract({
            address,
            abi: merkleRedeemAbi,
            functionName: "claimStatus",
            args: [account, BigInt(begin), BigInt(end)],
            blockNumber,
          }),
          client.readContract({
            address,
            abi: merkleRedeemAbi,
            functionName: "merkleRoots",
            args: [BigInt(begin), BigInt(end)],
            blockNumber,
          }),
        ]);
        const size = end - begin + 1;
        if (status.length !== size || roots.length !== size) throw new Error("short answer");
        return { status, roots };
      }),
    );
    return {
      blockNumber,
      status: parts.flatMap((part) => [...part.status]),
      roots: parts.flatMap((part) => part.roots.map(lower)),
    };
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Cache

/** The one storage key of the claim cache: a JSON list of records { v: 1, c: chain, a: EIP-55 account, w: weeks by
 * manifest entry }, most recently used first. */
export const CLAIM_CACHE_KEY = "@@kleros/court/reward-claims/v1/records";

/** A stored week as it is written: the file root (r), and for an entry its value hex (v) and proof (p). */
type StoredWeek = { readonly r: Hex } | { readonly r: Hex; readonly v: string; readonly p: readonly Hex[] };

interface StoredRecord {
  readonly v: 1;
  readonly c: ClaimChainId;
  readonly a: Address;
  readonly w: Readonly<Record<string, StoredWeek>>;
}

/** The fields of a stored record and of a stored week; one with any other field does not parse. */
const RECORD_FIELDS: ReadonlySet<string> = new Set(["v", "c", "a", "w"]);
const WEEK_FIELDS: ReadonlySet<string> = new Set(["r", "v", "p"]);

const hasOnly = (value: Record<string, unknown>, fields: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => fields.has(key));

const isEip55 = (value: unknown): value is Address => {
  try {
    return typeof value === "string" && getAddress(value) === value;
  } catch {
    return false;
  }
};

/** The stored list's text; null when there is none or storage cannot be read. */
function readText(storage: ClaimStorage): string | null {
  try {
    return storage.getItem(CLAIM_CACHE_KEY);
  } catch {
    return null;
  }
}

/** The records of a stored list's text, most recently used first: the first CLAIM_CACHE_LIMIT that parse, each parsed
 * field by field and rebuilt from what parsed (see the module comment). No text, or a text that is not a JSON list,
 * reads as an empty list. Never writes. */
function readRecords(text: string | null): StoredRecord[] {
  if (text === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const records: StoredRecord[] = [];
  for (const item of parsed as unknown[]) {
    if (records.length === CLAIM_CACHE_LIMIT) break;
    if (
      !isRecord(item) ||
      !hasOnly(item, RECORD_FIELDS) ||
      item.v !== 1 ||
      !isClaimChainId(item.c) ||
      !isEip55(item.a) ||
      !isRecord(item.w)
    )
      continue;
    const { c, a, w } = item;
    if (records.some((record) => record.c === c && record.a === a)) continue;
    records.push({ v: 1, c, a, w: readWeeks(w) });
  }
  return records;
}

/** A stored record's weeks that parse, under keys of the manifest entry form, as they are written; the others are
 * dropped. */
function readWeeks(w: Record<string, unknown>): Record<string, StoredWeek> {
  const weeks: Record<string, StoredWeek> = {};
  for (const [entry, value] of Object.entries(w)) {
    const week = ENTRY.test(entry) ? readStoredWeek(value) : undefined;
    if (week !== undefined) weeks[entry] = storedWeek(week);
  }
  return weeks;
}

/** A held week as it is written. */
function storedWeek(week: HeldWeek): StoredWeek {
  return week.value === undefined
    ? { r: week.root }
    : { r: week.root, v: `0x${week.value.toString(16)}`, p: [...(week.proof ?? [])] };
}

/** A stored week, when it has no field but r, v and p and every field is well formed; undefined otherwise. */
function readStoredWeek(value: unknown): HeldWeek | undefined {
  if (!isRecord(value) || !hasOnly(value, WEEK_FIELDS) || !isBytes32(value.r)) return undefined;
  const root = lower(value.r);
  if (root === ZERO_ROOT) return undefined;
  if (value.v === undefined && value.p === undefined) return { root };
  const amount = readUint(value.v);
  const proof = readProof(value.p);
  return amount !== undefined && amount > 0n && proof !== undefined ? { root, value: amount, proof } : undefined;
}

/** The stored weeks of a chain and account, for the manifest's entries; a week that does not parse is ignored. */
function readStored(
  storage: ClaimStorage,
  chainId: ClaimChainId,
  account: Address,
  entries: ReadonlySet<string>,
): Map<string, HeldWeek> {
  const weeks = new Map<string, HeldWeek>();
  const record = readRecords(readText(storage)).find(({ c, a }) => c === chainId && a === account);
  if (record === undefined) return weeks;
  for (const [entry, value] of Object.entries(record.w)) {
    if (!entries.has(entry)) continue;
    const week = readStoredWeek(value);
    if (week !== undefined) weeks.set(entry, week);
  }
  return weeks;
}

/** Puts the chain and account's record first with `weeks` (only the checked ones: never an unverified week; no record
 * when there is none), then the other stored records, and drops the records past CLAIM_CACHE_LIMIT. Writes that list
 * whenever its JSON text differs from the stored text (removes the key when the list is empty), so a stored text it
 * would not write is replaced. Never throws: caching is best-effort, so a write that fails leaves the read's result as
 * it is. */
function writeStored(
  storage: ClaimStorage,
  chainId: ClaimChainId,
  account: Address,
  weeks: ReadonlyMap<string, HeldWeek>,
): void {
  try {
    const w: Record<string, StoredWeek> = {};
    for (const [entry, week] of weeks) {
      if (week.unverified === true) continue;
      w[entry] = storedWeek(week);
    }
    const text = readText(storage);
    const others = readRecords(text).filter(({ c, a }) => c !== chainId || a !== account);
    const own: StoredRecord[] = Object.keys(w).length === 0 ? [] : [{ v: 1, c: chainId, a: account, w }];
    const records = [...own, ...others].slice(0, CLAIM_CACHE_LIMIT);
    const written = records.length === 0 ? null : JSON.stringify(records);
    if (written === text) return;
    if (written === null) storage.removeItem(CLAIM_CACHE_KEY);
    else storage.setItem(CLAIM_CACHE_KEY, written);
  } catch {
    // Nothing written.
  }
}

/** Puts the chain and account's weeks last in the session's memory (most recently used; none: forgotten) and drops
 * the least recently used records past CLAIM_CACHE_LIMIT. */
function remember(session: ClaimSession, key: string, weeks: Map<string, HeldWeek>): void {
  const { memory } = session.state;
  memory.delete(key);
  if (weeks.size > 0) memory.set(key, weeks);
  while (memory.size > CLAIM_CACHE_LIMIT) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Read

/**
 * The account's claims on `chainId` (see the module comment): every week's state, the totals and the predicates, from
 * one status and roots read. Sets the session's current chain and account (none for a result without an account) and
 * stops the reads in flight for any other. Never rejects.
 */
export async function readClaims(
  session: ClaimSession,
  config: CourtConfig,
  chainId: unknown,
  account: unknown,
): Promise<ClaimReadResult> {
  try {
    if (!isClaimChainId(chainId)) {
      supersede(session, undefined);
      return { ok: false, error: "unsupported-chain" };
    }
    if (account === undefined || account === null || (typeof account === "string" && account.trim() === "")) {
      supersede(session, undefined);
      return { ok: false, error: "no-account" };
    }
    if (typeof account !== "string" || !isAddress(account, { strict: false })) {
      supersede(session, undefined);
      return { ok: false, error: "invalid-account" };
    }
    if (isAddressEqual(account, zeroAddress)) {
      supersede(session, undefined);
      return { ok: false, error: "no-account" };
    }
    const owner = getAddress(account);
    const key = `${chainId}/${owner}`;
    supersede(session, key);
    const floor = claimReadFloor(config, chainId, owner);
    let pending = session.state.reads.get(key);
    if (pending !== undefined && pending.floor < floor) {
      // Its status was read before a claim receipt recorded since: stopped (`superseded`), never joined.
      session.state.reads.delete(key);
      pending.stop.abort();
      pending = undefined;
    }
    if (pending === undefined) {
      const stop = new AbortController();
      const result = load(session, config, chainId, owner, floor, stop.signal).catch((): ClaimReadResult => ({
        ok: false,
        error: "failed",
      }));
      const started: PendingRead = { result, stop, floor };
      session.state.reads.set(key, started);
      void result.then(() => {
        if (session.state.reads.get(key) === started) session.state.reads.delete(key);
      });
      pending = started;
    }
    const result = await pending.result;
    return session.state.current === key && !pending.stop.signal.aborted
      ? result
      : { ok: false, error: "superseded", chainId, account: owner };
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Makes `key` (undefined: none) the current chain and account, and stops every read in flight for any other one. */
function supersede(session: ClaimSession, key: string | undefined): void {
  session.state.current = key;
  for (const [other, pending] of session.state.reads)
    if (other !== key) {
      session.state.reads.delete(other);
      pending.stop.abort();
    }
}

async function load(
  session: ClaimSession,
  config: CourtConfig,
  chainId: ClaimChainId,
  account: Address,
  floor: bigint,
  signal: AbortSignal,
): Promise<ClaimReadResult> {
  const manifest = snapshotManifest(chainId, session.manifest);
  if (!manifest.ok) return { ok: false, error: manifest.error };
  const { entries } = manifest;
  if (entries.length === 0) return { ok: true, view: summarize(chainId, account, 0n, []) };

  const key = `${chainId}/${account}`;
  const names = new Set(entries.map(({ entry }) => entry));
  const record =
    session.state.memory.get(key) ??
    (session.storage === undefined
      ? new Map<string, HeldWeek>()
      : readStored(session.storage, chainId, account, names));
  const held = new Map([...record].filter(([entry]) => names.has(entry)));

  const chainRead = readChainState(config, chainId, account, entries.length, floor, (ms) =>
    session.clock.sleep(ms, signal),
  );
  const fetching = new Map<number, Promise<FileFact>>();
  for (const { week, entry } of entries)
    if (!held.has(entry)) fetching.set(week, fetchFact(session, config, entry, account, signal));
  const chain = await chainRead;

  // Held weeks (stored or unverified) are checked against the fresh roots first; one that fails is dropped and
  // fetched now.
  const kept = new Map<number, HeldWeek>();
  if (chain !== undefined)
    for (const { week, entry } of entries) {
      const heldWeek = held.get(entry);
      if (heldWeek === undefined) continue;
      if (stillHolds(heldWeek, chain.roots[week] ?? ZERO_ROOT, account)) kept.set(week, heldWeek);
      else {
        held.delete(entry);
        fetching.set(week, fetchFact(session, config, entry, account, signal));
      }
    }
  const read = new Map<number, FileFact>();
  for (const [week, fact] of fetching) read.set(week, await fact);

  if (chain === undefined) {
    // C9: nothing can be checked. The files read are held in memory only, unverified, for the next read's roots.
    const next = new Map(held);
    for (const { week, entry } of entries) {
      const fact = read.get(week);
      if (fact?.kind === "entry")
        next.set(entry, { root: fact.root, value: fact.value, proof: fact.proof, unverified: true });
      else if (fact?.kind === "absent") next.set(entry, { root: fact.root, unverified: true });
    }
    if (!signal.aborted) remember(session, key, next);
    const named =
      [...held.values()].some((week) => week.value !== undefined) ||
      [...read.values()].some((fact) => fact.kind === "entry" || fact.kind === "invalid-entry");
    return { ok: false, error: "read-failed", chainId, account, hasEntries: named };
  }

  const weeks: ClaimWeek[] = [];
  const next = new Map<string, HeldWeek>();
  for (const { week, entry } of entries) {
    const root = chain.roots[week] ?? ZERO_ROOT;
    const claimed = chain.status[week] === true;
    const keptWeek = kept.get(week);
    if (keptWeek !== undefined) {
      next.set(entry, checked(keptWeek));
      weeks.push(
        keptWeek.value === undefined
          ? { week, entry, state: "absent", claimed }
          : verified(week, entry, keptWeek.value, keptWeek.proof ?? [], claimed),
      );
      continue;
    }
    const fact = read.get(week) ?? ({ kind: "unchecked", reason: "unavailable" } as const);
    const { state, store } = classify(week, entry, fact, root, claimed, account);
    weeks.push(state);
    if (store !== undefined) next.set(entry, store);
  }

  if (!signal.aborted) {
    remember(session, key, next);
    if (session.storage !== undefined) writeStored(session.storage, chainId, account, next);
  }
  return { ok: true, view: summarize(chainId, account, chain.blockNumber, weeks) };
}

/** A held week still holds at this on-chain root: an entry's leaf and proof reach it and its file root equals it; an
 * absent week's file root equals it. */
function stillHolds(week: HeldWeek, root: Hex, account: Address): boolean {
  if (root === ZERO_ROOT || week.root !== root) return false;
  if (week.value === undefined) return true;
  return verifyClaimProof(week.proof ?? [], root, claimLeaf(account, week.value));
}

/** A held week that just held at the fresh roots, as it may be stored. */
function checked(week: HeldWeek): HeldWeek {
  if (week.unverified !== true) return week;
  return week.value === undefined
    ? { root: week.root }
    : { root: week.root, value: week.value, proof: week.proof ?? [] };
}

function verified(week: number, entry: string, amount: bigint, proof: readonly Hex[], claimed: boolean): ClaimWeek {
  return claimed
    ? { week, entry, state: "claimed", amount, claimed }
    : { week, entry, state: "unclaimed", amount, proof: [...proof], claimed };
}

/** A fetched file's week at this on-chain root (the pre-check, C2), and what to store for it (C7). */
function classify(
  week: number,
  entry: string,
  fact: FileFact,
  root: Hex,
  claimed: boolean,
  account: Address,
): { state: ClaimWeek; store?: HeldWeek } {
  switch (fact.kind) {
    case "unchecked":
      return { state: { week, entry, state: "unchecked", reason: fact.reason, claimed } };
    case "absent":
      if (root === ZERO_ROOT) return { state: { week, entry, state: "absent", claimed } };
      if (fact.root === root) return { state: { week, entry, state: "absent", claimed }, store: { root } };
      return { state: { week, entry, state: "unchecked", reason: "root-mismatch", claimed } };
    case "invalid-entry":
      return { state: { week, entry, state: "unclaimable", reason: "invalid-entry", claimed } };
    case "entry": {
      if (root === ZERO_ROOT)
        return { state: { week, entry, state: "unclaimable", reason: "unseeded", amount: fact.value, claimed } };
      const unclaimable = (reason: UnclaimableReason) => ({
        state: { week, entry, state: "unclaimable", reason, claimed } as const,
      });
      if (fact.root !== root) return unclaimable("root-mismatch");
      if (!verifyClaimProof(fact.proof, root, claimLeaf(account, fact.value))) return unclaimable("proof-invalid");
      return {
        state: verified(week, entry, fact.value, fact.proof, claimed),
        store: { root, value: fact.value, proof: fact.proof },
      };
    }
  }
}

function summarize(
  chainId: ClaimChainId,
  account: Address,
  blockNumber: bigint,
  weeks: readonly ClaimWeek[],
): ClaimView {
  let totalRewarded = 0n;
  let unclaimed = 0n;
  for (const week of weeks) {
    const counted =
      week.state === "claimed" ||
      week.state === "unclaimed" ||
      (week.state === "unclaimable" && week.reason === "unseeded");
    if (!counted) continue;
    totalRewarded += week.amount ?? 0n;
    if (week.state === "unclaimed") unclaimed += week.amount ?? 0n;
  }
  return {
    chainId,
    account,
    blockNumber,
    weeks,
    totalRewarded,
    unclaimed,
    hasEntries: weeks.some(({ state }) => state === "claimed" || state === "unclaimed" || state === "unclaimable"),
    incomplete: weeks.some(({ state }) => state === "unchecked"),
    canClaim: unclaimed >= CLAIM_MINIMUM,
  };
}
