import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { data } from "../../core/testing/atlas-fixture.ts";
import { atlasServices, holdNext } from "../../test/atlas/atlasServices.tsx";
import { operations } from "../../test/atlas/notificationsPopover.ts";
import { testStorage } from "../../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { createCoreWallet, useWallet } from "../../wallet/index.ts";
import { useAtlasSignOut } from "../atlasSignIn.ts";
import { useAtlasOrigin, useAtlasPending, useAtlasToasts } from "./atlasOutcomes.ts";
import { useAtlasSignIn, useAtlasSignInLock } from "./useAtlasSignIn.ts";
import { OPEN_REQUEST_NOTICE } from "./useSendLock.ts";

// The real sign-out listeners, counted: those armed and not yet stopped.
const listening = vi.hoisted(() => ({ count: 0 }));
vi.mock("../atlasSignIn.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../atlasSignIn.ts")>();
  return {
    ...real,
    onAtlasSignOut(account: string, ended: () => void) {
      let armed = true;
      listening.count += 1;
      const disarm = () => {
        if (armed) listening.count -= 1;
        armed = false;
      };
      const stop = real.onAtlasSignOut(account, () => {
        disarm();
        ended();
      });
      return () => {
        disarm();
        stop();
      };
    },
  };
});

const A = TEST_ACCOUNT;
const WALLET_TIMEOUT_MS = 300_000;

/** Services over the adapter of a connected test wallet, rendered under its WagmiProvider: a chain change re-renders,
 * as it re-renders the popover through useWallet. */
async function setup(options: Parameters<typeof createConnectedTestWallet>[0] = {}) {
  const wallet = await createConnectedTestWallet(options);
  const core = createCoreWallet(wallet.config);
  const t = atlasServices({ wallet: core, storage: testStorage() });
  function Wrapper({ children }: { readonly children?: ReactNode }) {
    return (
      <WagmiProvider config={wallet.config} reconnectOnMount={false}>
        <t.Wrapper>{children}</t.Wrapper>
      </WagmiProvider>
    );
  }
  /** A signature request of A that the wallet keeps open until `release`. */
  const openSignature = () => {
    const held = holdNext(wallet, "personal_sign");
    act(() => {
      void core.signMessage({ account: A, message: "Sign in" }).catch(() => undefined);
    });
    return held;
  };
  return { ...t, wallet, Wrapper, openSignature };
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAtlasSignInLock", () => {
  it("follows the connection's chain, not the page's, when the connection is on a chain the app cannot use", async () => {
    const t = await setup();
    const view = renderHook(() => ({ wallet: useWallet(), lock: useAtlasSignInLock(A) }), { wrapper: t.Wrapper });
    const locked = { disabled: true, notice: OPEN_REQUEST_NOTICE };
    const onFirstChain = t.openSignature();
    expect(view.result.current.lock).toEqual(locked);
    act(() => {
      t.wallet.changeChain(0);
    });
    // A chain the app cannot use: the page keeps chain 1, the connection is on 0.
    expect(view.result.current.wallet).toMatchObject({ chainId: 1 });
    expect(view.result.current.lock).toEqual({ disabled: false });
    const onUnusableChain = t.openSignature();
    expect(view.result.current.lock).toEqual(locked);
    onFirstChain.release();
    onUnusableChain.release();
    await waitFor(() => {
      expect(view.result.current.lock).toEqual({ disabled: false });
    });
  });
});

describe("useAtlasSignIn", () => {
  it("locks Sign In while its press runs, with the notice once that press's signature is open", async () => {
    const t = await setup();
    const view = renderHook(
      () => ({ ...useAtlasSignIn(), origin: useAtlasOrigin(A).origin, lock: useAtlasSignInLock(A) }),
      { wrapper: t.Wrapper },
    );
    const nonce = t.transport.hold();
    const signature = holdNext(t.wallet, "personal_sign");
    act(() => {
      view.result.current.press({ origin: view.result.current.origin, account: A });
    });
    expect(view.result.current.lock).toEqual({ disabled: true });
    await nonce.release(data({ nonce: "n1" }));
    await waitFor(() => {
      expect(view.result.current.lock).toEqual({ disabled: true, notice: OPEN_REQUEST_NOTICE });
    });
    t.transport.answer("network error");
    signature.release();
    await waitFor(() => {
      expect(view.result.current.lock).toEqual({ disabled: false });
    });
  });

  it("starts nothing while a request of the account is open on the connection's chain", async () => {
    const t = await setup();
    const view = renderHook(
      () => ({ ...useAtlasSignIn(), origin: useAtlasOrigin(A).origin, pending: useAtlasPending(A) }),
      { wrapper: t.Wrapper },
    );
    const held = t.openSignature();
    act(() => {
      view.result.current.press({ origin: view.result.current.origin, account: A });
    });
    expect(view.result.current.pending).toBeUndefined();
    expect(operations(t)).toEqual([]);
    held.release();
  });

  it.each(["another account", "no account"] as const)(
    "starts nothing for the account once the wallet shows %s",
    async (shownNow) => {
      const t = await setup({ accounts: [A, OTHER_ACCOUNT] });
      const view = renderHook(
        () => ({ ...useAtlasSignIn(), origin: useAtlasOrigin(A).origin, pending: useAtlasPending(A) }),
        { wrapper: t.Wrapper },
      );
      if (shownNow === "another account")
        act(() => {
          t.wallet.changeAccount([OTHER_ACCOUNT, A]);
        });
      else await act(() => t.wallet.disconnect());
      act(() => {
        view.result.current.press({ origin: view.result.current.origin, account: A });
      });
      const entry = view.result.current.pending;
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(operations(t)).toEqual([]);
      expect(t.wallet.count("personal_sign")).toBe(0);
      expect(entry).toBeUndefined();
    },
  );

  it("shows no line and no toast for a result that comes after the wallet moved to another account", async () => {
    const t = await setup({ accounts: [A, OTHER_ACCOUNT] });
    const toasts = vi.fn();
    const view = renderHook(
      () => {
        useAtlasToasts(OTHER_ACCOUNT, toasts, vi.fn());
        return { ...useAtlasSignIn(), origin: useAtlasOrigin(A), pending: useAtlasPending(A) };
      },
      { wrapper: t.Wrapper },
    );
    t.transport.answer(data({ nonce: "n1" }));
    const signature = holdNext(t.wallet, "personal_sign");
    act(() => {
      view.result.current.press({ origin: view.result.current.origin.origin, account: A });
    });
    await waitFor(() => {
      expect(t.wallet.count("personal_sign")).toBe(1);
    });
    act(() => {
      t.wallet.changeAccount([OTHER_ACCOUNT, A]);
    });
    await act(async () => {
      signature.reject(Object.assign(new Error("User rejected the request."), { code: 4001 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      expect(view.result.current.pending).toBeUndefined();
    });
    expect(view.result.current.origin.line).toBeUndefined();
    expect(toasts).not.toHaveBeenCalled();
  });

  it("stops listening for a sign-out once a chain read the wallet never answers ends in the wallet timeout", async () => {
    const t = await setup();
    const view = renderHook(() => ({ ...useAtlasSignIn(), origin: useAtlasOrigin(A) }), { wrapper: t.Wrapper });
    t.transport.answer(data({ nonce: "n1" }));
    holdNext(t.wallet, "eth_chainId");
    act(() => {
      view.result.current.press({ origin: view.result.current.origin.origin, account: A });
    });
    await waitFor(() => {
      expect(listening.count).toBe(1);
    });
    await t.clock.advance(WALLET_TIMEOUT_MS);
    await waitFor(() => {
      expect(view.result.current.origin.line).toMatchObject({ line: { tone: "error" } });
    });
    expect(listening.count).toBe(0);
  });

  it("shows no line and no toast for a press whose chain read was waiting when the account signed out, though the wallet still shows it", async () => {
    const t = await setup();
    const toasts = vi.fn();
    const view = renderHook(
      () => {
        useAtlasToasts(A, toasts, vi.fn());
        return {
          ...useAtlasSignIn(),
          origin: useAtlasOrigin(A),
          pending: useAtlasPending(A),
          signOut: useAtlasSignOut(),
        };
      },
      { wrapper: t.Wrapper },
    );
    t.transport.answer(data({ nonce: "n1" }));
    holdNext(t.wallet, "eth_chainId");
    act(() => {
      view.result.current.press({ origin: view.result.current.origin.origin, account: A });
    });
    await waitFor(() => {
      expect(listening.count).toBe(1);
    });
    act(() => {
      view.result.current.signOut(A);
    });
    await waitFor(() => {
      expect(view.result.current.pending).toBeUndefined();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(view.result.current.origin.line).toBeUndefined();
    expect(toasts).not.toHaveBeenCalled();
  });
});
