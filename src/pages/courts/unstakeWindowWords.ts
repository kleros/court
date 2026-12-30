import { exactWithUnit } from "./stakeWindowWords.ts";

// Every text Unstake All's window writes itself, and the lines a court card shows under its Unstake All, most of them
// the window's too; a result's words are stakeResultWords', and the notes the stake window shares are stakeWindowWords'.

export const unstakeTitle = (court: string) => `Unstake from ${court}`;
export const UNSTAKE_TITLE_BEFORE_NAME = "Unstake from";
export const unstakeQuestion = (unit: string) => `Unstake all of your ${unit} from this court?`;
export const stakeHere = (stake: bigint, unit: string) => `Your stake in this court: ${exactWithUnit(stake, unit)}`;
export const NOT_REFRESHED = "Not refreshed";

/** A court with an applied stake and a queued request for it that runs after the exit. */
export const leaveBeforeQueued = (finalStake: bigint, unit: string) =>
  `You leave this court now, but your queued request for it runs later. If nothing changes before the queue runs, it then sets your stake here to ${exactWithUnit(finalStake, unit)}.`;

/** A court whose only stake is a queued request: the exit changes nothing now. */
export const stillQueued = (finalStake: bigint, unit: string) =>
  `Your stake in this court is still in the queue (${exactWithUnit(finalStake, unit)}). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.`;

/**
 * A court whose exit is queued: its stake still applies until the queue runs, so the juror can still be drawn there.
 * Unstaking moves no tokens, so the words never say the stake comes back.
 */
export const exitQueued = (applied: bigint, unit: string) =>
  `Unstaking from this court is queued. Until the queue runs, your ${exactWithUnit(applied, unit)} stay staked here and you can still be drawn.`;

/**
 * A court whose stake after the queue (`view`) is neither the applied one nor 0 (a queued exit is exitQueued's): a
 * stake, more stake or less stake is queued, with the verbs of the stake window's button. The amount is the net of the
 * juror's queued requests for this court (view - applied). A join says only that the juror has no stake here: a stake
 * in a child court is also set in its parent courts, so it never says the juror cannot be drawn here.
 */
export function queuedChange(view: bigint, applied: bigint, unit: string): string {
  if (applied === 0n)
    return `Staking ${exactWithUnit(view, unit)} in this court is queued. Until the queue runs, you have no stake here.`;
  const stays = `Until the queue runs, your stake here stays ${exactWithUnit(applied, unit)}.`;
  return view > applied
    ? `Staking ${exactWithUnit(view - applied, unit)} more in this court is queued. ${stays}`
    : `Unstaking ${exactWithUnit(applied - view, unit)} from this court is queued. ${stays}`;
}

/** Unstaking changes nothing and the court has no applied stake: why, where stillQueued does not say it. */
export const NOTHING_TO_UNSTAKE = "You have no stake in this court now, so unstaking changes nothing.";

/**
 * For a court where unstaking changes nothing (core unstakeChangesNothing), the line that says why: its exit is
 * queued, its stake is only in the queue, or it has none. The court card shows it under its Unstake All, and the stake
 * window for a press that would leave the court.
 */
export function whyUnstakingChangesNothing(applied: bigint, view: bigint, unit: string): string {
  if (applied > 0n && view === 0n) return exitQueued(applied, unit);
  return view > 0n ? stillQueued(view, unit) : NOTHING_TO_UNSTAKE;
}
