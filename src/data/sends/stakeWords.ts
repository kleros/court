import { chainName } from "../../core/index.ts";
import type { SendEntry, SendResult, StakeResultCode } from "./outcomes.ts";
import { unreachable } from "./unreachable.ts";

/** How the page writes what the words name, so the words show amounts and accounts as every other figure does. */
export interface StakeWordsFormat {
  /** A stake amount with its unit ("148,216.75 PNK"). */
  readonly amount: (value: bigint) => string;
  /** An account, shortened. */
  readonly account: (account: string) => string;
}

export type StakeTone = "success" | "info" | "warning" | "error";

export interface StakeWords {
  readonly tone: StakeTone;
  readonly text: string;
  /** The result is about a transaction: its hash is shown with it. */
  readonly transaction: boolean;
}

/** The label of a send's result on every surface: court and chain, and the account when it is not the current one. */
export function stakeLabel(entry: SendEntry, result: SendResult, format: StakeWordsFormat): string {
  const label = `${entry.label} on ${chainName(entry.chainId)}`;
  return result.otherAccount ? `${label}, account ${format.account(entry.account)}` : label;
}

/** A press refused because the stake its change was typed on moved: a result's words and the stake window's line. */
export const BASE_CHANGED = "Your stake changed. Check the amount and press again.";
/** The wallet gave a hash and the receipt is awaited: a late answer's result and a press's progress note. */
export const WALLET_ANSWERED = "Your wallet answered. Waiting for the transaction to be confirmed.";
/**
 * An earlier send for the same chain and account still runs: the in-flight result's words, and the line the stake window
 * and the Courts page show while that lock holds their press.
 */
export const REQUEST_IN_FLIGHT = "Your last request is still being processed. You can send another once it finishes.";

const NOT_KNOWN =
  "The result is not known yet. Not confirmed after 10 minutes. The app keeps checking while this page is open. Wait for it before you change this stake again.";
/** The app cannot tell whether the stake changed: the juror checks the wallet's activity, then the court's stake. */
const NOT_TOLD =
  "The app could not tell whether your stake changed. Check your wallet's activity, then your stake in this court, before you change it again.";
/** A check before sending did not finish: nothing was sent. */
export const NOT_CHECKED = "The app could not finish its checks before sending, so nothing was sent.";
export const NOT_SENT = `${NOT_CHECKED} You can try again.`;
export const CHANGED = "Something changed since you opened this, so nothing was sent.";

/**
 * The words of a result. Each says only what the app observed; no wallet, RPC or contract text. `where`: a toast has no
 * window beside it, so its words never ask for something done in a window. It keeps only the first sentence of words
 * that do, except a refusal on a moved stake, which asks to check the amount: its toast takes the changed result's
 * sentence instead. The press control is Stake in the stake window and Yes in Unstake All's confirm.
 */
export function stakeResultWords(
  entry: SendEntry,
  result: SendResult,
  where: "origin" | "toast",
  format: StakeWordsFormat,
): StakeWords {
  const press = entry.base === undefined ? "Yes" : "Stake";
  const words = (tone: StakeTone, text: string, transaction = false): StakeWords => ({ tone, text, transaction });
  const code: StakeResultCode = result.code;
  switch (code) {
    // The same words for every value and account: a stake of 0 says the court was left, and the label names another
    // account.
    case "applied":
      return words("success", `Stake set. The stake in ${entry.label} is now ${format.amount(entry.value)}.`, true);
    case "queued":
      return words(
        "info",
        "Request queued. Staking was paused, so it applies when the queue runs, if it is still valid then.",
        true,
      );
    case "unknown":
      return words("warning", NOT_TOLD, true);
    case "reverted":
      return words("error", "The transaction failed. It did not change your stake. You can try again.", true);
    case "pending-hash":
      return words("warning", NOT_KNOWN, true);
    case "pending-nohash":
      return words("warning", NOT_TOLD);
    case "timeout-read":
      return words("warning", NOT_SENT);
    case "timeout-request":
      return words("warning", "Your wallet has not answered this request for 5 minutes.");
    case "late-waiting":
      return words("info", WALLET_ANSWERED, true);
    case "rejected":
      return words("info", "You rejected the request in your wallet. Nothing was sent.");
    case "failed":
      return words("error", NOT_TOLD);
    case "wrong-chain":
    case "wrong-account": {
      // "was not on" holds whether the wallet shows another chain, another account or none.
      const on = code === "wrong-chain" ? chainName(entry.chainId) : `account ${format.account(entry.account)}`;
      const notSent = `Your wallet was not on ${on}, so nothing was sent.`;
      return words("error", where === "origin" ? `${notSent} Switch it to ${on}, then press ${press} again.` : notSent);
    }
    case "read-failed":
      return words("error", NOT_SENT);
    case "blocked":
    case "changed":
      return words("warning", where === "origin" ? `${CHANGED} Review what the window shows now.` : CHANGED);
    // The stake window shows BASE_CHANGED as its field's line instead of this result; a toast has no field to check.
    case "base-changed":
      return words("warning", where === "origin" ? BASE_CHANGED : CHANGED);
    case "in-flight":
      return words("warning", REQUEST_IN_FLIGHT);
    default:
      return unreachable(code);
  }
}
