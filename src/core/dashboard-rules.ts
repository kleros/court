import { isAddressEqual, zeroHash, type Address } from "viem";
import type { CourtChainId } from "./chains.ts";
import type { Subcourt } from "./courts.ts";
import { Period, periodDeadline, type VoteSlot } from "./dispute.ts";
import { voteStatus, type VoteAction } from "./vote-state.ts";

/**
 * The pure rules behind the dashboard numbers, the My Cases results and the Ongoing Cases card (core/dashboard.ts reads
 * their inputs). Amounts are wei (bigint); deadlines are ms since the epoch (core/dispute.ts periodDeadline).
 *
 * - Rows: parseDraws and parseShifts read the display subgraph rows (core/subgraph.ts) field by field: every number a
 *   decimal string (tokenAmount and ETHAmount may be negative), every row's address the account's (any letter case),
 *   no seat or row id twice. Any row that breaks a rule makes the whole list unusable (undefined), never a shorter list.
 * - Coherence Rewards (P25 NO): the sum of every shift's ETHAmount and of every shift's tokenAmount, PNK lost included
 *   as negative tokenAmount (master reward-card.js:192-198).
 * - Voting Performance (D-39, C3, C4): one count per (dispute, round) the account holds seats in and whose payout has
 *   run. Round r is paid when repartitionsInEachRound[r] reached its end: votesLengths[r] when the last round is not
 *   tied and round r gave the last round's winningChoice no vote (one pass), else 2 x votesLengths[r]
 *   (KlerosLiquid.sol:615-625, :672). A seat is coherent when it voted and its choice is the last round's
 *   winningChoice, or the last round is tied (KlerosLiquid.sol:628-631). A round counts as coherent only when every
 *   seat of the account in it is coherent. COUNT_UNVOTED_ROUNDS: true counts every paid round (a round with no vote is
 *   not coherent); false counts only paid rounds where at least one seat of the account voted. The figure does not
 *   depend on the order rounds were paid in. performancePercent is master's arithmetic (performance-card.js:57).
 * - Cases card (master cases-list-card.js:41-79, C23, C26, D-38): one entry per dispute; Closed in the execution
 *   period; in the commit and vote periods the case is judged by every seat of the account in the current round
 *   (highest round by number). Vote Pending when any of those seats still needs its step: in the commit period no
 *   commit (a committed seat is done, D-38), in the vote period no vote (a committed seat not revealed is Vote
 *   Pending); every other case is Active, so is a case where the account holds no seat of the current round. Next
 *   voting deadline = the soonest current-period deadline of the Vote Pending cases. Ongoing Cases judges the same
 *   seats (below).
 * - Ongoing Cases (D-48, C7): every case not in the execution period. A case needs action when voteStatus (core/vote-
 *   state.ts) gives commit, reveal or vote with a seat left to send; a commit sent counts as done in the commit period
 *   (D-38), and a hidden-court seat with no commit in the vote period cannot act. Order: the cases that need action
 *   first, then the others; inside each group the soonest current-period deadline first, a case without one last; equal
 *   deadlines: the higher case number first. The card shows the first ONGOING_CARD_LIMIT.
 * - Case results (D-40, C5): outside the execution period master's figures (case-card.js:182-199): Coherence Reward
 *   = sum over rounds of seats x totalFeesForJurors / votesLengths (integer division per round), stake locked = sum of
 *   seats x tokensAtStakePerJuror. In the execution period: pending while the dispute has fewer shifts than seats of
 *   the account, else the result: the sum of its shifts' ETHAmount and tokenAmount (a shift of 0 and 0 counts as paid).
 * parseDraws, parseShifts and caseFigures take unchecked input: they return undefined for an input that breaks their
 * rules and never throw. The other functions take the values those return and core/dashboard.ts's decoded chain
 * reads, and do not check them again.
 *
 * Exports and their consumers: core/dashboard.ts (every function); nativeCoin: the Coherence Rewards card and the case
 * cards' unit (P28, master get-token-symbol.js:19-24, C16); COUNT_UNVOTED_ROUNDS and ONGOING_CARD_LIMIT: re-exported
 * by core/index.ts for the Voting Performance and Ongoing Cases cards. The rest is internal to core (tests and the
 * oracle compare them with master's code).
 */

/** D-39 switch: true = a paid round where no seat of the account voted counts, as not coherent. */
export const COUNT_UNVOTED_ROUNDS: boolean = true;

/** Cards the Ongoing Cases card shows (master ongoing-cases-card.js:157, D-48). */
export const ONGOING_CARD_LIMIT = 3;

/** Master's native coin symbols (get-token-symbol.js:19-24). */
export function nativeCoin(chainId: CourtChainId): "ETH" | "xDAI" | "sETH" {
  return chainId === 100 || chainId === 10200 ? "xDAI" : chainId === 11155111 ? "sETH" : "ETH";
}

// ---------------------------------------------------------------------------------------------------------------
// Rows

/** One seat (vote slot) of the account: a Draw row. */
export interface Seat {
  readonly disputeId: bigint;
  readonly appeal: bigint;
  readonly voteId: bigint;
}

/** One TokenAndETHShift row: native coin and PNK in wei, PNK lost as a negative amount. */
export interface Shift {
  readonly disputeId: bigint;
  readonly eth: bigint;
  readonly pnk: bigint;
}

const MAX_UINT256 = (1n << 256n) - 1n;
const MIN_INT256 = -(1n << 255n);
const MAX_INT256 = (1n << 255n) - 1n;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A decimal uint256 string (no sign, no leading zeros): its value, else undefined. */
function uint(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,77})$/.test(value)) return undefined;
  const parsed = BigInt(value);
  return parsed <= MAX_UINT256 ? parsed : undefined;
}

/** A decimal int256 string: its value, else undefined. */
function int(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^-?(0|[1-9][0-9]{0,77})$/.test(value) || value === "-0") return undefined;
  const parsed = BigInt(value);
  return parsed >= MIN_INT256 && parsed <= MAX_INT256 ? parsed : undefined;
}

const sameAccount = (address: unknown, account: Address) =>
  typeof address === "string" && address.toLowerCase() === account.toLowerCase();

/** The account's Draw rows as seats, in returned order; undefined when any row breaks a rule (see the module comment). */
export function parseDraws(rows: unknown, account: Address): Seat[] | undefined {
  try {
    if (!Array.isArray(rows)) return undefined;
    const seats: Seat[] = [];
    const seen = new Set<string>();
    for (const row of rows as unknown[]) {
      if (!isRecord(row) || typeof row.id !== "string" || !sameAccount(row.address, account)) return undefined;
      const disputeId = uint(row.disputeID);
      const appeal = uint(row.appeal);
      const voteId = uint(row.voteID);
      if (disputeId === undefined || appeal === undefined || voteId === undefined) return undefined;
      const key = `${disputeId}-${appeal}-${voteId}`;
      if (seen.has(key) || seen.has(`id:${row.id}`)) return undefined;
      seen.add(key).add(`id:${row.id}`);
      seats.push({ disputeId, appeal, voteId });
    }
    return seats;
  } catch {
    return undefined;
  }
}

/** The account's TokenAndETHShift rows, in returned order; undefined when any row breaks a rule. */
export function parseShifts(rows: unknown, account: Address): Shift[] | undefined {
  try {
    if (!Array.isArray(rows)) return undefined;
    const shifts: Shift[] = [];
    const ids = new Set<string>();
    for (const row of rows as unknown[]) {
      if (!isRecord(row) || typeof row.id !== "string" || !sameAccount(row.address, account)) return undefined;
      const disputeId = uint(row.disputeID);
      const eth = int(row.ETHAmount);
      const pnk = int(row.tokenAmount);
      if (disputeId === undefined || eth === undefined || pnk === undefined || ids.has(row.id)) return undefined;
      ids.add(row.id);
      shifts.push({ disputeId, eth, pnk });
    }
    return shifts;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Coherence Rewards

export interface RewardTotals {
  /** Native coin received, wei. */
  readonly eth: bigint;
  /** PNK received minus PNK lost, wei (negative when more was lost). */
  readonly pnk: bigint;
  /** Shifts summed; 0 = the account has none. */
  readonly shifts: number;
}

export function rewardTotals(shifts: readonly Shift[]): RewardTotals {
  let eth = 0n;
  let pnk = 0n;
  for (const shift of shifts) {
    eth += shift.eth;
    pnk += shift.pnk;
  }
  return { eth, pnk, shifts: shifts.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Voting Performance (D-39)

/** The last round's counter: its winningChoice and tied flag (getVoteCounter, or the seat tally above 512 choices). */
export interface LastRoundOutcome {
  readonly tied: boolean;
  readonly winningChoice: bigint;
}

/** A seat's vote as getVote returns it. */
export interface SeatVote {
  readonly account: Address;
  readonly voted: boolean;
  readonly choice: bigint;
}

/**
 * Whether round r's payout has run to its end. `seats` = votesLengths[r]; `winnerVotes` = round r's votes for the last
 * round's winningChoice (counts[winningChoice] of round r; any value when the last round is tied).
 */
export function roundPaid(repartitions: bigint, seats: bigint, last: LastRoundOutcome, winnerVotes: bigint): boolean {
  const onePass = !last.tied && winnerVotes === 0n;
  return repartitions >= (onePass ? seats : 2n * seats);
}

/** KlerosLiquid.sol:628-631: voted, and the last round's winningChoice or a tied last round. */
export function seatCoherent(seat: Pick<SeatVote, "voted" | "choice">, last: LastRoundOutcome): boolean {
  return seat.voted && (last.tied || seat.choice === last.winningChoice);
}

export interface RoundVerdict {
  /** At least one seat of the account voted. */
  readonly voted: boolean;
  /** Every seat of the account is coherent. */
  readonly coherent: boolean;
}

/** The account's verdict in one round; undefined for no seat. */
export function roundVerdict(
  seats: readonly Pick<SeatVote, "voted" | "choice">[],
  last: LastRoundOutcome,
): RoundVerdict | undefined {
  if (seats.length === 0) return undefined;
  return { voted: seats.some((seat) => seat.voted), coherent: seats.every((seat) => seatCoherent(seat, last)) };
}

export interface RoundCount {
  readonly coherentRounds: number;
  readonly countedRounds: number;
}

/** The paid rounds' count under the switch (COUNT_UNVOTED_ROUNDS by default). */
export function countRounds(
  verdicts: readonly RoundVerdict[],
  countUnvoted: boolean = COUNT_UNVOTED_ROUNDS,
): RoundCount {
  let coherentRounds = 0;
  let countedRounds = 0;
  for (const verdict of verdicts) {
    if (!countUnvoted && !verdict.voted) continue;
    countedRounds++;
    if (verdict.coherent) coherentRounds++;
  }
  return { coherentRounds, countedRounds };
}

/** Master's `(coherent / total).toFixed(2) * 100`, and 0 with nothing counted (performance-card.js:57). */
export function performancePercent(coherentRounds: number, countedRounds: number): number {
  return countedRounds > 0 ? Number((coherentRounds / countedRounds).toFixed(2)) * 100 : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Cases card and Ongoing Cases

/** A dispute in the execution period: only counted as Closed. */
export interface ClosedCase {
  readonly disputeId: bigint;
  readonly period: typeof Period.execution;
}

/** A dispute before the execution period, read at one block. */
export interface OpenCase {
  readonly disputeId: bigint;
  /** Period.evidence .. Period.appeal. */
  readonly period: number;
  readonly lastPeriodChange: bigint;
  readonly subcourtID: bigint;
  readonly arbitrated: Address;
  readonly numberOfChoices: bigint;
  readonly drawsInRound: bigint;
  readonly ruled: boolean;
  /** getDispute(id).votesLengths.length - 1. */
  readonly round: bigint;
  /** votesLengths[round]. */
  readonly roundSize: bigint;
  /** courts(subcourtID).hiddenVotes. */
  readonly hiddenVotes: boolean;
  /** getSubcourt(subcourtID).timesPerPeriod. */
  readonly timesPerPeriod: Subcourt["timesPerPeriod"];
  /** The account's seats of the current round with their votes; empty when it holds none there. */
  readonly seats: readonly VoteSlot[];
}

export type CaseFacts = ClosedCase | OpenCase;

const isOpen = (facts: CaseFacts): facts is OpenCase => facts.period !== Period.execution;

const committed = (seat: VoteSlot) => seat.commit.toLowerCase() !== zeroHash;

export interface CasesCard {
  /** Cases the account was drawn in (the card's title figure). */
  readonly total: number;
  readonly votePending: number;
  readonly active: number;
  readonly closed: number;
  /** The soonest current-period deadline of the Vote Pending cases, ms; null when there is none. */
  readonly nextDeadlineMs: number | null;
}

/** Vote Pending (see the module comment): some seat of the current round still needs its step. */
function votePending(facts: OpenCase): boolean {
  if (facts.period === Period.commit) return facts.seats.some((seat) => !seat.voted && !committed(seat));
  if (facts.period === Period.vote) return facts.seats.some((seat) => !seat.voted);
  return false;
}

export function casesCard(cases: readonly CaseFacts[]): CasesCard {
  let votePendingCount = 0;
  let active = 0;
  let closed = 0;
  let nextDeadlineMs: number | null = null;
  for (const facts of cases) {
    if (!isOpen(facts)) {
      closed++;
      continue;
    }
    if (!votePending(facts)) {
      active++;
      continue;
    }
    votePendingCount++;
    const deadline = periodDeadline(facts, facts.timesPerPeriod);
    if (deadline !== null && (nextDeadlineMs === null || deadline < nextDeadlineMs)) nextDeadlineMs = deadline;
  }
  return { total: cases.length, votePending: votePendingCount, active, closed, nextDeadlineMs };
}

export interface OngoingEntry {
  readonly facts: OpenCase;
  /** Master's status line (ongoing-cases-card.js:92-132): `voting` in the commit and vote periods with a seat of the
   * current round, `appealed` in those periods with seats of earlier rounds only, `pending` in the evidence and appeal
   * periods. */
  readonly stage: "voting" | "appealed" | "pending";
  /** The step the account must take now (D-48), null when there is none. */
  readonly action: VoteAction | null;
  /** The current period's deadline, ms (null when the court has no length for the period). */
  readonly deadlineMs: number | null;
}

/** Every open case, classified and in D-48 order (see the module comment). */
export function ongoingOrder(
  cases: readonly CaseFacts[],
  subject: { readonly chainId: CourtChainId; readonly account: Address; readonly blockNumber: bigint },
): OngoingEntry[] {
  const entries = cases.filter(isOpen).map((facts): OngoingEntry => {
    const status = voteStatus({
      chainId: subject.chainId,
      disputeId: facts.disputeId,
      account: subject.account,
      blockNumber: subject.blockNumber,
      period: facts.period,
      round: facts.round,
      roundSize: facts.roundSize,
      drawsInRound: facts.drawsInRound,
      drawingComplete: facts.drawsInRound === facts.roundSize,
      subcourtID: facts.subcourtID,
      hiddenVotes: facts.hiddenVotes,
      numberOfChoices: facts.numberOfChoices,
      ruled: facts.ruled,
      seats: facts.seats,
    });
    const voting = facts.period === Period.commit || facts.period === Period.vote;
    return {
      facts,
      stage: !voting ? "pending" : facts.seats.length > 0 ? "voting" : "appealed",
      action: status.action !== null && status.sendList.length > 0 ? status.action : null,
      deadlineMs: periodDeadline(facts, facts.timesPerPeriod),
    };
  });
  return entries.sort((a, b) => {
    if ((a.action === null) !== (b.action === null)) return a.action === null ? 1 : -1;
    if (a.deadlineMs !== b.deadlineMs) {
      if (a.deadlineMs === null) return 1;
      if (b.deadlineMs === null) return -1;
      return a.deadlineMs - b.deadlineMs;
    }
    return a.facts.disputeId > b.facts.disputeId ? -1 : a.facts.disputeId < b.facts.disputeId ? 1 : 0;
  });
}

/** Whether every seat in `seats` belongs to `account` (getVote's account). */
export function seatsBelongTo(seats: readonly { readonly account: Address }[], account: Address): boolean {
  return seats.every((seat) => isAddressEqual(seat.account, account));
}

// ---------------------------------------------------------------------------------------------------------------
// Case results (D-40)

/** The rounds of getDispute(id) the figures read. */
export interface CaseRounds {
  readonly votesLengths: readonly bigint[];
  readonly tokensAtStakePerJuror: readonly bigint[];
  readonly totalFeesForJurors: readonly bigint[];
}

export type CaseFigures =
  /** Before the execution period: master's figures. `coherenceReward` is the least a coherent seat gets. */
  | { readonly kind: "estimate"; readonly coherenceReward: bigint; readonly atStake: bigint }
  /** Execution period, some seat of the account has no shift yet. */
  | { readonly kind: "pending"; readonly seats: number; readonly shifts: number }
  /** Execution period, every seat paid: the net result over every round. */
  | { readonly kind: "result"; readonly eth: bigint; readonly pnk: bigint }
  /** Execution period, the account holds no seat in the dispute. */
  | { readonly kind: "not-drawn" };

/**
 * A dispute's figures for the account: `seatRounds` lists the round of each of its seats in the dispute, `shifts` its
 * shifts of this dispute. undefined when a seat names a round getDispute does not have, or a round with no seats.
 */
export function caseFigures(
  period: number,
  seatRounds: readonly bigint[],
  rounds: CaseRounds,
  shifts: readonly Shift[],
): CaseFigures | undefined {
  try {
    if (period === Period.execution) {
      if (seatRounds.length === 0) return { kind: "not-drawn" };
      if (shifts.length < seatRounds.length)
        return { kind: "pending", seats: seatRounds.length, shifts: shifts.length };
      const totals = rewardTotals(shifts);
      return { kind: "result", eth: totals.eth, pnk: totals.pnk };
    }
    const perRound = new Map<bigint, bigint>();
    for (const round of seatRounds) perRound.set(round, (perRound.get(round) ?? 0n) + 1n);
    let atStake = 0n;
    let coherenceReward = 0n;
    for (const [round, count] of perRound) {
      const index = Number(round);
      const length = rounds.votesLengths[index];
      const stake = rounds.tokensAtStakePerJuror[index];
      const fees = rounds.totalFeesForJurors[index];
      if (round < 0n || length === undefined || stake === undefined || fees === undefined || length === 0n)
        return undefined;
      atStake += count * stake;
      coherenceReward += (count * fees) / length;
    }
    return { kind: "estimate", coherenceReward, atStake };
  } catch {
    return undefined;
  }
}
