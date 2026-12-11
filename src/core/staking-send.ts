import {
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  isAddress,
  isAddressEqual,
  toEventSelector,
  type Address,
  type Hex,
} from "viem";
import { klerosLiquidAbi, klerosLiquidEventsAbi } from "./abis.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { MULTICALL3 } from "./dispute.ts";
import { MAX_QUEUE_SCAN, readStaking, type StakingReadResult } from "./staking-read.ts";
import { checkStake, type StakeCheck, type StakingRead } from "./staking.ts";
import {
  callWallet,
  chainCheck,
  createVoteSession,
  walletAccount,
  within,
  type VoteClock,
  type VoteTiming,
  type VoteWallet,
  type WalletError,
} from "./vote.ts";

/**
 * setStake sends: plan (no wallet), then send, each outcome a value (P2, C7, C14). The wallet interface, the bounded
 * wallet call, the chain check and the timing are core/vote.ts's.
 *
 * - planStake: checkStake on the form's read; a blocked request has no plan.
 * - sendStake, in order: the plan's account is the wallet's (C9); one send per chain and account at a time, staking,
 *   token, period and claim sends alike (the lock, held until the result, C14); a fresh readStaking and checkStake
 *   right before any wallet request (blocked now = nothing sent; another queued flag, prediction or warnings =
 *   `state-changed` with the fresh check); the wallet's chain right before the request (T27#2); setStake(court, value)
 *   with the absolute value; the receipt, watched until confirmTimeoutMs (none = `pending`, check again; status 0 =
 *   `reverted`); then the outcome at the receipt's block: `applied` (a StakeSet log of KlerosLiquid for this account,
 *   court and value, and KlerosLiquid.stakeOf = value), `queued` (an item for this account, court and value at an index
 *   above the queue end read before the send), else `unknown` with the receipt; then readStaking again (D-33). A failed
 *   re-read is a value next to the outcome. A plan with a base (the stake window's) is also refused with
 *   `state-changed` when the court's stake moved since its read: the juror typed a change on that stake.
 * - watchStakeReceipt: the same receipt wait and outcome for a hash the send could not follow to its end (the wallet
 *   answered after `wallet-timeout`, or `pending` with a hash), without the lock, so a new send is not held up by it.
 * - Unstake All: per court, the Courts page card's button is planStake(read, court, 0n) and sendStake. planUnstakeAll
 *   and sendUnstakeAll send setStake(court, 0) for every court of the ExtraViews list (in list order, as the cards are
 *   shown), each its own request and outcome; one failure never stops the next. The contract refuses 0 only for a
 *   court it does not have, so no re-check precedes them.
 *
 * Exports and the screens that use them:
 * - createStakeSession, StakeSession: one per page session (Courts page and stake form, 05.1-05.4).
 * - StakeWallet: the connected wallet as the page passes it (the same adapter as VoteWallet).
 * - planStake, StakePlan, StakePlanResult: the stake form's Stake button and a card's Unstake All (05.2, 05.4).
 * - sendStake, StakeSendResult, StakeSendError, StakeOutcome, StakeReceipt: their sends and result text (P1: a queued
 *   stake applies later only if still valid then).
 * - planUnstakeAll, sendUnstakeAll, UnstakeAllPlan, UnstakeAllPlanResult, UnstakeAllResult, UnstakeAllCourt: one action
 *   for every listed court (05.1, 05.2).
 * - stakeInFlight, StakeInFlight: the buttons' lock and progress (P2): the send in flight for a chain and account,
 *   whatever its action.
 * - watchStakeReceipt, StakeWatch, StakeWatchResult: the late outcome of a stake send (its receipt after the send
 *   returned).
 * Internal to core (core/token-send.ts, core/buy-pnk.ts, core/period-send.ts, core/claim-send.ts; not re-exported by
 * core/index.ts): locked, Progress, waitForReceipt.
 */

export interface StakeInFlight {
  /** The send holding the lock: every send (stake, Unstake All, the token sends of core/token-send.ts and
   * core/buy-pnk.ts, the Pass Period and Execute Ruling sends of core/period-send.ts, and the reward claim of
   * core/claim-send.ts) shares one lock per chain and account (C14). */
  readonly action:
    "stake" | "unstake-all" | "deposit" | "convert" | "buy-pnk" | "pass-period" | "execute-ruling" | "claim";
  /** The setStake courts; empty for every other send. */
  readonly courts: readonly bigint[];
  /** The dispute of a Pass Period or Execute Ruling send; absent for every other send. */
  readonly disputeId?: bigint;
  /** clock.now() when the send started. */
  readonly since: number;
  readonly phase: "checking" | "wallet" | "confirming";
  /** Transactions the wallet answered with so far. */
  readonly hashes: readonly string[];
}

export interface StakeSession {
  readonly clock: VoteClock;
  readonly timing: VoteTiming;
  /** Internal: sends in flight, by chain and account. */
  readonly inFlight: Map<string, StakeInFlight>;
}

/** One per page session; the clock and timing as createVoteSession makes them (values that are not positive numbers
 * fall back to DEFAULT_VOTE_TIMING). */
export function createStakeSession(
  options: { readonly clock?: VoteClock; readonly timing?: Partial<VoteTiming> } = {},
): StakeSession {
  const { clock, timing } = createVoteSession(options);
  return { clock, timing, inFlight: new Map() };
}

/** The connected wallet: VoteWallet's account, chain and transaction parts. */
export type StakeWallet = Pick<VoteWallet, "account" | "getChainId" | "sendTransaction">;

/** The one lock of a chain and account, for every send (C14): the account in EIP-55, so any casing is the same lock.
 * Throws for a string that is not an address. */
const lockKey = (chainId: number, account: string) => `${chainId}/${getAddress(account)}`;

/** The send in flight for this chain and account, if any, whatever its action (`action` names it). */
export function stakeInFlight(session: StakeSession, chainId: unknown, account: unknown): StakeInFlight | undefined {
  if (typeof chainId !== "number" || typeof account !== "string") return undefined;
  try {
    return session.inFlight.get(lockKey(chainId, account));
  } catch {
    return undefined;
  }
}

export interface StakePlan {
  readonly chainId: CourtChainId;
  readonly account: Address;
  readonly court: bigint;
  /** The absolute new court stake. */
  readonly value: bigint;
  /** checkStake's result the form showed; the send re-checks and compares. */
  readonly check: StakeCheck;
  /** The block of the read the plan was made from (planStake always sets it): the send compares only on a read at
   * least as new. A plan without one is compared on the first read. */
  readonly block?: bigint;
  /** Only a plan for a change typed on the shown stake has it: that stake, the court's view stake (ExtraViews stakeOf,
   * queued requests included). The send refuses when it moved. */
  readonly base?: bigint;
}

export type StakePlanResult =
  { readonly ok: true; readonly plan: StakePlan } | { readonly ok: false; readonly check: StakeCheck };

/**
 * The plan for setting `court` to `value` on `read`, with the read's block; blocked = no plan, with the check.
 * `options.base`: the plan carries the court's stake in `read`, for a value computed from it (the stake window's typed
 * change), so a stake that moved before the send refuses it. Without it (Unstake All's 0) a moved stake does not
 * refuse the send.
 */
export function planStake(
  read: StakingRead,
  court: bigint,
  value: bigint,
  options: { readonly base?: boolean } = {},
): StakePlanResult {
  const check = checkStake(read, court, value);
  if (!check.ok) return { ok: false, check };
  const plan: StakePlan = {
    chainId: read.chainId,
    account: read.account,
    court,
    value,
    check,
    block: read.blockNumber,
  };
  if (options.base !== true) return { ok: true, plan };
  const stake = courtStake(read, court);
  // checkStake passes only a court the read holds; a court missing here is refused, never planned without its base.
  return stake === undefined
    ? {
        ok: false,
        check: { ok: false, blockedBy: "court-not-read", phase: check.phase, queued: check.queued, warnings: [] },
      }
    : { ok: true, plan: { ...plan, base: stake } };
}

/** The court's view stake in `read`, when the read holds the court. */
const courtStake = (read: StakingRead, court: bigint) =>
  read.courts.find((candidate) => candidate.court === court)?.view;

/** A confirmed setStake (receipt status 1): see the module comment. */
export type StakeOutcome = "applied" | "queued" | "unknown";

export type StakeSendError =
  | "invalid-plan"
  /** A send for this chain and account is in flight, of any action (stakeInFlight): nothing sent. */
  | "in-flight"
  /** The wallet's account is not the plan's: plan again. */
  | "wrong-account"
  /** The fresh read failed: nothing sent. */
  | "read-failed"
  /** The fresh check blocks the request: nothing sent; `check` says why. */
  | "blocked"
  /** The fresh check passes but differs from the plan's (sameCheck: queued, prediction or warnings), or the plan has a
   * base and the court's stake moved: nothing sent; show `check`. */
  | "state-changed"
  | "wrong-chain"
  | WalletError
  /** The receipt has status 0. */
  | "reverted"
  /** No receipt within confirmTimeoutMs, or the wallet answered with something that is not a transaction hash: check
   * again later. */
  | "pending"
  /** An unexpected failure. */
  | "failed";

/** A mined transaction's receipt as the node answered it: status ("0x1" success, "0x0" reverted), block and logs. */
export interface StakeReceipt {
  readonly status?: string;
  readonly blockNumber: bigint;
  readonly logs: readonly { readonly address: string; readonly topics: readonly Hex[]; readonly data: Hex }[];
}

export type StakeSendResult =
  | {
      readonly ok: true;
      readonly outcome: StakeOutcome;
      readonly hash: Hex;
      /** The receipt's block. */
      readonly blockNumber: bigint;
      /** `queued`: the delayedSetStakes index. */
      readonly queuedIndex?: bigint;
      /** `unknown`: the receipt (C7). */
      readonly receipt?: StakeReceipt;
      /** readStaking after the outcome (D-33). */
      readonly state: StakingReadResult;
    }
  | {
      readonly ok: false;
      readonly error: StakeSendError;
      readonly hash?: Hex;
      /** `blocked`, `state-changed`: the fresh check. */
      readonly check?: StakeCheck;
      /** The fresh read (before the request) or the re-read after it. */
      readonly state?: StakingReadResult;
      /**
       * `wallet-timeout` of a transaction request the wallet got, and `pending` with a hash: lastDelayedSetStake in
       * this send's fresh read before the request, the queue end watchStakeReceipt needs to tell a queued outcome.
       */
      readonly queueEnd?: bigint;
      /** `reverted`: the receipt's block, which every later read of the account's state needs to reach. */
      readonly blockNumber?: bigint;
    };

const MAX_STAKE = (1n << 128n) - 1n;
/** A transaction hash: what a wallet answers a request with, when it is one (some answer with an id of their own). */
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const MAX_COURT_ID = (1n << 96n) - 1n;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

const inRange = (value: unknown, max: bigint): value is bigint =>
  typeof value === "bigint" && value >= 0n && value <= max;

/** A copy of the plan, each field read once; undefined for anything that is not a plan, or whose fields cannot be
 * read. A block or a base that is there but not one makes it no plan: the send never goes out without what it was
 * given. */
function readPlan(value: unknown): StakePlan | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const { chainId, account, court, value: stake, check, block, base } = value;
    return typeof chainId === "number" &&
      isCourtChainId(chainId) &&
      typeof account === "string" &&
      isAddress(account, { strict: false }) &&
      inRange(court, MAX_COURT_ID) &&
      inRange(stake, MAX_STAKE) &&
      isPlainObject(check) &&
      check.ok === true &&
      (block === undefined || (typeof block === "bigint" && block >= 0n)) &&
      (base === undefined || inRange(base, MAX_STAKE))
      ? {
          chainId,
          account,
          court,
          value: stake,
          check: check as unknown as StakeCheck,
          ...(block === undefined ? {} : { block }),
          ...(base === undefined ? {} : { base }),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Two checks tell the juror the same: ok, queued, prediction and warnings, by value (the phase itself may move from
 * generating to drawing). */
const sameCheck = (a: StakeCheck, b: StakeCheck) => {
  const text = ({ ok, queued, prediction, warnings }: StakeCheck) =>
    JSON.stringify([ok, queued, prediction ?? null, warnings], (_, field: unknown) =>
      typeof field === "bigint" ? `${field}n` : field,
    );
  return text(a) === text(b);
};

export type Progress = { readonly update: (phase: StakeInFlight["phase"]) => void; readonly hashes: string[] };

/** Runs `body` holding the lock of `holder`'s chain and account (lockKey); `holder` names the send in flight. A send
 * already holding the lock = busy(), before anything else. Never rejects. Internal to core. */
export async function locked<T>(
  session: StakeSession,
  holder: {
    readonly chainId: number;
    readonly account: string;
    readonly action: StakeInFlight["action"];
    readonly courts: readonly bigint[];
    readonly disputeId?: bigint;
  },
  body: (progress: Progress) => Promise<T>,
  busy: () => T,
  failed: () => T,
): Promise<T> {
  const { chainId, account, action, courts, disputeId } = holder;
  let release: (() => void) | undefined;
  try {
    const key = lockKey(chainId, account);
    if (session.inFlight.has(key)) return busy();
    const since = session.clock.now();
    const hashes: string[] = [];
    const update = (phase: StakeInFlight["phase"]) =>
      session.inFlight.set(key, {
        action,
        courts: [...courts],
        ...(disputeId === undefined ? {} : { disputeId }),
        since,
        phase,
        hashes: [...hashes],
      });
    update("checking");
    release = () => session.inFlight.delete(key);
    return await body({ update, hashes });
  } catch {
    return failed();
  } finally {
    release?.();
  }
}

/** Sends a plan (see the module comment). Never rejects; the lock is released on every outcome. */
export async function sendStake(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: StakePlan,
): Promise<StakeSendResult> {
  const plan = readPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan" };
  return locked<StakeSendResult>(
    session,
    { chainId: plan.chainId, account: plan.account, action: "stake", courts: [plan.court] },
    async ({ update, hashes }) => {
      if (walletAccount(wallet) !== getAddress(plan.account)) return { ok: false, error: "wrong-account" };
      const fresh = await freshRead(session, config, plan);
      if (!fresh.ok) return { ok: false, error: "read-failed", state: fresh };
      const check = checkStake(fresh.read, plan.court, plan.value);
      if (!check.ok) return { ok: false, error: "blocked", check, state: fresh };
      if (
        !sameCheck(check, plan.check) ||
        (plan.base !== undefined && courtStake(fresh.read, plan.court) !== plan.base)
      )
        return { ok: false, error: "state-changed", check, state: fresh };
      const queueEnd = fresh.read.queue.last;
      const request = await requestStake(
        session,
        config,
        wallet,
        plan.chainId,
        getAddress(plan.account),
        plan.court,
        plan.value,
        update,
      );
      if (!request.ok)
        return request.error === "wallet-timeout" && request.asked
          ? { ok: false, error: "wallet-timeout", queueEnd }
          : { ok: false, error: request.error };
      hashes.push(request.answer);
      update("confirming");
      const deadline = session.clock.now() + session.timing.confirmTimeoutMs;
      const confirmed =
        request.hash === undefined
          ? undefined
          : await confirm(session, config, plan.chainId, request.hash, deadline, {
              account: plan.account,
              court: plan.court,
              value: plan.value,
              queueEnd,
            });
      const state = await readStaking(config, plan.chainId, plan.account, plan.court);
      if (request.hash === undefined || confirmed === undefined) return { ok: false, error: "pending", state };
      if (confirmed.ok) return { ok: true, ...confirmed.result, hash: request.hash, state };
      return confirmed.error === "pending"
        ? { ok: false, error: "pending", hash: request.hash, state, queueEnd }
        : { ok: false, error: "reverted", hash: request.hash, state, blockNumber: confirmed.blockNumber };
    },
    () => ({ ok: false, error: "in-flight" }),
    () => ({ ok: false, error: "failed" }),
  );
}

/** How many times a send reads again, pollIntervalMs apart, while its fresh read is older than the plan's. */
const BEHIND_READ_RETRIES = 3;

/**
 * readStaking for the send, compared only when it is at least as new as the read the plan was made from: nodes behind
 * one RPC can answer a block apart, and an older read can show an older phase or stake and refuse a press that is
 * right. Still older after the retries = `read-failed`.
 */
async function freshRead(session: StakeSession, config: CourtConfig, plan: StakePlan): Promise<StakingReadResult> {
  const read = () => readStaking(config, plan.chainId, plan.account, plan.court);
  let fresh = await read();
  for (let retry = 0; plan.block !== undefined && fresh.ok && fresh.read.blockNumber < plan.block; retry++) {
    if (retry === BEHIND_READ_RETRIES) return { ok: false, error: "read-failed" };
    await session.clock.sleep(session.timing.pollIntervalMs);
    fresh = await read();
  }
  return fresh;
}

type Requested =
  | { readonly ok: true; readonly answer: string; readonly hash?: Hex }
  /** `asked`: the transaction request reached the wallet (its chain matched). */
  | { readonly ok: false; readonly error: WalletError | "wrong-chain"; readonly asked?: true };

/** The wallet's chain right before the request (T27#2), then setStake(court, value) from `account`. */
async function requestStake(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  chainId: CourtChainId,
  account: Address,
  court: bigint,
  value: bigint,
  update: Progress["update"],
): Promise<Requested> {
  update("wallet");
  const chainError = await chainCheck(session, wallet, chainId);
  if (chainError !== undefined) return { ok: false, error: chainError };
  const data = encodeFunctionData({ abi: klerosLiquidAbi, functionName: "setStake", args: [court, value] });
  const to = contractAddress(config, chainId, "klerosLiquid");
  const sent = await callWallet(session, () => wallet.sendTransaction({ account, chainId, to, data }));
  if (!sent.ok) return { ok: false, error: sent.error, asked: true };
  const answer = typeof sent.value === "string" ? sent.value : String(sent.value);
  const hash = TX_HASH.test(answer) ? (answer as Hex) : undefined;
  return hash === undefined ? { ok: true, answer } : { ok: true, answer, hash };
}

interface Expected {
  readonly account: Address;
  readonly court: bigint;
  readonly value: bigint;
  /** lastDelayedSetStake read before the request. */
  readonly queueEnd: bigint;
}

type Confirmed =
  | {
      readonly ok: true;
      readonly result: {
        readonly outcome: StakeOutcome;
        readonly blockNumber: bigint;
        readonly queuedIndex?: bigint;
        readonly receipt?: StakeReceipt;
      };
    }
  /** `reverted`: with the receipt's block. */
  | { readonly ok: false; readonly error: "reverted"; readonly blockNumber: bigint }
  | { readonly ok: false; readonly error: "pending" };

/** The node's eth_getTransactionReceipt answer, when it is one (a mined transaction with a block number). */
function readReceipt(value: unknown): StakeReceipt | undefined {
  if (!isPlainObject(value) || typeof value.blockNumber !== "string" || !/^0x[0-9a-fA-F]+$/.test(value.blockNumber))
    return undefined;
  const logs = Array.isArray(value.logs)
    ? value.logs.flatMap((log: unknown) =>
        isPlainObject(log) &&
        typeof log.address === "string" &&
        typeof log.data === "string" &&
        Array.isArray(log.topics) &&
        log.topics.every((topic: unknown) => typeof topic === "string")
          ? [{ address: log.address, topics: log.topics as Hex[], data: log.data as Hex }]
          : [],
      )
    : [];
  const blockNumber = BigInt(value.blockNumber);
  return typeof value.status === "string" ? { status: value.status, blockNumber, logs } : { blockNumber, logs };
}

const STAKE_SET = toEventSelector(klerosLiquidEventsAbi[0]);

/** The transaction's receipt, polled every pollIntervalMs until `deadline` (session clock); undefined when none came.
 * Internal to core. */
export async function waitForReceipt(
  session: Pick<StakeSession, "clock" | "timing">,
  config: CourtConfig,
  chainId: CourtChainId,
  hash: Hex,
  deadline: number,
): Promise<StakeReceipt | undefined> {
  const client = readClient(config, chainId);
  let receipt: StakeReceipt | undefined;
  for (;;) {
    receipt = readReceipt(
      await within(
        session,
        deadline - session.clock.now(),
        client.request({ method: "eth_getTransactionReceipt", params: [hash] }),
      ),
    );
    if (receipt !== undefined || session.clock.now() >= deadline) break;
    await session.clock.sleep(session.timing.pollIntervalMs);
  }
  return receipt;
}

/** The receipt, polled until `deadline` (session clock), then the outcome at its block (C7). */
async function confirm(
  session: Pick<StakeSession, "clock" | "timing">,
  config: CourtConfig,
  chainId: CourtChainId,
  hash: Hex,
  deadline: number,
  expected: Expected,
): Promise<Confirmed> {
  const receipt = await waitForReceipt(session, config, chainId, hash, deadline);
  if (receipt === undefined) return { ok: false, error: "pending" };
  return classify(session, config, chainId, receipt, expected, deadline - session.clock.now());
}

/** A receipt's outcome: status 0 = reverted; status 1 = outcomeAt, given at least pollIntervalMs (none in time =
 * unknown with the receipt); any other or no status = unknown with the receipt. */
async function classify(
  session: Pick<StakeSession, "clock" | "timing">,
  config: CourtConfig,
  chainId: CourtChainId,
  receipt: StakeReceipt,
  expected: Expected,
  ms: number,
): Promise<Confirmed> {
  if (receipt.status !== "0x1")
    return receipt.status === "0x0"
      ? { ok: false, error: "reverted", blockNumber: receipt.blockNumber }
      : unknownAt(receipt);
  const found = await within(
    session,
    Math.max(ms, session.timing.pollIntervalMs),
    outcomeAt(config, chainId, receipt, expected),
  );
  return found ?? unknownAt(receipt);
}

const unknownAt = (receipt: StakeReceipt): Confirmed => ({
  ok: true,
  result: { outcome: "unknown", blockNumber: receipt.blockNumber, receipt },
});

/** C7 at the receipt's block: applied (StakeSet + stakeOf), queued (a matching item past queueEnd), else unknown. */
async function outcomeAt(
  config: CourtConfig,
  chainId: CourtChainId,
  receipt: StakeReceipt,
  expected: Expected,
): Promise<Confirmed> {
  const client = readClient(config, chainId);
  const address = contractAddress(config, chainId, "klerosLiquid");
  const blockNumber = receipt.blockNumber;
  const kl = { address, abi: klerosLiquidAbi } as const;
  const stakeSet = receipt.logs.some((log) => {
    if (
      !isAddress(log.address, { strict: false }) ||
      !isAddressEqual(log.address, address) ||
      log.topics[0]?.toLowerCase() !== STAKE_SET
    )
      return false;
    try {
      const { args } = decodeEventLog({
        abi: klerosLiquidEventsAbi,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      return (
        isAddressEqual(args._address, expected.account) &&
        args._subcourtID === expected.court &&
        args._stake === expected.value
      );
    } catch {
      return false;
    }
  });
  if (stakeSet) {
    const applied = await client.readContract({
      ...kl,
      functionName: "stakeOf",
      args: [expected.account, expected.court],
      blockNumber,
    });
    return applied === expected.value ? { ok: true, result: { outcome: "applied", blockNumber } } : unknownAt(receipt);
  }
  const last = await client.readContract({ ...kl, functionName: "lastDelayedSetStake", blockNumber });
  if (last <= expected.queueEnd || last - expected.queueEnd > MAX_QUEUE_SCAN) return unknownAt(receipt);
  const indexes = Array.from(
    { length: Number(last - expected.queueEnd) },
    (_, offset) => expected.queueEnd + 1n + BigInt(offset),
  );
  const items = await client.multicall({
    allowFailure: false,
    blockNumber,
    multicallAddress: MULTICALL3[chainId],
    contracts: indexes.map((index) => ({ ...kl, functionName: "delayedSetStakes", args: [index] }) as const),
  });
  const at = items.findIndex(
    ([account, court, value]) =>
      isAddressEqual(account, expected.account) && court === expected.court && value === expected.value,
  );
  const queuedIndex = indexes[at];
  return at === -1 || queuedIndex === undefined
    ? unknownAt(receipt)
    : { ok: true, result: { outcome: "queued", blockNumber, queuedIndex } };
}

/** A stake send's transaction whose outcome its send could not read, with what the outcome is read from. */
export interface StakeWatch {
  /** The send's chain: the receipt is read there only. */
  readonly chainId: CourtChainId;
  readonly hash: Hex;
  readonly account: Address;
  readonly court: bigint;
  /** The absolute value the send asked for. */
  readonly value: bigint;
  /** The send result's queueEnd: its own fresh read before the request, never the plan's. */
  readonly queueEnd: bigint;
  /**
   * How the send ended. `wallet-timeout` (the wallet answered later with this hash): the receipt is polled as the send
   * would, for confirmTimeoutMs, then `pending`. `pending` (the send watched it for confirmTimeoutMs): read once per
   * LATE_RECEIPT_INTERVAL_MS with no end, until a receipt comes.
   */
  readonly after: "wallet-timeout" | "pending";
}

export type StakeWatchResult =
  | {
      readonly ok: true;
      readonly outcome: StakeOutcome;
      readonly blockNumber: bigint;
      readonly queuedIndex?: bigint;
      readonly receipt?: StakeReceipt;
    }
  /** The receipt's status was 0, at this block. */
  | { readonly ok: false; readonly error: "reverted"; readonly blockNumber: bigint }
  /** `invalid-watch`: not a watch this config can follow. `pending`: only after `wallet-timeout`. */
  | { readonly ok: false; readonly error: "pending" | "invalid-watch" };

/** After a `pending`, a receipt is asked for once per minute: a lost or replaced transaction never gets one, and the
 * watch runs while the page is open. */
const LATE_RECEIPT_INTERVAL_MS = 60_000;

/**
 * The receipt of a stake send's hash and its outcome, read as sendStake reads them, after the send returned. It takes
 * no lock, so a new send for the chain and account goes ahead while it watches. Never rejects.
 */
export async function watchStakeReceipt(
  session: Pick<StakeSession, "clock" | "timing">,
  config: CourtConfig,
  value: StakeWatch,
): Promise<StakeWatchResult> {
  const watch = readWatch(value);
  if (watch === undefined) return { ok: false, error: "invalid-watch" };
  const { chainId, hash, after, ...expected } = watch;
  try {
    const confirmed =
      after === "wallet-timeout"
        ? await confirm(session, config, chainId, hash, session.clock.now() + session.timing.confirmTimeoutMs, expected)
        : await lateReceipt(session, config, chainId, hash, expected);
    return confirmed.ok ? { ok: true, ...confirmed.result } : confirmed;
  } catch {
    // readClient throws for a chain the config has no RPC for.
    return { ok: false, error: "invalid-watch" };
  }
}

/** The receipt, asked for once per LATE_RECEIPT_INTERVAL_MS until one comes, then its outcome. */
async function lateReceipt(
  session: Pick<StakeSession, "clock" | "timing">,
  config: CourtConfig,
  chainId: CourtChainId,
  hash: Hex,
  expected: Expected,
): Promise<Confirmed> {
  const client = readClient(config, chainId);
  for (;;) {
    await session.clock.sleep(LATE_RECEIPT_INTERVAL_MS);
    // A failed or unanswered request is asked again at the next turn.
    const receipt = readReceipt(
      await within(
        session,
        LATE_RECEIPT_INTERVAL_MS,
        client.request({ method: "eth_getTransactionReceipt", params: [hash] }),
      ),
    );
    if (receipt !== undefined)
      return classify(session, config, chainId, receipt, expected, session.timing.confirmTimeoutMs);
  }
}

/** A copy of the watch, each field read once; undefined for anything that is not one. */
function readWatch(value: unknown): StakeWatch | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const { chainId, hash, account, court, value: stake, queueEnd, after } = value;
    return typeof chainId === "number" &&
      isCourtChainId(chainId) &&
      typeof hash === "string" &&
      TX_HASH.test(hash) &&
      typeof account === "string" &&
      isAddress(account, { strict: false }) &&
      inRange(court, MAX_COURT_ID) &&
      inRange(stake, MAX_STAKE) &&
      typeof queueEnd === "bigint" &&
      queueEnd >= 0n &&
      (after === "wallet-timeout" || after === "pending")
      ? { chainId, hash: hash as Hex, account: getAddress(account), court, value: stake, queueEnd, after }
      : undefined;
  } catch {
    return undefined;
  }
}

export interface UnstakeAllPlan {
  readonly chainId: CourtChainId;
  readonly account: Address;
  /** The ExtraViews list as read, in its order. */
  readonly courts: readonly bigint[];
  /** checkStake(read, court, 0n) per court, in the same order (warnings for queued stakes). */
  readonly checks: readonly StakeCheck[];
  /** lastDelayedSetStake at the plan's block. */
  readonly queueEnd: bigint;
}

export type UnstakeAllPlanResult =
  | { readonly ok: true; readonly plan: UnstakeAllPlan }
  | {
      readonly ok: false;
      /** `nothing-to-unstake`: the ExtraViews list is empty; `blocked`: a listed court's check blocks 0 (`checks`);
       * `invalid-request`: not a staking read. */
      readonly error: "nothing-to-unstake" | "blocked" | "invalid-request";
      readonly checks?: readonly StakeCheck[];
    };

/** setStake(court, 0) for every court of the read's ExtraViews list, in list order. Never throws: a read it cannot
 * use is `invalid-request`. */
export function planUnstakeAll(read: StakingRead): UnstakeAllPlanResult {
  try {
    const courts = [...read.view.courtIds];
    if (courts.length === 0) return { ok: false, error: "nothing-to-unstake" };
    const checks = courts.map((court) => checkStake(read, court, 0n));
    if (checks.some((check) => !check.ok)) return { ok: false, error: "blocked", checks };
    const queueEnd = read.queue.last;
    if (typeof queueEnd !== "bigint") return { ok: false, error: "invalid-request" };
    return { ok: true, plan: { chainId: read.chainId, account: read.account, courts, checks, queueEnd } };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

export interface UnstakeAllCourt {
  readonly court: bigint;
  readonly outcome: StakeOutcome | WalletError | "wrong-chain" | "reverted" | "pending";
  readonly hash?: Hex;
  readonly blockNumber?: bigint;
  readonly queuedIndex?: bigint;
  /** `unknown`: the receipt (C7). */
  readonly receipt?: StakeReceipt;
}

export type UnstakeAllResult =
  | {
      readonly ok: true;
      /** One per planned court, in order: each request's own outcome. */
      readonly courts: readonly UnstakeAllCourt[];
      /** readStaking after the last outcome (D-33). */
      readonly state: StakingReadResult;
    }
  | { readonly ok: false; readonly error: "invalid-plan" | "in-flight" | "wrong-account" | "failed" };

/** A copy of the fields the send uses, each read once (the court list copied); undefined for anything that is not a
 * plan, or whose fields cannot be read. */
function readUnstakeAllPlan(
  value: unknown,
): Pick<UnstakeAllPlan, "chainId" | "account" | "courts" | "queueEnd"> | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const { chainId, account, courts: listed, queueEnd } = value;
    const courts: unknown[] = Array.isArray(listed) ? [...(listed as unknown[])] : [];
    return typeof chainId === "number" &&
      isCourtChainId(chainId) &&
      typeof account === "string" &&
      isAddress(account, { strict: false }) &&
      courts.length > 0 &&
      courts.every((court) => inRange(court, MAX_COURT_ID)) &&
      typeof queueEnd === "bigint"
      ? { chainId, account, courts: courts as bigint[], queueEnd }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Sends an Unstake All plan: every request in order (each after its own chain check; a failed one never stops the
 * next), then every receipt watched until one shared deadline, then readStaking again. Never rejects. */
export async function sendUnstakeAll(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: UnstakeAllPlan,
): Promise<UnstakeAllResult> {
  const plan = readUnstakeAllPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan" };
  return locked<UnstakeAllResult>(
    session,
    { chainId: plan.chainId, account: plan.account, action: "unstake-all", courts: plan.courts },
    async ({ update, hashes }) => {
      const account = getAddress(plan.account);
      if (walletAccount(wallet) !== account) return { ok: false, error: "wrong-account" };
      const requests: { court: bigint; request: Requested }[] = [];
      for (const court of plan.courts) {
        const request = await requestStake(session, config, wallet, plan.chainId, account, court, 0n, update);
        if (request.ok) hashes.push(request.answer);
        requests.push({ court, request });
      }
      update("confirming");
      const deadline = session.clock.now() + session.timing.confirmTimeoutMs;
      const courts = await Promise.all(
        requests.map(async ({ court, request }): Promise<UnstakeAllCourt> => {
          if (!request.ok) return { court, outcome: request.error };
          if (request.hash === undefined) return { court, outcome: "pending" };
          const confirmed = await confirm(session, config, plan.chainId, request.hash, deadline, {
            account: plan.account,
            court,
            value: 0n,
            queueEnd: plan.queueEnd,
          });
          return confirmed.ok
            ? { court, hash: request.hash, ...confirmed.result }
            : { court, outcome: confirmed.error, hash: request.hash };
        }),
      );
      const state = await readStaking(config, plan.chainId, plan.account);
      return { ok: true, courts, state };
    },
    () => ({ ok: false, error: "in-flight" }),
    () => ({ ok: false, error: "failed" }),
  );
}
