import type { AnswerOptions } from "./answer-format.ts";
import type { AppealReadError, AppealUnreadable, ExecutedRulingResult, FundingReason } from "./appeal-reads.ts";
import type { CourtChainId } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import {
  Period,
  isRoundTallyFinal,
  readSlotVotes,
  readVoteCounter,
  type Dispute,
  type DisputeRounds,
  type VoteCounter,
} from "./dispute.ts";
import { needsNumber, type LookAlikeResult } from "./look-alike.ts";

/**
 * The decision facts of the case page: what the decision box and the evidence timeline say about the ruling, as values
 * (the page words them: D-31, D-24, D-11 (b)).
 *
 * - readRoundCause: the last round's cause facts (D-31): votes counted, commits, whether the last round's counter is
 *   tied (zero votes included) or one choice has the most votes, and whether the dispute has more than one round. The
 *   court's ruling is the last round's `tied ? 0 : winningChoice` (KlerosLiquid.sol:840-844), so a non-zero ruling is
 *   "most votes" and zero votes is "tied" (the counter starts tied, KlerosLiquid.sol:709, :739) with no further read.
 *   Otherwise (ruling 0 with votes) the counter (getVoteCounter, where numberOfChoices <= 512, as readVoteCounter
 *   gates it) or, above 512, a tally of every seat of the last round (getVote, all at one block) counted as the
 *   contract counts (KlerosLiquid.sol:551-562): votes per choice of the seats that voted; tied when no vote counted or
 *   when two or more choices share the most votes, which does not depend on the order of the votes. Every read is
 *   checked against the others: the votes counted against votesInEachRound, the tie and the winner against the
 *   counts, and `tied ? 0 : winner` against the court's ruling. Any mismatch is `unreadable`, never a cause (D-57).
 * - decisionFacts: the decision box's facts from the court's ruling, readExecutedRuling's result, readRoundCause's
 *   result, the case's answer options and their look-alike classification: the applied ruling, whether it is the
 *   court's, the funding reason, whether Court has the case's options to name a ruling with (optionsKnown), the cause,
 *   and the box's rulings that show their number (D-11 (b), needsNumber).
 * Neither throws or rejects; every result keeps "not final", unreadable and error apart (P21).
 *
 * Exports and the screens that use them:
 * - readRoundCause, RoundCauseInput, RoundCauseResult, RoundCause: the decision box's cause sentence (06.12, D-31 (b),
 *   (c)) and the evidence timeline's "Jurors ruled" or "Court's ruling" pill (06.8.3-4, D-31 (a)).
 * - decisionFacts, DecisionFactsInput, DecisionFacts, DecisionExecution: the decision box in the execution period
 *   (06.12).
 * Internal to core (not re-exported by core/index.ts): tallySeats, readSeatTally, SeatVote, SeatTally,
 * SeatTallyResult, MAX_TALLY_SEATS (readRoundCause; core/dashboard.ts's Voting Performance uses readSeatTally,
 * SeatTally and MAX_TALLY_SEATS above 512 choices), optionsKnown (decisionFacts).
 */

/** Seats of one round the seat tally reads at most (10 getVote reads per eth_call); more = unreadable. */
export const MAX_TALLY_SEATS = 2048;

/** One seat's vote as getVote returns it: its choice counts only when `voted`. */
export interface SeatVote {
  readonly choice: bigint;
  readonly voted: boolean;
}

export interface SeatTally {
  /** Seats counted (voted). */
  readonly votes: bigint;
  /** Votes per choice, for the choices with at least one vote, in ascending choice order. */
  readonly counts: readonly (readonly [choice: bigint, votes: bigint])[];
  /** No vote counted, or two or more choices share the most votes: the contract's counter is tied (ruling 0). */
  readonly tied: boolean;
  /** The choice with the most votes; only when not tied. */
  readonly winningChoice?: bigint;
}

const isUint = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;

/** Tie and winner of a set of per-choice vote counts (choices with no vote may be left out). */
function tallyOf(counts: ReadonlyMap<bigint, bigint>): SeatTally {
  let votes = 0n;
  let most = 0n;
  let holders: bigint[] = [];
  for (const [choice, count] of counts) {
    if (count === 0n) continue;
    votes += count;
    if (count > most) {
      most = count;
      holders = [choice];
    } else if (count === most) holders.push(choice);
  }
  const listed = [...counts].filter(([, count]) => count > 0n).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) as [
    bigint,
    bigint,
  ][];
  const tied = votes === 0n || holders.length !== 1;
  const [winner] = holders;
  return tied || winner === undefined
    ? { votes, counts: listed, tied: true }
    : { votes, counts: listed, tied: false, winningChoice: winner };
}

/**
 * The counter of a round from its seats, counted as the contract counts (KlerosLiquid.sol:551-562): each seat that
 * voted adds one vote to its choice; seats that did not vote count nothing whatever their choice field holds.
 * undefined for anything that is not a list of seats (a choice that is not a uint, a voted flag that is not a boolean).
 */
export function tallySeats(seats: readonly SeatVote[]): SeatTally | undefined {
  try {
    if (!Array.isArray(seats)) return undefined;
    const counts = new Map<bigint, bigint>();
    for (const seat of seats as readonly unknown[]) {
      if (typeof seat !== "object" || seat === null) return undefined;
      const { choice, voted } = seat as Record<string, unknown>;
      if (typeof voted !== "boolean" || !isUint(choice)) return undefined;
      if (voted) counts.set(choice, (counts.get(choice) ?? 0n) + 1n);
    }
    return tallyOf(counts);
  } catch {
    return undefined;
  }
}

export type SeatTallyResult =
  | { readonly status: "ok"; readonly seats: number; readonly tally: SeatTally }
  | { readonly status: "unreadable"; readonly reason: "too-many-seats" }
  | { readonly status: "error"; readonly kind: "invalid-input" | "read-failed" };

/**
 * getVote of every seat 0..seats − 1 of round `appeal`, in Multicall3 bundles at one block (`at.blockNumber`, else the
 * latest block read first), then tallySeats. Any failed read = `read-failed`, never a partial tally. Never rejects.
 */
export async function readSeatTally(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  appeal: bigint,
  seats: bigint,
  at: { readonly blockNumber?: bigint } = {},
): Promise<SeatTallyResult> {
  let slots: { appeal: bigint; voteID: bigint }[];
  let blockNumber: bigint | undefined;
  try {
    if (!isUint(disputeId) || !isUint(appeal) || !isUint(seats)) return { status: "error", kind: "invalid-input" };
    blockNumber = at?.blockNumber;
    if (blockNumber !== undefined && !isUint(blockNumber)) return { status: "error", kind: "invalid-input" };
    if (seats > BigInt(MAX_TALLY_SEATS)) return { status: "unreadable", reason: "too-many-seats" };
    slots = Array.from({ length: Number(seats) }, (_, voteID) => ({ appeal, voteID: BigInt(voteID) }));
  } catch {
    return { status: "error", kind: "invalid-input" };
  }
  try {
    const votes = await readSlotVotes(
      config,
      chainId,
      disputeId,
      slots,
      blockNumber === undefined ? {} : { blockNumber },
    );
    if (votes.length !== slots.length) return { status: "error", kind: "read-failed" };
    const tally = tallySeats(votes);
    return tally === undefined
      ? { status: "error", kind: "read-failed" }
      : { status: "ok", seats: slots.length, tally };
  } catch {
    return { status: "error", kind: "read-failed" };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The last round's cause (D-31)

export interface RoundCauseInput {
  readonly disputeId: bigint;
  /** readDispute, read at the same block as `rounds`. */
  readonly dispute: Pick<Dispute, "numberOfChoices" | "period" | "commitsInRound">;
  /** readDisputeRounds. */
  readonly rounds: Pick<DisputeRounds, "votesLengths" | "votesInEachRound">;
  /** readCurrentRuling (C5). */
  readonly courtRuling: bigint;
  /** The block `dispute` and `rounds` were read at: the seat tally reads there (absent: the latest block). */
  readonly blockNumber?: bigint;
}

export interface RoundCause {
  /** Votes counted in the last round (votesInEachRound of the last round). */
  readonly votes: bigint;
  /** Commits in the last round (disputes(id).commitsInRound; 0 in courts without hidden votes). */
  readonly commits: bigint;
  /** `tied`: the court defaulted to ruling 0 (no vote counted, or the most votes shared); `most-votes`: one choice
   * has the most votes, Refuse to Arbitrate (0) included, and is the court's ruling. */
  readonly tally: "tied" | "most-votes";
  /** `tally` tied only, D-31 (b)'s cause: no vote counted with commits (`no-reveal`), no vote counted and no commit
   * (`no-vote`), or votes that tied (`tie`). */
  readonly defaulted?: "no-reveal" | "no-vote" | "tie";
  /** The ruling the last round gives: 0 when tied, else the choice with the most votes; equals the court's ruling. */
  readonly ruling: bigint;
  /** The dispute has more than one round (D-31 (b): "in the last round"). */
  readonly multipleRounds: boolean;
  /** What decided `tally`: the court's ruling (non-zero), no vote counted, the contract's counter, or the seats. */
  readonly source: "court-ruling" | "no-votes" | "counter" | "seats";
}

export type RoundCauseResult =
  /** The last round's tally is not final yet (before the appeal period): nothing is read. */
  | { readonly status: "not-final" }
  | { readonly status: "known"; readonly cause: RoundCause }
  /** The reads disagree with each other or with the inputs (`inconsistent`: read again), or the round has more than
   * MAX_TALLY_SEATS seats. */
  | { readonly status: "unreadable"; readonly reason: "inconsistent" | "too-many-seats" }
  | { readonly status: "error"; readonly kind: "invalid-input" | "read-failed" };

interface CauseRequest {
  readonly disputeId: bigint;
  readonly numberOfChoices: bigint;
  readonly period: number;
  readonly commits: bigint;
  readonly lastRound: bigint;
  readonly seats: bigint;
  readonly votes: bigint;
  readonly multipleRounds: boolean;
  readonly courtRuling: bigint;
  readonly blockNumber?: bigint;
}

/** The input's fields, each read once (the round lists copied); undefined for anything that is not one. */
function readCauseInput(value: unknown): CauseRequest | undefined {
  try {
    if (typeof value !== "object" || value === null) return undefined;
    const { disputeId, dispute, rounds, courtRuling, blockNumber } = value as Record<string, unknown>;
    if (typeof dispute !== "object" || dispute === null || typeof rounds !== "object" || rounds === null)
      return undefined;
    const { numberOfChoices, period, commitsInRound } = dispute as Record<string, unknown>;
    const { votesLengths, votesInEachRound } = rounds as Record<string, unknown>;
    const lengths: unknown[] = Array.isArray(votesLengths) ? [...(votesLengths as unknown[])] : [];
    const counted: unknown[] = Array.isArray(votesInEachRound) ? [...(votesInEachRound as unknown[])] : [];
    const seats = lengths[lengths.length - 1];
    const votes = counted[counted.length - 1];
    if (
      !isUint(disputeId) ||
      !isUint(numberOfChoices) ||
      typeof period !== "number" ||
      !Number.isInteger(period) ||
      period < Period.evidence ||
      period > Period.execution ||
      !isUint(commitsInRound) ||
      !isUint(courtRuling) ||
      (blockNumber !== undefined && !isUint(blockNumber)) ||
      lengths.length === 0 ||
      counted.length !== lengths.length ||
      !lengths.every(isUint) ||
      !counted.every(isUint) ||
      !isUint(seats) ||
      !isUint(votes)
    )
      return undefined;
    return {
      disputeId,
      numberOfChoices,
      period,
      commits: commitsInRound,
      lastRound: BigInt(lengths.length - 1),
      seats,
      votes,
      multipleRounds: lengths.length > 1,
      courtRuling,
      ...(blockNumber === undefined ? {} : { blockNumber }),
    };
  } catch {
    return undefined;
  }
}

const known = (request: CauseRequest, tally: RoundCause["tally"], source: RoundCause["source"]): RoundCauseResult => {
  const defaulted: RoundCause["defaulted"] =
    tally === "most-votes" ? undefined : request.votes > 0n ? "tie" : request.commits > 0n ? "no-reveal" : "no-vote";
  return {
    status: "known",
    cause: {
      votes: request.votes,
      commits: request.commits,
      tally,
      ...(defaulted === undefined ? {} : { defaulted }),
      ruling: tally === "tied" ? 0n : request.courtRuling,
      multipleRounds: request.multipleRounds,
      source,
    },
  };
};

const INCONSISTENT: RoundCauseResult = { status: "unreadable", reason: "inconsistent" };

/** A tally's result checked against the round's votes and the court's ruling. */
function fromTally(request: CauseRequest, tally: SeatTally, source: "counter" | "seats"): RoundCauseResult {
  if (tally.votes !== request.votes) return INCONSISTENT;
  const ruling = tally.tied ? 0n : tally.winningChoice;
  if (ruling !== request.courtRuling) return INCONSISTENT;
  return known(request, tally.tied ? "tied" : "most-votes", source);
}

/** getVoteCounter's answer checked against itself: numberOfChoices + 1 counts, and the tie and winner its counts
 * give. */
function counterTally(request: CauseRequest, counter: VoteCounter): SeatTally | undefined {
  if (BigInt(counter.counts.length) !== request.numberOfChoices + 1n) return undefined;
  const tally = tallyOf(new Map(counter.counts.map((count, choice) => [BigInt(choice), count] as const)));
  if (tally.tied !== counter.tied) return undefined;
  if (!tally.tied && tally.winningChoice !== counter.winningChoice) return undefined;
  return tally;
}

/** The last round's cause facts (see the module comment). Never rejects. */
export async function readRoundCause(
  config: CourtConfig,
  chainId: CourtChainId,
  input: RoundCauseInput,
): Promise<RoundCauseResult> {
  const request = readCauseInput(input);
  if (request === undefined) return { status: "error", kind: "invalid-input" };
  try {
    if (!isRoundTallyFinal(request.lastRound, request.lastRound, request.period)) return { status: "not-final" };
    if (request.votes > request.seats) return INCONSISTENT;
    if (request.courtRuling !== 0n)
      return request.votes === 0n ? INCONSISTENT : known(request, "most-votes", "court-ruling");
    if (request.votes === 0n) return known(request, "tied", "no-votes");

    let counter: VoteCounter | undefined;
    try {
      counter = await readVoteCounter(
        config,
        chainId,
        request.disputeId,
        request.lastRound,
        { numberOfChoices: request.numberOfChoices, period: request.period },
        request.lastRound,
      );
    } catch {
      return { status: "error", kind: "read-failed" };
    }
    if (counter !== undefined) {
      const tally = counterTally(request, counter);
      return tally === undefined ? INCONSISTENT : fromTally(request, tally, "counter");
    }
    const seats = await readSeatTally(
      config,
      chainId,
      request.disputeId,
      request.lastRound,
      request.seats,
      request.blockNumber === undefined ? {} : { blockNumber: request.blockNumber },
    );
    if (seats.status !== "ok") return seats;
    return fromTally(request, seats.tally, "seats");
  } catch {
    return { status: "error", kind: "read-failed" };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Decision box facts

/**
 * Whether Court has the case's options to name a ruling with, and so to say that a ruling is not one of them: the
 * previous app's hasRulingOptions (a type, and not a single-select without titles) on the options as answerOptions
 * reads them, except options that offer only Refuse because they hold too many titles or an unreadable precision
 * (decodeRuling names no ruling of those).
 */
export function optionsKnown(options: AnswerOptions): boolean {
  try {
    const { type, problem, options: listed } = options;
    if (typeof type !== "string" || type === "") return false;
    if (problem === "too-many-options" || problem === "invalid-precision") return false;
    return !(type === "single-select" && (!Array.isArray(listed) || listed.length === 0));
  } catch {
    return false;
  }
}

/** What the dispute's arbitrable applied, as the decision box uses it (readExecutedRuling's result). */
export type DecisionExecution =
  /** Not the execution period. */
  | { readonly status: "not-execution-period" }
  /** Execution period, the ruling not executed yet. */
  | { readonly status: "not-executed" }
  | {
      readonly status: "applied";
      readonly applied: bigint;
      readonly sameAsCourt: boolean;
      /** Only when the applied ruling differs from the court's. */
      readonly reason?: FundingReason;
      /** The last round's funding confirms the applied ruling (only one ruling fully funded, and it is the applied
       * one). */
      readonly reasonConfirmed: boolean;
    }
  | AppealUnreadable
  | AppealReadError;

export interface DecisionFactsInput {
  /** readCurrentRuling (C5). */
  readonly courtRuling: bigint;
  /** readExecutedRuling for this dispute, with the same court ruling. */
  readonly executed: ExecutedRulingResult;
  /** readRoundCause for this dispute, with the same court ruling. */
  readonly cause: RoundCauseResult;
  /** answerOptions of the case's ruling options. */
  readonly options: AnswerOptions;
  /** classifyLookAlikes of the same options. */
  readonly lookAlikes: LookAlikeResult;
}

export type DecisionFacts =
  | {
      readonly status: "facts";
      readonly courtRuling: bigint;
      readonly execution: DecisionExecution;
      readonly optionsKnown: boolean;
      readonly cause: RoundCauseResult;
      /** D-11 (b): the box's rulings (the court's, and the applied one when it differs) that show their number, in
       * ascending order. */
      readonly numbered: readonly bigint[];
    }
  /** The executed-ruling result or the cause was read with another court ruling than `courtRuling`: read again. */
  | { readonly status: "inconsistent" }
  | { readonly status: "invalid-input" };

function execution(executed: ExecutedRulingResult, courtRuling: bigint): DecisionExecution | "inconsistent" {
  switch (executed.status) {
    case "not-execution-period":
    case "not-executed":
      return { status: executed.status };
    case "applied": {
      if (executed.courtRuling !== courtRuling || !isUint(executed.applied)) return "inconsistent";
      if (executed.sameAsCourt !== (executed.applied === courtRuling)) return "inconsistent";
      if (executed.sameAsCourt)
        return { status: "applied", applied: executed.applied, sameAsCourt: true, reasonConfirmed: false };
      const { reason } = executed;
      return {
        status: "applied",
        applied: executed.applied,
        sameAsCourt: false,
        reason,
        reasonConfirmed: reason.status === "confirmed",
      };
    }
    case "unreadable":
      return executed.what === undefined
        ? { status: "unreadable", reason: executed.reason }
        : { status: "unreadable", reason: executed.reason, what: executed.what };
    case "error":
      return { status: "error", kind: executed.kind };
    default:
      return "inconsistent";
  }
}

/** The decision box's facts (see the module comment). Never throws. */
export function decisionFacts(input: DecisionFactsInput): DecisionFacts {
  try {
    const { courtRuling, executed, cause, options, lookAlikes } = input;
    if (!isUint(courtRuling) || typeof executed !== "object" || executed === null) return { status: "invalid-input" };
    if (typeof cause !== "object" || cause === null) return { status: "invalid-input" };
    if (cause.status === "known" && cause.cause.ruling !== courtRuling) return { status: "inconsistent" };
    const applied = execution(executed, courtRuling);
    if (applied === "inconsistent") return { status: "inconsistent" };
    const shown = applied.status === "applied" && !applied.sameAsCourt ? [courtRuling, applied.applied] : [courtRuling];
    const numbered = shown
      .filter((ruling) => needsNumber(lookAlikes, ruling))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return {
      status: "facts",
      courtRuling,
      execution: applied,
      optionsKnown: optionsKnown(options),
      cause,
      numbered,
    };
  } catch {
    return { status: "invalid-input" };
  }
}
