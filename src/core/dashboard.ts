import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import { klerosLiquidAbi } from "./abis.ts";
import type { CaseFileSession } from "./binding.ts";
import { loadCaseFile, type CaseFileLoad } from "./casefile.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { readPolicyUri } from "./courts.ts";
import { MAX_TALLY_SEATS, readSeatTally, type SeatTally } from "./decision.ts";
import { MULTICALL3, Period, readAccountVoteSlots, readDispute, readDisputeRounds, type VoteSlot } from "./dispute.ts";
import {
  caseFigures,
  casesCard,
  countRounds,
  ONGOING_CARD_LIMIT,
  ongoingOrder,
  parseDraws,
  parseShifts,
  performancePercent,
  rewardTotals,
  roundPaid,
  roundVerdict,
  seatsBelongTo,
  type CaseFacts,
  type CaseFigures,
  type CasesCard,
  type LastRoundOutcome,
  type RewardTotals,
  type RoundVerdict,
  type Seat,
  type Shift,
} from "./dashboard-rules.ts";
import { isContentAddressed } from "./ipfs.ts";
import { readCourtStake, readJuror } from "./juror.ts";
import { loadPolicy } from "./policy.ts";
import { readDraws, readShifts } from "./subgraph.ts";
import type { VoteAction } from "./vote-state.ts";

/**
 * The dashboard numbers, the My Cases results and the Ongoing Cases card for one account on one chain. The rules
 * are core/dashboard-rules.ts's; this module reads their inputs: the display subgraph's lists (core/subgraph.ts, A10:
 * which cases and seats the account has, and its shifts) and the chain where the subgraph lacks the data, every chain
 * value of one read at one block (eth_blockNumber uncached, then Multicall3 aggregate3 bundles, viem multicall stock).
 *
 * - Session: createDashboardSession(config) once per page session. The latest call names the session's chain and
 *   account (C3-account-switch): a read that comes back after a call named another chain or account, or no valid one,
 *   is `superseded` (drop it); a read that met such a call at one of its steps stays `superseded` when a later call
 *   names its chain and account again. Every result names its chain and EIP-55 account. Reads of the same chain and
 *   account that are in flight at once share one subgraph request series; the Cases card and Ongoing Cases also share
 *   one chain read, which a call joins only before that read asks for its block number. Nothing else is kept between
 *   calls (C8, D-33), except paid rounds (below).
 * - Accounts: a missing account, the zero address or anything that is not an address is `invalid-request` with no read
 *   (P35); so is a chain that is not a Court chain.
 * - Results never throw and keep loading, empty and failure apart (P21, T31#1, D-57): loading is the promise that has
 *   not settled; empty is an `ok` result with no rows; a failure is `error` with its kind: `not-configured` (no display
 *   subgraph, read RPC or contract for the chain), `subgraph-failed` (an HTTP error, a time-out, an answer without
 *   data or without the list, a list past the page limit, a cursor that does not advance: core/subgraph.ts),
 *   `read-failed` (a chain read failed), `inconsistent` (a row that does not parse, a seat or round the chain does not
 *   have, a seat the chain gives to another account, chain answers that disagree with each other). A failure is never
 *   0, an empty list or 0 %.
 * - Voting Performance chain reads: disputes(id) and getDispute(id) of every dispute with a seat round not yet known
 *   to be paid; then, for the disputes with a seat round that can be paid (repartitionsInEachRound[r] >=
 *   votesLengths[r]), the last round's counter and the counters of those rounds (getVoteCounter where numberOfChoices
 *   <= 512; above, the seat tally of the round, core/decision.ts readSeatTally, MAX_TALLY_SEATS: more seats is
 *   `unreadable`, never a guess) and getVote of the account's seats in those rounds. A counter must hold
 *   numberOfChoices + 1 counts and, like a seat tally, as many votes as votesInEachRound. A paid round never changes:
 *   its verdict is kept for the page session per chain, account, dispute and round (with the seats it was read for),
 *   at most PAID_ROUNDS_KEPT, the least recently used dropped first.
 * - Cases card and Ongoing Cases share one read: disputes(id) of every case, then getDispute(id) of the cases not in
 *   the execution period with courts(c).hiddenVotes and getSubcourt(c).timesPerPeriod of their courts, then getVote of
 *   the account's current-round seats in the commit and vote periods; both cards judge every one of those seats. The
 *   Ongoing result holds only the cards shown (ONGOING_CARD_LIMIT) and the open count; titles come from
 *   loadOngoingTitle, for those cards only (C17), through core/casefile.ts loadCaseFile in the card context (S-B-bind;
 *   the card budget of core/binding.ts).
 * - Case results (D-40): My Cases cards from the subgraph lists and disputes(id) + getDispute(id) of every case; the
 *   case header from the chain's seats (readAccountVoteSlots "all") at one block and the subgraph's shifts. A dispute
 *   with more than CASE_HEADER_SLOT_LIMIT vote slots over its rounds gives the header `unreadable` (too-many-seats)
 *   and no getVote is read.
 * - Courts card (master courts-list-card.js, court-list-item.js; P27): getJuror's courts (core/juror.ts readJuror),
 *   then per court policies(id) with its policy file (core/policy.ts loadPolicy, abandoned after
 *   DASHBOARD_POLICY_TIMEOUT_MS) and stakeOf(account, id), each with its own result.
 * Time limits: subgraph requests SUBGRAPH_TIMEOUT_MS each (core/subgraph.ts); chain requests the read transport's
 * (viem http: 10 s per request); an Ongoing title load DASHBOARD_TITLE_TIMEOUT_MS (then `unavailable`; the case file
 * GET it started is not cancelled); policy files DASHBOARD_POLICY_TIMEOUT_MS.
 *
 * Exports and the screens that use them:
 * - createDashboardSession, DashboardSession: one per page session (Dashboard 04, My Cases 06.1-06.2, case page 06.4).
 * - readRewards, RewardsResult: Coherence Rewards card totals (04.3).
 * - readVotingPerformance, VotingPerformanceResult: Voting Performance card (04.6, D-39).
 * - readCasesCard, CasesCardResult: Cases card counts and Next voting deadline (04.5, D-38).
 * - readOngoingCases, OngoingResult, OngoingCard, loadOngoingTitle, OngoingTitleResult: Ongoing Cases card (04.7,
 *   D-48, P36).
 * - readCaseResults, CaseResultsResult, CaseResult: My Cases cards' Coherence Reward and Stake locked, or the result
 *   or "Payout pending" in the execution period (06.2, D-40).
 * - readCaseHeader, CaseHeaderResult: the case header's locked PNK, or its result or "Payout pending" (06.4, D-40).
 * - readCourtsCard, CourtsCardResult, CourtsCardRow, CourtName: Courts card (04.4, P27, P28).
 * - DashboardFailure, DashboardErrorKind, PAID_ROUNDS_KEPT, DASHBOARD_POLICY_TIMEOUT_MS, DASHBOARD_TITLE_TIMEOUT_MS:
 *   their values and bounds.
 * - CASE_HEADER_SLOT_LIMIT: the case header's bound (internal to core; the tests read it).
 * - Kept: also core/notifications.ts's session verdicts (internal to core).
 */

/** Paid-round verdicts a session keeps (T09#5). */
export const PAID_ROUNDS_KEPT = 4096;

/** Vote slots, over every round, the case header reads at most; more is `unreadable`. */
export const CASE_HEADER_SLOT_LIMIT = 4096;

/** Time limit of one policy file load for the Courts card (T01#8). */
export const DASHBOARD_POLICY_TIMEOUT_MS = 20_000;

/** Time limit of one Ongoing Cases title load (T01#8): above core/casefile.ts's 120 s retry window and its last
 * attempt, so a load that ends inside the window keeps its own result. */
export const DASHBOARD_TITLE_TIMEOUT_MS = 180_000;

/** Master's MAX_TALLYABLE_CHOICES (case-round-history.js:32-38): getVoteCounter is not called above it. */
const MAX_COUNTER_CHOICES = 512n;

export type DashboardErrorKind = "not-configured" | "subgraph-failed" | "read-failed" | "inconsistent";

export type DashboardFailure =
  /** Not a Court chain, or no personal address (missing, zero address, not an address), or a malformed dispute id. */
  | { readonly status: "error"; readonly kind: "invalid-request" }
  | {
      readonly status: "error";
      readonly kind: DashboardErrorKind;
      readonly chainId: CourtChainId;
      readonly account: Address;
    }
  /** A later call named another chain or account: drop this answer. */
  | { readonly status: "superseded"; readonly chainId: CourtChainId; readonly account: Address };

interface Named {
  readonly chainId: CourtChainId;
  readonly account: Address;
}

export type RewardsResult = ({ readonly status: "ok" } & Named & RewardTotals) | DashboardFailure;

export type VotingPerformanceResult =
  | ({
      readonly status: "ok";
      readonly blockNumber: bigint;
      /** Paid rounds the account held seats in (before the switch). */
      readonly paidRounds: number;
      /** Paid rounds where no seat of the account voted (never coherent): countedRounds without them is the figure
       * with COUNT_UNVOTED_ROUNDS false. */
      readonly unvotedRounds: number;
      readonly coherentRounds: number;
      /** Rounds the figure counts (COUNT_UNVOTED_ROUNDS); 0 = nothing to show yet. */
      readonly countedRounds: number;
      /** performancePercent: master's arithmetic; 0 when nothing is counted. */
      readonly percent: number;
    } & Named)
  /** A dispute above 512 choices whose round has more than MAX_TALLY_SEATS seats. */
  | ({ readonly status: "unreadable"; readonly reason: "too-many-seats" } & Named)
  | DashboardFailure;

export type CasesCardResult =
  ({ readonly status: "ok"; readonly blockNumber: bigint; readonly card: CasesCard } & Named) | DashboardFailure;

/** One Ongoing Cases card (frozen; loadOngoingTitle takes only cards this session returned). */
export interface OngoingCard extends Named {
  readonly disputeId: bigint;
  readonly period: number;
  /** Master's status line: `voting`, `appealed` or `pending` (core/dashboard-rules.ts OngoingEntry). */
  readonly stage: "voting" | "appealed" | "pending";
  /** The step the account must take now (D-48); null when there is none. */
  readonly action: VoteAction | null;
  /** The current period's deadline, ms; null when the court has no length for it. */
  readonly deadlineMs: number | null;
  /** disputes(id).arbitrated and ruled at the read's block: the case file is loaded with these. */
  readonly dispute: { readonly arbitrated: Address; readonly ruled: boolean };
}

export type OngoingResult =
  | ({
      readonly status: "ok";
      readonly blockNumber: bigint;
      /** Cases of the account not in the execution period (D-48 count). */
      readonly openCount: number;
      /** The first ONGOING_CARD_LIMIT in D-48 order; the My Cases link goes with openCount > cards.length. */
      readonly cards: readonly OngoingCard[];
    } & Named)
  | DashboardFailure;

export type OngoingTitleResult =
  | ({
      readonly status: "ok";
      readonly disputeId: bigint;
      /** The case file's `title` when it is a string (the tamper notice's when `load.fallback` is set). */
      readonly title: string | undefined;
      /** loadCaseFile's result: its status (verified, mismatch, no-pointer, unverifiable) and fallback. */
      readonly load: CaseFileLoad;
    } & Named)
  /** `invalid-request`: not a card of this session's Ongoing results; `not-configured`: loadCaseFile cannot load one
   * on this config (no case file service, gateway, KlerosLiquid address or read RPC); `unavailable`: the load did not
   * end within DASHBOARD_TITLE_TIMEOUT_MS (retry). */
  | { readonly status: "error"; readonly kind: "invalid-request" }
  | ({ readonly status: "error"; readonly kind: "not-configured" | "unavailable" } & Named)
  | { readonly status: "superseded"; readonly chainId: CourtChainId; readonly account: Address };

export interface CaseResult {
  readonly disputeId: bigint;
  readonly period: number;
  readonly figures: CaseFigures;
}

export type CaseResultsResult =
  | ({
      readonly status: "ok";
      readonly blockNumber: bigint;
      /** One per case the account was drawn in, ascending case number. */
      readonly cases: readonly CaseResult[];
    } & Named)
  | DashboardFailure;

export type CaseHeaderResult =
  | ({
      readonly status: "ok";
      readonly disputeId: bigint;
      readonly blockNumber: bigint;
      readonly period: number;
      /** The account's seats in the dispute, every round, from the chain. */
      readonly seats: number;
      /** `estimate` before the execution period (its atStake is the header's locked PNK). */
      readonly figures: CaseFigures;
    } & Named)
  /** The dispute has more than CASE_HEADER_SLOT_LIMIT vote slots over its rounds: its seats are not read. */
  | ({ readonly status: "unreadable"; readonly reason: "too-many-seats"; readonly disputeId: bigint } & Named)
  | DashboardFailure;

/** P27: `named`; `nameless` (no policy, or no usable name: "Court #N"); `invalid` (a policy URI that is not
 * content-addressed, or a policy file that is not an object or whose name is not text); `unavailable` (the policy URI
 * or file could not be read in time: retry). */
export type CourtName =
  | { readonly status: "named"; readonly name: string }
  | { readonly status: "nameless" }
  | { readonly status: "invalid"; readonly reason: "not-content-addressed" | "malformed" }
  | { readonly status: "unavailable" };

export interface CourtsCardRow {
  readonly courtId: bigint;
  readonly name: CourtName;
  /** stakeOf(account, courtId), PNK wei (stPNK on Gnosis, P28). */
  readonly stake: { readonly status: "ok"; readonly value: bigint } | { readonly status: "error" };
}

export type CourtsCardResult =
  | ({
      readonly status: "ok";
      /** getJuror's courts in slot order; empty = not staked in any court. */
      readonly courts: readonly CourtsCardRow[];
    } & Named)
  | DashboardFailure;

export interface DashboardSession {
  readRewards(chainId: unknown, account: unknown): Promise<RewardsResult>;
  readVotingPerformance(chainId: unknown, account: unknown): Promise<VotingPerformanceResult>;
  readCasesCard(chainId: unknown, account: unknown): Promise<CasesCardResult>;
  readOngoingCases(chainId: unknown, account: unknown): Promise<OngoingResult>;
  loadOngoingTitle(caseFiles: CaseFileSession, card: OngoingCard): Promise<OngoingTitleResult>;
  readCaseResults(chainId: unknown, account: unknown): Promise<CaseResultsResult>;
  readCaseHeader(chainId: unknown, account: unknown, disputeId: unknown): Promise<CaseHeaderResult>;
  readCourtsCard(chainId: unknown, account: unknown): Promise<CourtsCardResult>;
}

// ---------------------------------------------------------------------------------------------------------------

interface Subject extends Named {
  readonly key: string;
}

const INVALID: DashboardFailure = { status: "error", kind: "invalid-request" };

/** A step that ends a read with this failure; `superseded`: the read saw a later call name another chain or account. */
class Stop {
  readonly kind: DashboardErrorKind | "unreadable" | "superseded";
  constructor(kind: DashboardErrorKind | "unreadable" | "superseded") {
    this.kind = kind;
  }
}

type Step<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly stop: Stop };

const MAX_UINT256 = (1n << 256n) - 1n;

/** Seats grouped by dispute, then round: vote ids in ascending order. */
type SeatMap = Map<bigint, Map<bigint, bigint[]>>;

function groupSeats(seats: readonly Seat[]): SeatMap {
  const map: SeatMap = new Map();
  for (const seat of seats) {
    const rounds = map.get(seat.disputeId) ?? new Map<bigint, bigint[]>();
    map.set(seat.disputeId, rounds);
    const ids = rounds.get(seat.appeal) ?? [];
    rounds.set(seat.appeal, ids);
    ids.push(seat.voteId);
  }
  for (const rounds of map.values()) for (const ids of rounds.values()) ids.sort((a, b) => (a < b ? -1 : 1));
  return map;
}

/** A bounded map, the least recently used entry dropped first. */
export class Kept<V> {
  private readonly entries = new Map<string, V>();
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }
  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }
}

interface KeptRound {
  /** The vote ids the verdict was read for. */
  readonly voteIds: string;
  readonly verdict: RoundVerdict;
}

type DisputeTuple = readonly [bigint, Address, bigint, number, bigint, bigint, bigint, boolean];
type RoundsTuple = readonly [
  readonly bigint[],
  readonly bigint[],
  readonly bigint[],
  readonly bigint[],
  readonly bigint[],
  readonly bigint[],
];
type VoteTuple = readonly [Address, Hex, bigint, boolean];
type CounterTuple = readonly [bigint, readonly bigint[], boolean];
type CourtTuple = readonly [bigint, boolean, bigint, bigint, bigint, bigint];
type SubcourtTuple = readonly [readonly bigint[], readonly [bigint, bigint, bigint, bigint]];

type LiquidCall =
  | { readonly functionName: "disputes" | "getDispute"; readonly args: readonly [bigint] }
  | { readonly functionName: "getVote"; readonly args: readonly [bigint, bigint, bigint] }
  | { readonly functionName: "getVoteCounter"; readonly args: readonly [bigint, bigint] }
  | { readonly functionName: "courts" | "getSubcourt"; readonly args: readonly [bigint] };

interface DisputeState {
  readonly subcourtID: bigint;
  readonly arbitrated: Address;
  readonly numberOfChoices: bigint;
  readonly period: number;
  readonly lastPeriodChange: bigint;
  readonly drawsInRound: bigint;
  readonly ruled: boolean;
}

interface RoundsState {
  readonly votesLengths: readonly bigint[];
  readonly tokensAtStakePerJuror: readonly bigint[];
  readonly totalFeesForJurors: readonly bigint[];
  readonly votesInEachRound: readonly bigint[];
  readonly repartitionsInEachRound: readonly bigint[];
}

const disputeState = ([
  subcourtID,
  arbitrated,
  numberOfChoices,
  period,
  lastPeriodChange,
  drawsInRound,
  ,
  ruled,
]: DisputeTuple): DisputeState => ({
  subcourtID,
  arbitrated,
  numberOfChoices,
  period,
  lastPeriodChange,
  drawsInRound,
  ruled,
});

const roundsState = ([
  votesLengths,
  tokensAtStakePerJuror,
  totalFeesForJurors,
  votesInEachRound,
  repartitionsInEachRound,
]: RoundsTuple): RoundsState => {
  const n = votesLengths.length;
  if (
    n === 0 ||
    tokensAtStakePerJuror.length !== n ||
    totalFeesForJurors.length !== n ||
    votesInEachRound.length !== n ||
    repartitionsInEachRound.length !== n
  )
    throw new Stop("inconsistent");
  return { votesLengths, tokensAtStakePerJuror, totalFeesForJurors, votesInEachRound, repartitionsInEachRound };
};

/** Every seat of `rounds` exists in getDispute's rounds (round index and vote id inside votesLengths). */
function seatsInRange(rounds: ReadonlyMap<bigint, readonly bigint[]>, votesLengths: readonly bigint[]): boolean {
  for (const [round, ids] of rounds) {
    const length = round < BigInt(votesLengths.length) ? votesLengths[Number(round)] : undefined;
    if (length === undefined || ids.some((id) => id >= length)) return false;
  }
  return true;
}

/** `paidRoundsKept`: the paid-round bound, a non-negative integer (anything else: PAID_ROUNDS_KEPT). */
export function createDashboardSession(
  config: CourtConfig,
  options: { readonly paidRoundsKept?: number } = {},
): DashboardSession {
  let current: string | null = null;
  const flights = new Map<string, Promise<Step<unknown>>>();
  const limit = options.paidRoundsKept;
  const paid = new Kept<KeptRound>(
    Number.isSafeInteger(limit) && (limit as number) >= 0 ? (limit as number) : PAID_ROUNDS_KEPT,
  );
  const issued = new WeakSet<object>();

  /** Names the session's chain and account; undefined (and nothing named) for an invalid pair. */
  function begin(chainId: unknown, account: unknown): Subject | undefined {
    if (
      typeof chainId !== "number" ||
      !isCourtChainId(chainId) ||
      typeof account !== "string" ||
      !isAddress(account, { strict: false }) ||
      isAddressEqual(account, zeroAddress)
    ) {
      current = null;
      return undefined;
    }
    const address = getAddress(account);
    const key = `${chainId}:${address}`;
    current = key;
    return { chainId, account: address, key };
  }

  const stale = (subject: Subject) => current !== subject.key;
  const superseded = (subject: Subject) =>
    ({ status: "superseded", chainId: subject.chainId, account: subject.account }) as const;
  const failure = (subject: Subject, kind: DashboardErrorKind) =>
    ({ status: "error", kind, chainId: subject.chainId, account: subject.account }) as const;

  /** The result, or `superseded` when a later call named another chain or account. */
  function settle<R>(subject: Subject, result: R): R | ReturnType<typeof superseded> {
    return stale(subject) ? superseded(subject) : result;
  }

  function stopped(subject: Subject, error: unknown) {
    if (stale(subject) || (error instanceof Stop && error.kind === "superseded")) return superseded(subject);
    const kind = error instanceof Stop ? error.kind : "read-failed";
    return failure(subject, kind === "unreadable" || kind === "superseded" ? "read-failed" : kind);
  }

  /** Throws Stop("not-configured") when the chain has no read RPC or KlerosLiquid address. */
  function chainConfigured(subject: Subject): void {
    try {
      contractAddress(config, subject.chainId, "klerosLiquid");
      readClient(config, subject.chainId);
    } catch {
      throw new Stop("not-configured");
    }
  }

  /** Joins the read in flight for `key`, or starts one; once `start` calls `close`, later calls start their own. */
  function share<T>(key: string, start: (close: () => void) => Promise<Step<T>>): Promise<Step<T>> {
    const existing = flights.get(key) as Promise<Step<T>> | undefined;
    if (existing !== undefined) return existing;
    const close = () => {
      if (flights.get(key) === flight) flights.delete(key);
    };
    const flight: Promise<Step<T>> = start(close)
      .catch(() => ({ ok: false, stop: new Stop("subgraph-failed") }) as const)
      .finally(close);
    flights.set(key, flight);
    return flight;
  }

  /** The account's seats from the display subgraph (shared while in flight). */
  async function seatsOf(subject: Subject): Promise<Seat[]> {
    if (!config.displaySubgraphUrls?.[subject.chainId]) throw new Stop("not-configured");
    const step = await share<Seat[]>(`draws:${subject.key}`, async () => {
      let rows: unknown;
      try {
        rows = await readDraws(config, subject.chainId, subject.account);
      } catch {
        return { ok: false, stop: new Stop("subgraph-failed") };
      }
      const seats = parseDraws(rows, subject.account);
      return seats === undefined ? { ok: false, stop: new Stop("inconsistent") } : { ok: true, value: seats };
    });
    if (!step.ok) throw step.stop;
    if (stale(subject)) throw new Stop("superseded");
    return step.value;
  }

  /** The account's shifts from the display subgraph (shared while in flight). */
  async function shiftsOf(subject: Subject): Promise<Shift[]> {
    if (!config.displaySubgraphUrls?.[subject.chainId]) throw new Stop("not-configured");
    const step = await share<Shift[]>(`shifts:${subject.key}`, async () => {
      let rows: unknown;
      try {
        rows = await readShifts(config, subject.chainId, subject.account);
      } catch {
        return { ok: false, stop: new Stop("subgraph-failed") };
      }
      const shifts = parseShifts(rows, subject.account);
      return shifts === undefined ? { ok: false, stop: new Stop("inconsistent") } : { ok: true, value: shifts };
    });
    if (!step.ok) throw step.stop;
    if (stale(subject)) throw new Stop("superseded");
    return step.value;
  }

  async function head(subject: Subject): Promise<bigint> {
    try {
      return await readClient(config, subject.chainId).getBlockNumber({ cacheTime: 0 });
    } catch {
      throw new Stop("read-failed");
    }
  }

  /** KlerosLiquid calls in Multicall3 bundles at one block; any failed call or request fails the read. */
  async function bundle(subject: Subject, calls: readonly LiquidCall[], blockNumber: bigint): Promise<unknown[]> {
    if (calls.length === 0) return [];
    if (stale(subject)) throw new Stop("superseded");
    const address = contractAddress(config, subject.chainId, "klerosLiquid");
    try {
      return (await readClient(config, subject.chainId).multicall({
        contracts: calls.map((call) => ({ address, abi: klerosLiquidAbi, ...call })) as never,
        allowFailure: false,
        blockNumber,
        multicallAddress: MULTICALL3[subject.chainId],
      })) as unknown[];
    } catch {
      throw new Stop("read-failed");
    }
  }

  /** disputes(id) and, when `withRounds`, getDispute(id) of each dispute, at one block. */
  async function disputesAt(
    subject: Subject,
    ids: readonly bigint[],
    blockNumber: bigint,
    withRounds: (state: DisputeState) => boolean,
  ): Promise<Map<bigint, { state: DisputeState; rounds?: RoundsState }>> {
    const states = await bundle(
      subject,
      ids.map((id) => ({ functionName: "disputes", args: [id] }) as const),
      blockNumber,
    );
    const result = new Map<bigint, { state: DisputeState; rounds?: RoundsState }>();
    ids.forEach((id, index) => result.set(id, { state: disputeState(states[index] as DisputeTuple) }));
    const roundIds = ids.filter((id) => withRounds((result.get(id) as { state: DisputeState }).state));
    const rounds = await bundle(
      subject,
      roundIds.map((id) => ({ functionName: "getDispute", args: [id] }) as const),
      blockNumber,
    );
    roundIds.forEach((id, index) => {
      const entry = result.get(id) as { state: DisputeState };
      result.set(id, { state: entry.state, rounds: roundsState(rounds[index] as RoundsTuple) });
    });
    return result;
  }

  // ---- Coherence Rewards ----------------------------------------------------------------------------------------

  async function readRewards(chainId: unknown, account: unknown): Promise<RewardsResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    try {
      const shifts = await shiftsOf(subject);
      return settle(subject, {
        status: "ok",
        chainId: subject.chainId,
        account: subject.account,
        ...rewardTotals(shifts),
      });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  // ---- Voting Performance -----------------------------------------------------------------------------------------

  const keptKey = (subject: Subject, disputeId: bigint, round: bigint) => `${subject.key}:${disputeId}:${round}`;

  async function readVotingPerformance(chainId: unknown, account: unknown): Promise<VotingPerformanceResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    try {
      chainConfigured(subject);
      const seats = groupSeats(await seatsOf(subject));
      const blockNumber = await head(subject);
      const verdicts: RoundVerdict[] = [];
      const toRead = new Map<bigint, Map<bigint, bigint[]>>();
      for (const [disputeId, rounds] of seats)
        for (const [round, ids] of rounds) {
          const kept = paid.get(keptKey(subject, disputeId, round));
          if (kept !== undefined && kept.voteIds === ids.join(",")) verdicts.push(kept.verdict);
          else {
            const open = toRead.get(disputeId) ?? new Map<bigint, bigint[]>();
            toRead.set(disputeId, open.set(round, ids));
          }
        }
      const read = await roundVerdicts(subject, toRead, blockNumber);
      if (read === "too-many-seats")
        return settle(subject, {
          status: "unreadable",
          reason: "too-many-seats",
          chainId: subject.chainId,
          account: subject.account,
        });
      verdicts.push(...read);
      const count = countRounds(verdicts);
      return settle(subject, {
        status: "ok",
        chainId: subject.chainId,
        account: subject.account,
        blockNumber,
        paidRounds: verdicts.length,
        unvotedRounds: verdicts.filter((verdict) => !verdict.voted).length,
        ...count,
        percent: performancePercent(count.coherentRounds, count.countedRounds),
      });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  /** The verdicts of the paid rounds among `toRead`, read at `blockNumber`; kept for the session. */
  async function roundVerdicts(
    subject: Subject,
    toRead: ReadonlyMap<bigint, ReadonlyMap<bigint, readonly bigint[]>>,
    blockNumber: bigint,
  ): Promise<RoundVerdict[] | "too-many-seats"> {
    const ids = [...toRead.keys()];
    const disputes = await disputesAt(subject, ids, blockNumber, () => true);

    interface Plan {
      readonly disputeId: bigint;
      readonly state: DisputeState;
      readonly rounds: RoundsState;
      readonly last: bigint;
      /** The account's rounds that can be paid, with their vote ids. */
      readonly candidates: readonly (readonly [bigint, readonly bigint[]])[];
      /** Rounds whose votes for the winning choice decide whether they are paid (one pass or two). */
      readonly needWinnerVotes: readonly bigint[];
    }
    const plans: Plan[] = [];
    for (const disputeId of ids) {
      const { state, rounds } = disputes.get(disputeId) as { state: DisputeState; rounds: RoundsState };
      const mine = toRead.get(disputeId) as ReadonlyMap<bigint, readonly bigint[]>;
      if (!seatsInRange(mine, rounds.votesLengths)) throw new Stop("inconsistent");
      const candidates = [...mine].filter(([round]) => {
        const index = Number(round);
        return (rounds.repartitionsInEachRound[index] as bigint) >= (rounds.votesLengths[index] as bigint);
      });
      if (candidates.length === 0) continue;
      const last = BigInt(rounds.votesLengths.length - 1);
      const needWinnerVotes = candidates
        .map(([round]) => round)
        .filter((round) => {
          const index = Number(round);
          return (
            round !== last &&
            (rounds.repartitionsInEachRound[index] as bigint) < 2n * (rounds.votesLengths[index] as bigint)
          );
        });
      plans.push({ disputeId, state, rounds, last, candidates, needWinnerVotes });
    }

    // Above 512 choices a round past MAX_TALLY_SEATS seats cannot be tallied: nothing more is read.
    for (const plan of plans)
      if (
        plan.state.numberOfChoices > MAX_COUNTER_CHOICES &&
        [plan.last, ...plan.needWinnerVotes].some(
          (round) => (plan.rounds.votesLengths[Number(round)] as bigint) > BigInt(MAX_TALLY_SEATS),
        )
      )
        return "too-many-seats";

    // Counters (<= 512 choices) and the account's seats in one bundle; seat tallies (above 512) at the same block.
    const calls: LiquidCall[] = [];
    const tallies: Promise<void>[] = [];
    const counters = new Map<string, { tied: boolean; winningChoice: bigint; votesFor: (choice: bigint) => bigint }>();
    const counterSlots: { key: string; disputeId: bigint; round: bigint; plan: Plan; index: number }[] = [];
    const seatSlots: { disputeId: bigint; round: bigint; index: number }[] = [];
    let tooManySeats = false;
    for (const plan of plans) {
      const rounds = [plan.last, ...plan.needWinnerVotes];
      for (const round of rounds) {
        const key = `${plan.disputeId}:${round}`;
        if (plan.state.numberOfChoices <= MAX_COUNTER_CHOICES) {
          counterSlots.push({ key, disputeId: plan.disputeId, round, plan, index: calls.length });
          calls.push({ functionName: "getVoteCounter", args: [plan.disputeId, round] });
        } else
          tallies.push(
            readSeatTally(
              config,
              subject.chainId,
              plan.disputeId,
              round,
              plan.rounds.votesLengths[Number(round)] as bigint,
              { blockNumber },
            ).then((result) => {
              if (result.status === "unreadable") {
                tooManySeats = true;
                return;
              }
              if (result.status !== "ok") throw new Stop("read-failed");
              if (result.tally.votes !== plan.rounds.votesInEachRound[Number(round)]) throw new Stop("inconsistent");
              counters.set(key, fromTally(result.tally));
            }),
          );
      }
      for (const [round, voteIds] of plan.candidates)
        for (const voteId of voteIds) {
          seatSlots.push({ disputeId: plan.disputeId, round, index: calls.length });
          calls.push({ functionName: "getVote", args: [plan.disputeId, round, voteId] });
        }
    }
    const [results] = await Promise.all([bundle(subject, calls, blockNumber), Promise.all(tallies)]);
    if (tooManySeats) return "too-many-seats";
    for (const slot of counterSlots) {
      const [winningChoice, counts, tied] = results[slot.index] as CounterTuple;
      const total = counts.reduce((sum, count) => sum + count, 0n);
      if (
        BigInt(counts.length) !== slot.plan.state.numberOfChoices + 1n ||
        total !== slot.plan.rounds.votesInEachRound[Number(slot.round)]
      )
        throw new Stop("inconsistent");
      counters.set(slot.key, {
        tied,
        winningChoice,
        votesFor: (choice) => (choice < BigInt(counts.length) ? (counts[Number(choice)] as bigint) : 0n),
      });
    }
    const seatVotes = new Map<string, { account: Address; voted: boolean; choice: bigint }[]>();
    for (const slot of seatSlots) {
      const [account, , choice, voted] = results[slot.index] as VoteTuple;
      const key = `${slot.disputeId}:${slot.round}`;
      seatVotes.set(key, [...(seatVotes.get(key) ?? []), { account, voted, choice }]);
    }

    const verdicts: RoundVerdict[] = [];
    for (const plan of plans) {
      const lastCounter = counters.get(`${plan.disputeId}:${plan.last}`);
      if (lastCounter === undefined) throw new Stop("read-failed");
      const last: LastRoundOutcome = { tied: lastCounter.tied, winningChoice: lastCounter.winningChoice };
      for (const [round, voteIds] of plan.candidates) {
        const index = Number(round);
        const counter = round === plan.last ? lastCounter : counters.get(`${plan.disputeId}:${round}`);
        const winnerVotes = counter === undefined ? 0n : counter.votesFor(last.winningChoice);
        const repartitions = plan.rounds.repartitionsInEachRound[index] as bigint;
        const length = plan.rounds.votesLengths[index] as bigint;
        if (counter === undefined && repartitions < 2n * length) throw new Stop("read-failed");
        if (!roundPaid(repartitions, length, last, winnerVotes)) continue;
        const votes = seatVotes.get(`${plan.disputeId}:${round}`) ?? [];
        if (votes.length !== voteIds.length || !seatsBelongTo(votes, subject.account)) throw new Stop("inconsistent");
        const verdict = roundVerdict(votes, last);
        if (verdict === undefined) throw new Stop("inconsistent");
        paid.set(keptKey(subject, plan.disputeId, round), { voteIds: voteIds.join(","), verdict });
        verdicts.push(verdict);
      }
    }
    return verdicts;
  }

  // ---- Cases card and Ongoing Cases -------------------------------------------------------------------------------

  /** `close` is called before the block number is asked: no call joins the read after that. */
  async function caseFacts(subject: Subject, close: () => void): Promise<{ blockNumber: bigint; cases: CaseFacts[] }> {
    chainConfigured(subject);
    const list = await seatsOf(subject);
    const seats = groupSeats(list);
    close();
    const blockNumber = await head(subject);
    const ids = [...seats.keys()];
    const disputes = await disputesAt(subject, ids, blockNumber, (state) => state.period !== Period.execution);
    const courts = [
      ...new Set(
        [...disputes.values()].filter((entry) => entry.rounds !== undefined).map((entry) => entry.state.subcourtID),
      ),
    ];
    const courtResults = await bundle(
      subject,
      courts.flatMap((court) => [
        { functionName: "courts", args: [court] } as const,
        { functionName: "getSubcourt", args: [court] } as const,
      ]),
      blockNumber,
    );
    const courtFacts = new Map(
      courts.map((court, index) => {
        const params = courtResults[2 * index] as CourtTuple;
        const subcourt = courtResults[2 * index + 1] as SubcourtTuple;
        return [court, { hiddenVotes: params[1], timesPerPeriod: subcourt[1] }] as const;
      }),
    );
    const voteCalls: LiquidCall[] = [];
    const voteOwners: bigint[] = [];
    const roundOf = new Map<bigint, bigint>();
    for (const [disputeId, entry] of disputes) {
      if (entry.rounds === undefined) continue;
      const mine = seats.get(disputeId) as Map<bigint, bigint[]>;
      if (!seatsInRange(mine, entry.rounds.votesLengths)) throw new Stop("inconsistent");
      const round = BigInt(entry.rounds.votesLengths.length - 1);
      roundOf.set(disputeId, round);
      if (entry.state.period !== Period.commit && entry.state.period !== Period.vote) continue;
      for (const voteId of mine.get(round) ?? []) {
        voteOwners.push(disputeId);
        voteCalls.push({ functionName: "getVote", args: [disputeId, round, voteId] });
      }
    }
    const votes = await bundle(subject, voteCalls, blockNumber);
    const seatsByDispute = new Map<bigint, VoteSlot[]>();
    voteCalls.forEach((call, index) => {
      const [, appeal, voteID] = call.args as readonly [bigint, bigint, bigint];
      const [account, commit, choice, voted] = votes[index] as VoteTuple;
      const disputeId = voteOwners[index] as bigint;
      seatsByDispute.set(disputeId, [
        ...(seatsByDispute.get(disputeId) ?? []),
        { appeal, voteID, account, commit, choice, voted },
      ]);
    });
    const cases: CaseFacts[] = ids.map((disputeId) => {
      const { state, rounds } = disputes.get(disputeId) as { state: DisputeState; rounds?: RoundsState };
      if (rounds === undefined) return { disputeId, period: Period.execution };
      const round = roundOf.get(disputeId) as bigint;
      const court = courtFacts.get(state.subcourtID) as { hiddenVotes: boolean; timesPerPeriod: CaseTimes };
      const mine = seatsByDispute.get(disputeId) ?? [];
      if (!seatsBelongTo(mine, subject.account)) throw new Stop("inconsistent");
      return {
        disputeId,
        period: state.period,
        lastPeriodChange: state.lastPeriodChange,
        subcourtID: state.subcourtID,
        arbitrated: state.arbitrated,
        numberOfChoices: state.numberOfChoices,
        drawsInRound: state.drawsInRound,
        ruled: state.ruled,
        round,
        roundSize: rounds.votesLengths[Number(round)] as bigint,
        hiddenVotes: court.hiddenVotes,
        timesPerPeriod: court.timesPerPeriod,
        seats: mine,
      };
    });
    return { blockNumber, cases };
  }

  function sharedCaseFacts(subject: Subject): Promise<Step<{ blockNumber: bigint; cases: CaseFacts[] }>> {
    return share(`cases:${subject.key}`, async (close) => {
      try {
        return { ok: true, value: await caseFacts(subject, close) };
      } catch (error) {
        close();
        return { ok: false, stop: error instanceof Stop ? error : new Stop("read-failed") };
      }
    });
  }

  async function readCasesCard(chainId: unknown, account: unknown): Promise<CasesCardResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    try {
      const step = await sharedCaseFacts(subject);
      if (!step.ok) throw step.stop;
      return settle(subject, {
        status: "ok",
        chainId: subject.chainId,
        account: subject.account,
        blockNumber: step.value.blockNumber,
        card: casesCard(step.value.cases),
      });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  async function readOngoingCases(chainId: unknown, account: unknown): Promise<OngoingResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    try {
      const step = await sharedCaseFacts(subject);
      if (!step.ok) throw step.stop;
      const { blockNumber, cases } = step.value;
      const entries = ongoingOrder(cases, { chainId: subject.chainId, account: subject.account, blockNumber });
      const cards = entries.slice(0, ONGOING_CARD_LIMIT).map((entry) => {
        const card: OngoingCard = Object.freeze({
          chainId: subject.chainId,
          account: subject.account,
          disputeId: entry.facts.disputeId,
          period: entry.facts.period,
          stage: entry.stage,
          action: entry.action,
          deadlineMs: entry.deadlineMs,
          dispute: Object.freeze({ arbitrated: entry.facts.arbitrated, ruled: entry.facts.ruled }),
        });
        issued.add(card);
        return card;
      });
      return settle(subject, {
        status: "ok",
        chainId: subject.chainId,
        account: subject.account,
        blockNumber,
        openCount: entries.length,
        cards,
      });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  async function loadOngoingTitle(caseFiles: CaseFileSession, card: OngoingCard): Promise<OngoingTitleResult> {
    if (typeof card !== "object" || card === null || !issued.has(card)) return INVALID as OngoingTitleResult;
    const subject: Subject = { chainId: card.chainId, account: card.account, key: `${card.chainId}:${card.account}` };
    if (stale(subject)) return superseded(subject);
    let load: CaseFileLoad | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      load = await Promise.race([
        loadCaseFile(config, caseFiles, {
          chainId: card.chainId,
          disputeId: card.disputeId,
          dispute: card.dispute,
          context: "card",
        }),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), DASHBOARD_TITLE_TIMEOUT_MS);
        }),
      ]);
    } catch {
      return settle(subject, {
        status: "error",
        kind: "not-configured",
        chainId: subject.chainId,
        account: subject.account,
      });
    } finally {
      clearTimeout(timer);
    }
    if (load === undefined)
      return settle(subject, {
        status: "error",
        kind: "unavailable",
        chainId: subject.chainId,
        account: subject.account,
      });
    const file: unknown = load.caseFile;
    const title =
      typeof file === "object" && file !== null && typeof (file as { title?: unknown }).title === "string"
        ? (file as { title: string }).title
        : undefined;
    return settle(subject, {
      status: "ok",
      chainId: subject.chainId,
      account: subject.account,
      disputeId: card.disputeId,
      title,
      load,
    });
  }

  // ---- Case results (D-40) ----------------------------------------------------------------------------------------

  async function readCaseResults(chainId: unknown, account: unknown): Promise<CaseResultsResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    try {
      chainConfigured(subject);
      const [seatList, shifts] = await Promise.all([seatsOf(subject), shiftsOf(subject)]);
      const seats = groupSeats(seatList);
      const blockNumber = await head(subject);
      const ids = [...seats.keys()].sort((a, b) => (a < b ? -1 : 1));
      const disputes = await disputesAt(subject, ids, blockNumber, () => true);
      const cases = ids.map((disputeId): CaseResult => {
        const { state, rounds } = disputes.get(disputeId) as { state: DisputeState; rounds: RoundsState };
        const mine = seats.get(disputeId) as Map<bigint, bigint[]>;
        if (!seatsInRange(mine, rounds.votesLengths)) throw new Stop("inconsistent");
        const seatRounds = [...mine].flatMap(([round, voteIds]) => voteIds.map(() => round));
        const figures = caseFigures(
          state.period,
          seatRounds,
          rounds,
          shifts.filter((shift) => shift.disputeId === disputeId),
        );
        if (figures === undefined) throw new Stop("inconsistent");
        return { disputeId, period: state.period, figures };
      });
      return settle(subject, {
        status: "ok",
        chainId: subject.chainId,
        account: subject.account,
        blockNumber,
        cases,
      });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  async function readCaseHeader(chainId: unknown, account: unknown, disputeId: unknown): Promise<CaseHeaderResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    if (typeof disputeId !== "bigint" || disputeId < 0n || disputeId > MAX_UINT256) return INVALID;
    try {
      chainConfigured(subject);
      if (!config.displaySubgraphUrls?.[subject.chainId]) throw new Stop("not-configured");
      const shiftsRead = shiftsOf(subject);
      // The shifts read settles on its own; its failure is taken below, after the chain reads.
      shiftsRead.catch(() => undefined);
      const blockNumber = await head(subject);
      const at = { blockNumber };
      let dispute: Awaited<ReturnType<typeof readDispute>>;
      let rounds: Awaited<ReturnType<typeof readDisputeRounds>>;
      try {
        [dispute, rounds] = await Promise.all([
          readDispute(config, subject.chainId, disputeId, at),
          readDisputeRounds(config, subject.chainId, disputeId, at),
        ]);
      } catch {
        throw new Stop("read-failed");
      }
      if (stale(subject)) throw new Stop("superseded");
      if (rounds.votesLengths.reduce((sum, length) => sum + length, 0n) > BigInt(CASE_HEADER_SLOT_LIMIT))
        return settle(subject, {
          status: "unreadable",
          reason: "too-many-seats",
          chainId: subject.chainId,
          account: subject.account,
          disputeId,
        });
      let seats: VoteSlot[];
      try {
        seats = await readAccountVoteSlots(
          config,
          subject.chainId,
          disputeId,
          subject.account,
          rounds.votesLengths,
          "all",
          at,
        );
      } catch {
        throw new Stop("read-failed");
      }
      const shifts = await shiftsRead;
      const figures = caseFigures(
        dispute.period,
        seats.map((seat) => seat.appeal),
        rounds,
        shifts.filter((shift) => shift.disputeId === disputeId),
      );
      if (figures === undefined) throw new Stop("inconsistent");
      return settle(subject, {
        status: "ok",
        chainId: subject.chainId,
        account: subject.account,
        disputeId,
        blockNumber,
        period: dispute.period,
        seats: seats.length,
        figures,
      });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  // ---- Courts card ------------------------------------------------------------------------------------------------

  async function courtName(chainId: CourtChainId, courtId: bigint): Promise<CourtName> {
    let uri: string;
    try {
      uri = await readPolicyUri(config, chainId, courtId);
    } catch {
      return { status: "unavailable" };
    }
    if (uri === "") return { status: "nameless" };
    if (!isContentAddressed(uri)) return { status: "invalid", reason: "not-content-addressed" };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const load = await Promise.race([
        loadPolicy(config, uri),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), DASHBOARD_POLICY_TIMEOUT_MS);
        }),
      ]);
      if (load === undefined || load.error !== undefined) return { status: "unavailable" };
      const policy = load.policy;
      if (typeof policy !== "object" || policy === null || Array.isArray(policy))
        return { status: "invalid", reason: "malformed" };
      const name = (policy as { name?: unknown }).name;
      if (name !== undefined && typeof name !== "string") return { status: "invalid", reason: "malformed" };
      if (name === undefined || name.trim() === "") return { status: "nameless" };
      return { status: "named", name };
    } catch {
      return { status: "unavailable" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function readCourtsCard(chainId: unknown, account: unknown): Promise<CourtsCardResult> {
    const subject = begin(chainId, account);
    if (subject === undefined) return INVALID;
    try {
      try {
        contractAddress(config, subject.chainId, "klerosLiquidExtraViews");
        readClient(config, subject.chainId);
      } catch {
        throw new Stop("not-configured");
      }
      let courtIds: readonly bigint[];
      try {
        ({ courtIds } = await readJuror(config, subject.chainId, subject.account));
      } catch {
        throw new Stop("read-failed");
      }
      if (stale(subject)) throw new Stop("superseded");
      const courts = await Promise.all(
        courtIds.map(async (courtId): Promise<CourtsCardRow> => {
          const [name, stake] = await Promise.all([
            courtName(subject.chainId, courtId),
            readCourtStake(config, subject.chainId, subject.account, courtId).then(
              (value) => ({ status: "ok", value }) as const,
              () => ({ status: "error" }) as const,
            ),
          ]);
          return { courtId, name, stake };
        }),
      );
      return settle(subject, { status: "ok", chainId: subject.chainId, account: subject.account, courts });
    } catch (error) {
      return stopped(subject, error);
    }
  }

  return {
    readRewards,
    readVotingPerformance,
    readCasesCard,
    readOngoingCases,
    loadOngoingTitle,
    readCaseResults,
    readCaseHeader,
    readCourtsCard,
  };
}

type CaseTimes = readonly [bigint, bigint, bigint, bigint];

/** A seat tally as a counter: its tie, its winner (0 when tied) and its votes per choice. */
function fromTally(tally: SeatTally): { tied: boolean; winningChoice: bigint; votesFor: (choice: bigint) => bigint } {
  return {
    tied: tally.tied,
    winningChoice: tally.winningChoice ?? 0n,
    votesFor: (choice) => tally.counts.find(([counted]) => counted === choice)?.[1] ?? 0n,
  };
}
