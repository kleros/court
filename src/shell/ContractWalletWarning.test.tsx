import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient, type QueryClient } from "../data/index.ts";
import { renderRouting, settle, testStorage } from "../test/routing/renderRouting.tsx";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { colourClasses, stockColours } from "../test/ui/libraryLook.tsx";
import { createConnectedTestWallet, createTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { AlertMessage } from "../ui/index.ts";

const reads = vi.hoisted(() => ({ code: vi.fn<(chainId: number, account: unknown) => Promise<boolean>>() }));

vi.mock("../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/index.ts")>()),
  isContractWallet: (_config: unknown, chainId: number, account: unknown) => reads.code(chainId, account),
}));

const keyOf = (account: string) => `@kleros/court/alert/smart-contract-wallet-warning:${account.toLowerCase()}`;

beforeEach(() => {
  stubOfflineFetch();
  reads.code.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reads.code.mockReset();
});

let queryClient: QueryClient;

async function openConnected(storage?: Storage, walletChain = 1) {
  const wallet = await createConnectedTestWallet({ chainId: walletChain, accounts: [TEST_ACCOUNT, OTHER_ACCOUNT] });
  queryClient = createQueryClient();
  renderRouting(framedRoutes(queryClient), {
    config: wallet.config,
    entries: [`/${String(walletChain)}/courts`],
    ...(storage === undefined ? {} : { storage }),
  });
  await settle();
  return wallet;
}

const warning = () => screen.queryByRole("region", { name: "Warning" });

describe("the smart contract wallet warning", () => {
  it("shows the warning for a contract wallet, read for the account on the wallet's chain", async () => {
    await openConnected();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(warning()?.textContent).toContain("You are using a smart contract wallet. This is not recommended.");
    expect(colourClasses(warning()?.firstElementChild as Element)).toEqual(
      stockColours(<AlertMessage variant="warning" title="Warning" msg="A smart contract wallet." />),
    );
    expect(warning()?.querySelector("a")).toBeNull();
    expect(reads.code).toHaveBeenCalledWith(1, TEST_ACCOUNT);
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toContainEqual(["court", "contract-wallet", 1, TEST_ACCOUNT.toLowerCase()]);
  });

  for (const [name, answer] of [
    ["an account without code", () => Promise.resolve(false)],
    ["a failed read", () => Promise.reject(new Error("SENTINEL-rpc-error-text"))],
  ] as const) {
    it(`is not shown for ${name}`, async () => {
      reads.code.mockImplementation(answer);
      await openConnected();
      await waitFor(() => expect(reads.code).toHaveBeenCalled());
      await settle();
      expect(warning()).toBeNull();
      expect(document.body.textContent).not.toContain("SENTINEL");
    });
  }

  it("reads nothing and shows nothing without a wallet", async () => {
    const wallet = createTestWallet();
    renderRouting(framedRoutes(), { config: wallet.config, entries: ["/1/courts"] });
    await settle();
    expect(reads.code).not.toHaveBeenCalled();
    expect(warning()).toBeNull();
  });

  it("closes for that account under its stored key, on every chain, and shows for another account", async () => {
    const storage = testStorage();
    const wallet = await openConnected(storage);
    await waitFor(() => expect(warning()).not.toBeNull());
    await userEvent.setup().click(within(warning() as HTMLElement).getByRole("button", { name: "Close" }));
    expect(warning()).toBeNull();
    expect([...storage.items.entries()]).toContainEqual([keyOf(TEST_ACCOUNT), "false"]);
    await act(async () => {
      wallet.changeChain(100);
    });
    await settle();
    expect(warning()).toBeNull();
    act(() => {
      wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    });
    await waitFor(() => expect(warning()).not.toBeNull());
  });

  it("reads the account's code again when the account comes back, so a failed read is not kept as the answer", async () => {
    // Core answers false for a read that failed.
    reads.code.mockResolvedValueOnce(false).mockResolvedValue(true);
    const wallet = await openConnected();
    await waitFor(() => expect(reads.code).toHaveBeenCalledTimes(1));
    await settle();
    expect(warning()).toBeNull();
    act(() => {
      wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    });
    await waitFor(() => expect(warning()).not.toBeNull());
    act(() => {
      wallet.changeAccount([TEST_ACCOUNT, OTHER_ACCOUNT]);
    });
    await waitFor(() => expect(reads.code).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(warning()).not.toBeNull());
  });

  it("closes when another tab closes it for the same account; an unrelated key, another account's key or sessionStorage leaves it as it was", async () => {
    window.localStorage.clear();
    await openConnected(window.localStorage);
    await waitFor(() => expect(warning()).not.toBeNull());
    const tellOtherTab = (key: string, storageArea: Storage) => {
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: "false", storageArea }));
      });
    };
    window.sessionStorage.setItem(keyOf(TEST_ACCOUNT), "false");
    tellOtherTab(keyOf(TEST_ACCOUNT), window.sessionStorage);
    window.localStorage.setItem(keyOf(OTHER_ACCOUNT), "false");
    tellOtherTab(keyOf(OTHER_ACCOUNT), window.localStorage);
    window.localStorage.setItem("unrelated", "false");
    tellOtherTab("unrelated", window.localStorage);
    expect(warning()).not.toBeNull();
    window.localStorage.setItem(keyOf(TEST_ACCOUNT), "false");
    tellOtherTab(keyOf(TEST_ACCOUNT), window.localStorage);
    expect(warning()).toBeNull();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("reads the account's key again on any storage event, never the event's own key or value", async () => {
    window.localStorage.clear();
    await openConnected(window.localStorage);
    await waitFor(() => expect(warning()).not.toBeNull());
    window.localStorage.setItem(keyOf(TEST_ACCOUNT), "false");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "unrelated", newValue: "true", storageArea: window.sessionStorage }),
      );
    });
    expect(warning()).toBeNull();
    window.localStorage.clear();
  });

  it("stays closed after a close the browser refused to store, whatever storage event follows", async () => {
    await openConnected(testStorage({}, true));
    await waitFor(() => expect(warning()).not.toBeNull());
    await userEvent.setup().click(within(warning() as HTMLElement).getByRole("button", { name: "Close" }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "unrelated", newValue: "1" }));
    });
    expect(warning()).toBeNull();
  });

  it("stays closed when another tab clears the storage", async () => {
    window.localStorage.clear();
    await openConnected(window.localStorage);
    await waitFor(() => expect(warning()).not.toBeNull());
    await userEvent.setup().click(within(warning() as HTMLElement).getByRole("button", { name: "Close" }));
    window.localStorage.clear();
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: window.localStorage }));
    });
    expect(warning()).toBeNull();
  });

  it("stays closed for an account whose close an earlier visit stored", async () => {
    await openConnected(testStorage({ [keyOf(TEST_ACCOUNT)]: "false" }));
    await waitFor(() => expect(reads.code).toHaveBeenCalled());
    await settle();
    expect(warning()).toBeNull();
  });

  for (const [name, storage] of [
    ["a stored value that is not JSON", testStorage({ [keyOf(TEST_ACCOUNT)]: "{not json" })],
    ["a stored value other than false", testStorage({ [keyOf(TEST_ACCOUNT)]: '{"__proto__":{"x":1}}' })],
    ["storage that throws", testStorage({}, true)],
  ] as const) {
    it(`is shown with ${name}, and closes without throwing`, async () => {
      await openConnected(storage);
      await waitFor(() => expect(warning()).not.toBeNull());
      await userEvent.setup().click(within(warning() as HTMLElement).getByRole("button", { name: "Close" }));
      expect(warning()).toBeNull();
    });
  }
});
