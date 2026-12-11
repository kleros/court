import { chainName, type CourtChainId, type StakeDrop, type StakePrediction } from "../../core/index.ts";
import { unreachable, WALLET_ANSWERED, type SendPhase } from "../../data/index.ts";
import { formatAmountUpTo } from "../../ui/index.ts";

// Every text the stake window writes itself; the field's rule messages are amountRule's and a result's words are
// stakeResultWords'. Amounts in a text keep every decimal they have, in the browser's locale, with their unit.

/** An exact amount with its unit ("67,637.75 PNK"). */
export const exactWithUnit = (value: bigint, unit: string) => `${formatAmountUpTo(value, 18)} ${unit}`;

/** A signed change with its unit ("+80,579 PNK", "-500 PNK", "0 PNK"). */
function signedChange(change: bigint, unit: string): string {
  if (change < 0n) return `-${exactWithUnit(-change, unit)}`;
  return change > 0n ? `+${exactWithUnit(change, unit)}` : exactWithUnit(change, unit);
}

export const FIGURES_FAILED = "Your staking figures could not load.";
export const FIGURES_STALE = "These figures could not be refreshed.";
export const UPDATING = "Updating the figures...";
export const STAKE_IN_FLIGHT =
  "Your last stake change is still being processed. Stake is available again once it finishes.";
export const REFUSED_TEXT = "Check the amount and press again.";
export const COURT_NOT_READ = "This court's figures did not load.";
export const CHECK_FAILED = "This stake can't be checked right now.";
export const QUEUE_UNKNOWN = "The queue holds too many requests to check your earlier ones.";
export const SWITCH_REFUSED = "The switch was refused in your wallet. Press Switch again.";
export const SWITCH_FAILED = "The switch did not work. Try again.";

export const title = (unit: string, court: string) => `Stake ${unit} in ${court}`;
export const titleBeforeName = (unit: string) => `Stake ${unit} in`;
export const switchLabel = (chainId: CourtChainId) => `Switch to ${chainName(chainId)}`;
export const unknownCourt = (chainId: CourtChainId) => `This court does not exist on ${chainName(chainId)}.`;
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

export const CAP_WHILE_PAUSED =
  "You're already in 4 courts, the most a juror can join. Staking is paused right now, so this request waits in a queue. When the queue runs, it only goes through if you've left one of your courts by then. Otherwise it's dropped and the gas is lost.";

/** What happens to this request when the queue runs, as its own line. */
export function prediction(predicted: StakePrediction, unit: string): string {
  const dropped = (reason: string) =>
    `Staking is paused, so this request waits in a queue. If nothing changes before the queue runs, it will be dropped then: ${reason}.`;
  switch (predicted) {
    case "applies":
      return "Staking is paused right now, so this request waits in a queue. When the queue runs, it applies if it is still valid then.";
    case "dropped-by-cap":
      return dropped("you would be in more than 4 courts");
    case "dropped-by-balance":
      return dropped(`your ${unit} balance is lower than your total stake would be`);
    case "dropped-by-min":
      return dropped("the stake is below this court's min stake");
    case "unknown":
      return "Staking is paused, so this request waits in a queue. The app could not check whether it will apply when the queue runs.";
    default:
      return unreachable(predicted);
  }
}

/** The prediction under CAP_WHILE_PAUSED, which already says that staking is paused and why the cap matters. */
export function predictionAfterCap(predicted: StakePrediction, unit: string): string {
  switch (predicted) {
    case "applies":
      return "When the queue runs, this request applies if it is still valid then.";
    case "dropped-by-cap":
      return "If nothing changes before the queue runs, this request will be dropped then.";
    case "unknown":
      return "The app could not check whether this request will apply when the queue runs.";
    case "dropped-by-balance":
    case "dropped-by-min":
      return prediction(predicted, unit);
    default:
      return unreachable(predicted);
  }
}

export const overwritten = (finalStake: bigint, unit: string) =>
  `You have an earlier request for this court in the queue. It runs after this one. If nothing changes before the queue runs, it then sets your stake in this court to ${exactWithUnit(finalStake, unit)}.`;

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
  checking: "Checking the latest figures before sending...",
  wallet: "Waiting for your wallet. Answer or reject the request there.",
  confirming: WALLET_ANSWERED,
  settled: WALLET_ANSWERED,
};

/** A result's words as the alert shows them: the first sentence as its title, the rest as its text. */
export function splitSentence(text: string): { readonly title: string; readonly msg?: string } {
  const end = text.indexOf(". ");
  return end === -1 ? { title: text } : { title: text.slice(0, end + 1), msg: text.slice(end + 2) };
}
