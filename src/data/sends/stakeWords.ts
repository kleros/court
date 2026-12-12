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

const NOT_KNOWN =
  "The result is not known yet. Not confirmed after 10 minutes. The app keeps checking while this page is open. Wait for it before you change this stake again.";

/**
 * The words of a result. Each says only what the app observed; no wallet, RPC or contract text. `where`: a toast has no
 * details below it to point to. The press control is Stake in the stake window and Yes in Unstake All's confirm.
 */
export function stakeResultWords(
  entry: SendEntry,
  result: SendResult,
  where: "origin" | "toast",
  format: StakeWordsFormat,
): StakeWords {
  const press = entry.base === undefined ? "Yes" : "Stake";
  const own = !result.otherAccount;
  const words = (tone: StakeTone, text: string, transaction = false): StakeWords => ({ tone, text, transaction });
  const code: StakeResultCode = result.code;
  switch (code) {
    case "applied": {
      const stake = format.amount(entry.value);
      if (entry.value === 0n)
        return words(
          "success",
          own
            ? `You left ${entry.label}. Your stake there is now ${stake}.`
            : `Left ${entry.label}: the stake there is now ${stake}.`,
          true,
        );
      return words(
        "success",
        own ? `Stake set. Your stake in ${entry.label} is now ${stake}.` : `Stake set: ${stake} in ${entry.label}.`,
        true,
      );
    }
    case "queued":
      return words(
        "info",
        "Request queued. Staking is paused, so it applies when the queue runs, if it is still valid then.",
        true,
      );
    case "unknown":
      return words(
        "warning",
        "The transaction was confirmed, but the app could not tell whether your stake changed. Check your stake in this court.",
        true,
      );
    case "reverted":
      return words(
        "error",
        "The transaction failed on the network. Your stake did not change. You can try again.",
        true,
      );
    case "pending-hash":
      return words("warning", NOT_KNOWN, true);
    case "pending-nohash":
      return words(
        "warning",
        "Your wallet answered, but not with a transaction the app can follow. Check your wallet's activity, then your stake here.",
      );
    case "timeout-read":
      return words("warning", `Your wallet did not answer for 5 minutes, so nothing was sent. Press ${press} again.`);
    case "timeout-request":
      return words("warning", "Your wallet has not answered this request for 5 minutes.");
    case "late-waiting":
      return words("info", WALLET_ANSWERED, true);
    case "rejected":
      return words("info", "You rejected the request in your wallet. Nothing was sent.");
    case "failed":
      return words("error", "Failed to set stake. Please try again.");
    case "wrong-account":
      return words(
        "error",
        `Your wallet is on another account, so nothing was sent. Switch back to ${format.account(entry.account)} and press ${press} again.`,
      );
    case "wrong-chain":
      return words(
        "error",
        `Your wallet is on another network, so nothing was sent. Switch it to ${chainName(entry.chainId)}, then press ${press} again.`,
      );
    case "read-failed":
      return words("error", "The latest figures could not be read, so nothing was sent.");
    case "blocked":
      return words("warning", "Something changed since you opened this, so nothing was sent.");
    case "changed":
      return words(
        "warning",
        where === "origin"
          ? `Something changed since you opened this, so nothing was sent. Check the details below and press ${press} again.`
          : "Something changed since you opened this, so nothing was sent.",
      );
    case "base-changed":
      return words("warning", BASE_CHANGED);
    case "in-flight":
      return words(
        "warning",
        `Your last stake change is still being processed, so nothing was sent. Wait for it to finish, then press ${press} again.`,
      );
    default:
      return unreachable(code);
  }
}
