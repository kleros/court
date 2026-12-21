import { useCallback } from "react";
import { act, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WagmiProvider } from "wagmi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resendVerificationEmail, unsubscribeFromEmails } from "../core/index.ts";
import { data, refusal } from "../core/testing/atlas-fixture.ts";
import { startAtlasPress } from "../data/sends/atlasOutcomes.ts";
import { type AtlasPressLine, useAtlasToasts } from "../data/sends/index.ts";
import {
  ACCOUNT_KEY,
  atlasServices,
  LATER,
  otherTab,
  settingsAnswer,
  START,
  storedSignIn,
  TOKEN_KEY,
} from "../test/atlas/atlasServices.tsx";
import { dialog, operations, SIGNED_OUT, toggle, UNSUBSCRIBED } from "../test/atlas/notificationsPopover.ts";
import { settle, testStorage } from "../test/routing/renderRouting.tsx";
import { hideLoadingText, isBusy } from "../test/ui/loadingButtons.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createCoreWallet, useWallet } from "../wallet/index.ts";
import { EmailNotifications } from "./index.ts";

// The real store and core, with the store's press starts and core's resends and unsubscribes recorded: a press refused
// before either counts too.
vi.mock("../data/sends/atlasOutcomes.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../data/sends/atlasOutcomes.ts")>();
  return { ...real, startAtlasPress: vi.fn(real.startAtlasPress) };
});
vi.mock("../core/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../core/index.ts")>();
  return {
    ...real,
    resendVerificationEmail: vi.fn(real.resendVerificationEmail),
    unsubscribeFromEmails: vi.fn(real.unsubscribeFromEmails),
  };
});

const A = TEST_ACCOUNT;
const B = OTHER_ACCOUNT;
const MINUTE = 60_000;
const OLD = "old@example.com";
const NEW = "new@example.com";
const NEWEST = "newest@example.com";
const SAVED = "Saved settings.";
const RESENT = "Verification email sent";
const RESEND_UNKNOWN = "Couldn't confirm the resend.";
const UNSUBSCRIBE_UNKNOWN = "Couldn't confirm unsubscribe.";
const UNSUBSCRIBE_REFUSED = "Atlas refused the unsubscribe.";
const NOT_VERIFIED = "Email not verified";
const VERIFY = "Please verify your email address to receive notifications.";
const ASK = "Unsubscribe from all notifications?";
const ASK_MORE = "You will stop receiving notifications from all Kleros Products until you subscribe again.";
const RESEND = "Resend verification email";
const CONFIRM = "Confirm unsubscribe";
const saveWait = (left: string) => `You have recently updated your email. It can be updated again in ${left}.`;
const resendWait = (left: string) => `You can request a new verification email in ${left}`;
const UPDATED = data({ updateEmail: true });
const DELETED = data({ deleteUser: true });
const TOKEN_REFUSED = refusal("Invalid token", "InvalidTokenError");

interface Toasts {
  readonly shown: AtlasPressLine[];
  readonly dismissed: string[];
}

/** Stands in for the page's toast host on the account the wallet shows: keeps each Atlas toast and each dismissal. */
function ToastProbe({ toasts }: { readonly toasts: Toasts }) {
  const wallet = useWallet();
  const show = useCallback(
    (toast: AtlasPressLine) => {
      toasts.shown.push(toast);
    },
    [toasts],
  );
  const dismiss = useCallback(
    (id: string) => {
      toasts.dismissed.push(id);
    },
    [toasts],
  );
  useAtlasToasts(wallet.kind === "connected" ? wallet.address : undefined, show, dismiss);
  return null;
}

/**
 * The trigger as the header renders it, over a test wallet holding A then B (A shown), A signed in, the Atlas session
 * on a scripted Atlas and a stepped clock, and the toasts the page would show. The popover starts closed.
 */
async function setup() {
  const wallet = createTestWallet({ accounts: [A, B] });
  await wallet.connect();
  const storage = testStorage(storedSignIn(A, LATER));
  const t = atlasServices({ wallet: createCoreWallet(wallet.config), storage });
  const toasts: Toasts = { shown: [], dismissed: [] };
  render(
    <WagmiProvider config={wallet.config} reconnectOnMount={false}>
      <t.Wrapper>
        <EmailNotifications connect={() => null} onError={vi.fn()} />
        <ToastProbe toasts={toasts} />
      </t.Wrapper>
    </WagmiProvider>,
  );
  await settle();
  return { ...t, wallet, items: storage.items, toasts, user: userEvent.setup() };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const field = () => within(dialog()).queryByRole("textbox", { name: "Email" }) as HTMLInputElement | null;
/** The email field, which shows only with settings read for this open. */
function shownField() {
  const input = field();
  if (input === null) throw new Error("The settings are not shown.");
  return input;
}
const button = (name: string) => within(dialog()).queryByRole("button", { name }) as HTMLButtonElement | null;
function shownButton(name: string) {
  const found = button(name);
  if (found === null) throw new Error(`There is no ${name} button.`);
  return found;
}
const shows = (text: string) => within(dialog()).queryByText(text) !== null;
const says = (text: string) => dialog().textContent.includes(text);
const notice = () => within(dialog()).queryByRole("note");
function shownNotice() {
  const found = notice();
  if (found === null) throw new Error("The not-verified notice is not shown.");
  return found;
}
/** The result lines: an error or warning is an alert, a success a status. */
const lines = () => [...within(dialog()).queryAllByRole("alert"), ...within(dialog()).queryAllByRole("status")];
const lineTexts = () => lines().map((line) => line.textContent);
const toastTexts = (t: Setup) => t.toasts.shown.map((toast) => toast.line.text);
/** Whether the UpdateEmail sent `email`: a boolean, so that a failure prints no address. */
const sent = (t: Setup, email: string) =>
  t.transport.calls().some((call) => {
    const variables = call.variables as { readonly newEmail?: string } | undefined;
    return call.operation === "UpdateEmail" && variables?.newEmail === email;
  });
const precedes = (first: Node, second: Node) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

interface Read {
  readonly verified?: boolean;
  /** When the wait after the last change ends (ms); none: no wait. */
  readonly waitEnds?: number;
}

/** Atlas's answer to a settings read of `email`, unverified unless `verified`. */
function settingsRead(email: string | null, { verified = false, waitEnds }: Read = {}) {
  const at = waitEnds === undefined ? null : new Date(waitEnds).toISOString();
  return data({ user: { email, isEmailVerified: verified, emailUpdateableAt: at } });
}

/** Opens the popover on a settings read of `email` (settingsRead), and waits for the form. */
async function openWith(t: Setup, email: string | null, read: Read = {}) {
  t.transport.answer(settingsRead(email, read));
  await toggle(t);
  await waitFor(() => {
    expect(shownField().value).toBe(email ?? "");
  });
}

async function typeEmail(t: Setup, text: string) {
  await t.user.clear(shownField());
  await t.user.type(shownField(), text);
}

async function ask(t: Setup) {
  await t.user.click(shownButton("Unsubscribe"));
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the wait after the last change", () => {
  it("counts down each minute and ends at its exact time: Save and Resend wait, also while it reads 0 minutes", async () => {
    const t = await setup();
    await openWith(t, OLD, { waitEnds: START + 10 * MINUTE + 20_000 });
    expect(shows(saveWait("10 minutes"))).toBe(true);
    expect(within(shownNotice()).queryByText(resendWait("10 minutes"))).not.toBeNull();
    await typeEmail(t, NEW);
    expect(shownButton("Save").disabled).toBe(true);
    expect(shownButton(RESEND).disabled).toBe(true);
    await t.clock.advance(MINUTE);
    expect(shows(saveWait("9 minutes"))).toBe(true);
    expect(shows(resendWait("9 minutes"))).toBe(true);
    await t.clock.advance(8 * MINUTE);
    expect(shows(saveWait("1 minute"))).toBe(true);
    expect(shows(resendWait("1 minute"))).toBe(true);
    await t.clock.advance(MINUTE);
    expect(shows(saveWait("0 minutes"))).toBe(true);
    expect(shows(resendWait("0 minutes"))).toBe(true);
    expect(shownButton("Save").disabled).toBe(true);
    expect(shownButton(RESEND).disabled).toBe(true);
    await t.clock.advance(19_999);
    expect(shows(saveWait("0 minutes"))).toBe(true);
    expect(shownButton("Save").disabled).toBe(true);
    expect(shownButton(RESEND).disabled).toBe(true);
    await t.clock.advance(1);
    expect(says("updated again")).toBe(false);
    expect(says("You can request")).toBe(false);
    expect(shownButton("Save").disabled).toBe(false);
    expect(shownButton(RESEND).disabled).toBe(false);
    await typeEmail(t, OLD);
    expect(shownButton("Save").disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("shows for a verified email too, with no not-verified notice and no Resend; Unsubscribe does not wait, and at its end the unchanged email still cannot be saved", async () => {
    const t = await setup();
    await openWith(t, OLD, { verified: true, waitEnds: START + 12 * MINUTE });
    expect(shows(saveWait("12 minutes"))).toBe(true);
    expect(notice()).toBeNull();
    expect(says(NOT_VERIFIED)).toBe(false);
    expect(button(RESEND)).toBeNull();
    expect(shownButton("Unsubscribe").disabled).toBe(false);
    await ask(t);
    expect(shownButton(CONFIRM).disabled).toBe(false);
    await t.clock.advance(12 * MINUTE);
    expect(says("updated again")).toBe(false);
    expect(shownField().value).toBe(OLD);
    expect(shownButton("Save").disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("ends on time also when its end passes between the render that shows it and the effects after that render", async () => {
    const t = await setup();
    // From the moment the wait is on screen the session clock reads 1 ms later: the render showed the wait's last
    // millisecond, and the effects after it run once the wait is over, as on a slow device. The clock steps no further.
    const stepped = t.clock.now.bind(t.clock);
    let late = 0;
    vi.spyOn(t.clock, "now").mockImplementation(() => {
      if (document.body.textContent.includes(resendWait("0 minutes"))) late = 1;
      return stepped() + late;
    });
    await openWith(t, OLD, { waitEnds: START + 1 });
    expect(late).toBe(1);
    expect(says("updated again")).toBe(false);
    expect(says("You can request")).toBe(false);
    expect(shownButton(RESEND).disabled).toBe(false);
  });

  it("ends on time also when part of it passes between the render that shows it and the effects after that render", async () => {
    const t = await setup();
    // From the moment the wait is on screen the session clock reads 800 ms later: the render showed a wait of 1 s, and
    // the effects after it run 800 ms into it.
    const stepped = t.clock.now.bind(t.clock);
    let late = 0;
    vi.spyOn(t.clock, "now").mockImplementation(() => {
      if (document.body.textContent.includes(resendWait("0 minutes"))) late = 800;
      return stepped() + late;
    });
    await openWith(t, OLD, { waitEnds: START + 1000 });
    await t.clock.advance(199);
    expect(shows(resendWait("0 minutes"))).toBe(true);
    expect(shownButton(RESEND).disabled).toBe(true);
    await t.clock.advance(1);
    expect(says("updated again")).toBe(false);
    expect(says("You can request")).toBe(false);
    expect(shownButton(RESEND).disabled).toBe(false);
  });

  it("ends on time also on a clock that reads in steps of 100 ms", async () => {
    const t = await setup();
    // A wake can come before the clock reads any later, as in a browser that coarsens time: the view wakes again until
    // the clock shows the end.
    const stepped = t.clock.now.bind(t.clock);
    vi.spyOn(t.clock, "now").mockImplementation(() => Math.floor(stepped() / 100) * 100);
    await openWith(t, OLD, { waitEnds: START + 20 });
    expect(shows(resendWait("0 minutes"))).toBe(true);
    await t.clock.advance(20);
    expect(shows(resendWait("0 minutes"))).toBe(true);
    await t.clock.advance(100);
    expect(says("updated again")).toBe(false);
    expect(says("You can request")).toBe(false);
    expect(shownButton(RESEND).disabled).toBe(false);
  });
});

describe("the not-verified notice", () => {
  it("shows for an unverified email with its words and Resend, enabled with no wait; a verified email has none", async () => {
    const t = await setup();
    await openWith(t, OLD);
    const shown = shownNotice();
    expect(within(shown).queryByText(NOT_VERIFIED)).not.toBeNull();
    expect(within(shown).queryByText(VERIFY)).not.toBeNull();
    expect(within(shown).getByRole("button", { name: RESEND }).hasAttribute("disabled")).toBe(false);
    expect(says("You can request")).toBe(false);
    expect(lines()).toEqual([]);
    await toggle(t);
    await openWith(t, OLD, { verified: true });
    expect(notice()).toBeNull();
    expect(button(RESEND)).toBeNull();
    expect(button("Unsubscribe")).not.toBeNull();
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
  });

  it("Close removes it with its wait line and Resend; the wait line over the field stays", async () => {
    const t = await setup();
    await openWith(t, OLD, { waitEnds: START + 12 * MINUTE });
    expect(shows(resendWait("12 minutes"))).toBe(true);
    await t.user.click(within(shownNotice()).getByRole("button", { name: "Close" }));
    expect(notice()).toBeNull();
    expect(says(NOT_VERIFIED)).toBe(false);
    expect(says(VERIFY)).toBe(false);
    expect(says("You can request")).toBe(false);
    expect(button(RESEND)).toBeNull();
    expect(shows(saveWait("12 minutes"))).toBe(true);
  });

  it("once closed, stays closed through the read after a Save, and shows again at the next open", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await t.user.click(within(shownNotice()).getByRole("button", { name: "Close" }));
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.click(shownButton("Save"));
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
      expect(field()?.value).toBe(NEW);
    });
    expect(notice()).toBeNull();
    await toggle(t);
    await openWith(t, NEW);
    expect(notice()).not.toBeNull();
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
  });
});

describe("Resend", () => {
  it("while it runs: busy under its own name, Save and Unsubscribe disabled; it sends the read's email, not a typed one; then its line and a new read", async () => {
    const hidden = hideLoadingText();
    try {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      expect(shownButton("Save").disabled).toBe(false);
      const write = t.transport.hold();
      const read = t.transport.hold();
      await t.user.click(shownButton(RESEND));
      expect(isBusy(shownButton(RESEND))).toBe(true);
      expect(shownButton("Save").disabled).toBe(true);
      expect(shownButton("Unsubscribe").disabled).toBe(true);
      expect(sent(t, OLD)).toBe(true);
      expect(sent(t, NEW)).toBe(false);
      await write.release(UPDATED);
      expect(within(dialog()).getByRole("status").textContent).toBe(RESENT);
      expect(field()).toBeNull();
      await read.release(settingsAnswer(OLD));
      expect(shownField().value).toBe(OLD);
      expect(within(dialog()).getByRole("status").textContent).toBe(RESENT);
      expect(lineTexts()).toEqual([RESENT]);
      expect(isBusy(shownButton(RESEND))).toBe(false);
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
      expect(t.toasts.shown).toEqual([]);
    } finally {
      hidden.remove();
    }
  });

  it("pressed after a Save: the Save's line goes at the press, and its own shows when it ends", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.click(shownButton("Save"));
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
      expect(field()?.value).toBe(NEW);
    });
    const write = t.transport.hold();
    t.transport.answer(settingsAnswer(NEW));
    await t.user.click(shownButton(RESEND));
    expect(lines()).toEqual([]);
    await write.release(UPDATED);
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "UpdateEmail", "GetUser"]);
    });
    await waitFor(() => {
      expect(field()?.value).toBe(NEW);
    });
    expect(lineTexts()).toEqual([RESENT]);
  });

  it.each([
    ["Atlas refuses it in its own words", refusal("Atlas refused the resend."), "Atlas refused the resend."],
    ["Atlas refuses it with no words", refusal(""), "Failed to resend verification email"],
    ["Atlas answers false", data({ updateEmail: false }), RESEND_UNKNOWN],
    ["its answer is lost", "network error", RESEND_UNKNOWN],
  ] as const)("when %s: one alert line beside the settings read again", async (_, reply, line) => {
    const t = await setup();
    await openWith(t, OLD);
    // The read after it brings a wait the first read did not have, so the form shows that read and no earlier one.
    t.transport.answer(reply, settingsRead(OLD, { waitEnds: START + 5 * MINUTE }));
    await t.user.click(shownButton(RESEND));
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    await waitFor(() => {
      expect(shows(saveWait("5 minutes"))).toBe(true);
    });
    expect(shownField().value).toBe(OLD);
    expect(shows(resendWait("5 minutes"))).toBe(true);
    expect(shownButton(RESEND).disabled).toBe(true);
    expect(lineTexts()).toEqual([line]);
    expect(within(dialog()).getByRole("alert").textContent).toBe(line);
    expect(t.toasts.shown).toEqual([]);
  });

  it("closed and opened again while it runs: Resend busy in the new view, Unsubscribe disabled, its line as a toast, and that toast dismissed once the wallet moves to another account", async () => {
    const hidden = hideLoadingText();
    try {
      const t = await setup();
      await openWith(t, OLD);
      const write = t.transport.hold();
      t.transport.answer(settingsAnswer(OLD));
      await t.user.click(shownButton(RESEND));
      await toggle(t);
      await toggle(t);
      await waitFor(() => {
        expect(field()?.value).toBe(OLD);
      });
      expect(isBusy(shownButton(RESEND))).toBe(true);
      expect(shownButton("Unsubscribe").disabled).toBe(true);
      t.transport.answer(settingsAnswer(OLD));
      await write.release(UPDATED);
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
      });
      await waitFor(() => {
        expect(isBusy(shownButton(RESEND))).toBe(false);
      });
      expect(toastTexts(t)).toEqual([RESENT]);
      expect(lines()).toEqual([]);
      const [toast] = t.toasts.shown;
      if (toast === undefined) throw new Error("No toast.");
      // Toasts of A from earlier tests stay in the module's store, and are dismissed here too.
      const dismissals = () => t.toasts.dismissed.filter((id) => id === toast.id);
      expect(dismissals()).toEqual([]);
      act(() => {
        t.wallet.changeAccount([B, A]);
      });
      await settle();
      expect(dismissals()).toEqual([toast.id]);
    } finally {
      hidden.remove();
    }
  });

  it("a second press while it runs starts nothing: one entry, one resend, one request, one line", async () => {
    const t = await setup();
    await openWith(t, OLD);
    const write = t.transport.hold();
    t.transport.answer(settingsAnswer(OLD));
    const starts = vi.mocked(startAtlasPress);
    const resends = vi.mocked(resendVerificationEmail);
    starts.mockClear();
    resends.mockClear();
    await t.user.click(shownButton(RESEND));
    await t.user.click(shownButton(RESEND));
    await settle();
    // Both presses reached the store; only the first made an entry, and only it reached core.
    expect(starts.mock.results.map((result) => result.value !== undefined)).toEqual([true, false]);
    expect(resends).toHaveBeenCalledTimes(1);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
    await write.release(UPDATED);
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    await waitFor(() => {
      expect(field()?.value).toBe(OLD);
    });
    expect(lineTexts()).toEqual([RESENT]);
  });
});

describe("Unsubscribe", () => {
  it("shows only with an email: the empty form has neither Unsubscribe nor the not-verified notice", async () => {
    const t = await setup();
    await openWith(t, null);
    expect(button("Unsubscribe")).toBeNull();
    expect(notice()).toBeNull();
    expect(button(RESEND)).toBeNull();
    await toggle(t);
    await openWith(t, OLD);
    expect(button("Unsubscribe")).not.toBeNull();
  });

  it("asks first: the question, then Cancel above Confirm unsubscribe, nothing sent; Cancel brings Unsubscribe back, nothing sent", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    expect(shows(ASK)).toBe(true);
    expect(shows(ASK_MORE)).toBe(true);
    expect(button("Unsubscribe")).toBeNull();
    const cancel = shownButton("Cancel");
    const confirm = shownButton(CONFIRM);
    expect(precedes(cancel, confirm)).toBe(true);
    expect(confirm.disabled).toBe(false);
    expect(operations(t)).toEqual(["GetUser"]);
    await t.user.click(cancel);
    expect(says(ASK)).toBe(false);
    expect(button(CONFIRM)).toBeNull();
    expect(shownButton("Unsubscribe").disabled).toBe(false);
    await settle();
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("with the question open, Enter in the field saves and never unsubscribes; the question stays through the read after it", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.keyboard("{Enter}");
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
      expect(field()?.value).toBe(NEW);
    });
    expect(shows(ASK)).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it("confirmed: busy under its own name while it runs, Cancel, Save and Resend disabled; then signed out, one toast, no line, nothing read after", async () => {
    const hidden = hideLoadingText();
    try {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      await ask(t);
      const unsubscribes = vi.mocked(unsubscribeFromEmails);
      unsubscribes.mockClear();
      const remove = t.transport.hold();
      await t.user.click(shownButton(CONFIRM));
      expect(isBusy(shownButton(CONFIRM))).toBe(true);
      expect(shownButton("Cancel").disabled).toBe(true);
      expect(shownButton("Save").disabled).toBe(true);
      expect(shownButton(RESEND).disabled).toBe(true);
      await remove.release(DELETED);
      await waitFor(() => {
        expect(shows(SIGNED_OUT)).toBe(true);
      });
      await settle();
      expect(toastTexts(t)).toEqual([UNSUBSCRIBED]);
      expect(lines()).toEqual([]);
      expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
      expect(unsubscribes).toHaveBeenCalledTimes(1);
      expect(t.items.has(TOKEN_KEY)).toBe(false);
    } finally {
      hidden.remove();
    }
  });

  it.each([
    ["Atlas refuses it in its own words", refusal(UNSUBSCRIBE_REFUSED), UNSUBSCRIBE_REFUSED],
    ["Atlas refuses it with no words", refusal(""), "Failed to unsubscribe"],
    ["Atlas answers false", data({ deleteUser: false }), UNSUBSCRIBE_UNKNOWN],
    ["its answer is lost", "network error", UNSUBSCRIBE_UNKNOWN],
  ] as const)(
    "when %s: the question stays open with one alert line, still signed in, nothing read after",
    async (_, reply, line) => {
      const t = await setup();
      await openWith(t, OLD);
      await ask(t);
      t.transport.answer(reply);
      await t.user.click(shownButton(CONFIRM));
      await waitFor(() => {
        expect(lineTexts()).toEqual([line]);
      });
      expect(within(dialog()).getByRole("alert").textContent).toBe(line);
      expect(shows(ASK)).toBe(true);
      expect(shownButton(CONFIRM).disabled).toBe(false);
      expect(shownField().value).toBe(OLD);
      await settle();
      expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
      expect(t.toasts.shown).toEqual([]);
      expect(t.items.has(TOKEN_KEY)).toBe(true);
    },
  );

  it("confirmed after storage lost the sign-in: nothing sent, Sign In, no line", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    t.items.delete(TOKEN_KEY);
    t.items.delete(ACCOUNT_KEY);
    await t.user.click(shownButton(CONFIRM));
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    await settle();
    expect(lines()).toEqual([]);
    expect(t.toasts.shown).toEqual([]);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("answered by Atlas refusing the sign-in, after a failure line: Sign In, no line, the earlier line not back, nothing read after", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    t.transport.answer(refusal(UNSUBSCRIBE_REFUSED));
    await t.user.click(shownButton(CONFIRM));
    await waitFor(() => {
      expect(lineTexts()).toEqual([UNSUBSCRIBE_REFUSED]);
    });
    const remove = t.transport.hold();
    await t.user.click(shownButton(CONFIRM));
    expect(lines()).toEqual([]);
    await remove.release(TOKEN_REFUSED);
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    await settle();
    expect(lines()).toEqual([]);
    expect(t.toasts.shown).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "deleteUser", "deleteUser"]);
    expect(t.items.has(TOKEN_KEY)).toBe(false);
  });

  it("answered by a refusal of its sign-in after another tab signed the account in anew: still signed in, the question open, no line, nothing read after", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    const remove = t.transport.hold();
    await t.user.click(shownButton(CONFIRM));
    const newer = storedSignIn(A, LATER + MINUTE)[TOKEN_KEY] as string;
    otherTab(t.items).setItem(TOKEN_KEY, newer);
    await remove.release(TOKEN_REFUSED);
    await waitFor(() => {
      expect(isBusy(shownButton(CONFIRM))).toBe(false);
    });
    await settle();
    expect(shownField().value).toBe(OLD);
    expect(shows(ASK)).toBe(true);
    expect(lines()).toEqual([]);
    expect(t.toasts.shown).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
    expect(t.items.get(TOKEN_KEY) === newer).toBe(true);
  });

  it("a second Confirm press while it runs starts nothing: one entry, one unsubscribe, one deleteUser, no failure line", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    const remove = t.transport.hold();
    const starts = vi.mocked(startAtlasPress);
    const unsubscribes = vi.mocked(unsubscribeFromEmails);
    starts.mockClear();
    unsubscribes.mockClear();
    await t.user.click(shownButton(CONFIRM));
    await t.user.click(shownButton(CONFIRM));
    await settle();
    expect(starts.mock.results.map((result) => result.value !== undefined)).toEqual([true, false]);
    expect(unsubscribes).toHaveBeenCalledTimes(1);
    expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
    expect(lines()).toEqual([]);
    await remove.release(DELETED);
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    await settle();
    expect(toastTexts(t)).toEqual([UNSUBSCRIBED]);
    expect(lines()).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
  });

  it("closed and opened again while it runs: Unsubscribe busy in the new view and a press on it asks nothing, Resend and Save disabled, and its line as a toast", async () => {
    const hidden = hideLoadingText();
    try {
      const t = await setup();
      await openWith(t, OLD);
      await ask(t);
      const remove = t.transport.hold();
      t.transport.answer(settingsAnswer(OLD));
      await t.user.click(shownButton(CONFIRM));
      await toggle(t);
      await toggle(t);
      await waitFor(() => {
        expect(field()?.value).toBe(OLD);
      });
      expect(isBusy(shownButton("Unsubscribe"))).toBe(true);
      expect(says(ASK)).toBe(false);
      await t.user.click(shownButton("Unsubscribe"));
      expect(says(ASK)).toBe(false);
      expect(button(CONFIRM)).toBeNull();
      expect(shownButton(RESEND).disabled).toBe(true);
      await typeEmail(t, NEW);
      expect(shownButton("Save").disabled).toBe(true);
      await remove.release(refusal(UNSUBSCRIBE_REFUSED));
      await waitFor(() => {
        expect(isBusy(shownButton("Unsubscribe"))).toBe(false);
      });
      expect(shownButton("Unsubscribe").disabled).toBe(false);
      expect(says(ASK)).toBe(false);
      expect(toastTexts(t)).toEqual([UNSUBSCRIBE_REFUSED]);
      expect(lines()).toEqual([]);
      expect(operations(t)).toEqual(["GetUser", "deleteUser", "GetUser"]);
    } finally {
      hidden.remove();
    }
  });

  it("settling after the wallet moved to B: no toast and no line", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await ask(t);
    const remove = t.transport.hold();
    await t.user.click(shownButton(CONFIRM));
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    expect(shows(SIGNED_OUT)).toBe(true);
    await remove.release(DELETED);
    await settle();
    expect(t.toasts.shown).toEqual([]);
    expect(lines()).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
  });

  it("is not there while the settings are read again after a Save", async () => {
    const t = await setup();
    await openWith(t, OLD);
    expect(button("Unsubscribe")).not.toBeNull();
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED);
    const read = t.transport.hold();
    await t.user.click(shownButton("Save"));
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
    });
    expect(field()).toBeNull();
    expect(button("Unsubscribe")).toBeNull();
    expect(button(CONFIRM)).toBeNull();
    await read.release(settingsAnswer(NEW));
    expect(shownButton("Unsubscribe").disabled).toBe(false);
  });
});

describe("the other actions while Save runs", () => {
  it("Resend and Unsubscribe disabled; with the question open, Confirm unsubscribe disabled and Cancel still enabled", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const first = t.transport.hold();
    t.transport.answer(settingsAnswer(NEW));
    await t.user.click(shownButton("Save"));
    expect(shownButton(RESEND).disabled).toBe(true);
    expect(shownButton("Unsubscribe").disabled).toBe(true);
    await first.release(UPDATED);
    await waitFor(() => {
      expect(field()?.value).toBe(NEW);
    });
    await ask(t);
    await typeEmail(t, NEWEST);
    const second = t.transport.hold();
    t.transport.answer(settingsAnswer(NEWEST));
    await t.user.click(shownButton("Save"));
    expect(shownButton(CONFIRM).disabled).toBe(true);
    expect(shownButton("Cancel").disabled).toBe(false);
    expect(shownButton(RESEND).disabled).toBe(true);
    await second.release(UPDATED);
    await waitFor(() => {
      expect(field()?.value).toBe(NEWEST);
    });
    expect(shownButton(CONFIRM).disabled).toBe(false);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "UpdateEmail", "GetUser"]);
  });
});
