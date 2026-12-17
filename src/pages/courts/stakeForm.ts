import {
  availableToStake,
  baseStake,
  baseTotal,
  checkStake,
  newStakeFrom,
  stakePathCapReached,
  STAKING_PHASE,
  unstakeChangesNothing,
  type StakeCheck,
  type StakingCourt,
  type StakingRead,
} from "../../core/index.ts";
import { amountRule, TOO_LARGE } from "../../ui/index.ts";
import { balanceTooLow, belowMin, CAP, KEEP_UNSTAKED, onlyAvailable, unstakeAtMost } from "./stakeWindowWords.ts";
import { whyUnstakingChangesNothing } from "./unstakeWindowWords.ts";

// The stake window's rules over the read it shows: the suggested amount, what a field text would do, and the Tip.

const TOKEN = 10n ** 18n;

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** The court's entry in the read: none when the contract lacks the court or it was not read. */
export const courtEntry = (read: StakingRead, court: bigint): StakingCourt | undefined =>
  read.courts.find((entry) => entry.court === court);

/** What the window shows as available to stake: the balance minus core baseTotal. */
export const availableOf = (read: StakingRead) => availableToStake(read.balance, baseTotal(read));

/**
 * The recommended change: enough to reach the court's min stake, or everything available but 2,000 tokens, whichever
 * is more; never negative.
 */
function recommendedChange(read: StakingRead, court: bigint): bigint {
  const entry = courtEntry(read, court);
  const toMin = entry === undefined ? 0n : entry.minStake - (baseStake(read, court) ?? 0n);
  return max(0n, max(toMin, availableOf(read) - KEEP_UNSTAKED));
}

/**
 * The text the field opens with: the recommended change capped at what is available, floored at 0 and cut to whole
 * tokens, in that order, as plain digits; empty when that is 0, so a press can never send an untyped 0.
 */
export function prefillText(read: StakingRead, court: bigint): string {
  const whole = max(0n, min(recommendedChange(read, court), availableOf(read))) / TOKEN;
  return whole === 0n ? "" : whole.toString();
}

/** The Tip shows when the exact typed change is above the recommended one and within what is available. */
export const showsTip = (change: bigint, read: StakingRead, court: bigint) =>
  change > recommendedChange(read, court) && change <= availableOf(read);

/** What the field's text does on the read the window shows. */
export type Review =
  /** Not an amount the window can send: the rule's message, newStakeFrom's, or why the press would change nothing now
   * (none for "" and "-"). */
  | { readonly kind: "text"; readonly message?: string }
  /** The read has no figures for the court, so no text has a base: the check says why. */
  | { readonly kind: "court"; readonly check: StakeCheck }
  /** A change with its new stake on the shown base, and what checkStake says of it. */
  | {
      readonly kind: "stake";
      readonly change: bigint;
      readonly base: bigint;
      readonly newStake: bigint;
      readonly check: StakeCheck;
    };

/**
 * Judges `text` by the amount rule, makes the new stake from the shown base (core baseStake: the applied stake while
 * staking is open, the queue-inclusive one while it is paused), then checks it. A court the read has no figures for is
 * blocked whatever the text, so its block shows for an empty or unfinished text too.
 */
export function review(text: string, read: StakingRead, court: bigint, unit: string): Review {
  const entry = courtEntry(read, court);
  const base = baseStake(read, court);
  // 0 is the value no other check refuses first.
  if (entry === undefined || base === undefined) return { kind: "court", check: checkStake(read, court, 0n) };
  const verdict = amountRule(text, unit);
  if (!verdict.ok) return { kind: "text", ...(verdict.message === undefined ? {} : { message: verdict.message }) };
  // While staking is open the press applies now, so one that leaves no stake in the court does what Unstake All does
  // now: when that changes nothing, Stake stays off with the line the court card shows under its Unstake All.
  if (
    read.phase === STAKING_PHASE &&
    base + verdict.change <= 0n &&
    unstakeChangesNothing(read.phase, entry.applied, entry.view)
  )
    return { kind: "text", message: whyUnstakingChangesNothing(entry.applied, entry.view, unit) };
  const made = newStakeFrom(base, text);
  if (!made.ok)
    return { kind: "text", message: made.error === "negative-stake" ? unstakeAtMost(base, unit) : TOO_LARGE };
  return {
    kind: "stake",
    change: verdict.change,
    base,
    newStake: made.value,
    check: checkStake(read, court, made.value),
  };
}

/**
 * The review a press can send: a change the check passes, and never a change of 0 ("0", "-0", "0.00"), in any phase,
 * because that would set the stake to the one it counts from and cost gas for no change.
 */
export const sendableOf = (reviewed: Review | undefined): Extract<Review, { kind: "stake" }> | undefined =>
  reviewed?.kind === "stake" && reviewed.check.ok && reviewed.change !== 0n ? reviewed : undefined;

/** The field's message for a block the field explains; the others show apart from the field. */
export function fieldBlock(reviewed: Review, read: StakingRead, court: bigint, unit: string): string | undefined {
  if (reviewed.kind === "text") return reviewed.message;
  if (reviewed.kind === "court" || reviewed.check.ok) return undefined;
  switch (reviewed.check.blockedBy) {
    case "below-min":
      return belowMin(courtEntry(read, court)?.minStake ?? 0n, unit, reviewed.change);
    case "cap":
      return CAP;
    case "balance":
      return balanceTooLow(unit);
    case "available":
      return onlyAvailable(availableOf(read), unit);
    default:
      return undefined;
  }
}

/**
 * Outside the staking phase the contract queues every request unchecked, and a juror already in as many courts
 * as the contract allows (the applied list, which the contract's cap counts) asks for a new court.
 */
export const capWhilePaused = (read: StakingRead, court: bigint, newStake: bigint) =>
  read.phase !== STAKING_PHASE && stakePathCapReached(read.applied.courtIds, read.maxStakePaths, court, newStake);
