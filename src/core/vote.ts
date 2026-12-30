import { encodeFunctionData, getAddress, isAddress, recoverMessageAddress, type Address, type Hex } from "viem";
import { klerosLiquidAbi } from "./abis.ts";
import { ascending } from "./bigint-order.ts";
import {
  answerOptions,
  checkRuling,
  decodeRuling,
  encodeAnswer,
  type AnswerError,
  type AnswerInput,
  type AnswerOptions,
  type DecodedRuling,
} from "./answer-format.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { readSlotVotes } from "./dispute.ts";
import { loadedOptions, resolveRevealGroups, type RevealGroup } from "./vote-recovery.ts";
import {
  DERIVED_KEY_MESSAGE,
  SALT_MESSAGE,
  commitHash,
  isDerivedSecretShape,
  isSecretShape,
  readStoredDerivedSecret,
  readStoredSaltSecret,
  readStoredVote,
  storedShapeOf,
  voteSalt,
  writeCommitRecord,
  writeDerivedSecret,
  writeSaltSecret,
  writeStoredVote,
  type CommitRecordInput,
  type StoredShape,
  type VoteStorage,
  type VoteWarning,
} from "./vote-secrets.ts";
import { readVoteState, voteStatus, type VoteAction, type VoteState } from "./vote-state.ts";

/**
 * The vote flow's chain steps: plan (every check, no wallet), then send (salt, transaction, confirmation), each
 * outcome a value. Hidden courts commit then reveal; open courts vote with salt 0. Justifications are
 * core/vote-flow.ts's steps around each castVote (sendVoteWith, CastHooks); sendVote sends none.
 *
 * Order (M-G1, M-G2, M-G3, REVEAL ORDER):
 * - planVote runs every check before any wallet interaction and returns the check dialog's data (D-12, M-G2: each
 *   group's ruling decoded: number + label, a number or a UTC date) and the salt signature still needed. Commit and
 *   open-court vote: answerOptions, encodeAnswer (checkRuling included). Reveal: the value is the stored vote when it
 *   matches the on-chain commit (C4), else the recovery search (C8), or a value the juror enters again (Refuse and
 *   reserved answers included, C7); it must be <= numberOfChoices and hash to each group's on-chain commit (C3);
 *   the vote form's own rules (checkRuling) apply to new commits and open-court votes.
 * - sendVote: the same checks on the plan (each value decodes to exactly the dialog's value) and a fresh read of the
 *   period and the seats (D-15); a reveal with the salt stored is checked against the chain commits (C3) before any
 *   wallet request; then the wallet's chain (T27#2); then the salt signature when none is stored, the first prompt (a
 *   reveal checks the commits after it; a commit asks it twice when it cannot be stored, see Salt storage); after a
 *   salt prompt the period and the seats are read once more; then the
 *   final guard on the exact value (M-G3), the wallet's chain and account again right before each request, and the
 *   transactions: castCommit of every seat not committed; in a reveal one castVote per group of seats sharing a commit
 *   (P11), each later group after one more read of the period and the seats (D-15); in an open court castVote of every
 *   seat not voted. A reveal sends only values the dialog showed: when the salt finds others, it returns
 *   `confirm-again` with a new plan.
 * - Account (M-G3): every secret of a send is read, asked and stored for the plan's account, and the wallet's account
 *   is checked right before each wallet request (signature, transaction): a wallet showing another account gets
 *   `wrong-account`, with nothing asked or stored.
 * - Salt storage (C1, C19, T09, D-60): a commit whose new salt signature could not be stored (no storage, or the
 *   write failed) is sent only when signing again gives the same salt: that signature recovers to the plan's account,
 *   and the same signature asked a second time of that account (right after the account check) comes back as the
 *   same bytes. Otherwise `salt-not-stored` (its warnings say why), with no wallet request after it. A reveal goes on
 *   either way.
 * - Done (S-A5): a send is done when a seat re-read shows every sent seat committed (with this commit) or voted. A
 *   receipt with status 0 is `reverted`; neither a wallet answer that is never mined nor a read that never answers is
 *   waited on past `confirmTimeoutMs`: then the result is `pending` (check again). The stored vote is written right
 *   before the commit request; the commit record once the commit is done (C2).
 * - Errors (M-G4): every outcome is a value (rejected by the wallet, wallet error or timeout, reverted, read failure,
 *   storage warning); a send in flight for a chain, account and dispute holds a lock, released on every outcome, so a
 *   later send (Refuse included) always works without a reload.
 */

export interface VoteClock {
  now(): number;
  /** Resolves after `ms`; an aborted signal may resolve it early (the default clock clears its timer). */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export interface VoteTiming {
  /** How long a wallet prompt (signature or transaction) may stay unanswered: then `wallet-timeout`. */
  readonly walletTimeoutMs: number;
  /** How long sent transactions are watched before `pending` (still pending, check again); also the bound on the read
   * before a later reveal group. */
  readonly confirmTimeoutMs: number;
  /** Seat re-read interval while a transaction is pending. */
  readonly pollIntervalMs: number;
}

export const DEFAULT_VOTE_TIMING: VoteTiming = {
  walletTimeoutMs: 300_000,
  confirmTimeoutMs: 600_000,
  pollIntervalMs: 4_000,
};

/** A justification that was not saved: the juror refused to sign for it, the service may have it all the same (no answer
 * came back), or any other failure. */
export type UnsavedText = "not-signed" | "not-confirmed" | "not-saved";

export interface VoteInFlight {
  readonly action: VoteAction;
  /** clock.now() when the send started. */
  readonly since: number;
  /** `justifying`: the justification of the next castVote is being sent (core/vote-flow.ts). */
  readonly phase: "signing" | "checking" | "justifying" | "sending" | "confirming";
  /** Transactions the wallet answered with so far. */
  readonly hashes: readonly string[];
  /** Set while the last attempt to save the text of the group begun last has failed: before the wallet's chain is read
   * ahead of that group's transaction request, until a later attempt saves the text or the next group begins. It stays
   * when that request is never made: `hashes` may then hold earlier groups' transactions only. */
  readonly unsavedText?: UnsavedText;
}

export type WalletError = "rejected" | "wallet-error" | "wallet-timeout";

export type WalletCall<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WalletError; readonly cause?: unknown };

export interface VoteSession {
  readonly storage?: VoteStorage;
  readonly clock: VoteClock;
  readonly timing: VoteTiming;
  /** Awaited between recovery chunks (default: a macrotask). */
  readonly pause: () => Promise<void>;
  /** Internal: salt signature requests pending, by account and message (T07: a rejection is never kept). */
  readonly pendingSignatures: Map<string, Promise<WalletCall<unknown>>>;
  /** Internal: sends in flight, by chain, account and dispute. */
  readonly inFlight: Map<string, VoteInFlight>;
}

const systemClock: VoteClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      });
    }),
};

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const positive = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;

/** One per page session. `storage` absent = nothing stored or read (each step reports a warning). Timing values that
 * are not positive numbers fall back to DEFAULT_VOTE_TIMING. The other functions take only a session made here. */
export function createVoteSession(
  options: {
    readonly storage?: VoteStorage;
    readonly clock?: VoteClock;
    readonly timing?: Partial<VoteTiming>;
    readonly pause?: () => Promise<void>;
  } = {},
): VoteSession {
  const session = (fields: Pick<VoteSession, "storage" | "clock" | "timing" | "pause">): VoteSession => ({
    ...fields,
    pendingSignatures: new Map(),
    inFlight: new Map(),
  });
  try {
    const timing = options.timing ?? {};
    return session({
      storage: options.storage,
      clock: options.clock ?? systemClock,
      timing: {
        walletTimeoutMs: positive(timing.walletTimeoutMs, DEFAULT_VOTE_TIMING.walletTimeoutMs),
        confirmTimeoutMs: positive(timing.confirmTimeoutMs, DEFAULT_VOTE_TIMING.confirmTimeoutMs),
        pollIntervalMs: positive(timing.pollIntervalMs, DEFAULT_VOTE_TIMING.pollIntervalMs),
      },
      pause: options.pause ?? macrotask,
    });
  } catch {
    // Options whose fields cannot be read: the defaults, no storage.
    return session({ storage: undefined, clock: systemClock, timing: DEFAULT_VOTE_TIMING, pause: macrotask });
  }
}

/**
 * The connected wallet, as the page passes it (wagmi's wallet client adapted in a few lines; tests pass stubs). Every
 * answer is checked here: a signature must be 0x + hex, a transaction hash 0x + 64 hex (anything else is watched
 * through the seats only), a chain id a number.
 */
export interface VoteWallet {
  /** The connected account (any letter case). */
  readonly account: string;
  /** personal_sign of `message` by `account`. */
  signMessage(request: { readonly account: Address; readonly message: string }): Promise<unknown>;
  /** The chain the wallet is on now. */
  getChainId(): Promise<unknown>;
  /** Sends a transaction; resolves to its hash (some wallets answer with an id that is never mined). `value` (wei) is
   * set only by a send that pays the native coin (Buy PNK's swap, core/buy-pnk.ts); absent = no value. */
  sendTransaction(request: {
    readonly account: Address;
    readonly chainId: number;
    readonly to: Address;
    readonly data: Hex;
    readonly value?: bigint;
  }): Promise<unknown>;
}

/** A wallet's "user rejected" answer (EIP-1193 code 4001), anywhere along the error's cause chain. */
function isRejection(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth++) {
    const { code, name } = current as { code?: unknown; name?: unknown };
    if (code === 4001 || name === "UserRejectedRequestError") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** A wallet request bounded by `walletTimeoutMs`; never rejects. Needs only the session's clock and timing
 * (core/staking-send.ts passes its own session). */
export async function callWallet<T>(
  session: Pick<VoteSession, "clock" | "timing">,
  call: () => Promise<T>,
): Promise<WalletCall<T>> {
  const stop = new AbortController();
  const timeout = session.clock
    .sleep(session.timing.walletTimeoutMs, stop.signal)
    .then((): WalletCall<T> => ({ ok: false, error: "wallet-timeout" }));
  const request = (async (): Promise<WalletCall<T>> => {
    try {
      return { ok: true, value: await call() };
    } catch (cause) {
      return { ok: false, error: isRejection(cause) ? "rejected" : "wallet-error", cause };
    }
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    stop.abort();
  }
}

export function walletAccount(wallet: Pick<VoteWallet, "account">): Address | undefined {
  try {
    const account: unknown = wallet.account;
    return typeof account === "string" && isAddress(account, { strict: false }) ? getAddress(account) : undefined;
  } catch {
    return undefined;
  }
}

export type SaltSecretResult =
  | {
      readonly ok: true;
      readonly secret: Hex;
      /** `stored`: no prompt was asked; `signed`: a signature prompt was answered (the secret is the new signature, or
       * the one stored while the prompt was open). */
      readonly source: "stored" | "signed";
      readonly warnings: readonly VoteWarning[];
    }
  | { readonly ok: false; readonly error: "invalid-wallet" | "invalid-signature" | "failed" | WalletError };

/**
 * The salt secret of `account` (any letter case; the wallet's account when omitted) (M-CUT, C1): the stored one when
 * it is well formed; else a new signature of SALT_MESSAGE by that account, asked only while the wallet shows it
 * (M-G3: else `invalid-wallet`, nothing asked or stored), one request per account and message at a time (concurrent
 * callers share it; a rejection or failure is returned and never kept, T07). A new signature is stored under that
 * account as returned when it is 0x + even hex, else `invalid-signature` and nothing is stored; its signer is checked
 * against that account and a mismatch is only a warning. A stored secret is never replaced: when a well-formed one was
 * stored while the prompt was open (another page session of this browser), that one is returned, with no warning, and
 * the new signature is not stored. Not re-exported by core/index.ts: the lab proof imports it from this file.
 */
export async function obtainSaltSecret(
  session: VoteSession,
  wallet: VoteWallet,
  account?: string,
): Promise<SaltSecretResult> {
  try {
    return await signedSecret(session, wallet, "salt", account);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/**
 * The derived-key secret of `account` (the wallet's account when omitted) (D-50, M-CUT, C1): the stored one when it is
 * well formed, else a new signature of DERIVED_KEY_MESSAGE under the same rules as the salt's (obtainSaltSecret),
 * except that an empty signature ("0x") is `invalid-signature`.
 */
export async function obtainDerivedSecret(
  session: VoteSession,
  wallet: VoteWallet,
  account?: string,
): Promise<SaltSecretResult> {
  try {
    return await signedSecret(session, wallet, "derived-key", account);
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** The two signed secrets: the message, its storage, the accepted shape and the C1 warnings. */
const SECRETS = {
  salt: {
    message: SALT_MESSAGE,
    read: readStoredSaltSecret,
    write: writeSaltSecret,
    shape: isSecretShape,
    mismatch: (recovered: Address): VoteWarning => ({ kind: "salt-signer-mismatch", recovered }),
    unrecoverable: { kind: "salt-not-recoverable" } as VoteWarning,
  },
  "derived-key": {
    message: DERIVED_KEY_MESSAGE,
    read: readStoredDerivedSecret,
    write: writeDerivedSecret,
    shape: isDerivedSecretShape,
    mismatch: (recovered: Address): VoteWarning => ({ kind: "derived-key-signer-mismatch", recovered }),
    unrecoverable: { kind: "derived-key-not-recoverable" } as VoteWarning,
  },
} as const;

async function signedSecret(
  session: VoteSession,
  wallet: VoteWallet,
  which: keyof typeof SECRETS,
  expected: string | undefined,
): Promise<SaltSecretResult> {
  const { message, read, write: writeSecret, shape, mismatch, unrecoverable } = SECRETS[which];
  const account =
    expected === undefined
      ? walletAccount(wallet)
      : typeof expected === "string" && isAddress(expected, { strict: false })
        ? getAddress(expected)
        : undefined;
  if (account === undefined) return { ok: false, error: "invalid-wallet" };
  const stored = read(session.storage, account);
  if (stored !== undefined) return { ok: true, secret: stored, source: "stored", warnings: [] };
  const key = `${account.toLowerCase()}\n${message}`;
  let pending = session.pendingSignatures.get(key);
  if (pending === undefined) {
    // M-G3: the request goes out only while the wallet shows this account (no await between the check and it).
    if (walletAccount(wallet) !== account) return { ok: false, error: "invalid-wallet" };
    pending = callWallet(session, () => wallet.signMessage({ account, message })).finally(() =>
      session.pendingSignatures.delete(key),
    );
    session.pendingSignatures.set(key, pending);
  }
  const answer = await pending;
  if (!answer.ok) return { ok: false, error: answer.error };
  const signature = answer.value;
  if (!shape(signature)) return { ok: false, error: "invalid-signature" };
  const warnings: VoteWarning[] = [];
  try {
    const recovered = await recoverMessageAddress({ message, signature });
    if (getAddress(recovered) !== account) warnings.push(mismatch(recovered));
  } catch {
    warnings.push(unrecoverable);
  }
  // M-CUT, C1, D-20: a well-formed secret stored while the prompt was open (another page session of this browser
  // answered its own prompt first) is kept and used, so every commit sealed in this browser opens with the one stored
  // secret. Read right before the write, with no await between.
  const kept = read(session.storage, account);
  if (kept !== undefined) return { ok: true, secret: kept, source: "signed", warnings: [] };
  const write = writeSecret(session.storage, account, signature);
  if (write) warnings.push(write);
  return { ok: true, secret: signature, source: "signed", warnings };
}

/** What the juror chose: an answer, or `committed` (the Reveal button: the committed value). */
export type VoteAnswer = AnswerInput | { readonly kind: "committed" };

export interface VotePlanRequest {
  /** readVoteState's state (the plan uses its period, seats, court flag and numberOfChoices). */
  readonly state: VoteState;
  readonly answer: VoteAnswer;
  /** The case file's ruling options as loaded (finishCaseFile's file.rulingOptions); absent = not loaded, and so is a
   * single-select with no titles and no reserved answer for the reveal search (core/vote-recovery.ts loadedOptions).
   * A reveal and Refuse never need them. */
  readonly rulingOptions?: unknown;
  /** The options were derived from a Reality.eth question (core/casefile.ts registry disputes). */
  readonly reality?: boolean;
  /** The case file a commit is made against, recorded once the commit is done (S-B-freeze). */
  readonly caseFile?: CommitRecordInput;
}

export interface VotePlanGroup {
  /** Ascending (C18). */
  readonly voteIDs: readonly bigint[];
  readonly ruling: bigint;
  /** The check dialog's value (M-G2). */
  readonly decoded: DecodedRuling;
  /** Reveal: the seats' on-chain commit. */
  readonly commit?: Hex;
}

export interface VotePlan {
  readonly action: VoteAction;
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  readonly account: Address;
  readonly round: bigint;
  readonly numberOfChoices: bigint;
  readonly answer: VoteAnswer;
  readonly rulingOptions?: unknown;
  readonly reality: boolean;
  /** answerOptions(rulingOptions) (C23). */
  readonly options: AnswerOptions;
  /** What the dialog shows and the send sends. A reveal plan with no stored salt may hold none (see `checked`). */
  readonly groups: readonly VotePlanGroup[];
  /** Seats this plan does not send: a reveal group whose value is not known (RevealGroup reasons) or is another
   * value than the one entered, and seats of a hidden court that were never committed. */
  readonly notSent: readonly {
    readonly voteIDs: readonly bigint[];
    readonly commit?: Hex;
    readonly reason: NonNullable<RevealGroup["reason"]> | "other-value" | "not-committed";
  }[];
  /** The salt signature still needed: `stored` (none), `sign` (one prompt; two for a commit whose new salt this
   * browser cannot store, Salt storage in the module comment), `none` (open court). */
  readonly salt: "stored" | "sign" | "none";
  /** false only for a reveal with no stored salt: the commit check runs after the salt signature, and sendVote returns
   * `confirm-again` with a new plan when the values found are not the ones shown. */
  readonly checked: boolean;
  /** Commit: the stored vote's form (C16). */
  readonly storedShape?: StoredShape;
  readonly caseFile?: CommitRecordInput;
  /** The look-alike classifier's answer for this dialog (rulings shown with their number). Unset here. */
  readonly lookAlike?: readonly bigint[];
}

export type VotePlanError =
  | AnswerError
  | "invalid-request"
  /** The period has no vote for this account (not commit or vote period, or no seat). */
  | "not-voting-period"
  /** Every seat is already committed / voted, or (reveal) none is committed and open. */
  | "nothing-to-send"
  /** A value entered in a reveal that matches no group's commit (C7). */
  | "commit-mismatch"
  /** A reveal where no group has a known value (`notSent` says why for each). */
  | "no-revealable-value";

export type VotePlanResult =
  | { readonly ok: true; readonly plan: VotePlan }
  | {
      readonly ok: false;
      readonly error: VotePlanError;
      readonly max?: string;
      readonly notSent?: VotePlan["notSent"];
    };

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Every check of a vote, before any wallet interaction (M-G1). No wallet is passed: it cannot ask one. It applies
 * neither the justification rule nor the look-alike numbers; core/vote-flow.ts prepareVote adds both. Not re-exported
 * by core/index.ts: the lab proof imports it from this file.
 */
export async function planVote(session: VoteSession, request: VotePlanRequest): Promise<VotePlanResult> {
  try {
    return await plan(session, request, undefined);
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

async function plan(session: VoteSession, request: VotePlanRequest, secret: Hex | undefined): Promise<VotePlanResult> {
  if (!isPlainObject(request) || !isPlainObject(request.state) || !isPlainObject(request.answer))
    return { ok: false, error: "invalid-request" };
  const { state, answer, rulingOptions, caseFile } = request;
  const reality = request.reality === true;
  const options = answerOptions(rulingOptions, { reality });
  const status = voteStatus(state);
  if (status.action === null) return { ok: false, error: "not-voting-period" };
  if (status.sendList.length === 0) return { ok: false, error: "nothing-to-send" };
  const n = state.numberOfChoices;
  const base = {
    action: status.action,
    chainId: state.chainId,
    disputeId: state.disputeId,
    account: getAddress(state.account),
    round: state.round,
    numberOfChoices: n,
    answer,
    rulingOptions,
    reality,
    options,
    ...(caseFile === undefined ? {} : { caseFile }),
  };

  if (status.action !== "reveal") {
    if (answer.kind === "committed") return { ok: false, error: "not-offered" };
    const encoded = encodeAnswer(options, answer, n);
    if (!encoded.ok) return encoded;
    const commit = status.action === "commit";
    const storedSalt = commit && readStoredSaltSecret(session.storage, state.account) !== undefined;
    return {
      ok: true,
      plan: {
        ...base,
        groups: [{ voteIDs: ascending(status.sendList), ruling: encoded.ruling, decoded: encoded.decoded }],
        notSent: [],
        salt: commit ? (storedSalt ? "stored" : "sign") : "none",
        checked: true,
        ...(commit ? { storedShape: storedShapeOf(answer.kind) } : {}),
      },
    };
  }

  const notCommitted =
    status.uncommitted.length > 0 ? [{ voteIDs: status.uncommitted, reason: "not-committed" as const }] : [];
  const stored = readStoredSaltSecret(session.storage, state.account);
  const saltSecret = secret ?? stored;
  const salt = saltSecret === undefined ? undefined : voteSalt(saltSecret, state.disputeId, state.round);
  const decode = (ruling: bigint) => decodeRuling(options, ruling);
  const allOpen = ascending(status.sendList);

  // A value entered again (C7): Refuse, a reserved answer or the vote form's input.
  if (answer.kind !== "committed") {
    const encoded = encodeAnswer(options, answer, n);
    if (!encoded.ok) return encoded;
    if (!salt?.ok)
      return {
        ok: true,
        plan: {
          ...base,
          groups: [{ voteIDs: allOpen, ruling: encoded.ruling, decoded: encoded.decoded }],
          notSent: notCommitted,
          salt: "sign",
          checked: false,
        },
      };
    const hash = commitHash(encoded.ruling, salt.salt);
    const matching = status.commitGroups.filter((group) => hash.ok && group.commit.toLowerCase() === hash.commit);
    if (matching.length === 0) return { ok: false, error: "commit-mismatch" };
    const others = status.commitGroups
      .filter((group) => !matching.includes(group))
      .map((group) => ({ voteIDs: group.voteIDs, commit: group.commit, reason: "other-value" as const }));
    return {
      ok: true,
      plan: {
        ...base,
        groups: matching.map((group) => ({
          voteIDs: ascending(group.voteIDs),
          ruling: encoded.ruling,
          decoded: encoded.decoded,
          commit: group.commit,
        })),
        notSent: [...others, ...notCommitted],
        salt: stored === undefined ? "sign" : "stored",
        checked: true,
      },
    };
  }

  // The Reveal button: the stored vote (C4, C16) or the recovery search (C8), per commit group (P11).
  const storedVote = readStoredVote(session.storage, state.account, state.disputeId);
  if (!salt?.ok) {
    const shown =
      storedVote !== undefined && storedVote.ruling <= n
        ? [{ voteIDs: allOpen, ruling: storedVote.ruling, decoded: decode(storedVote.ruling) }]
        : [];
    return { ok: true, plan: { ...base, groups: shown, notSent: notCommitted, salt: "sign", checked: false } };
  }
  const groups = await resolveRevealGroups({
    groups: status.commitGroups,
    salt: salt.salt,
    stored: storedVote?.ruling,
    options: loadedOptions(rulingOptions, options),
    numberOfChoices: n,
    pause: session.pause,
  });
  const resolved = groups.flatMap((group) =>
    group.value === undefined
      ? []
      : [
          {
            voteIDs: ascending(group.voteIDs),
            ruling: group.value.ruling,
            decoded: decode(group.value.ruling),
            commit: group.commit,
          },
        ],
  );
  const unresolved = groups.flatMap((group) =>
    group.reason === undefined ? [] : [{ voteIDs: group.voteIDs, commit: group.commit, reason: group.reason }],
  );
  if (resolved.length === 0)
    return { ok: false, error: "no-revealable-value", notSent: [...unresolved, ...notCommitted] };
  return {
    ok: true,
    plan: {
      ...base,
      groups: resolved,
      notSent: [...unresolved, ...notCommitted],
      salt: stored === undefined ? "sign" : "stored",
      checked: true,
    },
  };
}

export type GroupOutcome =
  /** Every seat of the group shows this commit / vote on chain. A later reveal group whose seats were all voted
   * meanwhile is not sent again: `done` with no hash. */
  | "done"
  /** The seats were committed or voted with another value meanwhile (another tab or browser). */
  | "cast-other-value"
  | "reverted"
  /** Not seen on chain within confirmTimeoutMs: check again later. */
  | "pending"
  | WalletError
  /** Not sent: an earlier group's request failed, or the read right before it failed or showed another period or
   * round. */
  | "not-sent";

export interface VoteSendGroup {
  readonly voteIDs: readonly bigint[];
  readonly ruling: bigint;
  readonly outcome: GroupOutcome;
  /** The wallet's answer when it is a transaction hash. */
  readonly hash?: Hex;
}

export type VoteSendError =
  /** An unexpected failure (a value the plan or a library answered that no step handles). */
  | "failed"
  | "invalid-plan"
  /** A send for this chain, account and dispute is already in flight (voteInFlight). */
  | "in-flight"
  /** The wallet's account is not the plan's (re-plan). */
  | "wrong-account"
  /** The plan's value fails the final guard (M-G3). */
  | "check-failed"
  | "invalid-signature"
  | "read-failed"
  /** The fresh read shows another period, round or court flag, or a group's seats changed again after its repeated
   * justification (C18): re-plan with `state`. */
  | "state-changed"
  /** A commit's new salt signature could not be stored (`warnings`: storage-unavailable or storage-write-failed), and
   * signing again may give another salt: it does not recover to the plan's account (salt-signer-mismatch or
   * salt-not-recoverable), or asked a second time it did not come back as the same bytes (salt-not-repeated). The
   * commit was not sent (C1, C19, T09, D-60). */
  | "salt-not-stored"
  | "nothing-to-send"
  /** The value matches no group's on-chain commit. */
  | "commit-mismatch"
  /** The salt found values the dialog did not show: show `plan` and send it. */
  | "confirm-again"
  | "wrong-chain"
  | "no-revealable-value"
  | Exclude<GroupOutcome, "done" | "not-sent">;

export type VoteSendResult =
  | {
      readonly ok: true;
      readonly action: VoteAction;
      readonly groups: readonly VoteSendGroup[];
      readonly warnings: readonly VoteWarning[];
    }
  | {
      readonly ok: false;
      readonly error: VoteSendError;
      readonly groups: readonly VoteSendGroup[];
      readonly warnings: readonly VoteWarning[];
      /** `confirm-again`: the plan to show and send. */
      readonly plan?: VotePlan;
      /** The fresh state: with `state-changed` and `nothing-to-send`, and beside any other error when a later reveal
       * group was not sent because the read before it showed another period or round, or its seats changed again after
       * its repeated justification. */
      readonly state?: VoteState;
      /** `no-revealable-value`: why each group has no value. */
      readonly notSent?: VotePlan["notSent"];
    };

const lockKey = (chainId: number, account: string, disputeId: bigint) =>
  `${chainId}/${account.toLowerCase()}/${disputeId}`;

/** The send in flight for this chain, account and dispute, if any (the panel locks its controls, T19#2, T21#2). */
export function voteInFlight(
  session: VoteSession,
  chainId: unknown,
  account: unknown,
  disputeId: unknown,
): VoteInFlight | undefined {
  if (typeof chainId !== "number" || typeof account !== "string" || typeof disputeId !== "bigint") return undefined;
  try {
    return session.inFlight.get(lockKey(chainId, account, disputeId));
  } catch {
    return undefined;
  }
}

/** The plan's own fields, checked (a plan is data the page holds; anything else is `invalid-plan`). */
function readPlan(value: unknown): VotePlan | undefined {
  if (!isPlainObject(value)) return undefined;
  const p = value as unknown as VotePlan;
  const ok =
    (p.action === "commit" || p.action === "reveal" || p.action === "vote") &&
    typeof p.chainId === "number" &&
    typeof p.disputeId === "bigint" &&
    typeof p.account === "string" &&
    isAddress(p.account, { strict: false }) &&
    typeof p.round === "bigint" &&
    typeof p.numberOfChoices === "bigint" &&
    isPlainObject(p.options) &&
    Array.isArray(p.groups) &&
    p.groups.every(
      (group) =>
        isPlainObject(group) &&
        typeof group.ruling === "bigint" &&
        Array.isArray(group.voteIDs) &&
        group.voteIDs.every((id) => typeof id === "bigint"),
    ) &&
    (p.action !== "commit" || p.storedShape === "decimal" || p.storedShape === "hex");
  return ok ? p : undefined;
}

/** Equal by value: bigints, strings and other primitives by ===, arrays item by item, plain objects field by field
 * (a field holding undefined counts as absent). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const fields = (value: Record<string, unknown>) => Object.keys(value).filter((key) => value[key] !== undefined);
  const own = fields(a);
  return own.length === fields(b).length && own.every((key) => sameValue(a[key], b[key]));
}

/** M-G3 on a commit or open-court vote: canonical, <= numberOfChoices, an answer of the options, and it decodes to
 * exactly the dialog's value (number, label and every other field). */
function finalGuard(planned: VotePlan, group: VotePlanGroup, numberOfChoices: bigint): boolean {
  const checked = checkRuling(planned.options, group.ruling, numberOfChoices);
  return checked.ok && sameValue(checked.decoded, group.decoded);
}

/** M-G3 on a reveal: <= numberOfChoices and it decodes to exactly the dialog's value; the vote form's own rules do not
 * apply, the chain commit does (C3, checked once the salt is known). */
function revealGuard(planned: VotePlan, group: VotePlanGroup, numberOfChoices: bigint): boolean {
  return group.ruling <= numberOfChoices && sameValue(decodeRuling(planned.options, group.ruling), group.decoded);
}

export function chainNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "bigint" && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  if (typeof value === "string" && /^(0x[0-9a-fA-F]{1,13}|\d{1,15})$/.test(value)) return Number(value);
  return undefined;
}

/**
 * Sends a plan (see the module comment for the order). Never rejects; every outcome is a value. The lock for the
 * plan's chain, account and dispute is held from the first step to the result. It applies neither the justification
 * rule nor the look-alike numbers; core/vote-flow.ts submitVote applies the rule for a vote or reveal and adds the
 * look-alike numbers to a `confirm-again` plan. Not re-exported by core/index.ts: the lab proof imports it from this
 * file.
 */
export async function sendVote(
  session: VoteSession,
  config: CourtConfig,
  wallet: VoteWallet,
  value: VotePlan,
): Promise<VoteSendResult> {
  return sendVoteWith(session, config, wallet, value, undefined);
}

/**
 * Steps the joined flow runs around castVote (vote and reveal; never around castCommit). Each returns whether it took
 * time: it asked the wallet for something (a signature) or sent a request (a justification); a step that throws counts
 * as having taken time. beforeCast also returns what voteInFlight says of its text (`not-confirmed` when it throws).
 * Their other outcomes are theirs to keep: a step never stops or changes a send.
 */
export interface CastHooks {
  /** Once, after every check and the salt, before the first castVote request. When it took time, the period and the
   * seats are read again before the first request (D-15). */
  prepare(): Promise<boolean>;
  /** Right before each castVote request, with exactly that request's seats, ascending (C18). When it took time, the
   * period and the seats are read again; when the group's seats changed, it runs once more with the new list and they
   * are read once more. When they changed again, that group and the later ones are not sent (`state-changed`): a
   * castVote only sends the list of the last beforeCast (D-15). */
  beforeCast(voteIDs: readonly bigint[]): Promise<{ readonly tookTime: boolean; readonly unsavedText?: UnsavedText }>;
}

/** sendVote with the joined flow's steps (core/vote-flow.ts); `hooks` undefined = sendVote. */
export async function sendVoteWith(
  session: VoteSession,
  config: CourtConfig,
  wallet: VoteWallet,
  value: VotePlan,
  hooks: CastHooks | undefined,
): Promise<VoteSendResult> {
  const warnings: VoteWarning[] = [];
  let locked: (() => void) | undefined;
  try {
    const planned = readPlan(value);
    if (planned === undefined) return { ok: false, error: "invalid-plan", groups: [], warnings };
    const key = lockKey(planned.chainId, planned.account, planned.disputeId);
    if (session.inFlight.has(key)) return { ok: false, error: "in-flight", groups: [], warnings };
    const started = { action: planned.action, since: session.clock.now() };
    const progress: SendProgress = { hashes: [] };
    const update = (phase: VoteInFlight["phase"]) =>
      session.inFlight.set(key, {
        ...started,
        hashes: [...progress.hashes],
        phase,
        ...(progress.unsavedText === undefined ? {} : { unsavedText: progress.unsavedText }),
      });
    update("checking");
    locked = () => session.inFlight.delete(key);
    return await send(session, config, wallet, planned, warnings, update, progress, hooks);
  } catch {
    return { ok: false, error: "failed", groups: [], warnings };
  } finally {
    locked?.();
  }
}

type FreshRead =
  | { readonly ok: true; readonly fresh: VoteState; readonly status: ReturnType<typeof voteStatus> }
  | {
      readonly ok: false;
      readonly error: "read-failed" | "state-changed" | "nothing-to-send";
      readonly state?: VoteState;
    };

/** D-15: the period and the seats read again; the plan's action and round must still hold, with seats to send. */
async function freshRead(config: CourtConfig, planned: VotePlan): Promise<FreshRead> {
  const read = await readVoteState(config, planned.chainId, planned.disputeId, planned.account);
  if (!read.ok) return { ok: false, error: "read-failed" };
  const fresh = read.state;
  const status = voteStatus(fresh);
  if (status.action !== planned.action || fresh.round !== planned.round)
    return { ok: false, error: "state-changed", state: fresh };
  if (status.sendList.length === 0) return { ok: false, error: "nothing-to-send", state: fresh };
  return { ok: true, fresh, status };
}

/** The promise's value, or undefined when it fails or has not settled within `ms` on the session clock. */
export async function within<T>(
  session: Pick<VoteSession, "clock">,
  ms: number,
  promise: Promise<T>,
): Promise<T | undefined> {
  const stop = new AbortController();
  try {
    return await Promise.race([
      promise.catch(() => undefined),
      session.clock.sleep(Math.max(0, ms), stop.signal).then(() => undefined),
    ]);
  } finally {
    stop.abort();
  }
}

/** T27#2: the wallet's chain is the plan's chain; undefined when it is. */
export async function chainCheck(
  session: Pick<VoteSession, "clock" | "timing">,
  wallet: Pick<VoteWallet, "getChainId">,
  chainId: number,
): Promise<WalletError | "wrong-chain" | undefined> {
  const chain = await callWallet(session, () => wallet.getChainId());
  if (!chain.ok) return chain.error;
  return chainNumber(chain.value) === chainId ? undefined : "wrong-chain";
}

/** C1, C19: the salt just signed could not be stored (no storage, or the write failed). */
const saltNotStored = (warnings: readonly VoteWarning[]) =>
  warnings.some(
    (warning) =>
      (warning.kind === "storage-unavailable" || warning.kind === "storage-write-failed") && warning.item === "salt",
  );

/** C1: the salt just signed does not recover to the plan's account. */
const otherSigner = (warnings: readonly VoteWarning[]) =>
  warnings.some((warning) => warning.kind === "salt-signer-mismatch" || warning.kind === "salt-not-recoverable");

/**
 * C19, D-60: the salt signature of `account` asked a second time, of the wallet itself (never a pending or stored
 * answer), while the wallet shows that account (M-G3: else `wrong-account`, nothing asked). undefined when it comes
 * back as the same bytes as `first` (hex letter case aside): `first` recovers to `account`, so the same bytes do too,
 * and signing again at reveal gives the same salt. Otherwise the salt-not-repeated warning that says why.
 */
async function signAgain(
  session: VoteSession,
  wallet: VoteWallet,
  account: Address,
  first: Hex,
): Promise<VoteWarning | "wrong-account" | undefined> {
  // No await between the account check and the request.
  if (walletAccount(wallet) !== account) return "wrong-account";
  const answer = await callWallet(session, () => wallet.signMessage({ account, message: SALT_MESSAGE }));
  if (!answer.ok) return { kind: "salt-not-repeated", reason: answer.error };
  if (!isSecretShape(answer.value)) return { kind: "salt-not-repeated", reason: "invalid-signature" };
  return answer.value.toLowerCase() === first.toLowerCase()
    ? undefined
    : { kind: "salt-not-repeated", reason: "different" };
}

/** A transaction to send: its group, the calldata for a seat list (`encode`), and what a re-read seat says of it
 * (`expect`; undefined while the seat shows nothing yet). */
type Outgoing = {
  group: VotePlanGroup;
  encode: (voteIDs: readonly bigint[]) => Hex;
  expect: (seat: { commit: Hex; voted: boolean; choice: bigint }) => GroupOutcome | undefined;
};

/** A castVote seat's outcome: not cast yet, cast with this ruling, or cast with another one. */
const castOutcome =
  (ruling: bigint) =>
  (seat: { voted: boolean; choice: bigint }): GroupOutcome | undefined => {
    if (!seat.voted) return undefined;
    return seat.choice === ruling ? "done" : "cast-other-value";
  };

/** The transactions to send, each re-checked on the fresh state (M-G3); undefined when a check fails. */
function outgoingTransactions(
  planned: VotePlan,
  fresh: VoteState,
  status: ReturnType<typeof voteStatus>,
  revealed: readonly VotePlanGroup[] | undefined,
  saltHex: Hex | undefined,
): Outgoing[] | undefined {
  const outgoing: Outgoing[] = [];
  const castVote = (ruling: bigint, saltValue: bigint) => (voteIDs: readonly bigint[]) =>
    encodeFunctionData({
      abi: klerosLiquidAbi,
      functionName: "castVote",
      args: [planned.disputeId, [...voteIDs], ruling, saltValue],
    });
  if (planned.action === "reveal") {
    if (revealed === undefined || saltHex === undefined) return undefined;
    for (const group of revealed)
      outgoing.push({
        group,
        encode: castVote(group.ruling, BigInt(saltHex)),
        expect: castOutcome(group.ruling),
      });
  } else {
    const [planGroup] = planned.groups;
    if (planGroup === undefined || !finalGuard(planned, planGroup, fresh.numberOfChoices)) return undefined;
    const group = { ...planGroup, voteIDs: ascending(status.sendList) };
    if (planned.action === "commit") {
      if (saltHex === undefined) return undefined;
      const hash = commitHash(group.ruling, saltHex);
      if (!hash.ok) return undefined;
      const commit = hash.commit;
      outgoing.push({
        group: { ...group, commit },
        encode: (voteIDs) =>
          encodeFunctionData({
            abi: klerosLiquidAbi,
            functionName: "castCommit",
            args: [planned.disputeId, [...voteIDs], commit],
          }),
        expect: (seat) =>
          seat.commit.toLowerCase() === commit
            ? "done"
            : /^0x0{64}$/i.test(seat.commit)
              ? undefined
              : "cast-other-value",
      });
    } else
      outgoing.push({
        group,
        encode: castVote(group.ruling, 0n),
        expect: castOutcome(group.ruling),
      });
  }
  return outgoing;
}

/** A group after its request: its outcome once known, and its transaction hash when the wallet gave one. */
type SentGroup = { group: VotePlanGroup; outcome?: GroupOutcome; hash?: Hex; expect: Outgoing["expect"] };

/**
 * Sets the outcome of each result still without one. Done = the seats show it (S-A5). A receipt with status 0 is a
 * fast path to `reverted`: receipts are asked beside the seat re-reads (one request per transaction at a time), so a
 * receipt that never comes holds nothing up. Each seat re-read is bounded by the deadline (confirmTimeoutMs): then
 * `pending`, and the lock is released (M-G4).
 */
async function confirmSeats(
  session: VoteSession,
  config: CourtConfig,
  planned: VotePlan,
  results: SentGroup[],
): Promise<void> {
  const watching = () => results.filter((result) => result.outcome === undefined);
  const deadline = session.clock.now() + session.timing.confirmTimeoutMs;
  const client = readClient(config, planned.chainId);
  const reverted = new Set<Hex>();
  const asking = new Set<Hex>();
  const askReceipt = (hash: Hex) => {
    if (asking.has(hash)) return;
    asking.add(hash);
    void client
      .request({ method: "eth_getTransactionReceipt", params: [hash] })
      .then(
        (receipt: unknown) => {
          if (isPlainObject(receipt) && receipt.status === "0x0") reverted.add(hash);
        },
        () => {
          // No receipt answer: the seats decide.
        },
      )
      .finally(() => asking.delete(hash));
  };
  for (;;) {
    const open = watching();
    if (open.length === 0) break;
    for (const result of open) if (result.hash !== undefined) askReceipt(result.hash);
    const seats = await within(
      session,
      deadline - session.clock.now(),
      readSlotVotes(
        config,
        planned.chainId,
        planned.disputeId,
        open.flatMap((result) => result.group.voteIDs.map((voteID) => ({ appeal: planned.round, voteID }))),
      ),
    );
    // No answer in time (or a failed re-read): the seats are read again next round, until the deadline.
    if (seats !== undefined)
      for (const result of open) {
        const outcomes = result.group.voteIDs.map((voteID) => {
          const seat = seats.find((slot) => slot.voteID === voteID);
          return seat === undefined ? undefined : result.expect(seat);
        });
        if (outcomes.every((outcome) => outcome !== undefined))
          result.outcome = outcomes.every((outcome) => outcome === "done") ? "done" : "cast-other-value";
      }
    for (const result of watching())
      if (result.hash !== undefined && reverted.has(result.hash)) result.outcome = "reverted";
    if (watching().length === 0) break;
    if (session.clock.now() >= deadline) {
      for (const result of watching()) result.outcome = "pending";
      break;
    }
    await session.clock.sleep(session.timing.pollIntervalMs);
  }
}

/** What a send tells voteInFlight beside its phase, shown from the next `update` on. */
interface SendProgress {
  readonly hashes: string[];
  unsavedText?: UnsavedText;
}

async function send(
  session: VoteSession,
  config: CourtConfig,
  wallet: VoteWallet,
  planned: VotePlan,
  warnings: VoteWarning[],
  update: (phase: VoteInFlight["phase"]) => void,
  progress: SendProgress,
  hooks: CastHooks | undefined,
): Promise<VoteSendResult> {
  const fail = (error: VoteSendError, extra: Partial<Extract<VoteSendResult, { ok: false }>> = {}): VoteSendResult => ({
    ok: false,
    error,
    groups: [],
    warnings,
    ...extra,
  });
  if (walletAccount(wallet) !== getAddress(planned.account)) return fail("wrong-account");

  // M-G1, M-G3: the plan's values pass the final guard before any wallet interaction.
  const guarded =
    planned.action === "reveal"
      ? planned.groups.every((group) => revealGuard(planned, group, planned.numberOfChoices))
      : planned.groups.length === 1 &&
        planned.groups.every((group) => finalGuard(planned, group, planned.numberOfChoices));
  if (!guarded) return fail("check-failed");

  // Before any prompt: the period and the seats again (D-15).
  const before = await freshRead(config, planned);
  if (!before.ok) return fail(before.error, before.state === undefined ? {} : { state: before.state });
  let { fresh, status } = before;

  // C3: a reveal's values against the fresh commit groups with this salt. A reveal sends only values its dialog
  // showed: the groups to send, else `confirm-again` with a new plan (no stored salt at plan time) or the error.
  const matchReveal = async (secret: Hex): Promise<VotePlanGroup[] | VoteSendResult> => {
    const salt = voteSalt(secret, planned.disputeId, planned.round);
    if (!salt.ok) return fail("invalid-signature");
    const shown = [...new Set(planned.groups.map((group) => group.ruling))];
    const matched: VotePlanGroup[] = [];
    let unmatched = false;
    for (const group of status.commitGroups) {
      const ruling = shown.find((candidate) => {
        const hash = commitHash(candidate, salt.salt);
        return hash.ok && hash.commit === group.commit.toLowerCase();
      });
      if (ruling === undefined) unmatched = true;
      else
        matched.push({
          voteIDs: ascending(group.voteIDs),
          ruling,
          decoded: decodeRuling(planned.options, ruling),
          commit: group.commit,
        });
    }
    if (!planned.checked && unmatched) {
      const replanned = await plan(
        session,
        {
          state: fresh,
          answer: planned.answer,
          rulingOptions: planned.rulingOptions,
          reality: planned.reality,
          ...(planned.caseFile === undefined ? {} : { caseFile: planned.caseFile }),
        },
        secret,
      );
      if (!replanned.ok)
        return fail(replanned.error === "commit-mismatch" ? "commit-mismatch" : "no-revealable-value", {
          ...(replanned.notSent === undefined ? {} : { notSent: replanned.notSent }),
          state: fresh,
        });
      return fail("confirm-again", { plan: replanned.plan });
    }
    if (matched.length === 0) return fail("commit-mismatch", { state: fresh });
    if (matched.some((group) => group.ruling > fresh.numberOfChoices)) return fail("check-failed");
    return matched;
  };

  // The salt secret of a hidden court: the stored one needs no wallet request, and a reveal is then checked against
  // the chain commits before any (M-G1).
  let secret = planned.action === "vote" ? undefined : readStoredSaltSecret(session.storage, planned.account);
  let revealed = planned.action === "reveal" && secret !== undefined ? await matchReveal(secret) : undefined;
  if (revealed !== undefined && !Array.isArray(revealed)) return revealed;

  // The wallet's chain (T27#2).
  const chainError = await chainCheck(session, wallet, planned.chainId);
  if (chainError !== undefined) return fail(chainError);

  // No salt stored: its signature is the first prompt of a hidden-court commit or reveal (REVEAL ORDER), asked of the
  // plan's account.
  if (planned.action !== "vote" && secret === undefined) {
    update("signing");
    const obtained = await obtainSaltSecret(session, wallet, planned.account);
    if (!obtained.ok) return fail(obtained.error === "invalid-wallet" ? "wrong-account" : obtained.error);
    warnings.push(...obtained.warnings);
    // C1, C19, D-60: a commit whose new salt could not be stored goes out only when signing again gives the same salt:
    // the signature recovers to the plan's account, and asked a second time it comes back as the same bytes.
    if (planned.action === "commit" && obtained.source === "signed" && saltNotStored(obtained.warnings)) {
      if (otherSigner(obtained.warnings)) return fail("salt-not-stored");
      const repeated = await signAgain(session, wallet, getAddress(planned.account), obtained.secret);
      if (repeated === "wrong-account") return fail("wrong-account");
      if (repeated !== undefined) {
        warnings.push(repeated);
        return fail("salt-not-stored");
      }
    }
    secret = obtained.secret;
    if (obtained.source === "signed") {
      // The prompt took time: the period and the seats once more, right before sending (D-15).
      update("checking");
      const again = await freshRead(config, planned);
      if (!again.ok) return fail(again.error, again.state === undefined ? {} : { state: again.state });
      ({ fresh, status } = again);
    }
    if (planned.action === "reveal") {
      revealed = await matchReveal(secret);
      if (!Array.isArray(revealed)) return revealed;
    }
  }
  const salt = secret === undefined ? undefined : voteSalt(secret, planned.disputeId, planned.round);
  if (salt !== undefined && !salt.ok) return fail("invalid-signature");
  const saltHex = salt?.ok ? salt.salt : undefined;

  const outgoing = outgoingTransactions(planned, fresh, status, revealed, saltHex);
  if (outgoing === undefined) return fail("check-failed");

  // The joined flow's first step (core/vote-flow.ts), after every check and the salt; never around a commit.
  const castHooks = planned.action === "commit" ? undefined : hooks;
  const hookStep = async <T>(step: () => Promise<T>, thrown: T): Promise<T> => {
    try {
      return await step();
    } catch {
      return thrown;
    }
  };
  let stale = false;
  if (castHooks !== undefined) {
    update("signing");
    stale = await hookStep(() => castHooks.prepare(), true);
  }

  // The period and the seats once more (D-15), bounded by confirmTimeoutMs (no answer = read-failed): the group's seats
  // still open (a reveal group by its commit; an open-court vote: every seat not voted), or none left.
  const reread = async (
    group: VotePlanGroup,
  ): Promise<
    | { readonly kind: "stopped"; readonly error: VoteSendError; readonly state?: VoteState }
    | { readonly kind: "none" }
    | { readonly kind: "seats"; readonly voteIDs: readonly bigint[]; readonly state: VoteState }
  > => {
    update("checking");
    const again: FreshRead = (await within(session, session.timing.confirmTimeoutMs, freshRead(config, planned))) ?? {
      ok: false,
      error: "read-failed",
    };
    if (!again.ok && again.error !== "nothing-to-send")
      return { kind: "stopped", error: again.error, ...(again.state === undefined ? {} : { state: again.state }) };
    if (!again.ok) return { kind: "none" };
    const open =
      planned.action === "reveal"
        ? again.status.commitGroups.find((fresher) => fresher.commit.toLowerCase() === group.commit?.toLowerCase())
            ?.voteIDs
        : again.status.sendList;
    return open === undefined || open.length === 0
      ? { kind: "none" }
      : { kind: "seats", voteIDs: ascending(open), state: again.fresh };
  };
  const sameIds = (a: readonly bigint[], b: readonly bigint[]) =>
    a.length === b.length && a.every((id, index) => id === b[index]);

  // C18 and D-15: the justification of the list this castVote sends. A step that took time is followed by one more
  // read of the period and the seats; a list that changed is justified once more and read again. The castVote sends
  // only the list of the last justification: when the list changed again, the group is not sent (`state-changed` with
  // the fresh state; at most two justifications per group) and the juror sends again from that state.
  const justify = async (
    group: VotePlanGroup,
  ): Promise<Awaited<ReturnType<typeof reread>> | { readonly kind: "seats"; readonly voteIDs: readonly bigint[] }> => {
    let voteIDs = group.voteIDs;
    if (castHooks === undefined) return { kind: "seats", voteIDs };
    for (let attempt = 1; ; attempt++) {
      update("justifying");
      const step = await hookStep(() => castHooks.beforeCast(voteIDs), {
        tookTime: true,
        unsavedText: "not-confirmed",
      });
      progress.unsavedText = step.unsavedText;
      if (!step.tookTime) return { kind: "seats", voteIDs };
      const seats = await reread(group);
      if (seats.kind !== "seats" || sameIds(seats.voteIDs, voteIDs)) return seats;
      if (attempt === 2) return { kind: "stopped", error: "state-changed", state: seats.state };
      voteIDs = seats.voteIDs;
    }
  };

  // The requests: the wallet's chain (T27#2) and account (M-G3) right before each, with no await between the account
  // check and the request; the stored vote right before a commit request (C16).
  const to = contractAddress(config, planned.chainId, "klerosLiquid");
  const results: SentGroup[] = [];
  let stopped: VoteSendError | undefined;
  let changed: VoteState | undefined;
  for (const [index, item] of outgoing.entries()) {
    let { group } = item;
    if (stopped !== undefined) {
      results.push({ group, outcome: "not-sent", expect: item.expect });
      continue;
    }
    progress.unsavedText = undefined;
    if (index > 0 || stale) {
      // A later reveal group (P11) follows a transaction prompt, and the first request may follow a signature the
      // joined flow asked for: the period and the seats once more, right before the request. It sends the group's
      // seats still open; seats voted meanwhile are reported by the seat re-read below.
      const seats = await reread(group);
      if (seats.kind === "stopped") {
        stopped = seats.error;
        changed = seats.state;
        results.push({ group, outcome: "not-sent", expect: item.expect });
        continue;
      }
      if (seats.kind === "none") {
        results.push({ group, expect: item.expect });
        continue;
      }
      group = { ...group, voteIDs: seats.voteIDs };
    }
    stale = false;
    const justified = await justify(group);
    if (justified.kind === "stopped") {
      stopped = justified.error;
      changed = justified.state;
      results.push({ group, outcome: "not-sent", expect: item.expect });
      continue;
    }
    if (justified.kind === "none") {
      results.push({ group, expect: item.expect });
      continue;
    }
    group = { ...group, voteIDs: justified.voteIDs };
    update("sending");
    const reason =
      (await chainCheck(session, wallet, planned.chainId)) ??
      (walletAccount(wallet) === getAddress(planned.account) ? undefined : "wrong-account");
    if (reason !== undefined) {
      if (results.length === 0) return fail(reason);
      stopped = reason;
      results.push({ group, outcome: "not-sent", expect: item.expect });
      continue;
    }
    if (planned.action === "commit") {
      const write = writeStoredVote(
        session.storage,
        planned.account,
        planned.disputeId,
        group.ruling,
        planned.storedShape ?? "decimal",
      );
      if (write) warnings.push(write);
    }
    const data = item.encode(group.voteIDs);
    const sent = await callWallet(session, () =>
      wallet.sendTransaction({ account: getAddress(planned.account), chainId: planned.chainId, to, data }),
    );
    if (!sent.ok) {
      stopped = sent.error;
      results.push({ group, outcome: sent.error, expect: item.expect });
      continue;
    }
    const hash =
      typeof sent.value === "string" && /^0x[0-9a-fA-F]{64}$/.test(sent.value) ? (sent.value as Hex) : undefined;
    if (typeof sent.value === "string") progress.hashes.push(sent.value);
    results.push({ group, expect: item.expect, ...(hash === undefined ? {} : { hash }) });
  }

  update("confirming");
  await confirmSeats(session, config, planned, results);

  const groups: VoteSendGroup[] = results.map((result) => ({
    voteIDs: result.group.voteIDs,
    ruling: result.group.ruling,
    outcome: result.outcome ?? "pending",
    ...(result.hash === undefined ? {} : { hash: result.hash }),
  }));
  const allDone = groups.every((group) => group.outcome === "done");
  if (planned.action === "commit" && allDone && planned.caseFile !== undefined) {
    const write = writeCommitRecord(
      session.storage,
      planned.chainId,
      planned.account,
      planned.disputeId,
      planned.round,
      planned.caseFile,
    );
    if (write) warnings.push(write);
  }
  if (allDone) return { ok: true, action: planned.action, groups, warnings };
  const first = groups.find((group) => group.outcome !== "done" && group.outcome !== "not-sent");
  const error: VoteSendError =
    first === undefined ? (stopped ?? "pending") : (first.outcome as Exclude<GroupOutcome, "done" | "not-sent">);
  return { ok: false, error, groups, warnings, ...(changed === undefined ? {} : { state: changed }) };
}

/** Whether a transaction's receipt says it failed. `unknown`: no receipt yet, or it could not be read. */
export type VoteReceipt = "reverted" | "not-reverted" | "unknown";

/**
 * A vote transaction's receipt after its send ended, by one request on the vote's chain (a failed one is not repeated).
 * It never says that the vote counts: the seats do (readVoteState). Never rejects.
 */
export async function readVoteReceipt(config: CourtConfig, chainId: CourtChainId, hash: Hex): Promise<VoteReceipt> {
  try {
    if (!isCourtChainId(chainId)) return "unknown";
    const receipt: unknown = await readClient(config, chainId).request(
      { method: "eth_getTransactionReceipt", params: [hash] },
      { retryCount: 0 },
    );
    if (!isPlainObject(receipt)) return "unknown";
    return receipt.status === "0x0" ? "reverted" : receipt.status === "0x1" ? "not-reverted" : "unknown";
  } catch {
    return "unknown";
  }
}

export type RecoveryResult =
  | {
      readonly ok: true;
      /** Each commit group and its value, or why none (RevealGroup). */
      readonly groups: readonly RevealGroup[];
      /** The value stored for the Reveal button, when one was found and written. */
      readonly stored?: bigint;
      readonly warnings: readonly VoteWarning[];
    }
  | {
      readonly ok: false;
      readonly error:
        "invalid-request" | "nothing-to-recover" | "invalid-wallet" | "invalid-signature" | "failed" | WalletError;
    };

/**
 * The committed value of the account's open commits (the case page on view: committed, not voted, nothing stored,
 * options loaded; or the panel's action after a rejected signature: never repeated on its own). The salt of the
 * state's account: stored, or one signature request. Then the stored vote or the search per commit group (C8, D-13).
 * When every group that has a value has the same one and the stored vote does not already hold it, that value is
 * stored in the previous app's form (C16).
 */
export async function recoverCommittedVote(
  session: VoteSession,
  wallet: VoteWallet,
  request: { readonly state: VoteState; readonly rulingOptions?: unknown; readonly reality?: boolean },
): Promise<RecoveryResult> {
  try {
    if (!isPlainObject(request) || !isPlainObject(request.state)) return { ok: false, error: "invalid-request" };
    const { state, rulingOptions } = request;
    const commitGroups = state.period >= 3 ? [] : voteStatusGroups(state);
    if (commitGroups.length === 0) return { ok: false, error: "nothing-to-recover" };
    if (walletAccount(wallet) !== getAddress(state.account)) return { ok: false, error: "invalid-wallet" };
    const obtained = await obtainSaltSecret(session, wallet, state.account);
    if (!obtained.ok) return obtained;
    const salt = voteSalt(obtained.secret, state.disputeId, state.round);
    if (!salt.ok) return { ok: false, error: "invalid-signature" };
    const storedVote = readStoredVote(session.storage, state.account, state.disputeId);
    const groups = await resolveRevealGroups({
      groups: commitGroups,
      salt: salt.salt,
      stored: storedVote?.ruling,
      options: loadedOptions(rulingOptions, answerOptions(rulingOptions, { reality: request.reality === true })),
      numberOfChoices: state.numberOfChoices,
      pause: session.pause,
    });
    const warnings = [...obtained.warnings];
    const values = groups.flatMap((group) => (group.value === undefined ? [] : [group.value]));
    const distinct = new Set(values.map((value) => value.ruling));
    const found = values.find((value) => value.source === "search");
    const storedAlready = values.some((value) => value.source === "stored");
    if (distinct.size !== 1 || found?.source !== "search" || storedAlready) return { ok: true, groups, warnings };
    const write = writeStoredVote(session.storage, state.account, state.disputeId, found.ruling, found.shape);
    if (write) return { ok: true, groups, warnings: [...warnings, write] };
    return { ok: true, groups, stored: found.ruling, warnings };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** Committed, not voted seats grouped by commit, in any period before appeal (recovery runs on view). */
function voteStatusGroups(state: VoteState) {
  return voteStatus({ ...state, period: 2, hiddenVotes: true }).commitGroups;
}
