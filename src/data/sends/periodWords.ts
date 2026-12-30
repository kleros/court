import { chainName, type PeriodSendResult } from "../../core/index.ts";
import type { PeriodEntry, PeriodProgress, PeriodResultCode, PeriodResultEntry } from "./periodOutcomes.ts";
import { NOT_CHECKED, REQUEST_IN_FLIGHT, type StakeTone } from "./stakeWords.ts";
import { unreachable } from "./unreachable.ts";

/** Words other sends share: the title says what the app observed, the message what may still happen or be done. */
export const NOT_ANSWERED = {
  title: "Your wallet has not answered for 5 minutes.",
  msg: "If you accept the request there, the transaction is still sent.",
};
export const NOT_TOLD = {
  title: "The app could not tell whether the transaction was sent.",
  msg: "Check your wallet's activity before you try again.",
};
export const NOT_CONFIRMED = {
  title: "Not confirmed after 10 minutes.",
  msg: "The transaction may still go through. The app keeps checking while this page is open.",
};

interface PeriodWords {
  readonly tone: StakeTone;
  /** The first sentence. */
  readonly title: string;
  readonly msg?: string;
  /** The result is about a transaction: its hash is shown with it. */
  readonly transaction: boolean;
}

/**
 * The code of a send's result. An error of the wallet's does not say whether anything was sent; `hasOpened` does:
 * whether the transaction request opened in the wallet.
 */
export function periodResultCode(result: PeriodSendResult, hasOpened: boolean): PeriodResultCode {
  if (result.ok) return result.outcome;
  switch (result.error) {
    case "wallet-error":
    case "failed":
      return hasOpened ? "not-told" : "not-checked";
    case "wallet-timeout":
      return hasOpened ? "timeout-request" : "timeout";
    case "pending":
      return result.hash === undefined ? "not-told" : "pending";
    case "invalid-plan":
    case "read-failed":
      return "not-checked";
    case "rejected":
    case "reverted":
    case "state-changed":
    case "not-due":
    case "pass-refused":
    case "ruling-refused":
    case "wrong-account":
    case "wrong-chain":
    case "in-flight":
      return result.error;
    default:
      return unreachable(result.error);
  }
}

/** The label of a result away from its case: the case and its chain, and the account when it is not the current one. */
export function periodLabel(
  { chainId, disputeId, account, result }: PeriodResultEntry,
  short: (account: string) => string,
): string {
  const label = `Case #${String(disputeId)} on ${chainName(chainId)}`;
  return result.otherAccount ? `${label}, account ${short(account)}` : label;
}

/**
 * The words of a result. Each says only what the app observed; no wallet, RPC or contract text. `short` writes an
 * account as the page does.
 */
export function periodResultWords(
  { chainId, account }: Pick<PeriodEntry, "chainId" | "account">,
  code: PeriodResultCode,
  short: (account: string) => string,
): PeriodWords {
  const words = (tone: StakeTone, title: string, msg?: string): PeriodWords => ({
    tone,
    title,
    ...(msg === undefined ? {} : { msg }),
    transaction: false,
  });
  const aboutTransaction = (tone: StakeTone, title: string, msg?: string): PeriodWords => ({
    ...words(tone, title, msg),
    transaction: true,
  });
  switch (code) {
    case "advanced":
      return aboutTransaction("success", "Period passed.");
    case "ruled":
      return aboutTransaction("success", "Ruling executed.");
    case "unknown":
      return aboutTransaction(
        "warning",
        "The transaction is on the chain, but the app could not confirm that it changed this case.",
      );
    case "rejected":
      return words("info", "You rejected the request in your wallet.", "Nothing was sent.");
    case "not-checked":
      return words("error", NOT_CHECKED, "You can try again.");
    case "timeout":
      return words("warning", NOT_ANSWERED.title, "Nothing was sent.");
    case "timeout-request":
      return words("warning", NOT_ANSWERED.title, NOT_ANSWERED.msg);
    case "late":
      return aboutTransaction("warning", "An earlier transaction may still go through.");
    case "not-told":
      return words("warning", NOT_TOLD.title, NOT_TOLD.msg);
    // Somebody else's pass can have come first, so it never asks to try again.
    case "reverted":
      return aboutTransaction("error", "The transaction failed.", "It did not change this case.");
    case "pending":
      return aboutTransaction("warning", NOT_CONFIRMED.title, NOT_CONFIRMED.msg);
    case "state-changed":
      return words("warning", "This case has changed, so nothing was sent.");
    case "not-due":
      return words(
        "warning",
        "This button works from one hour after the period's end.",
        "That time has not come yet, so nothing was sent.",
      );
    case "pass-refused":
      return words("warning", "The chain refuses this now, so nothing was sent.");
    case "ruling-refused":
      return words("warning", "This case's contract refuses the ruling, so nothing was sent.");
    case "wrong-account":
    case "wrong-chain": {
      // "was not on" holds whether the wallet shows another chain, another account or none.
      const on = code === "wrong-chain" ? chainName(chainId) : `account ${short(account)}`;
      return words("error", `Your wallet was not on ${on}, so nothing was sent.`);
    }
    case "in-flight":
      return words("warning", REQUEST_IN_FLIGHT);
    default:
      return unreachable(code);
  }
}

/** The line of a press while it runs. */
export function periodProgressWords(progress: PeriodProgress): string {
  switch (progress) {
    case "checking":
      return "Checking this case…";
    case "wallet":
      return "Waiting for your wallet…";
    case "confirming":
      return "Waiting for the transaction to be confirmed.";
    default:
      return unreachable(progress);
  }
}
