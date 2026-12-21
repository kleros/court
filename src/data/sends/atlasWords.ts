import type { AtlasSignInResult, EmailSaveResult, UnsubscribeResult } from "../../core/index.ts";
import { unreachable } from "./unreachable.ts";

/** `warning`: the request was sent and the app cannot tell what Atlas did. */
type AtlasTone = "success" | "warning" | "error";

/** A result's one line, shown as plain text. */
export interface AtlasLine {
  readonly tone: AtlasTone;
  readonly text: string;
}

/**
 * What a view does with a result: shows its line; `re-derive`: Atlas signed the account out, so the view shows the
 * sign-in storage holds now (a newer one stays); `none`: no line, because the view moves to another account or no
 * wallet, or shows the account signed in.
 */
export type AtlasWords = AtlasLine | "re-derive" | "none";

const line = (tone: AtlasTone, text: string): AtlasLine => ({ tone, text });

/** Atlas's own text of a refusal when it sent one, else the action's fallback. */
const refusedText = (message: string | undefined, fallback: string) => line("error", message || fallback);

export function signInLine(result: AtlasSignInResult): AtlasLine | "none" {
  if (result.ok) return "none";
  const fallback = "Failed to sign in";
  const { error } = result;
  switch (error) {
    case "rejected":
      return line("error", "You rejected the request in your wallet.");
    case "wallet-timeout":
      return line("error", "Your wallet has not answered this request for 5 minutes.");
    case "refused":
      return refusedText(result.message, fallback);
    case "wrong-account":
    case "no-account":
      return "none";
    // Nothing was stored in each of these.
    case "not-configured":
    case "in-flight":
    case "invalid-request":
    case "http-error":
    case "timeout":
    case "network-error":
    case "invalid-reply":
    case "no-nonce":
    case "wallet-error":
    case "invalid-chain":
    case "invalid-signature":
    case "no-token":
    case "unusable-token":
    case "storage-unavailable":
    case "failed":
      return line("error", fallback);
    default:
      return unreachable(error);
  }
}

const WRITE = {
  save: { done: "Saved settings.", fallback: "Failed to update email", unknown: "Couldn't confirm the email change." },
  resend: {
    done: "Verification email sent",
    fallback: "Failed to resend verification email",
    unknown: "Couldn't confirm the resend.",
  },
} as const;

export function writeLine(action: "save" | "resend", result: EmailSaveResult): AtlasLine | "re-derive" {
  const words = WRITE[action];
  if (result.ok) return line("success", words.done);
  const { error } = result;
  switch (error) {
    case "signed-out":
      return "re-derive";
    case "refused":
      return refusedText(result.message, words.fallback);
    // Refused before any request: nothing changed.
    case "not-configured":
    case "no-account":
    case "in-flight":
    case "settings-not-loaded":
    case "invalid-email":
    case "no-email":
      return line("error", words.fallback);
    // Sent: Atlas may have changed the email.
    case "http-error":
    case "timeout":
    case "network-error":
    case "invalid-reply":
    case "not-confirmed":
    case "failed":
      return line("warning", words.unknown);
    default:
      return unreachable(error);
  }
}

export function unsubscribeLine(result: UnsubscribeResult): AtlasLine | "re-derive" {
  if (result.ok) return line("success", "You have been unsubscribed from email notifications.");
  const fallback = "Failed to unsubscribe";
  const { error } = result;
  switch (error) {
    case "signed-out":
      return "re-derive";
    case "refused":
      return refusedText(result.message, fallback);
    case "not-configured":
    case "no-account":
    case "in-flight":
    case "settings-not-loaded":
    case "no-email":
      return line("error", fallback);
    case "http-error":
    case "timeout":
    case "network-error":
    case "invalid-reply":
    case "not-confirmed":
    case "failed":
      return line("warning", "Couldn't confirm unsubscribe.");
    default:
      return unreachable(error);
  }
}
