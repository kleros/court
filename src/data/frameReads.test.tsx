import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { courtConfig } from "../env.ts";
import { createQueryClient, type QueryClient } from "./queryClient.tsx";

const reads = vi.hoisted(() => ({
  getBalance: vi.fn<(args: { address: string }) => Promise<bigint>>(),
  readClient: vi.fn(),
  readPnkBalance: vi.fn<(config: unknown, chainId: number, account: string) => Promise<bigint>>(),
  isContractWallet: vi.fn<(config: unknown, chainId: number, account: unknown) => Promise<boolean>>(),
}));

vi.mock("../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/index.ts")>()),
  readClient: reads.readClient,
  readPnkBalance: reads.readPnkBalance,
  isContractWallet: reads.isContractWallet,
}));

const { useContractWallet, useNativeBalance, usePnkBalance } = await import("./frameReads.ts");

const ACCOUNT = "0x00000000000000000000000000000000000A11cE";
const SENTINEL = "SENTINEL-rpc-error-text";

let client: QueryClient;
const wrapper = ({ children }: { children?: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  client = createQueryClient();
  reads.readClient.mockReturnValue({ getBalance: reads.getBalance });
});

afterEach(() => {
  vi.resetAllMocks();
  client.clear();
});

describe("the frame's reads", () => {
  it("read the native balance through core's read client with the app's config, keyed by kind, chain and account", async () => {
    reads.getBalance.mockResolvedValue(5n);
    const { result } = renderHook(() => useNativeBalance(100, ACCOUNT, "Could not load"), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(5n));
    expect(reads.readClient).toHaveBeenCalledWith(courtConfig, 100);
    expect(reads.readClient.mock.calls[0]?.[0]).toBe(courtConfig);
    expect(reads.getBalance).toHaveBeenCalledWith({ address: ACCOUNT });
    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([["court", "native-balance", 100, ACCOUNT.toLowerCase()]]);
  });

  it("read the staking token's balance through core with the app's config", async () => {
    reads.readPnkBalance.mockResolvedValue(7n);
    const { result } = renderHook(() => usePnkBalance(1, ACCOUNT, "Could not load"), { wrapper });
    await waitFor(() => expect(result.current.data).toBe(7n));
    expect(reads.readPnkBalance.mock.calls[0]?.[0]).toBe(courtConfig);
    expect(reads.readPnkBalance).toHaveBeenCalledWith(courtConfig, 1, ACCOUNT);
    expect(client.getQueryCache().getAll()[0]?.queryKey).toEqual(["court", "pnk-balance", 1, ACCOUNT.toLowerCase()]);
  });

  it("give a failed read as the fixed title, without the error", async () => {
    reads.readPnkBalance.mockRejectedValue(new Error(SENTINEL));
    const { result } = renderHook(() => usePnkBalance(1, ACCOUNT, "Could not load"), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.errorTitle).toBe("Could not load");
    expect(result.current.data).toBeUndefined();
    expect(Object.keys(result.current).sort()).toEqual(
      ["data", "errorTitle", "isError", "isPending", "onRetry"].sort(),
    );
    expect(JSON.stringify(result.current)).not.toContain(SENTINEL);
  });

  it("refetch on Retry", async () => {
    reads.readPnkBalance.mockRejectedValueOnce(new Error(SENTINEL)).mockResolvedValue(3n);
    const { result } = renderHook(() => usePnkBalance(1, ACCOUNT, "Could not load"), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    result.current.onRetry();
    await waitFor(() => expect(result.current.data).toBe(3n));
    expect(reads.readPnkBalance).toHaveBeenCalledTimes(2);
  });

  for (const [name, answer, shown] of [
    ["true", () => Promise.resolve(true), true],
    ["false", () => Promise.resolve(false), false],
    ["a rejected read", () => Promise.reject(new Error(SENTINEL)), false],
  ] as const) {
    it(`say a contract wallet is one only when core says so (${name})`, async () => {
      reads.isContractWallet.mockImplementation(answer);
      const { result } = renderHook(() => useContractWallet(100, ACCOUNT), { wrapper });
      await waitFor(() => expect(reads.isContractWallet).toHaveBeenCalledWith(courtConfig, 100, ACCOUNT));
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(result.current).toBe(shown);
      expect(client.getQueryCache().getAll()[0]?.queryKey).toEqual([
        "court",
        "contract-wallet",
        100,
        ACCOUNT.toLowerCase(),
      ]);
    });
  }
});
