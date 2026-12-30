import { Period, type Dispute } from "../../core/index.ts";
import type { CasePeriods, CaseRoundsRead } from "../../data/index.ts";

/** What the button of a case's period is for the visitor: always exactly one of these. */
type PeriodActionRow =
  /** The case has no button. */
  | "none"
  /** The period is over, and the hour that the app waits after its end is not. */
  | "hour"
  /** No account, and Connect is busy or not available. */
  | "no-connect"
  /** No account: a press opens Connect. */
  | "connect"
  /** A press of the account in this case runs. */
  | "running"
  /** The wallet holds a request of the account. */
  | "open-request"
  /** Another send of the account runs. */
  | "in-flight"
  | "ready";

interface PeriodActionState extends Pick<CasePeriods, "endsAt"> {
  readonly period: number;
  readonly ruled: boolean;
  /** More than an hour has passed since the period's end, on this device's clock. */
  readonly isHourOver: boolean;
  readonly hasAccount: boolean;
  readonly canConnect: boolean;
  readonly isRunning: boolean;
  readonly hasOpenRequest: boolean;
  readonly isSending: boolean;
}

/**
 * Whether the case has no button until the round's jurors are drawn: the contract ends an evidence period only once
 * every seat is. `rounds` can be from before some of the draws, so the count is the case's own. Rounds that failed to
 * load hold nothing back until a read of them answers, because the send tries each press on the chain first.
 */
export function waitsForDraws(
  { period, drawsInRound }: Pick<Dispute, "period" | "drawsInRound">,
  rounds: CaseRoundsRead,
): boolean {
  if (period !== Period.evidence) return false;
  const seats = rounds.data?.rounds.votesLengths.at(-1);
  return seats === undefined ? !rounds.hasFailed : drawsInRound < seats;
}

/** The first of the button's rows that fits. */
export function periodActionRow(state: PeriodActionState): PeriodActionRow {
  if (state.ruled) return "none";
  if (state.period !== Period.execution) {
    if (state.endsAt !== 0) return "none";
    if (!state.isHourOver) return "hour";
  }
  if (!state.hasAccount) return state.canConnect ? "connect" : "no-connect";
  if (state.isRunning) return "running";
  if (state.hasOpenRequest) return "open-request";
  return state.isSending ? "in-flight" : "ready";
}
