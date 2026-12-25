import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { data } from "../core/testing/atlas-fixture.ts";
import { rejection } from "../core/testing/vote-fixture.ts";
import {
  atlasServices,
  LATER,
  login,
  NONCE,
  settingsAnswer,
  stored,
  storedSignIn,
} from "../test/atlas/atlasServices.tsx";
import {
  dialog,
  operations,
  signIn,
  SIGNED_OUT,
  toggle,
  UNSUBSCRIBED,
  WALLET_TIMEOUT,
} from "../test/atlas/notificationsPopover.ts";
import { deferred } from "../test/deferred.ts";
import { renderRouting, settle, testStorage } from "../test/routing/renderRouting.tsx";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { isBusy } from "../test/ui/loadingButtons.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createCoreWallet } from "../wallet/index.ts";

const A = TEST_ACCOUNT;
const B = OTHER_ACCOUNT;
const REJECTED = "You rejected the request in your wallet.";
const FAILED = "Failed to sign in";

/**
 * The app in its frame over a wallet showing A (B listed after it), with the Atlas session on a scripted Atlas and a
 * stepped clock.
 */
async function openApp(stored: Record<string, string> = {}) {
  const wallet = await createConnectedTestWallet({ accounts: [A, B] });
  const storage = testStorage(stored);
  const t = atlasServices({ wallet: createCoreWallet(wallet.config), storage });
  renderRouting(framedRoutes(t.client, undefined, t.services), {
    config: wallet.config,
    entries: ["/1/courts"],
    storage,
  });
  await settle();
  return { ...t, wallet, items: storage.items, user: userEvent.setup() };
}

type App = Awaited<ReturnType<typeof openApp>>;

// An open popover hides the rest of the page from assistive tech.
const header = () => screen.getByRole("banner", { hidden: true });

/** The toasts on screen, by region: errors, then successes and the rest. */
function toasts() {
  const stack = document.querySelector('[data-react-aria-top-layer="true"]');
  const texts = (role: string) =>
    [...(stack?.querySelector(`[role="${role}"]`)?.children ?? [])].map((toast) => toast.textContent);
  return { errors: texts("alert"), others: texts("status") };
}

/** The wallet will hold the sign-in's signature until the test answers it. */
function holdSignature(t: App) {
  t.transport.answer(NONCE);
  return t.wallet.holdNext("personal_sign");
}

/** Sign In pressed in the popover, then the popover closed while the wallet holds the signature. */
async function signInThenClose(t: App) {
  await toggle(t);
  await t.user.click(signIn());
  await waitFor(() => {
    expect(t.wallet.count("personal_sign")).toBe(1);
  });
  await toggle(t);
}

/** Presses the account popover's Disconnect. */
async function pressDisconnect(t: App) {
  await t.user.click(within(header()).getByRole("button", { name: /^Account /, hidden: true }));
  await settle();
  await t.user.click(
    within(screen.getByRole("dialog", { name: "Account" })).getByRole("button", { name: "Disconnect" }),
  );
  await settle();
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Disconnect and the email notifications sign-in", () => {
  it("keeps the account's sign-in when the wallet fails to disconnect and still shows the account", async () => {
    const t = await openApp(storedSignIn(A, LATER));
    vi.spyOn(t.wallet.connector, "disconnect").mockRejectedValue(new Error("SENTINEL-disconnect-failure"));
    await pressDisconnect(t);
    expect(within(header()).getByRole("button", { name: /^Account /, hidden: true })).toBeTruthy();
    expect(stored(t)).toEqual({ token: true, account: true });
  });

  it("removes a sign-in whose Login was answered while the wallet still showed the account, once it has left", async () => {
    const t = await openApp();
    t.transport.answer(NONCE);
    const answer = t.transport.hold();
    const leaving = deferred<void>();
    const disconnect = t.wallet.connector.disconnect.bind(t.wallet.connector);
    vi.spyOn(t.wallet.connector, "disconnect").mockImplementation(async () => {
      await leaving.promise;
      await disconnect();
    });
    try {
      await toggle(t);
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce", "Login"]);
      });
      await toggle(t);
      await pressDisconnect(t);
      await answer.release(login(A));
      expect(stored(t)).toEqual({ token: true, account: true });
      await act(async () => {
        leaving.resolve();
        await Promise.resolve();
      });
      await settle();
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      expect(stored(t)).toEqual({ token: false, account: false });
    } finally {
      await answer.release(login(A));
      leaving.resolve();
      await settle();
    }
  });

  it("stores nothing from a Login answered after the account has left", async () => {
    const t = await openApp();
    t.transport.answer(NONCE);
    const answer = t.transport.hold();
    try {
      await toggle(t);
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce", "Login"]);
      });
      await toggle(t);
      await pressDisconnect(t);
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      await answer.release(login(A));
      expect(stored(t)).toEqual({ token: false, account: false });
    } finally {
      await answer.release(login(A));
    }
  });

  /** Connects the wallet again; it shows A. */
  async function connectAgain(t: App) {
    await act(async () => {
      await t.wallet.connect();
    });
    await settle();
    expect(within(header()).getByRole("button", { name: /^Account /, hidden: true })).toBeTruthy();
  }

  it("stores nothing from a Login answered after Disconnect, though the wallet shows the account again by then", async () => {
    const t = await openApp();
    t.transport.answer(NONCE);
    const answer = t.transport.hold();
    try {
      await toggle(t);
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce", "Login"]);
      });
      await toggle(t);
      await pressDisconnect(t);
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      await connectAgain(t);
      await answer.release(login(A));
      await settle();
      expect(stored(t)).toEqual({ token: false, account: false });
      expect(toasts()).toEqual({ errors: [], others: [] });
      await toggle(t);
      expect(within(dialog()).getByText(SIGNED_OUT)).toBeTruthy();
      expect(within(dialog()).queryAllByRole("alert")).toEqual([]);
    } finally {
      await answer.release(login(A));
    }
  });

  it("asks no Login for a signature answered after Disconnect, though the wallet shows the account again by then", async () => {
    const t = await openApp();
    const signature = holdSignature(t);
    t.transport.answer(login(A));
    try {
      await signInThenClose(t);
      await pressDisconnect(t);
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      await connectAgain(t);
      signature.release();
      await settle();
      expect(operations(t)).toEqual(["GetNonce"]);
      expect(stored(t)).toEqual({ token: false, account: false });
      expect(toasts()).toEqual({ errors: [], others: [] });
    } finally {
      signature.release();
      await settle();
    }
  });

  it("asks the wallet nothing and shows nothing for a nonce answered after Disconnect, though the wallet shows the account again by then", async () => {
    const t = await openApp();
    const nonce = t.transport.hold();
    let chain: { release(): void } | undefined;
    try {
      await toggle(t);
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce"]);
      });
      await toggle(t);
      await pressDisconnect(t);
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      await connectAgain(t);
      await toggle(t);
      const chainReads = t.wallet.count("eth_chainId");
      chain = t.wallet.holdNext("eth_chainId");
      await nonce.release(NONCE);
      await settle();
      expect({
        chainReads: t.wallet.count("eth_chainId") - chainReads,
        busy: isBusy(signIn()),
        disabled: signIn().disabled,
        alerts: within(dialog()).queryAllByRole("alert"),
        toasts: toasts(),
      }).toEqual({ chainReads: 0, busy: false, disabled: false, alerts: [], toasts: { errors: [], others: [] } });
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce", "GetNonce"]);
      });
    } finally {
      await nonce.release(NONCE);
      chain?.release();
      await settle();
    }
  });

  it("still shows the failure of a nonce request that fails after Disconnect, though the wallet shows the account again by then", async () => {
    const t = await openApp();
    const nonce = t.transport.hold();
    try {
      await toggle(t);
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce"]);
      });
      await toggle(t);
      await pressDisconnect(t);
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      await connectAgain(t);
      await nonce.release("network error");
      await waitFor(() => {
        expect(toasts()).toEqual({ errors: [FAILED], others: [] });
      });
      expect(operations(t)).toEqual(["GetNonce"]);
    } finally {
      await nonce.release("network error");
      await settle();
    }
  });

  it("frees Sign In and shows nothing for a chain read still unanswered at Disconnect, though the wallet shows the account again by then", async () => {
    const t = await openApp();
    t.transport.answer(NONCE);
    await toggle(t);
    const chainReads = t.wallet.count("eth_chainId");
    const chain = t.wallet.holdNext("eth_chainId");
    try {
      await t.user.click(signIn());
      await waitFor(() => {
        expect({ chainReads: t.wallet.count("eth_chainId") - chainReads, busy: isBusy(signIn()) }).toEqual({
          chainReads: 1,
          busy: true,
        });
      });
      await toggle(t);
      await pressDisconnect(t);
      expect(within(header()).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
      await connectAgain(t);
      await toggle(t);
      expect({
        busy: isBusy(signIn()),
        disabled: signIn().disabled,
        alerts: within(dialog()).queryAllByRole("alert"),
        toasts: toasts(),
      }).toEqual({ busy: false, disabled: false, alerts: [], toasts: { errors: [], others: [] } });
      await t.user.click(signIn());
      await waitFor(() => {
        expect(operations(t)).toEqual(["GetNonce", "GetNonce"]);
      });
    } finally {
      chain.release();
      await settle();
    }
  });
});

describe("email notification results as toasts", () => {
  it("shows a confirmed Unsubscribe's line once, as a success, and the popover signed out", async () => {
    const t = await openApp(storedSignIn(A, LATER));
    t.transport.answer(settingsAnswer("old@example.com", true));
    await toggle(t);
    await t.user.click(await within(dialog()).findByRole("button", { name: "Unsubscribe" }));
    t.transport.answer(data({ deleteUser: true }));
    await t.user.click(within(dialog()).getByRole("button", { name: "Confirm unsubscribe" }));
    await waitFor(() => {
      expect(toasts()).toEqual({ errors: [], others: [UNSUBSCRIBED] });
    });
    expect(within(dialog()).getByText(SIGNED_OUT)).toBeTruthy();
    expect(operations(t)).toEqual(["GetUser", "deleteUser"]);
    await settle();
    expect(toasts()).toEqual({ errors: [], others: [UNSUBSCRIBED] });
  });

  it("takes a result's toast off the screen when the wallet moves to another account", async () => {
    const t = await openApp();
    const signature = holdSignature(t);
    try {
      await signInThenClose(t);
      signature.reject(rejection());
      await waitFor(() => {
        expect(toasts()).toEqual({ errors: [REJECTED], others: [] });
      });
      act(() => {
        t.wallet.changeAccount([B, A]);
      });
      await settle();
      expect(toasts()).toEqual({ errors: [], others: [] });
    } finally {
      signature.reject(rejection());
      await settle();
    }
  });

  it("shows no toast for a result that settles after the wallet moved to another account, nor once it is back", async () => {
    const t = await openApp();
    const signature = holdSignature(t);
    try {
      await signInThenClose(t);
      act(() => {
        t.wallet.changeAccount([B, A]);
      });
      signature.reject(rejection());
      await settle();
      expect(toasts()).toEqual({ errors: [], others: [] });
      act(() => {
        t.wallet.changeAccount([A, B]);
      });
      await settle();
      expect(toasts()).toEqual({ errors: [], others: [] });
    } finally {
      signature.reject(rejection());
      await settle();
    }
  });

  it("shows a sign-in's wallet timeout as a toast only once the wallet answers the signature", async () => {
    const t = await openApp();
    const signature = holdSignature(t);
    try {
      await signInThenClose(t);
      await t.clock.advance(300_000);
      expect(toasts()).toEqual({ errors: [], others: [] });
      signature.release();
      await waitFor(() => {
        expect(toasts()).toEqual({ errors: [WALLET_TIMEOUT], others: [] });
      });
      expect(operations(t)).toEqual(["GetNonce"]);
      expect(stored(t)).toEqual({ token: false, account: false });
    } finally {
      signature.release();
      await settle();
    }
  });
});
