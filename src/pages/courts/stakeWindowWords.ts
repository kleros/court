import { chainName, type CourtChainId, type StakeDrop } from "../../core/index.ts";
import { WALLET_ANSWERED, type SendPhase } from "../../data/index.ts";
import { formatAmountUpTo, formatExactAmount } from "../../ui/index.ts";

// Every text the stake window writes itself; the field's rule messages are amountRule's and a result's words are
// stakeResultWords'. Amounts in a text keep every decimal they have, in the browser's locale, with their unit.

/** An exact amount with its unit ("67,637.75 PNK"). */
export const exactWithUnit = (value: bigint, unit: string) => formatExactAmount(value, unit);

/** A signed change with its unit ("+80,579 PNK", "-500 PNK", "0 PNK"). */
function signedChange(change: bigint, unit: string): string {
  if (change < 0n) return `-${exactWithUnit(-change, unit)}`;
  return change > 0n ? `+${exactWithUnit(change, unit)}` : exactWithUnit(change, unit);
}

/**
 * The court's staking figures could not be read, or the check on them could not run: both windows' failure line, the
 * stake window's check blocks, and the alert of its failed first load.
 */
export const STAKE_NOT_CHECKED = "This court's stake could not be checked.";
export const FIGURES_STALE = "These figures could not be refreshed.";
/**
 * The app is still checking: a shown read is neither fresh nor stale (a read runs, or the next try waits), or a press
 * has not opened its wallet request yet (its fresh read runs, then the wallet's chain read).
 */
export const CHECKING_FIGURES = "Checking the latest figures...";
export const REFUSED_TEXT = "Check the amount and press again.";
export const QUEUE_UNKNOWN =
  "The queue holds too many requests for the app to check, so it cannot tell what happens to your requests when the queue runs.";
/** Under a wrong-chain result, after the wallet refused the switch or it failed. */
export const SWITCH_LINE = "The switch did not go through. Press Switch again.";

export const title = (unit: string, court: string) => `Stake ${unit} in ${court}`;
export const titleBeforeName = (unit: string) => `Stake ${unit} in`;
export const switchLabel = (chainId: CourtChainId) => `Switch to ${chainName(chainId)}`;
export const requestedChange = (change: bigint, unit: string) => `Requested change: ${signedChange(change, unit)}`;

/** The Stake button: the change it sends, or "Stake" when it sends none. */
export function pressLabel(change: bigint | undefined, unit: string): string {
  if (change === undefined) return "Stake";
  return change < 0n ? `Unstake ${exactWithUnit(-change, unit)}` : `Stake ${exactWithUnit(change, unit)}`;
}

/** Below the court's min stake: leaving the court is a separate press, so only a decrease is pointed to it. */
export function belowMin(minStake: bigint, unit: string, change: bigint): string {
  const words = `Below the min stake (${exactWithUnit(minStake, unit)}).`;
  return change < 0n ? `${words} To leave this court, use Unstake All.` : words;
}

export const unstakeAtMost = (stake: bigint, unit: string) =>
  `You can unstake at most ${exactWithUnit(stake, unit)} from this court.`;
export const CAP =
  "You're already in 4 courts, the most a juror can join. Leave one of them before you stake in this court.";
export const balanceTooLow = (unit: string) => `Your ${unit} balance is too low for this stake.`;
export const onlyAvailable = (available: bigint, unit: string) =>
  `You only have ${exactWithUnit(available, unit)} available to stake.`;

/** What the Tip recommends to keep unstaked in the wallet. */
export const KEEP_UNSTAKED = 2_000n * 10n ** 18n;

export const TIP_TITLE = "Tip";
export const tipRisk = (unit: string) =>
  `If you stake all the ${unit} you have and then vote incoherently, your ${unit} balance can fall below your stake. The court can then unstake you from some or all of your courts automatically.`;
/** The Tip's second paragraph, around its bold part. */
export const tipAdvice = (unit: string) =>
  ({
    before: "In order to avoid this scenario, we recommend you to have at least",
    bold: `${formatAmountUpTo(KEEP_UNSTAKED, 0)} unstaked ${unit}`,
    after: "in your wallet.",
  }) as const;

/** The first sentence of every forecast: outside the staking phase the contract queues a request. */
const QUEUED = "Staking is paused, so this request waits in a queue.";

/** A queued request the check found nothing against, or could not check; also Unstake All's line while paused. */
export const QUEUED_FORECAST = `${QUEUED} It applies when the queue runs, if it is still valid then.`;

/** A queued request the queue drops if the balance is still too low for the total stake when it runs. */
export const balanceForecast = (unit: string) =>
  `${QUEUED} Your ${unit} balance is lower than your total stake would be. If that is still so when the queue reaches this request, it is dropped and the gas is lost.`;

/**
 * A queued request the 4-court cap can drop when the queue runs. `exitFirst`: the check found that it applies with the
 * juror's applied courts at the cap, which only a queued request of the juror's that leaves a court before it allows.
 */
export function capForecast(exitFirst: boolean): string {
  const then = exitFirst
    ? "Your queued request to leave a court runs first, so this request applies if it is still valid then."
    : "If you are in 4 other courts when the queue reaches this request, it is dropped and the gas is lost.";
  return `${QUEUED} A juror can join at most 4 courts. ${then}`;
}

export const overwritten = (finalStake: bigint, unit: string) =>
  `You have a queued request for this court. It runs later: if nothing changes before the queue runs, it then sets your stake in this court to ${exactWithUnit(finalStake, unit)}.`;

/** A queued request of this juror that the queue would drop, naming its court and value. */
export function queuedDropped(
  court: string,
  value: bigint,
  unit: string,
  by: StakeDrop,
  becauseOfThis: boolean,
): string {
  const reasons: Record<StakeDrop, string> = {
    min: "it is below that court's min stake",
    cap: "you would be in more than 4 courts",
    balance: `your ${unit} balance is too low`,
  };
  const reason = reasons[by];
  const request = `your queued request for ${court} (${exactWithUnit(value, unit)})`;
  return becauseOfThis
    ? `If nothing changes before the queue runs, this request makes ${request} be dropped then: ${reason}.`
    : `If nothing changes before the queue runs, ${request} will be dropped then: ${reason}.`;
}

export const contractWallet = (nativeSymbol: string) =>
  `This is a contract wallet. Rewards in ${nativeSymbol} can fail to reach it, and the court then skips that payment.`;

/** A press waiting for its result, by its phase ("settled" comes with the result, so a waiting press is never in it). */
export const PROGRESS: Record<SendPhase, string> = {
  checking: CHECKING_FIGURES,
  wallet: "Waiting for your wallet. Answer or reject the request there.",
  confirming: WALLET_ANSWERED,
  settled: WALLET_ANSWERED,
};

/** A result's words as the alert shows them: the first sentence as its title, the rest as its text. */
export function splitSentence(text: string): { readonly title: string; readonly msg?: string } {
  const end = text.indexOf(". ");
  return end === -1 ? { title: text } : { title: text.slice(0, end + 1), msg: text.slice(end + 2) };
}
