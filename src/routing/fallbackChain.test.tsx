import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceholderRoutes } from "../test/routing/placeholderRoutes.tsx";
import { loadedByBackForward, renderRouting, settle, testStorage, urlOf } from "../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createReturningTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const KEY = "@@kleros/court/fallback-chain-id";

async function withoutWalletAt(path: string, storage: Storage | undefined) {
  const view = renderRouting(PlaceholderRoutes, { config: createTestWallet().config, entries: [path], storage });
  await settle();
  return view;
}

describe("the chain stored for visits without a wallet", () => {
  for (const [path, stored] of [
    ["/100/courts", "100"],
    ["/100/nope", "100"],
    ["/courts?requiredChainId=100", "100"],
    ["/1/cases/5", "1"],
    ["/foo", "1"],
  ] as const) {
    it(`a load of ${path} with no wallet stores ${stored}`, async () => {
      const storage = testStorage();
      await withoutWalletAt(path, storage);
      expect(storage.items.get(KEY)).toBe(stored);
    });
  }

  it("an unprefixed load keeps the stored chain", async () => {
    const storage = testStorage({ [KEY]: "10200" });
    const view = await withoutWalletAt("/courts", storage);
    expect(urlOf(view.current())).toBe("/10200/courts");
    expect(storage.items.get(KEY)).toBe("10200");
  });

  it("a load of a page on another chain overwrites it", async () => {
    const storage = testStorage({ [KEY]: "10200" });
    await withoutWalletAt("/100/courts", storage);
    expect(storage.items.get(KEY)).toBe("100");
  });

  it("a Back or Forward load of a page that follows the wallet's chain writes nothing over a stored chain", async () => {
    loadedByBackForward();
    const storage = testStorage({ [KEY]: "10200" });
    const write = vi.spyOn(storage, "setItem");
    await withoutWalletAt("/100/courts", storage);
    expect(write).not.toHaveBeenCalled();
    expect(storage.items.get(KEY)).toBe("10200");
  });

  it("a Back or Forward load of a case writes its chain", async () => {
    loadedByBackForward();
    const storage = testStorage({ [KEY]: "10200" });
    await withoutWalletAt("/100/cases/5", storage);
    expect(storage.items.get(KEY)).toBe("100");
  });

  it("is written once per document: not by later navigation or Back, and another tab's bare visit reads it", async () => {
    const storage = testStorage();
    const write = vi.spyOn(storage, "setItem");
    const view = await withoutWalletAt("/100/courts", storage);
    await act(async () => {
      await view.navigate()("/1/courts");
    });
    await settle();
    await act(async () => {
      await view.navigate()(-1);
    });
    await settle();
    await act(async () => {
      await view.navigate()(1);
    });
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(write.mock.calls).toEqual([[KEY, "100"]]);
    view.unmount();
    const secondTab = await withoutWalletAt("/courts", storage);
    expect(urlOf(secondTab.current())).toBe("/100/courts");
  });

  it("keeps a chain another tab stored after this document wrote its own", async () => {
    const storage = testStorage();
    const view = await withoutWalletAt("/100/courts", storage);
    expect(storage.items.get(KEY)).toBe("100");
    storage.items.set(KEY, "1");
    await act(async () => {
      await view.navigate()("/100/cases");
    });
    await settle();
    expect(storage.items.get(KEY)).toBe("1");
  });

  it("is written for the URL the document opened on when the wallet settles after a navigation", async () => {
    const storage = testStorage();
    const wallet = createTestWallet();
    const held = wallet.holdNext("eth_requestAccounts");
    const connecting = wallet.connect().catch(() => undefined);
    const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/100/courts"], storage });
    await settle();
    await act(async () => {
      await view.navigate()("/1/courts");
    });
    await settle();
    held.reject(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await act(() => connecting);
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(storage.items.get(KEY)).toBe("100");
  });

  it("is not written by a disconnect when the document opened with a wallet connected", async () => {
    const storage = testStorage();
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/100/courts"], storage });
    await settle();
    await act(() => wallet.disconnect());
    await settle();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Courts");
    expect(storage.items.has(KEY)).toBe(false);
  });

  it("is not written while a wallet is connected", async () => {
    const storage = testStorage();
    const wallet = await createConnectedTestWallet({ chainId: 1 });
    renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/100/courts"], storage });
    await settle();
    expect(storage.items.has(KEY)).toBe(false);
  });

  it("is not written while a remembered wallet is restored, nor once it is", async () => {
    const storage = testStorage();
    const wallet = await createReturningTestWallet();
    renderRouting(PlaceholderRoutes, {
      config: wallet.config,
      entries: ["/1/courts"],
      storage,
      reconnectOnMount: true,
    });
    await settle();
    expect(storage.items.has(KEY)).toBe(false);
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(storage.items.has(KEY)).toBe(false);
  });

  it("is not written while a connection is being made, and is once it ends without a wallet", async () => {
    const storage = testStorage();
    const wallet = createTestWallet();
    const held = wallet.holdNext("eth_requestAccounts");
    const connecting = wallet.connect().catch(() => undefined);
    renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/100/courts"], storage });
    await settle();
    expect(storage.items.has(KEY)).toBe(false);
    held.reject(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await act(() => connecting);
    await settle();
    expect(storage.items.get(KEY)).toBe("100");
  });

  for (const [name, storage] of [
    ["storage that throws", testStorage({}, true)],
    ["no storage", undefined],
  ] as const) {
    it(`with ${name}, nothing is written and the page shows`, async () => {
      await withoutWalletAt("/100/courts", storage);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Courts");
    });
  }
});
