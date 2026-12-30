import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { inspect, isDeepStrictEqual } from "node:util";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { data, refusal, type AtlasAnswer, type PlannedAnswer } from "../../core/testing/atlas-fixture.ts";
import { settingsAnswer } from "../../test/atlas/atlasServices.tsx";
import { dialog, operations, toggle } from "../../test/atlas/notificationsPopover.ts";
import { colourClasses, stockColours } from "../../test/ui/libraryLook.tsx";
import { OTHER_ACCOUNT, TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { AlertMessage } from "../../ui/index.ts";

// One confirmation link per document lives in a module, so each test is a new document: fresh modules, imported after
// the link is captured, as boot does. The app renders in its frame with the Atlas session on a scripted Atlas.

const A = TEST_ACCOUNT;
const B = OTHER_ACCOUNT;
const TOKEN = "sentinel-token-3f9c";
const EMAIL = "juror@example.org";
const TYPED = "typed@example.org";
const HOUR = 3_600_000;

const linkAt = (address: string, token: string) =>
  `/1/#/settings/email-confirmation?address=${encodeURIComponent(address)}&token=${encodeURIComponent(token)}`;

const answer = (flags: { isConfirmed?: true; isTokenExpired?: true; isTokenInvalid?: true }) =>
  data({ confirmEmail: { isConfirmed: false, isTokenExpired: false, isTokenInvalid: false, ...flags } });
const CONFIRMED = answer({ isConfirmed: true });
const EXPIRED = answer({ isTokenExpired: true });
const INVALID = answer({ isTokenInvalid: true });

const HEAD = "Email confirmationEthereum Mainnet";
const CONFIRMED_LINES = (address: string) => `Email ConfirmedThe email for ${address} is verified.`;
const INVALID_LINES =
  "Confirmation FailedThis confirmation link is not valid. It may have been used already or replaced by a newer one.";
const UNKNOWN_LINES = "The app could not tell whether your email was confirmed.Open the link again to retry.";

interface DocumentOptions {
  /** The accounts the wallet shows, the first one connected; none: no wallet connected. */
  readonly accounts?: readonly string[];
  /** The account storage holds a sign-in for, valid for an hour. */
  readonly signedIn?: string;
  /** Atlas's answer to the confirmation request; "hold": the request waits until the test releases it. */
  readonly confirmation?: PlannedAnswer | "hold";
  /** Default true: the build names an Atlas API. */
  readonly configured?: boolean;
  readonly strict?: boolean;
  /** The history entry the document opens on; default: the URL as boot left it. */
  readonly entry?: { readonly pathname: string; readonly state: unknown };
  /** Runs right after the module reset, before any of the app's modules load. */
  readonly beforeImports?: () => void;
}

/**
 * A new document opened at `url`: its link is captured before the app's modules load, as at boot; then the app renders.
 */
async function openDocument(url: string, options: DocumentOptions = {}) {
  const { accounts, signedIn, confirmation, configured = true, strict = false, entry, beforeImports } = options;
  vi.resetModules();
  beforeImports?.();
  window.history.replaceState(null, "", url);
  const routing = await import("../../routing/index.ts");
  routing.captureEmailConfirmation(window);
  const [{ atlasServices, storedSignIn }, helper, { framedRoutes }, wallets, { createCoreWallet }, { courtConfig }] =
    await Promise.all([
      import("../../test/atlas/atlasServices.tsx"),
      import("../../test/routing/renderRouting.tsx"),
      import("../../test/shell/framedRoutes.tsx"),
      import("../../test/wallet/testWallet.ts"),
      import("../../wallet/index.ts"),
      import("../../env.ts"),
    ]);
  const wallet =
    accounts === undefined ? wallets.createTestWallet() : await wallets.createConnectedTestWallet({ accounts });
  const storage = helper.testStorage();
  const storageWrites = vi.spyOn(storage, "setItem");
  const t = atlasServices({
    wallet: createCoreWallet(wallet.config),
    storage,
    config: configured ? courtConfig : { ...courtConfig, atlasUrl: "" },
  });
  if (signedIn !== undefined)
    for (const [key, value] of Object.entries(storedSignIn(signedIn, t.clock.now() + HOUR)))
      storage.items.set(key, value);
  const held = confirmation === "hold" ? t.transport.hold() : undefined;
  if (confirmation !== undefined && confirmation !== "hold") t.transport.answer(confirmation);
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const view = helper.renderRouting(framedRoutes(t.client, undefined, t.services), {
    config: wallet.config,
    entries: [entry ?? here],
    storage,
    strict,
  });
  await helper.settle();
  // The requests a test plans after this one are counted from it.
  if (held !== undefined) expect(operations(t)).toEqual(["ConfirmEmail"]);
  return {
    ...t,
    view,
    wallet,
    storage,
    storageWrites,
    settle: helper.settle,
    user: userEvent.setup(),
    answerConfirmation: (value: AtlasAnswer) => held?.release(value) ?? Promise.resolve(),
  };
}

type Opened = Awaited<ReturnType<typeof openDocument>>;

// An open popover hides the page from assistive tech.
const page = () => screen.getByRole("main", { hidden: true });
const pageHeading = () => within(page()).getByRole("heading", { level: 1, hidden: true }).textContent;
/** The outcome box: the library's AlertMessage around its title. */
function outcomeBox() {
  const box = within(page()).getByRole("heading", { level: 2, hidden: true }).parentElement?.parentElement;
  if (box == null) throw new Error("No outcome is shown.");
  return box;
}

const emailField = () => within(dialog()).queryByRole("textbox", { name: "Email" }) as HTMLInputElement | null;
const notVerified = () => within(dialog()).queryByText("Email not verified") !== null;

/** Opens the popover on a settings read of an unverified email, and waits for the form. */
async function openPopoverUnverified(doc: Opened) {
  doc.transport.answer(settingsAnswer(EMAIL, false));
  await toggle(doc);
  await waitFor(() => {
    expect(emailField()?.value).toBe(EMAIL);
  });
  expect(notVerified()).toBe(true);
}

// Each test imports the app's modules afresh; importing them once here keeps their first transform out of each test's
// time limit.
beforeAll(async () => {
  await Promise.all([
    import("../../AppRoutes.tsx"),
    import("../../test/atlas/atlasServices.tsx"),
    import("../../test/routing/renderRouting.tsx"),
    import("../../test/shell/framedRoutes.tsx"),
    import("../../test/wallet/testWallet.ts"),
    import("../../test/wallet/appKitEnvironment.ts"),
  ]);
});

beforeEach(async () => {
  const { stubOfflineFetch } = await import("../../test/wallet/appKitEnvironment.ts");
  stubOfflineFetch();
});

afterEach(() => {
  vi.doUnmock("../../ui/index.ts");
  vi.doUnmock("../../shell/sentry.ts");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the email confirmation page, with no wallet connected", () => {
  it("shows Confirming email... while the confirmation runs", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { confirmation: "hold" });
    try {
      expect(within(page()).getByRole("status").textContent).toBe("Confirming email...");
      expect(page().textContent).toBe(`${HEAD}Confirming email...`);
      expect(operations(doc)).toEqual(["ConfirmEmail"]);
    } finally {
      await doc.answerConfirmation(CONFIRMED);
    }
  });

  for (const outcome of [
    {
      name: "confirmed, for a link naming the address in lower case",
      url: linkAt(A.toLowerCase(), TOKEN),
      confirmation: CONFIRMED,
      variant: "success",
      role: "status",
      title: "Email Confirmed",
      msg: `The email for ${A} is verified.`,
      sent: ["ConfirmEmail"],
    },
    {
      name: "expired",
      url: linkAt(A, TOKEN),
      confirmation: EXPIRED,
      variant: "error",
      role: "alert",
      title: "Confirmation Failed",
      msg: "This confirmation link has expired. Send a new one from Notification Settings.",
      sent: ["ConfirmEmail"],
    },
    {
      name: "not valid",
      url: linkAt(A, TOKEN),
      confirmation: INVALID,
      variant: "error",
      role: "alert",
      title: "Confirmation Failed",
      msg: "This confirmation link is not valid. It may have been used already or replaced by a newer one.",
      sent: ["ConfirmEmail"],
    },
    {
      name: "unanswered",
      url: linkAt(A, TOKEN),
      confirmation: "network error" as const,
      variant: "warning",
      role: "status",
      title: "The app could not tell whether your email was confirmed.",
      msg: "Open the link again to retry.",
      sent: ["ConfirmEmail"],
    },
    {
      name: "incomplete (no token), sending nothing",
      url: `/1/#/settings/email-confirmation?address=${A}`,
      variant: "error",
      role: "alert",
      title: "Confirmation Failed",
      msg: "This confirmation link is incomplete.",
      sent: [],
    },
    {
      name: "not available, in a build that names no Atlas API, sending nothing",
      url: linkAt(A, TOKEN),
      configured: false,
      variant: "info",
      role: "status",
      title: "Email confirmation is not available on this site.",
      msg: "",
      sent: [],
    },
  ] as const) {
    it(`shows the outcome ${outcome.name} in the head's card, as the library's ${outcome.variant} message in a live region of role ${outcome.role}`, async () => {
      const doc = await openDocument(outcome.url, outcome);
      await waitFor(() => {
        expect(page().textContent).toBe(`${HEAD}${outcome.title}${outcome.msg}`);
      });
      expect(within(page()).getByRole(outcome.role).textContent).toBe(`${outcome.title}${outcome.msg}`);
      expect(pageHeading()).toBe("Email confirmation");
      const box = outcomeBox();
      expect(colourClasses(box)).toEqual(
        stockColours(<AlertMessage variant={outcome.variant} title={outcome.title} msg={outcome.msg} />),
      );
      expect(operations(doc)).toEqual(outcome.sent);
    });
  }

  it("lets the confirmed address break anywhere, so the full address stays inside the card on a phone", async () => {
    await openDocument(linkAt(A, TOKEN), { confirmation: CONFIRMED });
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
    });
    expect(within(page()).getByRole("status").classList.contains("wrap-anywhere")).toBe(true);
  });

  for (const [form, url] of [
    ["in the hash", `/1/#/settings/email-confirmation?address=${A}&token=${TOKEN}`],
    ["in the search", `/1/?address=${A}&token=${TOKEN}#/settings/email-confirmation`],
    [
      "in both the search and the hash, the search's",
      `/1/?address=${A}&token=${TOKEN}#/settings/email-confirmation?address=${B}&token=other-token`,
    ],
  ] as const) {
    it(`confirms the address and token ${form}, in one request without a sign-in`, async () => {
      const doc = await openDocument(url, { confirmation: CONFIRMED });
      await waitFor(() => {
        expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
      });
      expect(operations(doc)).toEqual(["ConfirmEmail"]);
      const [call] = doc.transport.calls();
      // Verdicts, not a diff: a failing comparison would print the link's token.
      expect({
        noSignIn: call?.token === undefined,
        input: isDeepStrictEqual(call?.variables, { confirmEmailInput: { address: A, token: TOKEN } }),
      }).toEqual({ noSignIn: true, input: true });
    });
  }

  it("under StrictMode sends one confirmation request", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { confirmation: CONFIRMED, strict: true });
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
    });
    expect(operations(doc)).toEqual(["ConfirmEmail"]);
  });

  it("shows the same outcome after Back to its entry, sending nothing more", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { confirmation: INVALID });
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${INVALID_LINES}`);
    });
    await act(async () => {
      await doc.view.navigate()("/1/courts");
    });
    await doc.settle();
    expect(pageHeading()).toBe("Courts");
    await act(async () => {
      await doc.view.navigate()(-1);
    });
    await doc.settle();
    expect(page().textContent).toBe(`${HEAD}${INVALID_LINES}`);
    expect(operations(doc)).toEqual(["ConfirmEmail"]);
  });

  it("after a reload of its entry shows Home and sends no confirmation", async () => {
    const first = await openDocument(linkAt(A, TOKEN), { confirmation: CONFIRMED });
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
    });
    const { state } = first.view.current();
    first.view.unmount();
    const reloaded = await openDocument("/1/", { entry: { pathname: "/1/", state } });
    expect(pageHeading()).toBe("My Dashboard");
    expect(operations(reloaded)).toEqual([]);
  });

  it("never puts markup from the link's address or token on screen", async () => {
    const doc = await openDocument(
      linkAt('<img src=x onerror="document.title=1">', "<script>document.title=2</script>"),
      {
        confirmation: CONFIRMED,
      },
    );
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${UNKNOWN_LINES}`);
    });
    expect(page().querySelector("img, script")).toBeNull();
    expect(operations(doc)).toEqual(["ConfirmEmail"]);
  });

  it("never puts Atlas's text on screen, markup included", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), {
      confirmation: refusal('<b>Token</b> <img src=x onerror="document.title=3"> refused by the service'),
    });
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${UNKNOWN_LINES}`);
    });
    expect(page().querySelector("b, img")).toBeNull();
    expect(operations(doc)).toEqual(["ConfirmEmail"]);
  });

  it("leaves the link's address and token in no URL, history entry, query key, console call or storage, and the token nowhere in the document, once it shows", async () => {
    const consoleCalls = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const browserWrites = vi.spyOn(Storage.prototype, "setItem");
    const doc = await openDocument(linkAt(A.toLowerCase(), TOKEN), { confirmation: CONFIRMED });
    // A boolean and set words on timeout: a failure here prints neither the page's text nor its markup.
    await waitFor(
      () => {
        expect(page().textContent === `${HEAD}${CONFIRMED_LINES(A)}`).toBe(true);
      },
      { onTimeout: () => new Error("The confirmed outcome did not show.") },
    );
    const places: Record<string, readonly unknown[]> = {
      "the URL": [window.location.href],
      "the history entry": [window.history.state, doc.view.current()],
      "the query keys": doc.client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
      "the console calls": consoleCalls.flatMap((spy) => spy.mock.calls),
      "the app's storage": [[...doc.storage.items], doc.storageWrites.mock.calls],
      "the browser's storage": [
        Object.entries(window.localStorage),
        Object.entries(window.sessionStorage),
        browserWrites.mock.calls,
        document.cookie,
      ],
    };
    // inspect, not JSON.stringify: it keeps an Error's message, stack and cause, nested ones included.
    const holdsLinkValue = (value: unknown) => {
      const text = inspect(value, { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity });
      return text.toLowerCase().includes(A.toLowerCase()) || text.includes(TOKEN);
    };
    // Only the places are named, so a failure prints no link value.
    expect(Object.keys(places).filter((place) => places[place]?.some(holdsLinkValue))).toEqual([]);
    // The page shows the address by design.
    expect(document.documentElement.outerHTML.includes(TOKEN)).toBe(false);
  });

  it("keeps the URL and history clean while ConfirmEmail waits and after a refusal", async () => {
    const doc = await openDocument(linkAt(A.toLowerCase(), TOKEN), { confirmation: "hold" });
    function checkEntry() {
      const trace = inspect([window.location.href, window.history.state, doc.view.current()], {
        depth: Infinity,
        maxStringLength: Infinity,
        maxArrayLength: Infinity,
      });
      expect(trace.toLowerCase().includes(A.toLowerCase())).toBe(false);
      expect(trace.includes(TOKEN)).toBe(false);
    }
    try {
      checkEntry();
    } finally {
      await doc.answerConfirmation(refusal("Refused"));
      await doc.settle();
    }
    expect(page().textContent === `${HEAD}${UNKNOWN_LINES}`).toBe(true);
    checkEntry();
  });

  it("shows its failure line when the outcome fails to draw, reports it once, and keeps the page's head", async () => {
    const report = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await openDocument(linkAt(A, TOKEN), {
      confirmation: CONFIRMED,
      beforeImports: () => {
        vi.doMock("../../ui/index.ts", async (importOriginal) => ({
          ...(await importOriginal<object>()),
          LiveNotice: () => {
            throw new Error("SENTINEL-render-failure");
          },
        }));
        vi.doMock("../../shell/sentry.ts", async (importOriginal) => ({
          ...(await importOriginal<object>()),
          reportRenderError: report,
        }));
      },
    });
    await waitFor(() => {
      expect(within(page()).getByRole("alert").textContent).toBe(
        "The confirmation could not be shown.Please try again.Retry",
      );
    });
    expect(pageHeading()).toBe("Email confirmation");
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[1]).toMatchObject({ componentStack: expect.any(String) as unknown });
  });
});

describe("the email confirmation page with a wallet connected", () => {
  it("keeps its outcome when the wallet moves to another chain, sending nothing more", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { accounts: [B], confirmation: INVALID });
    await waitFor(() => {
      expect(page().textContent).toBe(`${HEAD}${INVALID_LINES}`);
    });
    act(() => {
      doc.wallet.changeChain(100);
    });
    await doc.settle();
    expect(doc.view.current().pathname).toBe("/100/");
    expect(page().textContent).toBe(`Email confirmationGnosis Chain${INVALID_LINES}`);
    expect(operations(doc)).toEqual(["ConfirmEmail"]);
  });

  it("confirms for another account than the connected one, whose open popover reads nothing again", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { accounts: [B], signedIn: B, confirmation: "hold" });
    try {
      await openPopoverUnverified(doc);
      await doc.answerConfirmation(CONFIRMED);
      await waitFor(() => {
        expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
      });
      await doc.settle();
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser"]);
      expect(emailField()?.value).toBe(EMAIL);
      expect(notVerified()).toBe(true);
    } finally {
      await doc.answerConfirmation(CONFIRMED);
    }
  });

  it("for the connected account with its popover open, reads its settings once more, shows that read, and reads nothing more after Back to the page", async () => {
    const doc = await openDocument(linkAt(A.toLowerCase(), TOKEN), {
      accounts: [A],
      signedIn: A,
      confirmation: "hold",
    });
    let reread: { readonly release: (value: AtlasAnswer) => Promise<void> } | undefined;
    try {
      await openPopoverUnverified(doc);
      reread = doc.transport.hold();
      await doc.answerConfirmation(CONFIRMED);
      await waitFor(() => {
        expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
      });
      expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
      expect(emailField()).toBeNull();
      await reread.release(settingsAnswer(EMAIL, true));
      await waitFor(() => {
        expect(emailField()?.value).toBe(EMAIL);
      });
      expect(notVerified()).toBe(false);
      expect(within(dialog()).queryByRole("button", { name: "Resend verification email" })).toBeNull();
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
      await act(async () => {
        await doc.view.navigate()("/1/courts");
      });
      await doc.settle();
      expect(pageHeading()).toBe("Courts");
      await act(async () => {
        await doc.view.navigate()(-1);
      });
      await doc.settle();
      expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
      expect(emailField()?.value).toBe(EMAIL);
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
    } finally {
      await doc.answerConfirmation(CONFIRMED);
      await reread?.release(settingsAnswer(EMAIL, true));
    }
  });

  it("for the connected account with its popover open and an email typed, shows loading rows while it reads again, then the typed email over that read", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { accounts: [A], signedIn: A, confirmation: "hold" });
    let reread: { readonly release: (value: AtlasAnswer) => Promise<void> } | undefined;
    try {
      await openPopoverUnverified(doc);
      const field = emailField();
      if (field === null) throw new Error("The settings are not shown.");
      await doc.user.clear(field);
      await doc.user.type(field, TYPED);
      reread = doc.transport.hold();
      await doc.answerConfirmation(CONFIRMED);
      await waitFor(() => {
        expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
      });
      expect(emailField()).toBeNull();
      await reread.release(settingsAnswer(EMAIL, true));
      await waitFor(() => {
        expect(emailField()).not.toBeNull();
      });
      expect(emailField()?.value).toBe(TYPED);
      expect(notVerified()).toBe(false);
      expect((within(dialog()).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
    } finally {
      await doc.answerConfirmation(CONFIRMED);
      await reread?.release(settingsAnswer(EMAIL, true));
    }
  });

  it("for the connected account with its popover closed, reads nothing", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { accounts: [A], signedIn: A, confirmation: "hold" });
    try {
      await openPopoverUnverified(doc);
      await toggle(doc);
      expect(screen.queryByRole("dialog", { name: "Notification Settings" })).toBeNull();
      await doc.answerConfirmation(CONFIRMED);
      await waitFor(() => {
        expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
      });
      await doc.settle();
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser"]);
    } finally {
      await doc.answerConfirmation(CONFIRMED);
    }
  });

  it("for the connected account with its popover open, reads nothing again after an outcome other than confirmed", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { accounts: [A], signedIn: A, confirmation: "hold" });
    try {
      await openPopoverUnverified(doc);
      await doc.answerConfirmation(INVALID);
      await waitFor(() => {
        expect(page().textContent).toBe(`${HEAD}${INVALID_LINES}`);
      });
      await doc.settle();
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser"]);
      expect(emailField()?.value).toBe(EMAIL);
    } finally {
      await doc.answerConfirmation(INVALID);
    }
  });

  it("for the connected account, when its popover's read started before the confirmation answers last, shows the read started after it", async () => {
    const doc = await openDocument(linkAt(A, TOKEN), { accounts: [A], signedIn: A, confirmation: "hold" });
    const before = doc.transport.hold();
    const after = doc.transport.hold();
    try {
      await toggle(doc);
      await waitFor(() => {
        expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser"]);
      });
      expect(emailField()).toBeNull();
      await doc.answerConfirmation(CONFIRMED);
      await waitFor(() => {
        expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
      });
      await after.release(settingsAnswer(EMAIL, true));
      await before.release(settingsAnswer(EMAIL, false));
      await waitFor(() => {
        expect(emailField()?.value).toBe(EMAIL);
      });
      expect(notVerified()).toBe(false);
      expect(page().textContent).toBe(`${HEAD}${CONFIRMED_LINES(A)}`);
      expect(operations(doc)).toEqual(["ConfirmEmail", "GetUser", "GetUser"]);
    } finally {
      await doc.answerConfirmation(CONFIRMED);
      await after.release(settingsAnswer(EMAIL, true));
      await before.release(settingsAnswer(EMAIL, false));
    }
  });
});
