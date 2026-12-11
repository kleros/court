import { exactWithUnit } from "./stakeWindowWords.ts";

// Every text Unstake All's window and the Courts page's notes about it write themselves; a result's words are
// stakeResultWords', and the notes the stake window shares are stakeWindowWords'.

export const unstakeTitle = (court: string) => `Unstake from ${court}`;
export const UNSTAKE_TITLE_BEFORE_NAME = "Unstake from";
export const unstakeQuestion = (unit: string) => `Unstake all of your ${unit} from this court?`;
export const stakeHere = (stake: bigint, unit: string) => `Your stake in this court: ${exactWithUnit(stake, unit)}`;
export const STAKE_NOT_CHECKED = "This court's stake could not be checked.";
export const NOT_REFRESHED = "Not refreshed";
export const UPDATING_COURTS = "Updating your courts...";
export const LOCK_IN_FLIGHT =
  "Your last stake change is still being processed. Unstake All is available again once it finishes.";

/** A court with an applied stake and a queued request for it that runs after the exit. */
export const leaveBeforeQueued = (finalStake: bigint, unit: string) =>
  `You leave this court now, but your queued request for it runs later. If nothing changes before the queue runs, it then sets your stake here to ${exactWithUnit(finalStake, unit)}.`;

/** A court whose only stake is a queued request: the exit changes nothing now. */
export const stillQueued = (finalStake: bigint, unit: string) =>
  `Your stake in this court is still in the queue (${exactWithUnit(finalStake, unit)}). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.`;
