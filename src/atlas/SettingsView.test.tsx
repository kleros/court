import { useCallback } from "react";
import { onlineManager } from "@tanstack/react-query";
import { act, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WagmiProvider } from "wagmi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveEmail } from "../core/index.ts";
import { data, refusal, type AtlasAnswer } from "../core/testing/atlas-fixture.ts";
import { rejection } from "../core/testing/vote-fixture.ts";
import { startAtlasPress } from "../data/sends/atlasOutcomes.ts";
import { type AtlasPressLine, useAtlasToasts } from "../data/sends/index.ts";
import {
  ACCOUNT_KEY,
  atlasServices,
  fireStorageEvent,
  holdNext,
  LATER,
  login,
  NONCE,
  otherTab,
  settingsAnswer,
  START,
  storedSignIn,
  TOKEN_KEY,
} from "../test/atlas/atlasServices.tsx";
import { dialog, operations, SIGNED_OUT, toggle } from "../test/atlas/notificationsPopover.ts";
import { settle, testStorage } from "../test/routing/renderRouting.tsx";
import { hideLoadingText, isBusy } from "../test/ui/loadingButtons.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createCoreWallet } from "../wallet/index.ts";
import { EmailNotifications } from "./index.ts";

// The real store and core, with the store's press starts and core's saves recorded: a press refused before either
// counts too.
vi.mock("../data/sends/atlasOutcomes.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../data/sends/atlasOutcomes.ts")>();
  return { ...real, startAtlasPress: vi.fn(real.startAtlasPress) };
});
vi.mock("../core/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../core/index.ts")>();
  return { ...real, saveEmail: vi.fn(real.saveEmail) };
});

const A = TEST_ACCOUNT;
const B = OTHER_ACCOUNT;
const OLD = "old@example.com";
const NEW = "new@example.com";
const NEWEST = "newest@example.com";
const READY = "This is the email where notifications are sent.";
const LOAD_FAILED = "Your email settings could not be loaded.";
const SAVED = "Saved settings.";
const UNKNOWN = "Couldn't confirm the email change.";
const UPDATED = data({ updateEmail: true });
const TOKEN_REFUSED = refusal("Invalid token", "InvalidTokenError");

const ignore = () => undefined;

/** Stands in for the page's toast host: keeps the text of each Atlas toast of A. */
function ToastProbe({ toasts }: { readonly toasts: string[] }) {
  const show = useCallback(
    (toast: AtlasPressLine) => {
      toasts.push(toast.line.text);
    },
    [toasts],
  );
  useAtlasToasts(A, show, ignore);
  return null;
}

/**
 * The trigger as the header renders it, over a test wallet holding A then B (A shown), A signed in unless `signedIn`
 * is false, the Atlas session on a scripted Atlas and a stepped clock, and the toasts the page would show. The popover
 * starts closed. `stored`: the storage a reloaded page starts with.
 */
async function setup({ signedIn = true, stored }: { signedIn?: boolean; stored?: Record<string, string> } = {}) {
  const wallet = createTestWallet({ accounts: [A, B] });
  await wallet.connect();
  const storage = testStorage(stored ?? (signedIn ? storedSignIn(A, LATER) : {}));
  const t = atlasServices({ wallet: createCoreWallet(wallet.config), storage });
  const toasts: string[] = [];
  const view = render(
    <WagmiProvider config={wallet.config} reconnectOnMount={false}>
      <t.Wrapper>
        <EmailNotifications connect={() => null} onError={vi.fn()} />
        <ToastProbe toasts={toasts} />
      </t.Wrapper>
    </WagmiProvider>,
  );
  await settle();
  return { ...t, wallet, items: storage.items, toasts, user: userEvent.setup(), unmount: view.unmount };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const field = () => within(dialog()).queryByRole("textbox", { name: "Email" }) as HTMLInputElement | null;
/** The email field, which shows only with settings read for this open. */
function shownField() {
  const input = field();
  if (input === null) throw new Error("The settings are not shown.");
  return input;
}
const save = () => within(dialog()).getByRole("button", { name: "Save" }) as HTMLButtonElement;
const buttons = () => within(dialog()).queryAllByRole("button");
const shows = (text: string) => within(dialog()).queryByText(text) !== null;
/** The result lines: an error or warning is an alert, a success a status. */
const lines = () => [...within(dialog()).queryAllByRole("alert"), ...within(dialog()).queryAllByRole("status")];
const lineTexts = () => lines().map((line) => line.textContent);
const skeletons = () => dialog().querySelectorAll('[aria-hidden="true"].animate-pulse').length;
/** Whether the write sent exactly `email`, as AddUser's settings.email or UpdateEmail's newEmail: a boolean, so that a
 * failure prints no address. */
function sent(t: Setup, email: string) {
  const write = t.transport.calls().find((call) => call.operation === "AddUser" || call.operation === "UpdateEmail");
  const variables = write?.variables as { readonly newEmail?: string; readonly settings?: { readonly email?: string } };
  return (variables.newEmail ?? variables.settings?.email) === email;
}
const precedes = (first: Node, second: Node) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** Opens the popover on a settings read that answers `email`, and waits for the form. */
async function openWith(t: Setup, email: string | null) {
  t.transport.answer(settingsAnswer(email));
  await toggle(t);
  await waitFor(() => {
    expect(shownField().value).toBe(email ?? "");
  });
}

async function typeEmail(t: Setup, text: string) {
  await t.user.clear(shownField());
  if (text !== "") await t.user.type(shownField(), text);
}

/** Another tab stores a sign-in for `account`, whose settings read answers `answer`; waits for the form. */
async function signedInElsewhere(t: Setup, account: string, answer: AtlasAnswer) {
  t.transport.answer(answer);
  const signIn = storedSignIn(account, LATER);
  const tab = otherTab(t.items);
  tab.setItem(ACCOUNT_KEY, signIn[ACCOUNT_KEY] as string);
  tab.setItem(TOKEN_KEY, signIn[TOKEN_KEY] as string);
  await waitFor(() => {
    expect(field()).not.toBeNull();
  });
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the settings view", () => {
  it("shows loading rows only while its read runs; then the line, the read's email in the field named Email, and Save disabled", async () => {
    const t = await setup();
    const read = t.transport.hold();
    await toggle(t);
    expect(skeletons()).toBe(3);
    expect(field()).toBeNull();
    expect(buttons()).toEqual([]);
    expect(shows(READY)).toBe(false);
    await read.release(settingsAnswer(OLD));
    expect(skeletons()).toBe(0);
    expect(shows(READY)).toBe(true);
    const input = shownField();
    expect(input.value).toBe(OLD);
    expect(input.type).toBe("text");
    expect(input.placeholder).toBe("Email");
    expect(save().disabled).toBe(true);
    expect(lines()).toEqual([]);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("opened again with a read cached: loading rows only until this open's read answers, nothing of the earlier one", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await toggle(t);
    const read = t.transport.hold();
    await toggle(t);
    expect(skeletons()).toBe(3);
    expect(field()).toBeNull();
    expect(buttons()).toEqual([]);
    expect(shows(READY)).toBe(false);
    await read.release(settingsAnswer(NEW));
    expect(shownField().value).toBe(NEW);
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
  });

  it("opened again and its read fails: the load-failed block with Retry, nothing of the earlier read; Retry reads once", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await toggle(t);
    t.transport.answer("network error");
    await toggle(t);
    await waitFor(() => {
      expect(shows(LOAD_FAILED)).toBe(true);
    });
    expect(shows("Please try again.")).toBe(true);
    expect(field()).toBeNull();
    expect(within(dialog()).queryByRole("button", { name: "Save" })).toBeNull();
    expect(dialog().textContent.includes(OLD)).toBe(false);
    t.transport.answer(settingsAnswer(NEW));
    await t.user.click(within(dialog()).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(shownField().value).toBe(NEW);
    });
    expect(shows(LOAD_FAILED)).toBe(false);
    expect(operations(t)).toEqual(["GetUser", "GetUser", "GetUser"]);
  });

  it("closed and opened again while its read runs: the settings of the newest open's read", async () => {
    const t = await setup();
    const first = t.transport.hold();
    await toggle(t);
    await toggle(t);
    const second = t.transport.hold();
    await toggle(t);
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "GetUser"]);
    });
    await first.release(settingsAnswer(OLD));
    expect(field()).toBeNull();
    expect(skeletons()).toBe(3);
    await second.release(settingsAnswer(NEW));
    expect(shownField().value).toBe(NEW);
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
  });

  it("Retry pressed twice before the view shows the read running: one read", async () => {
    const t = await setup();
    t.transport.answer("network error");
    await toggle(t);
    await waitFor(() => {
      expect(shows(LOAD_FAILED)).toBe(true);
    });
    const retry = within(dialog()).getByRole("button", { name: "Retry" });
    const read = t.transport.hold();
    try {
      act(() => {
        retry.click();
        retry.click();
      });
      await settle();
      expect(operations(t)).toEqual(["GetUser", "GetUser"]);
    } finally {
      await read.release(settingsAnswer(OLD));
    }
    expect(shownField().value).toBe(OLD);
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
  });
});

describe("the settings view and a new sign-in", () => {
  /** Another tab signs A out. */
  function signedOutElsewhere(t: Setup) {
    const tab = otherTab(t.items);
    tab.removeItem(TOKEN_KEY);
    tab.removeItem(ACCOUNT_KEY);
  }

  /** Sign In pressed for A, its Login answered, and the read after it held. */
  async function signInAgain(t: Setup) {
    t.transport.answer(NONCE, login(A));
    const read = t.transport.hold();
    await t.user.click(within(dialog()).getByRole("button", { name: "Sign In" }));
    return read;
  }

  it.each(["the earlier read first", "the new read first"] as const)(
    "signed out while its read runs, then signed in again: nothing shows until the new sign-in's own read answers (%s)",
    async (order) => {
      const t = await setup();
      const first = t.transport.hold();
      let second: Awaited<ReturnType<typeof signInAgain>> | undefined;
      try {
        await toggle(t);
        signedOutElsewhere(t);
        expect(shows(SIGNED_OUT)).toBe(true);
        second = await signInAgain(t);
        await waitFor(() => {
          expect(operations(t)).toEqual(["GetUser", "GetNonce", "Login", "GetUser"]);
        });
        expect(skeletons()).toBe(3);
        if (order === "the earlier read first") {
          await first.release(settingsAnswer(OLD));
          expect(field()).toBeNull();
          expect(buttons()).toEqual([]);
          expect(skeletons()).toBe(3);
        }
        await second.release(settingsAnswer(NEW, true));
        await first.release(settingsAnswer(OLD));
        expect(shownField().value).toBe(NEW);
        expect(within(dialog()).queryByRole("button", { name: "Resend verification email" })).toBeNull();
        expect(operations(t)).toEqual(["GetUser", "GetNonce", "Login", "GetUser"]);
      } finally {
        await first.release(settingsAnswer(OLD));
        await second?.release(settingsAnswer(NEW, true));
      }
    },
  );

  it("signed out after its read answered, then signed in again: nothing shows until the new sign-in's own read answers", async () => {
    const t = await setup();
    await openWith(t, OLD);
    signedOutElsewhere(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    const read = await signInAgain(t);
    try {
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetUser", "GetNonce", "Login", "GetUser"]);
      });
      expect(field()).toBeNull();
      expect(buttons()).toEqual([]);
      expect(skeletons()).toBe(3);
    } finally {
      await read.release(settingsAnswer(NEW, true));
    }
    expect(shownField().value).toBe(NEW);
    expect(within(dialog()).queryByRole("button", { name: "Resend verification email" })).toBeNull();
    expect(operations(t)).toEqual(["GetUser", "GetNonce", "Login", "GetUser"]);
  });
});

describe("a settings read answered after the sign-in changed, before the page heard of it", () => {
  it("expired: nothing of the read shows, Sign In does, and nothing more is sent", async () => {
    const soon = START + 10_000;
    const t = await setup({ stored: storedSignIn(A, soon) });
    const read = t.transport.hold();
    try {
      await toggle(t);
      // Just past the expiry, which core counts as expired, and before the view's own check of it wakes.
      await t.clock.advance(soon - START + 0.5);
      await read.release(settingsAnswer(OLD));
      expect(field()).toBeNull();
      expect(shows(SIGNED_OUT)).toBe(true);
    } finally {
      await read.release(settingsAnswer(OLD));
    }
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("another tab signed the account out: nothing of the read shows, Sign In does, and nothing more is sent", async () => {
    const t = await setup();
    const read = t.transport.hold();
    try {
      await toggle(t);
      t.items.delete(TOKEN_KEY);
      t.items.delete(ACCOUNT_KEY);
      await read.release(settingsAnswer(OLD));
      expect(field()).toBeNull();
      expect(shows(SIGNED_OUT)).toBe(true);
    } finally {
      await read.release(settingsAnswer(OLD));
    }
    fireStorageEvent({ key: TOKEN_KEY });
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it.each(["before", "after"] as const)(
    "another tab signed the account out and in again, its storage event coming %s the answer: nothing of the read shows; one read with the newer sign-in, which shows",
    async (event) => {
      const t = await setup();
      const first = t.transport.hold();
      const second = t.transport.hold();
      const newer = storedSignIn(A, LATER + 60_000);
      try {
        await toggle(t);
        t.items.set(ACCOUNT_KEY, newer[ACCOUNT_KEY] as string);
        t.items.set(TOKEN_KEY, newer[TOKEN_KEY] as string);
        if (event === "before") fireStorageEvent({ key: TOKEN_KEY });
        await first.release(settingsAnswer(OLD));
        if (event === "after") fireStorageEvent({ key: TOKEN_KEY });
        await waitFor(() => {
          expect(operations(t)).toEqual(["GetUser", "GetUser"]);
        });
        expect(t.transport.calls()[1]?.token === newer[TOKEN_KEY]).toBe(true);
        expect(field()).toBeNull();
        expect(buttons()).toEqual([]);
        expect(skeletons()).toBe(3);
        await second.release(settingsAnswer(NEW, true));
        expect(shownField().value).toBe(NEW);
        expect(within(dialog()).queryByRole("button", { name: "Resend verification email" })).toBeNull();
        expect(operations(t)).toEqual(["GetUser", "GetUser"]);
      } finally {
        await first.release(settingsAnswer(OLD));
        await second.release(settingsAnswer(NEW, true));
      }
    },
  );
});

describe("the email field", () => {
  it("checks the text as typed, spaces included: empty asks for an email, a malformed or space-led one for a valid one", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, "");
    expect(shows("Please enter your email.")).toBe(true);
    expect(shownField().getAttribute("aria-invalid")).toBe("true");
    expect(save().disabled).toBe(true);
    await typeEmail(t, ` ${NEW}`);
    expect(shows("Please enter a valid email.")).toBe(true);
    expect(save().disabled).toBe(true);
    await typeEmail(t, "new@example");
    expect(shows("Please enter a valid email.")).toBe(true);
    expect(save().disabled).toBe(true);
    await typeEmail(t, NEW);
    expect(shows("Please enter a valid email.")).toBe(false);
    expect(shownField().getAttribute("aria-invalid")).toBeNull();
    expect(save().disabled).toBe(false);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("enables Save only for a change, letter case included, and sends the email in the case typed", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, OLD);
    expect(save().disabled).toBe(true);
    const typed = OLD.toUpperCase();
    await typeEmail(t, typed);
    expect(save().disabled).toBe(false);
    t.transport.answer(UPDATED, settingsAnswer(typed));
    await t.user.click(save());
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    expect(sent(t, typed)).toBe(true);
    await waitFor(() => {
      expect(field()?.value).toBe(typed);
    });
    expect(lineTexts()).toEqual([SAVED]);
  });

  it("saves on Enter; Enter with a malformed email sends nothing", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, "new@example");
    await t.user.keyboard("{Enter}");
    await settle();
    expect(operations(t)).toEqual(["GetUser"]);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await typeEmail(t, NEW);
    await t.user.keyboard("{Enter}");
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
    });
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
  });

  it("keeps Save disabled, and Enter sending nothing, for a changed email while the wait after the last change runs", async () => {
    const t = await setup();
    const waitEnds = new Date(START + 600_000).toISOString();
    t.transport.answer(data({ user: { email: OLD, isEmailVerified: false, emailUpdateableAt: waitEnds } }));
    await toggle(t);
    await waitFor(() => {
      expect(shownField().value).toBe(OLD);
    });
    await typeEmail(t, NEW);
    expect(shows("Please enter a valid email.")).toBe(false);
    expect(save().disabled).toBe(true);
    await t.user.keyboard("{Enter}");
    await settle();
    expect(operations(t)).toEqual(["GetUser"]);
  });
});

describe("Save", () => {
  it("while it runs: busy under its own name with the typed email; then its line, and the settings read again after the form", async () => {
    const hidden = hideLoadingText();
    try {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      const write = t.transport.hold();
      const read = t.transport.hold();
      await t.user.click(save());
      expect(isBusy(save())).toBe(true);
      expect(shownField().value).toBe(NEW);
      await write.release(UPDATED);
      expect(within(dialog()).getByRole("status").textContent).toBe(SAVED);
      expect(field()).toBeNull();
      expect(skeletons()).toBe(3);
      await read.release(settingsAnswer(NEW));
      const input = shownField();
      expect(input.value).toBe(NEW);
      expect(save().disabled).toBe(true);
      expect(isBusy(save())).toBe(false);
      expect(lineTexts()).toEqual([SAVED]);
      expect(precedes(input, within(dialog()).getByRole("status"))).toBe(true);
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    } finally {
      hidden.remove();
    }
  });

  it.each([
    ["Atlas wrote the email", NEW],
    ["Atlas did not write it", OLD],
  ])(
    "with no telling whether Atlas saved it (%s): the warning line, one read after it, and the field at that read, the typed email gone",
    async (_, reread) => {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      t.transport.answer("network error", settingsAnswer(reread));
      await t.user.click(save());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
      });
      await waitFor(() => {
        expect(field()?.value).toBe(reread);
        expect(save().disabled).toBe(true);
      });
      expect(within(dialog()).getByRole("alert").textContent).toBe(UNKNOWN);
      expect(lineTexts()).toEqual([UNKNOWN]);
    },
  );

  it.each([
    ["Atlas adds the email, none held before", null, data({ addUser: true }), "AddUser", SAVED, "status"],
    ["Atlas updates the email", OLD, UPDATED, "UpdateEmail", SAVED, "status"],
    [
      "Atlas refuses it in its own words",
      OLD,
      refusal("Atlas refused this email."),
      "UpdateEmail",
      "Atlas refused this email.",
      "alert",
    ],
    ["Atlas refuses it with no words", OLD, refusal(""), "UpdateEmail", "Failed to update email", "alert"],
    ["Atlas answers false", OLD, data({ updateEmail: false }), "UpdateEmail", UNKNOWN, "alert"],
  ] as const)("when %s: the typed email sent, one line, one read after", async (_, held, answer, write, line, role) => {
    const t = await setup();
    await openWith(t, held);
    expect(save().disabled).toBe(true);
    await typeEmail(t, NEW);
    t.transport.answer(answer, settingsAnswer(NEW));
    await t.user.click(save());
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", write, "GetUser"]);
    });
    expect(sent(t, NEW)).toBe(true);
    await waitFor(() => {
      expect(field()?.value).toBe(NEW);
    });
    expect(lineTexts()).toEqual([line]);
    expect(within(dialog()).getByRole(role).textContent).toBe(line);
    expect(t.toasts).toEqual([]);
  });

  it.each([
    ["markup", '<b>Refused</b><img src="x" onerror="alert(1)">'],
    ["147 characters", "words ".repeat(25).slice(0, 147)],
    ["200 characters with no space", "x".repeat(200)],
  ])("shows Atlas's words of %s whole, as plain characters that may break anywhere", async (_, words) => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(refusal(words), settingsAnswer(OLD));
    await t.user.click(save());
    await waitFor(() => {
      expect(lineTexts()).toEqual([words]);
    });
    expect(dialog().querySelector("b, img")).toBeNull();
    expect(within(dialog()).getByRole("alert").classList.contains("wrap-anywhere")).toBe(true);
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
  });

  it("saved, then the read after it fails: its line above the load-failed block; Retry reads once, the line then after the form", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, "network error");
    await t.user.click(save());
    await waitFor(() => {
      expect(shows(LOAD_FAILED)).toBe(true);
    });
    expect(field()).toBeNull();
    expect(within(dialog()).getByRole("status").textContent).toBe(SAVED);
    expect(precedes(within(dialog()).getByRole("status"), within(dialog()).getByText(LOAD_FAILED))).toBe(true);
    t.transport.answer(settingsAnswer(NEW));
    await t.user.click(within(dialog()).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(shownField().value).toBe(NEW);
    });
    expect(lineTexts()).toEqual([SAVED]);
    expect(precedes(shownField(), within(dialog()).getByRole("status"))).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
  });

  it("with no telling whether Atlas saved it, then the read after it fails: its line after the load-failed block", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer("network error", "network error");
    await t.user.click(save());
    await waitFor(() => {
      expect(shows(LOAD_FAILED)).toBe(true);
    });
    expect(lineTexts()).toEqual([UNKNOWN]);
    expect(precedes(within(dialog()).getByText(LOAD_FAILED), within(dialog()).getByRole("alert"))).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it("removes its line with Close, and it stays away once the read after it answers", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    const read = t.transport.hold();
    await t.user.click(save());
    await write.release(UPDATED);
    const line = within(dialog()).getByRole("status");
    await t.user.click(within(line).getByRole("button", { name: "Close" }));
    expect(lines()).toEqual([]);
    await read.release(settingsAnswer(NEW));
    expect(shownField().value).toBe(NEW);
    expect(lines()).toEqual([]);
  });

  it("after its line was closed, shows the line of the next press", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.click(save());
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
      expect(field()?.value).toBe(NEW);
    });
    await t.user.click(within(within(dialog()).getByRole("status")).getByRole("button", { name: "Close" }));
    expect(lines()).toEqual([]);
    await typeEmail(t, NEWEST);
    t.transport.answer(refusal("Atlas refused this email."), settingsAnswer(NEW));
    await t.user.click(save());
    await waitFor(() => {
      expect(lineTexts()).toEqual(["Atlas refused this email."]);
    });
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "UpdateEmail", "GetUser"]);
    });
  });

  it("a second press while it runs starts nothing: one entry, one save, one request, one line", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    t.transport.answer(settingsAnswer(NEW));
    const starts = vi.mocked(startAtlasPress);
    const saves = vi.mocked(saveEmail);
    starts.mockClear();
    saves.mockClear();
    await t.user.click(save());
    await t.user.click(save());
    await settle();
    // Both presses reached the store; only the first made an entry, and only it reached core.
    expect(starts.mock.results.map((result) => result.value !== undefined)).toEqual([true, false]);
    expect(saves).toHaveBeenCalledTimes(1);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
    await write.release(UPDATED);
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    await waitFor(() => {
      expect(field()?.value).toBe(NEW);
    });
    expect(lineTexts()).toEqual([SAVED]);
  });
});

describe("Save with the popover closed", () => {
  it.each([
    ["saved", UPDATED, SAVED],
    ["with no telling whether Atlas saved it", "network error", UNKNOWN],
  ] as const)(
    "%s: one read after it, its line as a toast, and the next open shows its own read, the typed email gone",
    async (_, answer, line) => {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      const write = t.transport.hold();
      t.transport.answer(settingsAnswer(NEW));
      await t.user.click(save());
      await toggle(t);
      await write.release(answer);
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
      });
      expect(t.toasts).toEqual([line]);
      t.transport.answer(settingsAnswer(NEWEST));
      await toggle(t);
      await waitFor(() => {
        expect(field()?.value).toBe(NEWEST);
      });
      expect(lines()).toEqual([]);
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
    },
  );

  it("with no telling whether Atlas saved it while offline, then closed: its read goes out once back online, and Atlas refusing the sign-in shows Sign In at the next open", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    t.transport.answer(TOKEN_REFUSED);
    try {
      await t.user.click(save());
      act(() => {
        onlineManager.setOnline(false);
      });
    } finally {
      await write.release("network error");
    }
    expect(lineTexts()).toEqual([UNKNOWN]);
    await toggle(t);
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    await waitFor(() => {
      expect(t.items.has(TOKEN_KEY)).toBe(false);
    });
    await toggle(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it("closed and opened again while it runs: Save busy in the new view beside the typed email, and its line as a toast", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    try {
      t.transport.answer(settingsAnswer(OLD));
      await t.user.click(save());
      await toggle(t);
      await toggle(t);
      await waitFor(() => {
        expect(field()?.value).toBe(NEW);
      });
      expect(isBusy(save())).toBe(true);
      t.transport.answer(settingsAnswer(NEW));
      await write.release(UPDATED);
      await waitFor(() => {
        expect(field()?.value).toBe(NEW);
      });
      expect(isBusy(save())).toBe(false);
      expect(t.toasts).toEqual([SAVED]);
      expect(lines()).toEqual([]);
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
    } finally {
      await write.release(UPDATED);
    }
  });
});

describe("Save and the sign-in", () => {
  it("answered by Atlas refusing the sign-in: Sign In, no line, nothing read after it", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(TOKEN_REFUSED);
    await t.user.click(save());
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    await settle();
    expect(lines()).toEqual([]);
    expect(t.toasts).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
    expect(t.items.has(TOKEN_KEY)).toBe(false);
  });

  it("pressed after storage lost the sign-in: nothing sent, Sign In, no line", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.items.delete(TOKEN_KEY);
    t.items.delete(ACCOUNT_KEY);
    await t.user.click(save());
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    expect(lines()).toEqual([]);
    expect(t.toasts).toEqual([]);
    expect(operations(t)).toEqual(["GetUser"]);
  });

  it("answered by a refusal of its sign-in after another tab signed the account in anew: no line, the earlier one gone, one read with the newer sign-in", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.click(save());
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
      expect(field()?.value).toBe(NEW);
    });
    await typeEmail(t, NEWEST);
    const write = t.transport.hold();
    t.transport.answer(settingsAnswer(NEWEST));
    await t.user.click(save());
    expect(lines()).toEqual([]);
    const newer = storedSignIn(A, LATER + 60_000)[TOKEN_KEY] as string;
    otherTab(t.items).setItem(TOKEN_KEY, newer);
    await write.release(TOKEN_REFUSED);
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "UpdateEmail", "GetUser"]);
    });
    await waitFor(() => {
      expect(field()?.value).toBe(NEWEST);
    });
    expect(lines()).toEqual([]);
    expect(t.toasts).toEqual([]);
    expect(t.transport.calls()[4]?.token === newer).toBe(true);
  });

  it.each([
    ["answers", settingsAnswer(OLD)],
    ["fails", "network error"],
  ] as const)(
    "with no telling whether Atlas saved it, the read after it %s once the account was signed out and in again: the new sign-in reads at once, and that answer never shows",
    async (_, answer) => {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      t.transport.answer("network error");
      const earlier = t.transport.hold();
      let later: ReturnType<Setup["transport"]["hold"]> | undefined;
      try {
        await t.user.click(save());
        await waitFor(() => {
          expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
        });
        const tab = otherTab(t.items);
        tab.removeItem(TOKEN_KEY);
        tab.removeItem(ACCOUNT_KEY);
        expect(shows(SIGNED_OUT)).toBe(true);
        t.transport.answer(NONCE, login(A));
        later = t.transport.hold();
        await t.user.click(within(dialog()).getByRole("button", { name: "Sign In" }));
        await waitFor(() => {
          expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetNonce", "Login", "GetUser"]);
        });
        await earlier.release(answer);
        expect(field()).toBeNull();
        expect(buttons()).toEqual([]);
        expect(skeletons()).toBe(3);
        await later.release(settingsAnswer(NEWEST));
        expect(shownField().value).toBe(NEWEST);
        expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetNonce", "Login", "GetUser"]);
      } finally {
        await earlier.release(answer);
        await later?.release(settingsAnswer(NEWEST));
      }
    },
  );

  it("settling after another tab signed the account out: nothing read after it, its line as a toast; signed in again, the form shows the read, the typed email gone", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    try {
      await t.user.click(save());
      const tab = otherTab(t.items);
      tab.removeItem(TOKEN_KEY);
      tab.removeItem(ACCOUNT_KEY);
      expect(shows(SIGNED_OUT)).toBe(true);
    } finally {
      await write.release(UPDATED);
    }
    await settle();
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
    expect(t.toasts).toEqual([SAVED]);
    expect(lines()).toEqual([]);
    // Another page changed the email meanwhile.
    await signedInElsewhere(t, A, settingsAnswer(NEWEST));
    expect(shownField().value).toBe(NEWEST);
    expect(save().disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });
});

describe("Save and the account", () => {
  it("settling after the wallet moved to B: its line nowhere and nothing read after it; back on A, Sign In", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    await t.user.click(save());
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    expect(shows(SIGNED_OUT)).toBe(true);
    await write.release(UPDATED);
    await settle();
    expect(lines()).toEqual([]);
    expect(t.toasts).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    await settle();
    // B's first check removed A's sign-in.
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(lines()).toEqual([]);
    expect(t.toasts).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
  });

  it("its line shown, then A -> B -> A and A signed in again: the line is not shown again", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.click(save());
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
      expect(field()?.value).toBe(NEW);
    });
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    expect(lines()).toEqual([]);
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    await settle();
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(lines()).toEqual([]);
    await signedInElsewhere(t, A, settingsAnswer(NEW));
    await waitFor(() => {
      expect(field()?.value).toBe(NEW);
    });
    expect(lines()).toEqual([]);
    expect(t.toasts).toEqual([]);
  });
});

describe("Save and the account's other press", () => {
  it("is disabled while a Sign In press of the account runs, the account signed in by another tab meanwhile", async () => {
    const t = await setup({ signedIn: false });
    t.transport.answer(data({ nonce: "n1" }));
    const signature = holdNext(t.wallet, "personal_sign");
    await toggle(t);
    await t.user.click(within(dialog()).getByRole("button", { name: "Sign In" }));
    await waitFor(() => {
      expect(t.wallet.count("personal_sign")).toBe(1);
    });
    t.transport.answer(settingsAnswer(OLD));
    const signIn = storedSignIn(A, LATER);
    const tab = otherTab(t.items);
    tab.setItem(ACCOUNT_KEY, signIn[ACCOUNT_KEY] as string);
    tab.setItem(TOKEN_KEY, signIn[TOKEN_KEY] as string);
    await waitFor(() => {
      expect(field()?.value).toBe(OLD);
    });
    await typeEmail(t, NEW);
    expect(save().disabled).toBe(true);
    expect(isBusy(save())).toBe(false);
    signature.reject(rejection());
    await waitFor(() => {
      expect(save().disabled).toBe(false);
    });
    expect(shownField().value).toBe(NEW);
    expect(operations(t)).toEqual(["GetNonce", "GetUser"]);
  });
});

describe("the typed email from one open to the next", () => {
  const ASK = "Unsubscribe from all notifications?";

  /** Closes the popover, opens it again on a settings read answering `answer`, and waits for the form. */
  async function reopenOn(t: Setup, answer: AtlasAnswer) {
    await toggle(t);
    t.transport.answer(answer);
    await toggle(t);
    await waitFor(() => {
      expect(field()).not.toBeNull();
    });
  }

  it("stays through a close: shown once the next open's own read answers, then saved as typed against that read; nothing sent but each open's read, nothing stored", async () => {
    const t = await setup();
    await openWith(t, null);
    await typeEmail(t, NEW);
    await toggle(t);
    const read = t.transport.hold();
    try {
      await toggle(t);
      expect(field()).toBeNull();
      expect(skeletons()).toBe(3);
    } finally {
      // Another page added an email meanwhile.
      await read.release(settingsAnswer(OLD));
    }
    expect(shownField().value).toBe(NEW);
    expect(save().disabled).toBe(false);
    expect(lines()).toEqual([]);
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
    expect([...t.items.values()].some((value) => value.includes(NEW))).toBe(false);
    t.transport.answer(UPDATED, settingsAnswer(NEW));
    await t.user.click(save());
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "GetUser", "UpdateEmail", "GetUser"]);
    });
    expect(sent(t, NEW)).toBe(true);
    await waitFor(() => {
      expect(lineTexts()).toEqual([SAVED]);
    });
  });

  it.each([
    ["a malformed email", "new@example", "Please enter a valid email."],
    ["an emptied field", "", "Please enter your email."],
  ])(
    "stays through a close as %s, with its message, the field marked invalid and Save disabled",
    async (_, text, message) => {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, text);
      expect(shows(message)).toBe(true);
      await reopenOn(t, settingsAnswer(OLD));
      expect(shownField().value).toBe(text);
      expect(shows(message)).toBe(true);
      expect(shownField().getAttribute("aria-invalid")).toBe("true");
      expect(save().disabled).toBe(true);
      expect(operations(t)).toEqual(["GetUser", "GetUser"]);
    },
  );

  it("is judged against each open's read: Save enabled while the read differs in any letter, disabled once the read holds it or a wait runs", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    await reopenOn(t, settingsAnswer(NEW.toUpperCase()));
    expect(shownField().value).toBe(NEW);
    expect(save().disabled).toBe(false);
    // Another page saved the typed email meanwhile.
    await reopenOn(t, settingsAnswer(NEW));
    expect(shownField().value).toBe(NEW);
    expect(save().disabled).toBe(true);
    const waitEnds = new Date(START + 600_000).toISOString();
    await reopenOn(t, data({ user: { email: OLD, isEmailVerified: false, emailUpdateableAt: waitEnds } }));
    expect(shownField().value).toBe(NEW);
    expect(save().disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "GetUser", "GetUser", "GetUser"]);
  });

  it("stays through a close, while the not-verified notice's Close and the unsubscribe question last one open", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await t.user.click(within(within(dialog()).getByRole("note")).getByRole("button", { name: "Close" }));
    expect(within(dialog()).queryByRole("note")).toBeNull();
    await t.user.click(within(dialog()).getByRole("button", { name: "Unsubscribe" }));
    expect(shows(ASK)).toBe(true);
    await typeEmail(t, NEW);
    await reopenOn(t, settingsAnswer(OLD));
    expect(shownField().value).toBe(NEW);
    expect(within(dialog()).queryByRole("note")).not.toBeNull();
    expect(shows(ASK)).toBe(false);
    expect(within(dialog()).queryByRole("button", { name: "Unsubscribe" })).not.toBeNull();
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
  });

  it("stays through a Save answered by Atlas refusing the sign-in, which reads nothing after it: signed in again, the form shows it", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer(TOKEN_REFUSED);
    await t.user.click(save());
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    await signedInElsewhere(t, A, settingsAnswer(OLD));
    expect(shownField().value).toBe(NEW);
    expect(save().disabled).toBe(false);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it("goes at the read after a Save with no telling whether Atlas saved it, also when that read fails: Retry shows its own read", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.transport.answer("network error", "network error");
    await t.user.click(save());
    await waitFor(() => {
      expect(shows(LOAD_FAILED)).toBe(true);
    });
    t.transport.answer(settingsAnswer(OLD));
    await t.user.click(within(dialog()).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(field()).not.toBeNull();
    });
    expect(shownField().value).toBe(OLD);
    expect(save().disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
  });

  it("goes when the wallet shows another account: B's form shows B's read, and back on A, A's read", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    await settle();
    await signedInElsewhere(t, B, settingsAnswer(NEWEST));
    expect(shownField().value).toBe(NEWEST);
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    await settle();
    await signedInElsewhere(t, A, settingsAnswer(OLD));
    expect(shownField().value).toBe(OLD);
    expect(save().disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "GetUser", "GetUser"]);
  });

  it("goes when the wallet disconnects: connected again to the same account, still signed in, the form shows the read", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    await act(async () => {
      await t.wallet.disconnect();
    });
    await settle();
    expect(shows("Connect your wallet to change your email for notifications.")).toBe(true);
    t.transport.answer(settingsAnswer(OLD));
    await act(async () => {
      await t.wallet.connect();
    });
    await waitFor(() => {
      expect(field()).not.toBeNull();
    });
    expect(shownField().value).toBe(OLD);
    expect(save().disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "GetUser"]);
  });

  it("stays for the account the wallet shows when another account's Save of the same email settles", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    try {
      await t.user.click(save());
      act(() => {
        t.wallet.changeAccount([B, A]);
      });
      await settle();
      await signedInElsewhere(t, B, settingsAnswer(OLD));
      await typeEmail(t, NEW);
    } finally {
      await write.release(UPDATED);
    }
    await settle();
    expect(shownField().value).toBe(NEW);
    expect(save().disabled).toBe(false);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it("typed anew while a Save runs, stays when Atlas saves the earlier one after another tab signed the account out: signed in again, the form shows it", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    try {
      await t.user.click(save());
      await typeEmail(t, NEWEST);
      const tab = otherTab(t.items);
      tab.removeItem(TOKEN_KEY);
      tab.removeItem(ACCOUNT_KEY);
      expect(shows(SIGNED_OUT)).toBe(true);
    } finally {
      await write.release(UPDATED);
    }
    await settle();
    expect(sent(t, NEW)).toBe(true);
    expect(t.toasts).toEqual([SAVED]);
    await signedInElsewhere(t, A, settingsAnswer(NEW));
    expect(shownField().value).toBe(NEWEST);
    expect(save().disabled).toBe(false);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it("typed anew while a Save runs, the account still signed in: goes at the read after the Save, and the form shows that read", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    const write = t.transport.hold();
    t.transport.answer(settingsAnswer(NEW));
    try {
      await t.user.click(save());
      await typeEmail(t, NEWEST);
    } finally {
      await write.release(UPDATED);
    }
    await waitFor(() => {
      expect(shownField().value).toBe(NEW);
    });
    expect(save().disabled).toBe(true);
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
  });

  it.each([
    ["Save", "no telling whether Atlas saved it", "network error", UNKNOWN],
    ["Resend verification email", "Atlas's acknowledgement", UPDATED, "Verification email sent"],
  ] as const)(
    "stays through a %s answered with %s after another tab signed the account out, which reads nothing after it: signed in again, the form shows it",
    async (action, _, answer, line) => {
      const t = await setup();
      await openWith(t, OLD);
      await typeEmail(t, NEW);
      const write = t.transport.hold();
      try {
        await t.user.click(within(dialog()).getByRole("button", { name: action }));
        const tab = otherTab(t.items);
        tab.removeItem(TOKEN_KEY);
        tab.removeItem(ACCOUNT_KEY);
        expect(shows(SIGNED_OUT)).toBe(true);
      } finally {
        await write.release(answer);
      }
      await settle();
      expect(t.toasts).toEqual([line]);
      await signedInElsewhere(t, A, settingsAnswer(OLD));
      expect(shownField().value).toBe(NEW);
      expect(save().disabled).toBe(false);
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    },
  );

  it("goes at a reload: the reloaded page, still signed in, shows its own read", async () => {
    const t = await setup();
    await openWith(t, OLD);
    await typeEmail(t, NEW);
    t.unmount();
    const reloaded = await setup({ stored: Object.fromEntries(t.items) });
    await openWith(reloaded, OLD);
    expect(save().disabled).toBe(true);
    expect(operations(reloaded)).toEqual(["GetUser"]);
    expect(operations(t)).toEqual(["GetUser"]);
  });
});
