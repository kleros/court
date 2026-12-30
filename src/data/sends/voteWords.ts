import {
  chainName,
  MIN_JUSTIFICATION_LENGTH,
  type VoteAnswer,
  type VoteCheck,
  type VoteWarning,
} from "../../core/index.ts";
import type { VoteEntry, VoteOutcome, VoteProgress, VoteResultCode } from "./voteOutcomes.ts";
import type { StakeTone } from "./stakeWords.ts";
import { unreachable } from "./unreachable.ts";

export interface VoteWords {
  readonly tone: StakeTone;
  /** The first sentence. */
  readonly title: string;
  readonly msg?: string;
  /** The result is about a transaction: its hash is shown with it. */
  readonly transaction: boolean;
}

/** Why a vote's text cannot be sent yet: the line under the box, and the words of a press it stopped. */
export const TEXT_TOO_SHORT = `Write at least ${String(MIN_JUSTIFICATION_LENGTH)} characters to explain your vote.`;

/** Under an answer above the case's limit, and the words of one that core refuses for it. */
export const ANSWER_NOT_ACCEPTED = "This case does not accept this answer.";

const ALREADY_CAST = "Your votes are already cast.";
const NOT_PREPARED = "This answer could not be prepared, so nothing was sent.";
const NOT_SENT = "Your vote was not sent.";
const NO_ANSWER = "Your wallet has not answered for 5 minutes.";
const FAILED = "The transaction failed.";

/** The label of a result away from its card: the case and its chain, and the account when it is not the current one. */
export function voteLabel({ chainId, disputeId, account, result }: VoteOutcome, short: (account: string) => string) {
  const label = `Case #${String(disputeId)} on ${chainName(chainId)}`;
  return result.otherAccount ? `${label}, account ${short(account)}` : label;
}

/**
 * The words of a result. Each says only what the app observed; no wallet, RPC, service or contract text. `short` writes
 * an account as the page does.
 */
export function voteResultWords(
  { chainId, account }: Pick<VoteEntry, "chainId" | "account">,
  code: VoteResultCode,
  short: (account: string) => string,
): VoteWords {
  const words = (tone: StakeTone, title: string, msg?: string): VoteWords => ({
    tone,
    title,
    ...(msg === undefined ? {} : { msg }),
    transaction: false,
  });
  const aboutTransaction = (tone: StakeTone, title: string, msg?: string): VoteWords => ({
    ...words(tone, title, msg),
    transaction: true,
  });
  switch (code) {
    case "sent":
      return aboutTransaction("success", "Vote sent.");
    case "already-cast":
      return words("success", ALREADY_CAST);
    case "cast":
      return words("success", "Your votes are cast.");
    case "cast-other-value":
      return words(
        "warning",
        "Your votes were already cast with another answer.",
        "The card shows the one that counts.",
      );
    case "rejected":
      return words("info", "You rejected the request in your wallet.", NOT_SENT);
    case "wallet-error":
      return words("error", "Your wallet reported an error.", NOT_SENT);
    case "not-told":
      return aboutTransaction(
        "warning",
        "The app could not tell whether your vote was sent.",
        "Check your wallet's activity before you try again.",
      );
    case "not-prepared":
      return words("error", NOT_PREPARED);
    case "timeout":
      return words("warning", NO_ANSWER, NOT_SENT);
    case "timeout-request":
      return words("warning", NO_ANSWER, "If you accept the request there, your vote is still sent.");
    case "late":
      return aboutTransaction(
        "warning",
        "An earlier transaction may still go through.",
        "If it does, that one counts.",
      );
    case "reverted":
    case "reverted-earlier":
      return aboutTransaction("error", FAILED, "Your vote was not counted.");
    case "reverted-open":
      return aboutTransaction("error", FAILED, "Your vote was not counted. You can try again.");
    case "pending":
      return aboutTransaction(
        "warning",
        "Not confirmed after 10 minutes, so it is not known yet whether your vote counts.",
        "The app keeps checking while this page is open.",
      );
    case "wrong-account":
    case "wrong-chain": {
      // "was not on" holds whether the wallet shows another chain, another account or none.
      const on = code === "wrong-chain" ? chainName(chainId) : `account ${short(account)}`;
      return words("error", `Your wallet was not on ${on}, so your vote was not sent.`, "Switch it, then try again.");
    }
    case "read-failed":
      return words(
        "error",
        "The app could not finish its checks before sending, so your vote was not sent.",
        "You can try again.",
      );
    case "period-ended":
      return words("warning", "The period ended before your vote was sent.");
    case "votes-changed":
      return words("warning", "Your votes changed while you were sending.", "Check them and press again.");
    case "text-too-short":
      return words("warning", TEXT_TOO_SHORT);
    default:
      return unreachable(code);
  }
}

/** The line of a press while it runs. */
export function voteProgressWords(progress: VoteProgress): string {
  switch (progress) {
    case "checking":
      return "Checking your votes…";
    case "signing":
      return "Waiting for your signature…";
    case "signing-text":
      return "Waiting for your signature to save your justification.";
    case "saving-text":
      return "Saving your justification…";
    case "wallet":
      return "Waiting for your wallet…";
    case "confirming":
      return "Waiting for the transaction to be confirmed.";
    default:
      return unreachable(progress);
  }
}

/**
 * That the juror's text was not saved, beside the press's line or its result; undefined while nothing says so. The
 * service takes no text after the vote, so while the wallet can still refuse the transaction it says how to try again.
 */
export function unsavedTextWords({
  progress,
  unsavedText,
  result,
}: Pick<VoteEntry, "progress" | "unsavedText" | "result">): string | undefined {
  const goesOn =
    result === undefined && progress === "wallet"
      ? " Your vote goes on. To try again, reject the request in your wallet."
      : "";
  switch (unsavedText) {
    case undefined:
      return undefined;
    case "not-signed":
      return `You did not sign for your justification, so it was not saved.${goesOn}`;
    case "not-confirmed":
      return `We could not confirm that your justification was saved.${goesOn}`;
    case "not-saved":
      return `Your justification was not saved.${goesOn}`;
    default:
      return unreachable(unsavedText);
  }
}

/** Results whose second sentence speaks of the vote's card or of its page. */
const SPEAKS_OF_CARD: readonly VoteResultCode[] = ["cast-other-value", "pending", "votes-changed"];

/** The text of a result's toast, which has no card beside it. */
export function voteToastText(outcome: VoteOutcome, { title, msg }: VoteWords): string {
  const second = SPEAKS_OF_CARD.includes(outcome.result.code) ? undefined : msg;
  return [title, second, unsavedTextWords(outcome)].filter((part) => part !== undefined).join(" ");
}

/** What the sentence of a refused answer needs: the answer, and what the case takes. */
export interface AnswerLimits {
  readonly answer: VoteAnswer;
  /** The most decimal places of a number. */
  readonly precision: number;
  /** The largest number the case accepts, as the page writes it. */
  readonly largest: string;
}

/** Why the check of a vote does not open: core's reason for this answer, seats and text. */
export function voteCheckWords(
  error: Extract<VoteCheck, { readonly ok: false }>["error"],
  { answer, precision, largest }: AnswerLimits,
): string {
  switch (error) {
    case "not-a-number":
      return "Enter a number, with a dot before the decimals.";
    case "too-many-decimals":
      if (precision === 0) return "Enter a whole number.";
      return `Use at most ${String(precision)} decimal place${precision === 1 ? "" : "s"}.`;
    case "above-max":
    case "above-number-of-choices":
      if (answer.kind === "number") return `This number is too large. The largest this case accepts is ${largest}.`;
      if (answer.kind === "options") return "This case does not accept this combination of answers.";
      return ANSWER_NOT_ACCEPTED;
    case "invalid-date":
      return "Choose a date.";
    case "date-out-of-range":
      return answer.kind === "date" && answer.year >= 1970
        ? "Choose an earlier day."
        : "Choose 1 January 1970 or a later day.";
    case "invalid-hash":
      return "Enter a hash: 0x and up to 64 characters, 0-9 and a-f.";
    case "justification-required":
      return TEXT_TOO_SHORT;
    case "not-voting-period":
      return "This period has ended, so nothing was sent.";
    case "nothing-to-send":
      return ALREADY_CAST;
    // Correct controls cannot cause any of these; only a reveal of a hidden vote ends in the last two.
    case "invalid-input":
    case "not-offered":
    case "unknown-option":
    case "duplicate-option":
    case "unknown-reserved":
    case "not-whole-day":
    case "not-canonical":
    case "invalid-number-of-choices":
    case "not-an-answer":
    case "decode-mismatch":
    case "invalid-request":
    case "commit-mismatch":
    case "no-revealable-value":
      return NOT_PREPARED;
    default:
      return unreachable(error);
  }
}

/** A warning of core's as the juror reads it; undefined for one there is nothing to do about. */
export function voteWarningWords(warning: VoteWarning): string | undefined {
  switch (warning.kind) {
    case "storage-unavailable":
    case "storage-write-failed":
      // The key for justifications is asked for again by the next press. The other items belong to hidden votes.
      return warning.item === "justification-draft" ? "This browser cannot save your draft." : undefined;
    // Only a hidden vote gives the last three.
    case "derived-key-signer-mismatch":
    case "derived-key-not-recoverable":
    case "salt-signer-mismatch":
    case "salt-not-recoverable":
    case "salt-not-repeated":
      return undefined;
    default:
      return unreachable(warning);
  }
}
