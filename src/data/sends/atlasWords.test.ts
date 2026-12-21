import { describe, expect, it } from "vitest";
import type { AtlasSignInError, EmailSaveError, UnsubscribeError } from "../../core/index.ts";
import { signInLine, unsubscribeLine, writeLine, type AtlasLine } from "./atlasWords.ts";

const error = (text: string): AtlasLine => ({ tone: "error", text });
const warning = (text: string): AtlasLine => ({ tone: "warning", text });

// Keyed by every code of core's unions, so a new code fails the type check here as well as in the words.

const SIGN_IN_FAILED = error("Failed to sign in");
const SIGN_IN: Record<AtlasSignInError, AtlasLine | "none"> = {
  "not-configured": SIGN_IN_FAILED,
  "no-account": "none",
  "in-flight": SIGN_IN_FAILED,
  "invalid-request": SIGN_IN_FAILED,
  refused: SIGN_IN_FAILED,
  "http-error": SIGN_IN_FAILED,
  timeout: SIGN_IN_FAILED,
  "network-error": SIGN_IN_FAILED,
  "invalid-reply": SIGN_IN_FAILED,
  "no-nonce": SIGN_IN_FAILED,
  rejected: error("You rejected the request in your wallet."),
  "wallet-error": SIGN_IN_FAILED,
  "wallet-timeout": error("Your wallet has not answered this request for 5 minutes."),
  "invalid-chain": SIGN_IN_FAILED,
  "wrong-account": "none",
  "invalid-signature": SIGN_IN_FAILED,
  "no-token": SIGN_IN_FAILED,
  "unusable-token": SIGN_IN_FAILED,
  "storage-unavailable": SIGN_IN_FAILED,
  failed: SIGN_IN_FAILED,
};

/** Each code with the state core gives it (before any request, or after one was sent) and its two lines. */
interface WriteCase {
  readonly state: "unchanged" | "unknown";
  readonly save: AtlasLine;
  readonly resend: AtlasLine;
}
const FALLBACK: WriteCase = {
  state: "unchanged",
  save: error("Failed to update email"),
  resend: error("Failed to resend verification email"),
};
const NOT_CONFIRMED: WriteCase = {
  state: "unknown",
  save: warning("Couldn't confirm the email change."),
  resend: warning("Couldn't confirm the resend."),
};
const WRITE: Record<Exclude<EmailSaveError, "signed-out">, WriteCase> = {
  "not-configured": FALLBACK,
  "no-account": FALLBACK,
  "in-flight": FALLBACK,
  "settings-not-loaded": FALLBACK,
  "invalid-email": FALLBACK,
  "no-email": FALLBACK,
  refused: { ...FALLBACK, state: "unknown" },
  "http-error": NOT_CONFIRMED,
  timeout: NOT_CONFIRMED,
  "network-error": NOT_CONFIRMED,
  "invalid-reply": NOT_CONFIRMED,
  "not-confirmed": NOT_CONFIRMED,
  failed: NOT_CONFIRMED,
};

const UNSUBSCRIBE: Record<Exclude<UnsubscribeError, "signed-out">, AtlasLine> = {
  "not-configured": error("Failed to unsubscribe"),
  "no-account": error("Failed to unsubscribe"),
  "in-flight": error("Failed to unsubscribe"),
  "settings-not-loaded": error("Failed to unsubscribe"),
  "no-email": error("Failed to unsubscribe"),
  refused: error("Failed to unsubscribe"),
  "http-error": warning("Couldn't confirm unsubscribe."),
  timeout: warning("Couldn't confirm unsubscribe."),
  "network-error": warning("Couldn't confirm unsubscribe."),
  "invalid-reply": warning("Couldn't confirm unsubscribe."),
  "not-confirmed": warning("Couldn't confirm unsubscribe."),
  failed: warning("Couldn't confirm unsubscribe."),
};

describe("signInLine", () => {
  it("gives no line for a sign-in that succeeded", () => {
    expect(signInLine({ ok: true, account: "0x00000000000000000000000000000000000A11cE" })).toBe("none");
  });

  it.each(Object.entries(SIGN_IN))("%s: its line, or none when the view moves to another account", (code, line) => {
    expect(signInLine({ ok: false, error: code as AtlasSignInError })).toEqual(line);
  });

  it("shows Atlas's own text of a refusal as it came, and the fallback when the text is empty", () => {
    expect(signInLine({ ok: false, error: "refused", message: "<b>Nonce expired</b>" })).toEqual(
      error("<b>Nonce expired</b>"),
    );
    expect(signInLine({ ok: false, error: "refused", message: "" })).toEqual(SIGN_IN_FAILED);
  });
});

describe("writeLine", () => {
  it("names what succeeded", () => {
    expect(writeLine("save", { ok: true, outcome: "added" })).toEqual({ tone: "success", text: "Saved settings." });
    expect(writeLine("save", { ok: true, outcome: "updated" })).toEqual({ tone: "success", text: "Saved settings." });
    expect(writeLine("resend", { ok: true, outcome: "verification-sent" })).toEqual({
      tone: "success",
      text: "Verification email sent",
    });
  });

  it.each(Object.entries(WRITE))(
    "%s: the action's fallback before a request or for a refusal, the could-not-confirm line otherwise",
    (code, { state, save, resend }) => {
      const result = { ok: false, error: code as EmailSaveError, state } as const;
      expect(writeLine("save", result)).toEqual(save);
      expect(writeLine("resend", result)).toEqual(resend);
    },
  );

  it("re-derives the sign-in for a signed-out result, before sending or after a refusal", () => {
    for (const state of ["unchanged", "unknown"] as const) {
      expect(writeLine("save", { ok: false, error: "signed-out", state })).toBe("re-derive");
      expect(writeLine("resend", { ok: false, error: "signed-out", state })).toBe("re-derive");
    }
  });

  it("shows Atlas's own text of a refusal as it came", () => {
    const refused = { ok: false, error: "refused", state: "unknown" } as const;
    expect(writeLine("save", { ...refused, message: "Email already in use" })).toEqual(error("Email already in use"));
    expect(writeLine("resend", { ...refused, message: "Too many requests" })).toEqual(error("Too many requests"));
    expect(writeLine("save", { ...refused, message: "" })).toEqual(error("Failed to update email"));
  });
});

describe("unsubscribeLine", () => {
  it("gives the toast's line for an Unsubscribe that succeeded", () => {
    expect(unsubscribeLine({ ok: true })).toEqual({
      tone: "success",
      text: "You have been unsubscribed from email notifications.",
    });
  });

  it.each(Object.entries(UNSUBSCRIBE))("%s: its line", (code, line) => {
    expect(unsubscribeLine({ ok: false, error: code as UnsubscribeError })).toEqual(line);
  });

  it("re-derives the sign-in for a signed-out result, and shows Atlas's own text of a refusal", () => {
    expect(unsubscribeLine({ ok: false, error: "signed-out" })).toBe("re-derive");
    expect(unsubscribeLine({ ok: false, error: "refused", message: "User not found" })).toEqual(
      error("User not found"),
    );
  });
});
