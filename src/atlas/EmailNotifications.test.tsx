import { useCallback } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Hex } from "viem";
import { WagmiProvider } from "wagmi";
import { getAccount } from "wagmi/actions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourtConfig } from "../core/index.ts";
import { refusal, token } from "../core/testing/atlas-fixture.ts";
import { rejection } from "../core/testing/vote-fixture.ts";
import { OPEN_REQUEST_NOTICE, useSendLock } from "../data/index.ts";
import { startAtlasPress } from "../data/sends/atlasOutcomes.ts";
import { type AtlasPressLine, useAtlasToasts } from "../data/sends/index.ts";
import { courtConfig } from "../env.ts";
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
  stored,
  storedSignIn,
  TOKEN_KEY,
} from "../test/atlas/atlasServices.tsx";
import { dialog, operations, signIn, SIGNED_OUT, toggle, WALLET_TIMEOUT } from "../test/atlas/notificationsPopover.ts";
import { settle, testStorage } from "../test/routing/renderRouting.tsx";
import { hideLoadingText, isBusy } from "../test/ui/loadingButtons.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createReturningTestWallet, createTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { ConnectButton } from "../ui/index.ts";
import { createCoreWallet } from "../wallet/index.ts";
import { EmailNotifications } from "./index.ts";

// The real store, its presses' starts recorded: an entry that no view or toast shows is counted too.
vi.mock("../data/sends/atlasOutcomes.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../data/sends/atlasOutcomes.ts")>();
  return { ...real, startAtlasPress: vi.fn(real.startAtlasPress) };
});

const A = TEST_ACCOUNT;
const B = OTHER_ACCOUNT;
const NO_WALLET = "Connect your wallet to change your email for notifications.";
const FAILED = "Failed to sign in";
const WALLET_TIMEOUT_MS = 300_000;

/** Stands in for a stake window's send control: the stake family's lock for the account on chain 1. */
function StakeLock() {
  return <output>{useSendLock(1, A).disabled ? "stake locked" : "stake free"}</output>;
}

const ignore = () => undefined;

/** While set, the popover's content fails to render without a wallet, where it shows `connect`. */
let failing = false;

/** Stands in for the page's Connect Wallet. */
function Connect() {
  if (failing) throw new Error("SENTINEL-render-failure");
  return <ConnectButton busy={false} isDisabled={false} onPress={ignore} className="w-full" />;
}

/** Stands in for the page's toast host: hands the text of each Atlas toast to `onToast`. */
function ToastProbe({ onToast }: { readonly onToast: (text: string) => void }) {
  const show = useCallback(
    (toast: AtlasPressLine) => {
      onToast(toast.line.text);
    },
    [onToast],
  );
  useAtlasToasts(A, show, ignore);
  return null;
}

interface SetupOptions {
  /** Storage entries at load. */
  readonly stored?: Record<string, string>;
  /** In place of memory storage holding `stored`; null: the browser denies storage. */
  readonly storage?: Storage | null;
  readonly connected?: boolean;
  readonly config?: CourtConfig;
  readonly onToast?: (text: string) => void;
}

/**
 * The trigger as the header renders it, with its own Connect Wallet, over a test wallet holding A then B (A shown) and
 * the Atlas session on a scripted Atlas and a stepped clock. The popover starts closed.
 */
async function setup({ stored = {}, storage, connected = true, config, onToast }: SetupOptions = {}) {
  const wallet = createTestWallet({ accounts: [A, B] });
  if (connected) await wallet.connect();
  const core = createCoreWallet(wallet.config);
  const memory = testStorage(stored);
  const t = atlasServices({
    wallet: core,
    storage: storage === undefined ? memory : (storage ?? undefined),
    ...(config === undefined ? {} : { config }),
  });
  const onError = vi.fn();
  render(
    <WagmiProvider config={wallet.config} reconnectOnMount={false}>
      <t.Wrapper>
        <EmailNotifications connect={() => <Connect />} onError={onError} />
        <StakeLock />
        {onToast === undefined ? null : <ToastProbe onToast={onToast} />}
      </t.Wrapper>
    </WagmiProvider>,
  );
  await settle();
  return { ...t, wallet, core, items: memory.items, onError, user: userEvent.setup() };
}

type Setup = Awaited<ReturnType<typeof setup>>;

// An open popover hides the rest of the page from assistive tech.
const trigger = () => screen.queryByRole("button", { name: "Notification settings", hidden: true });
const shows = (text: string) => within(dialog()).queryByText(text) !== null;
const alerts = () => within(dialog()).queryAllByRole("alert");

const open = toggle;

/** The account's sign-in has ended: Sign In is neither busy nor locked. */
async function pressEnded() {
  await waitFor(() => {
    expect(isBusy(signIn())).toBe(false);
    expect(signIn().disabled).toBe(false);
  });
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  failing = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the trigger", () => {
  it("is not there when the build names no Atlas", async () => {
    await setup({ config: { ...courtConfig, atlasUrl: "" } });
    expect(trigger()).toBeNull();
  });
});

describe("without a connected account", () => {
  it("shows the connect line with Connect Wallet for phones only, and no Sign In", async () => {
    const t = await setup({ connected: false });
    await open(t);
    expect(shows(NO_WALLET)).toBe(true);
    const connect = within(dialog()).getByRole("button", { name: "Connect Wallet" });
    // Hidden from 640 px, where the header's own Connect Wallet is beside the popover.
    expect(connect.parentElement?.className.split(" ")).toEqual(["sm:hidden"]);
    expect(within(dialog()).queryByRole("button", { name: "Sign In" })).toBeNull();
  });

  it("shows the connect line while the wallet restores a remembered connection, and Sign In once it is restored", async () => {
    const wallet = await createReturningTestWallet();
    const t = atlasServices({ wallet: createCoreWallet(wallet.config), storage: testStorage({}) });
    const user = userEvent.setup();
    render(
      <WagmiProvider config={wallet.config}>
        <t.Wrapper>
          <EmailNotifications connect={() => <Connect />} onError={vi.fn()} />
        </t.Wrapper>
      </WagmiProvider>,
    );
    const button = trigger();
    if (button === null) throw new Error("There is no notification settings trigger.");
    await user.click(button);
    expect(wallet.config.state.status).toBe("reconnecting");
    expect(shows(NO_WALLET)).toBe(true);
    expect(within(dialog()).queryByRole("button", { name: "Connect Wallet" })).not.toBeNull();
    expect(within(dialog()).queryByRole("button", { name: "Sign In" })).toBeNull();
    act(() => {
      wallet.authorizeRemembered();
    });
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    act(() => {
      wallet.endProbe();
    });
    await waitFor(() => {
      expect(wallet.config.state.status).toBe("connected");
    });
  });
});

describe("signed out", () => {
  it("shows the sign-in line and Sign In, and no Connect Wallet", async () => {
    const t = await setup();
    await open(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(signIn().disabled).toBe(false);
    expect(within(dialog()).queryByRole("button", { name: "Connect Wallet" })).toBeNull();
    expect(alerts()).toEqual([]);
    expect(t.transport.sent.length).toBe(0);
  });

  it("shows the plain signed-out state for a stored sign-in whose token does not decode", async () => {
    const t = await setup({ stored: { [TOKEN_KEY]: "not-a-token", [ACCOUNT_KEY]: A.toLowerCase() } });
    await open(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(signIn().disabled).toBe(false);
    expect(alerts()).toEqual([]);
  });

  it("keeps a token stored without its account, and shows Sign In", async () => {
    const t = await setup({ stored: { [TOKEN_KEY]: token({ sub: A, exp: LATER / 1000 }) } });
    await open(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(stored(t)).toEqual({ token: true, account: false });
  });
});

describe("the sign-in state", () => {
  it("loses another account's stored sign-in at the page's first check, with the popover closed and no request", async () => {
    const t = await setup({ stored: storedSignIn(B, LATER) });
    expect(stored(t)).toEqual({ token: false, account: false });
    expect(t.transport.sent.length).toBe(0);
  });

  it.each(["focus", "storage"])("re-checks a different stored account on %s with the popover closed", async (event) => {
    const t = await setup();
    for (const [key, value] of Object.entries(storedSignIn(B, LATER))) t.items.set(key, value);
    expect(stored(t)).toEqual({ token: true, account: true });
    if (event === "focus") {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
    } else {
      fireStorageEvent({ key: null, oldValue: null, newValue: "{not json" });
    }
    expect(stored(t)).toEqual({ token: false, account: false });
    expect(operations(t)).toEqual([]);
  });

  it.each(["window focus", "a storage event"] as const)(
    "is read again on %s: a sign-in another tab removed shows Sign In",
    async (event) => {
      const t = await setup({ stored: storedSignIn(A, LATER) });
      t.transport.answer(settingsAnswer(null));
      await open(t);
      expect(shows(SIGNED_OUT)).toBe(false);
      if (event === "window focus") {
        // Another tab's change, which this tab learns of on focus.
        t.items.delete(TOKEN_KEY);
        t.items.delete(ACCOUNT_KEY);
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
      } else {
        const tab = otherTab(t.items);
        tab.removeItem(TOKEN_KEY);
        tab.removeItem(ACCOUNT_KEY);
      }
      expect(shows(SIGNED_OUT)).toBe(true);
    },
  );

  it("follows another tab's change on a storage event whose fields are junk, and nothing fails", async () => {
    const t = await setup({ stored: storedSignIn(A, LATER) });
    t.transport.answer(settingsAnswer(null));
    await open(t);
    expect(shows(SIGNED_OUT)).toBe(false);
    // An exception in an event listener reaches the window as an error event.
    const errors = vi.fn();
    window.addEventListener("error", errors);
    try {
      t.items.delete(TOKEN_KEY);
      t.items.delete(ACCOUNT_KEY);
      fireStorageEvent({ key: null, oldValue: null, newValue: "{not json" });
      expect(shows(SIGNED_OUT)).toBe(true);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("error", errors);
    }
  });

  it.each([
    ["answered", settingsAnswer(null)],
    ["failed", "network error"],
  ] as const)(
    "sends nothing on window focus or storage events that leave the sign-in as it was, after the settings read %s",
    async (_, answer) => {
      const t = await setup({ stored: storedSignIn(A, LATER) });
      t.transport.answer(answer);
      await open(t);
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetUser"]);
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      otherTab(t.items).setItem("another-key", "another value");
      fireStorageEvent({ key: null, oldValue: null, newValue: "{not json" });
      await settle();
      expect(operations(t)).toEqual(["GetUser"]);
      expect(stored(t)).toEqual({ token: true, account: true });
      expect(shows(SIGNED_OUT)).toBe(false);
    },
  );

  it("shows Sign In once the clock has passed the sign-in's expiry while the popover is open", async () => {
    const t = await setup({ stored: storedSignIn(A, START + 60_000) });
    t.transport.answer(settingsAnswer(null));
    await open(t);
    await t.clock.advance(60_000);
    expect(shows(SIGNED_OUT)).toBe(false);
    await t.clock.advance(1);
    expect(shows(SIGNED_OUT)).toBe(true);
  });

  it("shows Sign In when Atlas answers the settings read by signing the account out", async () => {
    const t = await setup({ stored: storedSignIn(A, LATER) });
    t.transport.answer(refusal("Invalid token", "InvalidTokenError"));
    await open(t);
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(true);
    });
    expect(operations(t)).toEqual(["GetUser"]);
  });
});

describe("Sign In", () => {
  it("signs in with one signature, leaves the signed-out state, then reads the settings once and shows them", async () => {
    const t = await setup();
    t.transport.answer(NONCE, login(A), settingsAnswer(null));
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(false);
    });
    await waitFor(() => {
      expect(within(dialog()).queryByRole("textbox", { name: "Email" })).not.toBeNull();
    });
    await settle();
    expect(operations(t)).toEqual(["GetNonce", "Login", "GetUser"]);
    expect(t.wallet.count("personal_sign")).toBe(1);
    expect(stored(t)).toEqual({ token: true, account: true });
    expect(alerts()).toEqual([]);
  });

  it.each([
    ["the wallet rejects the signature", "You rejected the request in your wallet."],
    ["Atlas refuses the login with its own words", "Atlas refused this sign-in."],
    ["Atlas refuses the login with no words", FAILED],
    ["the nonce request fails", FAILED],
  ] as const)("shows one line when %s, and Sign In again", async (when, line) => {
    const t = await setup();
    if (when === "the wallet rejects the signature") {
      t.transport.answer(NONCE);
      holdNext(t.wallet, "personal_sign").reject(rejection());
    } else if (when === "Atlas refuses the login with its own words") t.transport.answer(NONCE, refusal(line));
    else if (when === "Atlas refuses the login with no words") t.transport.answer(NONCE, refusal(""));
    else t.transport.answer("network error");
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([line]);
    });
    expect(shows(SIGNED_OUT)).toBe(true);
    await pressEnded();
    expect(stored(t)).toEqual({ token: false, account: false });
  });

  it("shows Atlas's words as plain characters, breaking anywhere", async () => {
    const t = await setup();
    const words = '<b>Refused</b><img src="x" onerror="alert(1)">';
    t.transport.answer(NONCE, refusal(words));
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([words]);
    });
    expect(dialog().querySelector("b, img")).toBeNull();
    expect(alerts()[0]?.classList.contains("wrap-anywhere")).toBe(true);
  });

  it("removes its line with Close, and the next press shows its own", async () => {
    const t = await setup();
    t.transport.answer("network error");
    await open(t);
    await t.user.click(signIn());
    const [alert] = await within(dialog()).findAllByRole("alert");
    await t.user.click(within(alert as HTMLElement).getByRole("button", { name: "Close" }));
    expect(alerts()).toEqual([]);
    expect(shows(SIGNED_OUT)).toBe(true);
    t.transport.answer("network error");
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((shown) => shown.textContent)).toEqual([FAILED]);
    });
  });

  it("shows no earlier line when the popover opens again", async () => {
    const t = await setup();
    t.transport.answer("network error");
    await open(t);
    await t.user.click(signIn());
    await within(dialog()).findByRole("alert");
    await t.user.keyboard("{Escape}");
    await open(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(alerts()).toEqual([]);
  });

  it("shows A's line neither under B nor again under A", async () => {
    const t = await setup();
    t.transport.answer("network error");
    await open(t);
    await t.user.click(signIn());
    await within(dialog()).findByRole("alert");
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(alerts()).toEqual([]);
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(alerts()).toEqual([]);
  });

  it("drops the earlier line when pressed again, and it does not come back while that press runs", async () => {
    const t = await setup();
    t.transport.answer("network error");
    await open(t);
    await t.user.click(signIn());
    await within(dialog()).findByRole("alert");
    const nonce = t.transport.hold();
    t.transport.answer(login(A), settingsAnswer(null));
    try {
      await t.user.click(signIn());
      expect(alerts()).toEqual([]);
    } finally {
      await nonce.release(NONCE);
    }
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(false);
    });
    expect(alerts()).toEqual([]);
  });

  it("starts nothing on a second press while the first runs, makes no entry for it and shows no line for it", async () => {
    const t = await setup();
    const nonce = t.transport.hold();
    t.transport.answer(login(A), settingsAnswer(null));
    try {
      await open(t);
      const starts = vi.mocked(startAtlasPress);
      starts.mockClear();
      await t.user.click(signIn());
      await t.user.click(signIn());
      await settle();
      // Both presses reached the store; only the first made an entry.
      expect(starts.mock.results.map((result) => result.value !== undefined)).toEqual([true, false]);
      expect(alerts()).toEqual([]);
      expect(operations(t)).toEqual(["GetNonce"]);
    } finally {
      await nonce.release(NONCE);
    }
    await waitFor(() => {
      expect(shows(SIGNED_OUT)).toBe(false);
    });
    expect(alerts()).toEqual([]);
    expect(t.wallet.count("personal_sign")).toBe(1);
    expect(operations(t).filter((operation) => operation === "GetNonce")).toHaveLength(1);
  });
});

describe("requests open in the wallet", () => {
  it("while its own signature waits: Sign In busy under its own name, no open-request line, and a stake send locked", async () => {
    const hidden = hideLoadingText();
    try {
      const t = await setup();
      t.transport.answer(NONCE);
      const signature = holdNext(t.wallet, "personal_sign");
      await open(t);
      expect(screen.getByText("stake free")).toBeTruthy();
      await t.user.click(signIn());
      await waitFor(() => {
        expect(t.wallet.count("personal_sign")).toBe(1);
      });
      expect(isBusy(signIn())).toBe(true);
      expect(signIn().disabled).toBe(false);
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
      expect(alerts()).toEqual([]);
      expect(screen.getByText("stake locked")).toBeTruthy();
      signature.reject(rejection());
      await pressEnded();
      expect(screen.getByText("stake free")).toBeTruthy();
    } finally {
      hidden.remove();
    }
  });

  it("after the wallet timeout: the open-request line alone while the signature waits; once the wallet answers, the timeout line and Sign In", async () => {
    const t = await setup();
    t.transport.answer(NONCE);
    const signature = holdNext(t.wallet, "personal_sign");
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(t.wallet.count("personal_sign")).toBe(1);
    });
    await t.clock.advance(WALLET_TIMEOUT_MS);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    expect(alerts()).toEqual([]);
    expect(isBusy(signIn())).toBe(false);
    expect(signIn().disabled).toBe(true);
    signature.release();
    await settle();
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([WALLET_TIMEOUT]);
    });
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    expect(signIn().disabled).toBe(false);
    expect(operations(t)).toEqual(["GetNonce"]);
    expect(stored(t)).toEqual({ token: false, account: false });
  });

  /** Sign In pressed, its signature held by the wallet. */
  async function pressHeld(t: Setup) {
    t.transport.answer(NONCE);
    const signature = holdNext(t.wallet, "personal_sign");
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(t.wallet.count("personal_sign")).toBe(1);
    });
    return signature;
  }

  it("closed and opened again while its signature waits: busy, the open-request line alone after the wallet timeout, and the timeout line as a toast once the wallet answers", async () => {
    const toasts: string[] = [];
    const t = await setup({ onToast: (text) => toasts.push(text) });
    const signature = await pressHeld(t);
    await toggle(t);
    await open(t);
    expect(isBusy(signIn())).toBe(true);
    await t.clock.advance(WALLET_TIMEOUT_MS);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    expect(signIn().disabled).toBe(true);
    expect(alerts()).toEqual([]);
    expect(toasts).toEqual([]);
    signature.release();
    await waitFor(() => {
      expect(toasts).toEqual([WALLET_TIMEOUT]);
    });
    await pressEnded();
    expect(alerts()).toEqual([]);
  });

  it("closed after the wallet timeout and opened again before the wallet rejects the signature: the open-request line alone and no toast, then the timeout line as a toast", async () => {
    const toasts: string[] = [];
    const t = await setup({ onToast: (text) => toasts.push(text) });
    const signature = await pressHeld(t);
    await t.clock.advance(WALLET_TIMEOUT_MS);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    await toggle(t);
    await open(t);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    expect(alerts()).toEqual([]);
    expect(toasts).toEqual([]);
    signature.reject(rejection());
    await waitFor(() => {
      expect(toasts).toEqual([WALLET_TIMEOUT]);
    });
    await pressEnded();
    expect(alerts()).toEqual([]);
    expect(toasts).toEqual([WALLET_TIMEOUT]);
  });

  it("the wallet on another account at the timeout: nothing shows, even once the account is back and the wallet answers", async () => {
    const toasts: string[] = [];
    const t = await setup({ onToast: (text) => toasts.push(text) });
    const signature = await pressHeld(t);
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    await t.clock.advance(WALLET_TIMEOUT_MS);
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    signature.release();
    await settle();
    await pressEnded();
    expect(alerts()).toEqual([]);
    expect(toasts).toEqual([]);
  });

  it("the wallet on another account when it answers after the timeout: nothing shows, even once the account is back", async () => {
    const toasts: string[] = [];
    const t = await setup({ onToast: (text) => toasts.push(text) });
    const signature = await pressHeld(t);
    await t.clock.advance(WALLET_TIMEOUT_MS);
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    signature.release();
    await settle();
    expect(screen.getByText("stake free")).toBeTruthy();
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    await pressEnded();
    expect(alerts()).toEqual([]);
    expect(toasts).toEqual([]);
  });

  it("after the wallet timeout on the chain read, which asks no signature: the timeout line at once, and Sign In free", async () => {
    const t = await setup();
    await open(t);
    const chainReads = t.wallet.count("eth_chainId");
    t.transport.answer(NONCE);
    const chain = holdNext(t.wallet, "eth_chainId");
    await t.user.click(signIn());
    await waitFor(() => {
      expect(t.wallet.count("eth_chainId")).toBe(chainReads + 1);
    });
    await t.clock.advance(WALLET_TIMEOUT_MS);
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([WALLET_TIMEOUT]);
    });
    expect(signIn().disabled).toBe(false);
    expect(t.wallet.count("personal_sign")).toBe(0);
    chain.release();
    await settle();
  });

  it("after the wallet timeout, a press on another chain replaces the result that waits for the wallet's answer", async () => {
    const t = await setup();
    const signature = await pressHeld(t);
    await t.clock.advance(WALLET_TIMEOUT_MS);
    act(() => {
      t.wallet.changeChain(100);
    });
    // The signature waits on chain 1: Sign In is free on 100, and the result is not shown before the wallet answers.
    expect(signIn().disabled).toBe(false);
    expect(alerts()).toEqual([]);
    t.transport.answer("network error");
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    });
    signature.release();
    await settle();
    expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
  });

  it("its signature waiting when another tab signs the account in: the form with the open-request line, Save, Resend and Unsubscribe disabled, and nothing sent; once the wallet answers, no line and all three free", async () => {
    const t = await setup();
    const signature = await pressHeld(t);
    const controls = () =>
      ["Save", "Resend verification email", "Unsubscribe"].map(
        (name) => (within(dialog()).getByRole("button", { name }) as HTMLButtonElement).disabled,
      );
    try {
      t.transport.answer(settingsAnswer("old@example.com"));
      // Another login of A: its token is not the one this press's Login gets.
      const tab = otherTab(t.items);
      for (const [key, value] of Object.entries(storedSignIn(A, LATER + 60_000))) tab.setItem(key, value);
      const field = await within(dialog()).findByRole("textbox", { name: "Email" });
      await t.user.clear(field);
      await t.user.type(field, "new@example.com");
      t.transport.answer(login(A));
      expect(controls()).toEqual([true, true, true]);
      expect(operations(t)).toEqual(["GetNonce", "GetUser"]);
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    } finally {
      signature.release();
    }
    await waitFor(() => {
      expect(controls()).toEqual([false, false, false]);
    });
    await settle();
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    expect(operations(t)).toEqual(["GetNonce", "GetUser", "Login"]);
  });

  it("signed in, with a transaction of the account waiting on the connection's chain and no sign-in running: no open-request line, and Save free", async () => {
    const t = await setup({ stored: storedSignIn(A, LATER) });
    t.transport.answer(settingsAnswer("old@example.com"));
    await open(t);
    const field = await within(dialog()).findByRole("textbox", { name: "Email" });
    await t.user.clear(field);
    await t.user.type(field, "new@example.com");
    const held = holdNext(t.wallet, "eth_sendTransaction");
    try {
      act(() => {
        void t.core
          .sendTransaction({ account: A as Hex, chainId: 1, to: B as Hex, data: "0x12345678" })
          .catch(() => undefined);
      });
      await waitFor(() => {
        expect(t.wallet.count("eth_sendTransaction")).toBe(1);
      });
      expect(screen.getByText("stake locked")).toBeTruthy();
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
      expect((within(dialog()).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    } finally {
      held.release();
      await settle();
    }
  });

  it("a line shown, then a transaction of the account waits on the connection's chain: the open-request line in its place until the wallet answers", async () => {
    const t = await setup();
    t.transport.answer("network error");
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    });
    const held = holdNext(t.wallet, "eth_sendTransaction");
    act(() => {
      void t.core
        .sendTransaction({ account: A as Hex, chainId: 1, to: B as Hex, data: "0x12345678" })
        .catch(() => undefined);
    });
    await waitFor(() => {
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    });
    expect(alerts()).toEqual([]);
    held.release();
    await waitFor(() => {
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    });
    expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
  });

  it("a transaction of the account waiting on the connection's chain disables Sign In with the open-request line; on another chain it does not", async () => {
    const t = await setup();
    await open(t);
    const held = holdNext(t.wallet, "eth_sendTransaction");
    act(() => {
      void t.core
        .sendTransaction({ account: A as Hex, chainId: 1, to: B as Hex, data: "0x12345678" })
        .catch(() => undefined);
    });
    await waitFor(() => {
      expect(t.wallet.count("eth_sendTransaction")).toBe(1);
    });
    expect(signIn().disabled).toBe(true);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    act(() => {
      t.wallet.changeChain(100);
    });
    expect(signIn().disabled).toBe(false);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    act(() => {
      t.wallet.changeChain(1);
    });
    expect(signIn().disabled).toBe(true);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    held.release();
    await waitFor(() => {
      expect(signIn().disabled).toBe(false);
    });
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    expect(t.transport.sent.length).toBe(0);
  });

  it("a transaction of the account comes to wait on the connection's chain while the nonce answer waits: no signature and no Login; the open-request line, then the failure line once the wallet answers", async () => {
    const t = await setup();
    await open(t);
    const nonce = t.transport.hold();
    const held = holdNext(t.wallet, "eth_sendTransaction");
    try {
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce"]);
      });
      act(() => {
        void t.core
          .sendTransaction({ account: A as Hex, chainId: 1, to: B as Hex, data: "0x12345678" })
          .catch(() => undefined);
      });
      await waitFor(() => {
        expect(t.wallet.count("eth_sendTransaction")).toBe(1);
      });
      await nonce.release(NONCE);
      await settle();
      expect(t.wallet.count("personal_sign")).toBe(0);
      expect(operations(t)).toEqual(["GetNonce"]);
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
      expect(alerts()).toEqual([]);
    } finally {
      await nonce.release(NONCE);
      held.release();
    }
    await waitFor(() => {
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    });
    expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    expect(signIn().disabled).toBe(false);
    expect(stored(t)).toEqual({ token: false, account: false });
  });

  it("a transaction of the account comes to wait on the connection's chain while the wallet's chain read waits: no signature and no Login", async () => {
    const t = await setup();
    await open(t);
    t.transport.answer(NONCE);
    const chainReads = t.wallet.count("eth_chainId");
    const chain = holdNext(t.wallet, "eth_chainId");
    const held = holdNext(t.wallet, "eth_sendTransaction");
    try {
      await t.user.click(signIn());
      await waitFor(() => {
        expect(t.wallet.count("eth_chainId")).toBe(chainReads + 1);
      });
      act(() => {
        void t.core
          .sendTransaction({ account: A as Hex, chainId: 1, to: B as Hex, data: "0x12345678" })
          .catch(() => undefined);
      });
      await waitFor(() => {
        expect(t.wallet.count("eth_sendTransaction")).toBe(1);
      });
      chain.release();
      await settle();
      expect(t.wallet.count("personal_sign")).toBe(0);
      expect(operations(t)).toEqual(["GetNonce"]);
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    } finally {
      chain.release();
      held.release();
    }
    await waitFor(() => {
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    });
    expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    expect(stored(t)).toEqual({ token: false, account: false });
  });

  it("the wallet moves, while the nonce answer waits, to a chain where a transaction of the account waits: no signature and no Login", async () => {
    const t = await setup();
    await open(t);
    const held = holdNext(t.wallet, "eth_sendTransaction");
    const nonce = t.transport.hold();
    try {
      act(() => {
        void t.core
          .sendTransaction({ account: A as Hex, chainId: 1, to: B as Hex, data: "0x12345678" })
          .catch(() => undefined);
      });
      await waitFor(() => {
        expect(t.wallet.count("eth_sendTransaction")).toBe(1);
      });
      act(() => {
        t.wallet.changeChain(100);
      });
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce"]);
      });
      act(() => {
        t.wallet.changeChain(1);
      });
      await nonce.release(NONCE);
      await settle();
      expect(t.wallet.count("personal_sign")).toBe(0);
      expect(operations(t)).toEqual(["GetNonce"]);
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(true);
    } finally {
      await nonce.release(NONCE);
      held.release();
    }
    await waitFor(() => {
      expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    });
    expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    expect(stored(t)).toEqual({ token: false, account: false });
  });
});

describe("an account switch during the sign-in", () => {
  it.each(["the nonce answer", "the wallet's chain read"] as const)(
    "while %s waits: no signature, no Login, nothing stored, and the new account signed out",
    async (waiting) => {
      const t = await setup();
      await open(t);
      const chainReads = t.wallet.count("eth_chainId");
      let release: () => Promise<void>;
      if (waiting === "the nonce answer") {
        const nonce = t.transport.hold();
        release = () => nonce.release(NONCE);
      } else {
        t.transport.answer(NONCE);
        const chain = holdNext(t.wallet, "eth_chainId");
        release = async () => {
          chain.release();
          await settle();
        };
      }
      await t.user.click(signIn());
      await waitFor(() => {
        if (waiting === "the nonce answer") expect(operations(t)).toEqual(["GetNonce"]);
        else expect(t.wallet.count("eth_chainId")).toBe(chainReads + 1);
      });
      act(() => {
        t.wallet.changeAccount([B, A]);
      });
      await release();
      await pressEnded();
      expect(t.wallet.count("personal_sign")).toBe(0);
      expect(operations(t)).toEqual(["GetNonce"]);
      expect(stored(t)).toEqual({ token: false, account: false });
      expect(shows(SIGNED_OUT)).toBe(true);
      expect(alerts()).toEqual([]);
    },
  );

  it("while the signature waits: no Login and nothing stored once the wallet signs, and the new account signed out", async () => {
    const t = await setup();
    t.transport.answer(NONCE);
    const signature = holdNext(t.wallet, "personal_sign");
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(t.wallet.count("personal_sign")).toBe(1);
    });
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    // The open signature is A's: B's Sign In is free.
    expect(signIn().disabled).toBe(false);
    expect(shows(OPEN_REQUEST_NOTICE)).toBe(false);
    signature.release();
    await settle();
    await pressEnded();
    expect(operations(t)).toEqual(["GetNonce"]);
    expect(stored(t)).toEqual({ token: false, account: false });
    expect(shows(SIGNED_OUT)).toBe(true);
    expect(alerts()).toEqual([]);
  });

  it("away and back while the signature waits: Sign In busy in the account's new view, and the wallet's answer as a toast, not in the view", async () => {
    const toasts: string[] = [];
    const t = await setup({ onToast: (text) => toasts.push(text) });
    t.transport.answer(NONCE);
    const signature = holdNext(t.wallet, "personal_sign");
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(t.wallet.count("personal_sign")).toBe(1);
    });
    act(() => {
      t.wallet.changeAccount([B, A]);
    });
    act(() => {
      t.wallet.changeAccount([A, B]);
    });
    expect(isBusy(signIn())).toBe(true);
    signature.reject(rejection());
    await pressEnded();
    expect(alerts()).toEqual([]);
    expect(toasts).toEqual(["You rejected the request in your wallet."]);
    expect(operations(t)).toEqual(["GetNonce"]);
  });
});

describe("a wallet lock or a disconnect on the wallet's side", () => {
  const LEAVE = {
    "the wallet locks": (t: Setup) => {
      t.wallet.changeAccount([]);
    },
    "the wallet disconnects on its side": (t: Setup) => {
      t.wallet.connector.onDisconnect();
    },
  } as const;
  const leaves = Object.keys(LEAVE) as (keyof typeof LEAVE)[];

  async function leaveThenConnect(t: Setup, leave: keyof typeof LEAVE, accounts: readonly string[]) {
    act(() => {
      LEAVE[leave](t);
    });
    await waitFor(() => {
      expect(getAccount(t.wallet.config).status).toBe("disconnected");
    });
    t.wallet.setAccounts(accounts);
    await act(() => t.wallet.connect());
    await settle();
  }

  it.each(leaves)(
    "%s, then the same account is back: still signed in, with no signature and no request",
    async (leave) => {
      const t = await setup({ stored: storedSignIn(A, LATER) });
      await leaveThenConnect(t, leave, [A, B]);
      expect(stored(t)).toEqual({ token: true, account: true });
      expect(t.transport.sent.length).toBe(0);
      expect(t.wallet.count("personal_sign")).toBe(0);
      t.transport.answer(settingsAnswer(null));
      await open(t);
      expect(shows(SIGNED_OUT)).toBe(false);
      expect(within(dialog()).queryByRole("button", { name: "Sign In" })).toBeNull();
    },
  );

  it.each(leaves)(
    "%s, then another account: A's sign-in goes at its first check and it is signed out",
    async (leave) => {
      const t = await setup({ stored: storedSignIn(A, LATER) });
      await leaveThenConnect(t, leave, [B, A]);
      expect(stored(t)).toEqual({ token: false, account: false });
      expect(t.transport.sent.length).toBe(0);
      await open(t);
      expect(shows(SIGNED_OUT)).toBe(true);
    },
  );
});

describe("storage", () => {
  it("that the browser denies: signed out, and Sign In ends with the sign-in failure line", async () => {
    const t = await setup({ storage: null });
    t.transport.answer(NONCE, login(A));
    await open(t);
    expect(shows(SIGNED_OUT)).toBe(true);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    });
    expect(shows(SIGNED_OUT)).toBe(true);
  });

  it("that refuses a write: the sign-in failure line, and nothing stored", async () => {
    const memory = testStorage();
    memory.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    const t = await setup({ storage: memory });
    t.transport.answer(NONCE, login(A));
    await open(t);
    await t.user.click(signIn());
    await waitFor(() => {
      expect(alerts().map((alert) => alert.textContent)).toEqual([FAILED]);
    });
    expect(memory.items.size).toBe(0);
    expect(shows(SIGNED_OUT)).toBe(true);
  });
});

describe("a render failure", () => {
  it("shows the fixed line in the popover, reports it once, and leaves the trigger working", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = await setup({ connected: false });
    failing = true;
    await open(t);
    expect(shows("Notification settings could not be shown.")).toBe(true);
    expect(t.onError).toHaveBeenCalledTimes(1);
    expect(within(dialog()).queryByText("SENTINEL-render-failure")).toBeNull();
    await t.user.keyboard("{Escape}");
    failing = false;
    await open(t);
    expect(shows(NO_WALLET)).toBe(true);
  });
});
