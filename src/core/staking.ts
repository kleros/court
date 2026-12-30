import type { Address } from "viem";
import type { CourtChainId } from "./chains.ts";

/**
 * The stake rules as pure functions over chain values. Amounts are PNK wei (bigint; stPNK on Gnosis). The chain read
 * they take is core/staking-read.ts's readStaking; sending setStake is core/staking-send.ts. KlerosLiquid.sol:n cites
 * the verified contract source, and xKlerosLiquid.sol (Gnosis) has the same code at :1860-1902.
 *
 * checkStake decides what the stake form may send:
 * - Staking phase (phase() == 0): KlerosLiquid's _setStake runs now on the applied state, and checkStake blocks
 *   exactly what it refuses, in its order (KlerosLiquid.sol:860-877): the court exists; the new stake is 0 or at least
 *   the court's minStake; the cap: the new stake is 0, or the applied stake in this court (KlerosLiquid.stakeOf) is
 *   above 0, or the applied court list (KlerosLiquid.getJuror) is shorter than MAX_STAKE_PATHS; the balance: the new
 *   stake is 0, or the wallet balance is at least jurors().stakedTokens − applied stake in this court + new stake.
 *   Nothing else blocks.
 * - Generating and drawing phases: the contract queues every request for an existing court (KlerosLiquid.sol:864) and
 *   decides when the queue is executed, in queue order. checkStake blocks a court that does not exist and the form's
 *   two rules: rule 1, the new stake is 0 or at least minStake; rule 2, the change from the shown stake is at
 *   most the available amount (wallet balance − ExtraViews stakedTokens), flipped when that is negative, and a new
 *   stake of 0 always passes. The cap never blocks here: the execution is simulated instead (this account's pending
 *   queued set-stakes in order, then this request, each with _setStake's rules, the current balance and minStakes)
 *   and its result is `prediction`, a warning value.
 * - Every passing result carries warnings about this account's pending queued set-stakes: one that will replace this
 *   stake when executed (the simulated final stake differs from the value sent; this includes leaving a court whose
 *   only stake is still queued), and one that the simulation drops.
 */

/** KlerosLiquid.phase() value of the staking phase (Phase.staking, KlerosLiquid.sol:30-34). */
export const STAKING_PHASE = 0;

/** setStake(uint96 _subcourtID, uint128 _stake): the largest court id and stake the call can carry. */
const MAX_COURT_ID = (1n << 96n) - 1n;
const MAX_STAKE = (1n << 128n) - 1n;

export interface StakeTotals {
  /** KlerosLiquid.getJuror(account) as returned (applied list, contract slot order), or ExtraViews.getJuror(account)
   * de-duplicated, empty slots dropped and 1 subtracted (queued set-stakes included), as readJuror does. */
  readonly courtIds: readonly bigint[];
  readonly stakedTokens: bigint;
  readonly lockedTokens: bigint;
}

export interface StakingCourt {
  readonly court: bigint;
  /** KlerosLiquid.courts(court).minStake. */
  readonly minStake: bigint;
  /** KlerosLiquid.stakeOf(account, court): the applied stake of this court's own stake path (what the contract
   * checks); the base of a typed change while staking is open (baseStake). */
  readonly applied: bigint;
  /** ExtraViews.stakeOf(account, court): queued set-stakes included; the court card's figure, and the base of a typed
   * change while staking is paused (baseStake). */
  readonly view: bigint;
}

/** One of this account's pending queued set-stakes: delayedSetStakes(index). */
export interface QueuedStake {
  readonly index: bigint;
  readonly court: bigint;
  readonly value: bigint;
}

export interface StakingQueue {
  readonly next: bigint;
  readonly last: bigint;
  /** This account's pending items in queue order; absent when the queue was not scanned (too many pending items). */
  readonly own?: readonly QueuedStake[];
}

/** Everything the stake rules need, read at one block (core/staking-read.ts). */
export interface StakingRead {
  readonly chainId: CourtChainId;
  readonly account: Address;
  readonly blockNumber: bigint;
  /** KlerosLiquid.phase(): 0 staking, 1 generating, 2 drawing. */
  readonly phase: number;
  readonly maxStakePaths: bigint;
  /** The wallet's PNK (stPNK on Gnosis) balance. */
  readonly balance: bigint;
  /** KlerosLiquid.getJuror and jurors(account). */
  readonly applied: StakeTotals;
  /** ExtraViews.getJuror(account). */
  readonly view: StakeTotals;
  /** Every court of either list, the requested court and the courts of this account's pending items. */
  readonly courts: readonly StakingCourt[];
  /** A requested court that KlerosLiquid does not have at this block. */
  readonly missingCourts: readonly bigint[];
  readonly queue: StakingQueue;
}

/** Wallet balance minus a total stake: the applied one (jurors().stakedTokens) or the queue-inclusive one (ExtraViews'
 * total), as the caller counts. Negative when the balance fell below that total; it is shown negative. */
export function availableToStake(balance: bigint, stakedTokens: bigint): bigint {
  return balance - stakedTokens;
}

/**
 * The court stake a typed change counts from: the stake window shows it, adds the change to it and sends the sum.
 * While staking is open it is the applied stake (KlerosLiquid.stakeOf), because setStake applies at once to it and a
 * queued request runs only when someone calls executeDelayedSetStakes, which passPhase does not wait for
 * (KlerosLiquid.sol:390-405, :457, :859-899). While staking is paused it is the queue-inclusive stake (ExtraViews),
 * because the request is queued after the juror's own queued requests. Undefined when the read has no figures for the
 * court.
 */
export function baseStake(read: StakingRead, court: bigint): bigint | undefined {
  const entry = read.courts.find((candidate) => candidate.court === court);
  if (entry === undefined) return undefined;
  return read.phase === STAKING_PHASE ? entry.applied : entry.view;
}

/** The juror's total stake that baseStake's stakes count in: jurors().stakedTokens while staking is open, ExtraViews'
 * total while it is paused. */
export const baseTotal = (read: StakingRead): bigint =>
  (read.phase === STAKING_PHASE ? read.applied : read.view).stakedTokens;

/** Rule 1: the resulting court stake is 0 (leave the court) or at least the court's minStake. Equal passes. */
export function meetsMinStake(newCourtStake: bigint, minStake: bigint): boolean {
  return newCourtStake === 0n || newCourtStake >= minStake;
}

/**
 * Rule 2: with available ≥ 0 the change must be ≤ available; with available < 0 the check flips to change ≥ available,
 * so any increase passes.
 */
export function withinAvailable(change: bigint, available: bigint): boolean {
  return available >= 0n ? change <= available : change >= available;
}

/**
 * Whether Unstake All would change nothing: neither the court's applied stake now (KlerosLiquid.stakeOf, `applied`)
 * nor its stake once the queue has run (ExtraViews.stakeOf, `view`). setStake(court, 0) passes every check, now or when
 * the queue runs it, so it is never dropped (KlerosLiquid.sol:869-878). While staking is open it applies now, before
 * the queue, so it changes nothing only when the applied stake is 0: then it changes no state and only costs gas
 * (KlerosLiquid.sol:859-899). While staking is paused it is queued after the juror's queued requests and changes no
 * applied stake now, so it changes nothing only when the stake after the queue is already 0.
 */
export function unstakeChangesNothing(phase: number, applied: bigint, view: bigint): boolean {
  return phase === STAKING_PHASE ? applied === 0n : view === 0n;
}

/**
 * The cap on a juror's courts, over a court list: true when the list already has `maxStakePaths` courts and a non-zero
 * stake is asked for a court not in it. KlerosLiquid's own cap (`_stake == 0 || currentStake > 0 ||
 * juror.subcourtIDs.length < MAX_STAKE_PATHS`) is KlerosLiquid.sol:874 (xKlerosLiquid.sol:1875); it counts the applied
 * list and exempts a court by its applied stake, which checkStake evaluates as written.
 */
export function stakePathCapReached(
  jurorCourtIds: readonly bigint[],
  maxStakePaths: bigint,
  courtId: bigint,
  newCourtStake: bigint,
): boolean {
  if (newCourtStake === 0n || jurorCourtIds.includes(courtId)) return false;
  return BigInt(jurorCourtIds.length) >= maxStakePaths;
}

/** What checkStake blocks: a request outside setStake's ranges, a court the read has no values for, a court the
 * contract does not have; then the rules (staking: below-min, cap, balance; other phases: below-min, available). */
export type StakeBlock =
  "invalid-request" | "court-not-read" | "unknown-court" | "below-min" | "cap" | "balance" | "available";

/** Which _setStake check refuses an item when the queue is executed. */
export type StakeDrop = "min" | "cap" | "balance";

/** What _setStake does with this request: "applies" now in the staking phase; outside it, at execution after this
 * account's pending items (simulated), or "unknown" when the queue was not scanned. */
export type StakePrediction = "applies" | "dropped-by-min" | "dropped-by-cap" | "dropped-by-balance" | "unknown";

export type StakeWarning =
  /** A pending queued set-stake for this court (the last one, `index`) runs after this request and leaves the court at
   * `finalStake` instead of the value sent; with a value of 0 on a court whose only stake is still queued, the
   * request changes nothing now and the queued stake applies later. */
  | { readonly kind: "overwritten-by-queued"; readonly index: bigint; readonly finalStake: bigint }
  /** A pending queued set-stake that the simulated execution drops; `becauseOfThis` when it applies without this
   * request. */
  | {
      readonly kind: "queued-dropped";
      readonly index: bigint;
      readonly court: bigint;
      readonly value: bigint;
      readonly by: StakeDrop;
      readonly becauseOfThis: boolean;
    }
  /** Too many pending set-stakes to scan: this account's are not known. */
  | { readonly kind: "queue-unknown" };

export interface StakeCheck {
  readonly ok: boolean;
  /** Set when `ok` is false. */
  readonly blockedBy?: StakeBlock;
  /** The read's phase. */
  readonly phase: number;
  /** Outside the staking phase the contract queues the request. */
  readonly queued: boolean;
  /** Set when `ok`. */
  readonly prediction?: StakePrediction;
  /** Empty when blocked. */
  readonly warnings: readonly StakeWarning[];
}

/** The applied state _setStake works on, for the simulation. */
interface Simulated {
  readonly list: bigint[];
  readonly stakes: Map<bigint, bigint>;
  total: bigint;
}

function appliedState(read: StakingRead): Simulated {
  return {
    list: [...read.applied.courtIds],
    stakes: new Map(read.courts.map((entry) => [entry.court, entry.applied])),
    total: read.applied.stakedTokens,
  };
}

/** KlerosLiquid._setStake in the staking phase (KlerosLiquid.sol:869-891) on `state`, for a court that exists: the
 * check that refuses it, or undefined after applying it. */
function setStake(
  state: Simulated,
  court: bigint,
  value: bigint,
  minStake: bigint,
  balance: bigint,
  maxStakePaths: bigint,
): StakeDrop | undefined {
  if (!(value === 0n || minStake <= value)) return "min";
  const current = state.stakes.get(court) ?? 0n;
  if (!(value === 0n || current > 0n || BigInt(state.list.length) < maxStakePaths)) return "cap";
  const newTotal = state.total - current + value;
  if (!(value === 0n || balance >= newTotal)) return "balance";
  state.total = newTotal;
  if (value === 0n) {
    const at = state.list.indexOf(court);
    if (at !== -1) {
      state.list[at] = state.list.at(-1) as bigint;
      state.list.pop();
    }
  } else if (current === 0n) state.list.push(court);
  state.stakes.set(court, value);
  return undefined;
}

type Item = { readonly court: bigint; readonly value: bigint };

/** Runs `items` in order on a copy of the applied state; undefined when a court's minStake is not in the read. */
function run(read: StakingRead, items: readonly Item[]) {
  const state = appliedState(read);
  const outcomes: (StakeDrop | undefined)[] = [];
  for (const item of items) {
    const minStake = read.courts.find((entry) => entry.court === item.court)?.minStake;
    if (minStake === undefined) return undefined;
    outcomes.push(setStake(state, item.court, item.value, minStake, read.balance, read.maxStakePaths));
  }
  return { state, outcomes };
}

const predictionOf = (drop: StakeDrop | undefined): StakePrediction =>
  drop === undefined ? "applies" : `dropped-by-${drop}`;

/** The request and this account's pending items, in execution order, simulated with and without the request. */
function simulate(
  read: StakingRead,
  own: readonly QueuedStake[],
  request: Item,
  requestFirst: boolean,
): { readonly prediction: StakePrediction; readonly warnings: StakeWarning[] } | undefined {
  const withRequest = run(read, requestFirst ? [request, ...own] : [...own, request]);
  const without = run(read, own);
  if (withRequest === undefined || without === undefined) return undefined;
  const requestAt = requestFirst ? 0 : own.length;
  const ownOutcomes = withRequest.outcomes.filter((_, index) => index !== requestAt);
  const requestDrop = withRequest.outcomes[requestAt];
  const warnings: StakeWarning[] = [];
  if (requestDrop === undefined) {
    const finalStake = withRequest.state.stakes.get(request.court) ?? 0n;
    const later = requestFirst
      ? own.filter((item, index) => item.court === request.court && ownOutcomes[index] === undefined)
      : [];
    const last = later.at(-1);
    if (finalStake !== request.value && last !== undefined)
      warnings.push({ kind: "overwritten-by-queued", index: last.index, finalStake });
  }
  own.forEach((item, index) => {
    const by = ownOutcomes[index];
    if (by !== undefined)
      warnings.push({
        kind: "queued-dropped",
        index: item.index,
        court: item.court,
        value: item.value,
        by,
        becauseOfThis: without.outcomes[index] === undefined,
      });
  });
  return { prediction: predictionOf(requestDrop), warnings };
}

/**
 * The decision for setting this account's stake in `court` to `value` (absolute, PNK wei) on `read` (see the module
 * comment). Never throws: a request outside setStake's ranges, a read without this court or a read whose fields
 * cannot be read (phase -1) is a blocked value.
 */
export function checkStake(read: StakingRead, court: bigint, value: bigint): StakeCheck {
  let phase = -1;
  const blocked = (blockedBy: StakeBlock): StakeCheck => ({
    ok: false,
    blockedBy,
    phase,
    queued: phase !== STAKING_PHASE,
    warnings: [],
  });
  try {
    const readPhase: unknown = read?.phase;
    if (typeof readPhase === "number") phase = readPhase;
    const queued = phase !== STAKING_PHASE;
    if (
      phase < 0 ||
      typeof court !== "bigint" ||
      court < 0n ||
      court > MAX_COURT_ID ||
      typeof value !== "bigint" ||
      value < 0n ||
      value > MAX_STAKE
    )
      return blocked("invalid-request");
    if (read.missingCourts.includes(court)) return blocked("unknown-court");
    const entry = read.courts.find((candidate) => candidate.court === court);
    if (entry === undefined) return blocked("court-not-read");
    const own = read.queue.own;
    const request = { court, value };
    if (!queued) {
      const drop = setStake(appliedState(read), court, value, entry.minStake, read.balance, read.maxStakePaths);
      if (drop !== undefined) return blocked(drop === "min" ? "below-min" : drop);
      const simulated = own === undefined ? undefined : simulate(read, own, request, true);
      return {
        ok: true,
        phase,
        queued,
        prediction: "applies",
        warnings: simulated === undefined ? [{ kind: "queue-unknown" }] : simulated.warnings,
      };
    }
    if (!meetsMinStake(value, entry.minStake)) return blocked("below-min");
    if (value !== 0n && !withinAvailable(value - entry.view, availableToStake(read.balance, read.view.stakedTokens)))
      return blocked("available");
    const simulated = own === undefined ? undefined : simulate(read, own, request, false);
    return simulated === undefined
      ? { ok: true, phase, queued, prediction: "unknown", warnings: [{ kind: "queue-unknown" }] }
      : { ok: true, phase, queued, prediction: simulated.prediction, warnings: simulated.warnings };
  } catch {
    return blocked("invalid-request");
  }
}

export type AmountError =
  /** Not a decimal number: optional "-", digits, at most one ".", at least one digit (what web3's toWei accepts);
   * newStakeFrom: a base that is not a stake (0 to MAX_STAKE). */
  | "invalid-amount"
  /** More than 18 decimals. */
  | "too-many-decimals"
  /** newStakeFrom: the court stake would go below 0 (every change below −MAX_STAKE does). */
  | "negative-stake"
  /** parsePnkAmount: the amount's size is above MAX_STAKE wei; newStakeFrom: the new stake is above MAX_STAKE (more
   * than setStake can carry). */
  | "too-large";

export type AmountResult =
  { readonly ok: true; readonly value: bigint } | { readonly ok: false; readonly error: AmountError };

const DECIMALS = 18;
const WEI_PER_PNK = 10n ** BigInt(DECIMALS);
/** The integer digits of MAX_STAKE in PNK (21): an amount with more integer digits, leading zeros aside, is larger. */
const MAX_WHOLE_DIGITS = (MAX_STAKE / WEI_PER_PNK).toString().length;
const MINUS = 0x2d;
const POINT = 0x2e;
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;

/**
 * A typed PNK amount in wei, exactly (no rounding). Accepted, at any length: an optional "-", then ASCII digits with at
 * most one "." among them and at least one digit, at most 18 digits after the "."; "1." and ".5" are 1 and 0.5, "-0"
 * is 0, leading zeros are read. The amount's size must be at most MAX_STAKE wei (uint128's largest value, the largest
 * stake setStake can carry), in both signs. Errors, checked in this order: "invalid-amount" (any other text),
 * "too-many-decimals", "too-large". Every accepted text has the value web3's toWei gives it (oracle-tested). One pass
 * over the text; BigInt only ever reads at most 21 integer digits and 18 decimals.
 */
export function parsePnkAmount(text: unknown): AmountResult {
  if (typeof text !== "string") return { ok: false, error: "invalid-amount" };
  const isDigit = (index: number): boolean => {
    const code = text.charCodeAt(index);
    return code >= DIGIT_0 && code <= DIGIT_9;
  };
  const negative = text.charCodeAt(0) === MINUS;
  const digitsFrom = negative ? 1 : 0;
  let index = digitsFrom;
  while (index < text.length && text.charCodeAt(index) === DIGIT_0) index++;
  const wholeFrom = index;
  while (index < text.length && isDigit(index)) index++;
  const wholeTo = index;
  let fractionFrom = index;
  if (index < text.length && text.charCodeAt(index) === POINT) {
    index++;
    fractionFrom = index;
    while (index < text.length && isDigit(index)) index++;
  }
  const fractionTo = index;
  if (index !== text.length || (wholeTo === digitsFrom && fractionTo === fractionFrom))
    return { ok: false, error: "invalid-amount" };
  if (fractionTo - fractionFrom > DECIMALS) return { ok: false, error: "too-many-decimals" };
  if (wholeTo - wholeFrom > MAX_WHOLE_DIGITS) return { ok: false, error: "too-large" };
  const whole = BigInt(wholeTo === wholeFrom ? "0" : text.slice(wholeFrom, wholeTo));
  const units = whole * WEI_PER_PNK + BigInt(text.slice(fractionFrom, fractionTo).padEnd(DECIMALS, "0"));
  if (units > MAX_STAKE) return { ok: false, error: "too-large" };
  return { ok: true, value: negative ? -units : units };
}

/**
 * The new absolute court stake from the shown stake (`base` = baseStake; a stake is 0 to MAX_STAKE) and a typed change
 * (negative unstakes), exact to the wei. Leaving the court is the value 0 itself (checkStake(read, court, 0n)), which a
 * typed change reaches only when it is exactly minus the base. A change above MAX_STAKE is "too-large" and one below
 * −MAX_STAKE is "negative-stake", as base + change is for every base.
 */
export function newStakeFrom(base: bigint, deltaText: unknown): AmountResult {
  if (typeof base !== "bigint" || base < 0n || base > MAX_STAKE) return { ok: false, error: "invalid-amount" };
  const delta = parsePnkAmount(deltaText);
  if (!delta.ok)
    return delta.error === "too-large" && typeof deltaText === "string" && deltaText.charCodeAt(0) === MINUS
      ? { ok: false, error: "negative-stake" }
      : delta;
  const value = base + delta.value;
  if (value < 0n) return { ok: false, error: "negative-stake" };
  if (value > MAX_STAKE) return { ok: false, error: "too-large" };
  return { ok: true, value };
}
