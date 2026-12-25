import { onlineManager } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refusal } from "../core/testing/atlas-fixture.ts";
import { atlasServices, settingsAnswer, storedSignIn } from "../test/atlas/atlasServices.tsx";
import { testStorage } from "../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { coreWalletDouble } from "../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createCoreWallet, useWallet } from "../wallet/index.ts";
import {
  refreshAfterWrite,
  useEmailSettings,
  useEmailSettingsInvalidation,
  type EmailSettingsView,
} from "./atlasReads.ts";
import { useAtlasSignInState } from "./atlasSignIn.ts";

const A = TEST_ACCOUNT;
/** Long after the stepped clock's start: the stored sign-in holds through every test. */
const LATER = Date.UTC(2030, 0, 1);

function setup() {
  const storage = testStorage(storedSignIn(A, LATER));
  const double = coreWalletDouble(A);
  return { ...atlasServices({ wallet: double.wallet, storage }), storage, double };
}

type Setup = ReturnType<typeof setup>;

const reads = (t: Pick<Setup, "transport">) =>
  t.transport.calls().filter((call) => call.operation === "GetUser").length;

const open = (t: Setup) => renderHook(() => useEmailSettings(A), { wrapper: t.Wrapper });

/** A view of the settings beside the account's sign-in as storage says. */
const openBesideSignIn = (t: Setup) =>
  renderHook(() => ({ signIn: useAtlasSignInState(A), settings: useEmailSettings(A) }), { wrapper: t.Wrapper });

const shown = (view: EmailSettingsView) => (view.status === "ready" ? view.loaded.settings : undefined);

/** The two operations that make the account's earlier answers stop counting, each with its own read after it. */
const RESULTS: readonly (readonly [string, (t: Setup, invalidate: (account: string) => void) => unknown])[] = [
  ["a write's result", (t) => refreshAfterWrite(t.client, t.services, A)],
  [
    "a confirmation",
    (_, invalidate) => {
      invalidate(A);
    },
  ],
];

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe("useEmailSettings", () => {
  it("keys the read by chain 0 and the account in lowercase, never by the token", async () => {
    const t = setup();
    t.transport.answer(settingsAnswer("a@example.com"));
    const view = open(t);
    await waitFor(() => {
      expect(view.result.current.status).toBe("ready");
    });
    const keys = JSON.stringify(
      t.client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    );
    // A verdict, not a diff: a failing comparison would print a key holding the token.
    expect(keys === JSON.stringify([["court", "email-settings", 0, A.toLowerCase()]])).toBe(true);
  });

  it("reads nothing when the wallet changes chain", async () => {
    stubOfflineFetch();
    const wallet = await createConnectedTestWallet();
    const t = atlasServices({ wallet: createCoreWallet(wallet.config), storage: testStorage(storedSignIn(A, LATER)) });
    function Wrapper({ children }: { readonly children?: ReactNode }) {
      return (
        <WagmiProvider config={wallet.config} reconnectOnMount={false}>
          <t.Wrapper>{children}</t.Wrapper>
        </WagmiProvider>
      );
    }
    t.transport.answer(settingsAnswer("a@example.com"));
    const view = renderHook(() => ({ wallet: useWallet(), settings: useEmailSettings(A) }), { wrapper: Wrapper });
    await waitFor(() => {
      expect(view.result.current.settings.status).toBe("ready");
    });
    act(() => {
      wallet.changeChain(100);
    });
    expect(view.result.current.wallet).toMatchObject({ chainId: 100 });
    expect(view.result.current.settings.status).toBe("ready");
    expect(reads(t)).toBe(1);
  });

  it("never shows an answer begun for the account before A -> B -> A", async () => {
    const t = setup();
    const first = t.transport.hold();
    const view = renderHook(({ account }) => useEmailSettings(account), {
      wrapper: t.Wrapper,
      initialProps: { account: A as string },
    });
    await waitFor(() => {
      expect(reads(t)).toBe(1);
    });
    t.double.switchAccount(OTHER_ACCOUNT);
    view.rerender({ account: OTHER_ACCOUNT });
    const second = t.transport.hold();
    t.double.switchAccount(A);
    view.rerender({ account: A });
    await waitFor(() => {
      expect(reads(t)).toBe(2);
    });
    await first.release(settingsAnswer("old@example.com"));
    expect(view.result.current.status).toBe("loading");
    await second.release(settingsAnswer("new@example.com"));
    expect(shown(view.result.current)).toMatchObject({ email: "new@example.com" });
  });

  it.each(RESULTS)(
    "after %s while the view's first read runs, only the read begun after it counts, in either answer order",
    async (_, result) => {
      const t = setup();
      const first = t.transport.hold();
      const view = renderHook(() => ({ settings: useEmailSettings(A), invalidate: useEmailSettingsInvalidation() }), {
        wrapper: t.Wrapper,
      });
      await waitFor(() => {
        expect(reads(t)).toBe(1);
      });
      const second = t.transport.hold();
      act(() => {
        void result(t, view.result.current.invalidate);
      });
      await waitFor(() => {
        expect(reads(t)).toBe(2);
      });
      await second.release(settingsAnswer("a@example.com", true));
      expect(shown(view.result.current.settings)).toMatchObject({ isEmailVerified: true });
      await first.release(settingsAnswer("a@example.com", false));
      expect(shown(view.result.current.settings)).toMatchObject({ isEmailVerified: true });
      expect(reads(t)).toBe(2);
    },
  );

  it.each(RESULTS)(
    "after %s while the view shows the settings, it shows none of them until the one read after it lands",
    async (_, result) => {
      const t = setup();
      t.transport.answer(settingsAnswer("a@example.com"));
      const view = renderHook(() => ({ settings: useEmailSettings(A), invalidate: useEmailSettingsInvalidation() }), {
        wrapper: t.Wrapper,
      });
      await waitFor(() => {
        expect(view.result.current.settings.status).toBe("ready");
      });
      const after = t.transport.hold();
      act(() => {
        void result(t, view.result.current.invalidate);
      });
      expect(view.result.current.settings.status).toBe("loading");
      await waitFor(() => {
        expect(reads(t)).toBe(2);
      });
      await after.release(settingsAnswer("a@example.com", true));
      expect(shown(view.result.current.settings)).toMatchObject({ isEmailVerified: true });
      expect(reads(t)).toBe(2);
    },
  );

  it("offline, a reopen shows no cached settings and sends nothing; back online, its read answers and shows", async () => {
    const t = setup();
    t.transport.answer(settingsAnswer("old@example.com"));
    const first = open(t);
    await waitFor(() => {
      expect(first.result.current.status).toBe("ready");
    });
    first.unmount();
    act(() => {
      onlineManager.setOnline(false);
    });
    t.transport.answer(settingsAnswer("new@example.com"));
    const reopened = open(t);
    expect(reopened.result.current.status).toBe("loading");
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(reopened.result.current.status).toBe("loading");
    expect(reads(t)).toBe(1);
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => {
      expect(shown(reopened.result.current)).toMatchObject({ email: "new@example.com" });
    });
    expect(reads(t)).toBe(2);
  });

  it("offline, Retry after a failed read shows loading and sends nothing; back online, its read answers and shows", async () => {
    const t = setup();
    t.transport.answer("network error");
    const view = open(t);
    await waitFor(() => {
      expect(view.result.current.status).toBe("failed");
    });
    act(() => {
      onlineManager.setOnline(false);
    });
    t.transport.answer(settingsAnswer(null));
    act(() => {
      view.result.current.onRetry();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(view.result.current.status).toBe("loading");
    expect(reads(t)).toBe(1);
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => {
      expect(view.result.current.status).toBe("ready");
    });
    expect(reads(t)).toBe(2);
  });

  it("a failure answered to a read the view joined shows as failed, and nothing more is read until Retry", async () => {
    const t = setup();
    t.transport.answer(settingsAnswer("a@example.com"));
    const first = open(t);
    await waitFor(() => {
      expect(first.result.current.status).toBe("ready");
    });
    first.unmount();
    const refresh = t.transport.hold();
    act(() => {
      void refreshAfterWrite(t.client, t.services, A);
    });
    await waitFor(() => {
      expect(reads(t)).toBe(2);
    });
    const reopened = open(t);
    expect(reopened.result.current.status).toBe("loading");
    await refresh.release("network error");
    expect(reopened.result.current.status).toBe("failed");
    expect(reads(t)).toBe(2);
    t.transport.answer(settingsAnswer("a@example.com"));
    act(() => {
      reopened.result.current.onRetry();
    });
    await waitFor(() => {
      expect(reopened.result.current.status).toBe("ready");
    });
    expect(reads(t)).toBe(3);
  });

  it("an answer that Atlas refused the token makes every view read the sign-in again; with a newer sign-in stored, it fails without reading again", async () => {
    const t = setup();
    const newer = storedSignIn(A, LATER + 60_000);
    t.transport.answer(() => {
      // Another tab signs in again before Atlas refuses the token this read sent.
      for (const [key, value] of Object.entries(newer)) t.storage.items.set(key, value);
      return refusal("Invalid token", "InvalidTokenError");
    });
    const elsewhere = renderHook(() => useAtlasSignInState(A), { wrapper: t.Wrapper });
    expect(elsewhere.result.current).toMatchObject({ signedIn: true, expiresAt: LATER });
    const view = open(t);
    await waitFor(() => {
      expect(view.result.current.status).toBe("failed");
    });
    expect(elsewhere.result.current).toMatchObject({ signedIn: true, expiresAt: LATER + 60_000 });
    expect(reads(t)).toBe(1);
  });

  it("a refusal that comes after its view closed still makes every view read the sign-in again", async () => {
    const t = setup();
    const first = t.transport.hold();
    const closed = openBesideSignIn(t);
    await waitFor(() => {
      expect(reads(t)).toBe(1);
    });
    closed.unmount();
    const second = t.transport.hold();
    const reopened = openBesideSignIn(t);
    await waitFor(() => {
      expect(reads(t)).toBe(2);
    });
    await second.release(settingsAnswer("a@example.com"));
    expect(reopened.result.current.settings.status).toBe("ready");
    expect(reopened.result.current.signIn.signedIn).toBe(true);
    await first.release(refusal("Invalid token", "InvalidTokenError"));
    expect(reopened.result.current.signIn.signedIn).toBe(false);
  });
});

describe("refreshAfterWrite", () => {
  it("sends nothing once the wallet shows another account", async () => {
    const t = setup();
    t.double.switchAccount(OTHER_ACCOUNT);
    await act(() => refreshAfterWrite(t.client, t.services, A));
    expect(t.transport.sent.length).toBe(0);
  });

  it("a refusal of its read with no view open makes every view read the sign-in again", async () => {
    const t = setup();
    const elsewhere = renderHook(() => useAtlasSignInState(A), { wrapper: t.Wrapper });
    expect(elsewhere.result.current.signedIn).toBe(true);
    t.transport.answer(refusal("Invalid token", "InvalidTokenError"));
    await act(() => refreshAfterWrite(t.client, t.services, A));
    expect(elsewhere.result.current.signedIn).toBe(false);
    expect(reads(t)).toBe(1);
  });

  it.each([
    ["its view then closed: sent", () => undefined, 2],
    [
      "the wallet then on another account: nothing sent",
      (t: Setup) => {
        t.double.switchAccount(OTHER_ACCOUNT);
      },
      1,
    ],
    [
      "storage then signing the account out: nothing sent",
      (t: Setup) => {
        t.storage.items.clear();
      },
      1,
    ],
  ] as const)("waiting for the network, %s once back online", async (_, change, expected) => {
    const t = setup();
    // The page stays mounted, and with it the client that continues a waiting read once back online.
    renderHook(() => undefined, { wrapper: t.Wrapper });
    t.transport.answer(settingsAnswer("a@example.com"), settingsAnswer("b@example.com"));
    const view = open(t);
    await waitFor(() => {
      expect(view.result.current.status).toBe("ready");
    });
    act(() => {
      onlineManager.setOnline(false);
    });
    let refresh: Promise<void> = Promise.resolve();
    act(() => {
      refresh = refreshAfterWrite(t.client, t.services, A);
    });
    await waitFor(() => {
      expect(t.client.getQueryCache().getAll()[0]?.state.fetchStatus).toBe("paused");
    });
    view.unmount();
    change(t);
    act(() => {
      onlineManager.setOnline(true);
    });
    await act(() => refresh);
    expect(reads(t)).toBe(expected);
  });
});
