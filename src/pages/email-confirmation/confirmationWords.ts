import type { EmailConfirmationOutcome } from "../../core/index.ts";
import { unreachable } from "../../data/index.ts";
import type { LiveNoticeProps } from "../../ui/index.ts";

const FAILED = "Confirmation Failed";

/** Set words for every outcome; the only value shown is core's checked address, in full. */
export function confirmationLine(outcome: EmailConfirmationOutcome): LiveNoticeProps {
  switch (outcome.outcome) {
    case "confirmed":
      return { variant: "success", title: "Email Confirmed", msg: `The email for ${outcome.address} is verified.` };
    case "expired":
      return {
        variant: "error",
        title: FAILED,
        msg: "This confirmation link has expired. Send a new one from Notification Settings.",
      };
    case "invalid":
      return {
        variant: "error",
        title: FAILED,
        msg: "This confirmation link is not valid. It may have been used already or replaced by a newer one.",
      };
    case "missing-params":
      return { variant: "error", title: FAILED, msg: "This confirmation link is incomplete." };
    case "failed":
      return {
        variant: "warning",
        title: "The app could not tell whether your email was confirmed.",
        msg: "Open the link again to retry.",
      };
    case "not-configured":
      return { variant: "info", title: "Email confirmation is not available on this site.", msg: "" };
    default:
      return unreachable(outcome);
  }
}
