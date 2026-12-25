import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { custom, defineChain } from "viem";
import { createConfig, mock, WagmiProvider, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import {
  createConnectedTestWallet,
  createReturningTestWallet,
  createTestWallet,
  TEST_ACCOUNT,
} from "../test/wallet/testWallet.ts";
import { useWallet } from "./useWallet.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function wrapper(config: Config, reconnectOnMount = false) {
  return function Wrapper({ children }: { readonly children?: ReactNode }) {
    return (
      <WagmiProvider config={config} reconnectOnMount={reconnectOnMount}>
        {children}
      </WagmiProvider>
    );
  };
}

const connectedOn = (chainId: number | undefined) => ({ kind: "connected", address: TEST_ACCOUNT, chainId });

describe("useWallet", () => {
  it("is no wallet, settled, when wagmi reports none", () => {
    const wallet = createTestWallet();
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    expect(result.current).toEqual({ kind: "none", settled: true });
  });

  it("is no wallet, not settled, while a connection is being made", async () => {
    const wallet = createTestWallet();
    const held = wallet.holdNext("eth_requestAccounts");
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    let connecting: Promise<void> = Promise.resolve();
    act(() => {
      connecting = wallet.connect();
    });
    expect(result.current).toEqual({ kind: "none", settled: false });
    held.release();
    await act(() => connecting);
    expect(result.current).toEqual(connectedOn(1));
  });

  it("is restoring while wagmi restores a remembered connection, then connected on the wallet's chain", async () => {
    const wallet = await createReturningTestWallet();
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config, true) });
    expect(result.current).toEqual({ kind: "restoring" });
    act(() => {
      wallet.authorizeRemembered();
    });
    await waitFor(() => {
      expect(result.current).toEqual(connectedOn(100));
    });
    act(() => {
      wallet.endProbe();
    });
    await waitFor(() => {
      expect(wallet.config.state.status).toBe("connected");
    });
  });

  it("follows the wallet's chain changes", async () => {
    const wallet = await createConnectedTestWallet();
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    expect(result.current).toEqual(connectedOn(1));
    act(() => {
      wallet.changeChain(100);
    });
    expect(result.current).toEqual(connectedOn(100));
    act(() => {
      wallet.changeChain(137);
    });
    expect(result.current).toEqual(connectedOn(137));
  });

  it("is on an unknown network when the connection's first chain is unusable", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 0 });
    expect(wallet.config.state.connections.size).toBe(1);
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    expect(result.current).toEqual(connectedOn(undefined));
  });

  it("keeps the last usable chain when the same connection later reports an unusable one, for every reader", async () => {
    const wallet = await createConnectedTestWallet();
    const first = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    for (const chain of ["0x", "0x0", ""]) {
      act(() => {
        wallet.connector.onChainChanged(chain);
      });
      expect(first.result.current).toEqual(connectedOn(1));
    }
    const later = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    expect(later.result.current).toEqual(connectedOn(1));
  });

  it("listens to wagmi only while a screen reads it", async () => {
    const wallet = await createConnectedTestWallet();
    const listening = new Set<() => void>();
    const subscribe = wallet.config.subscribe.bind(wallet.config);
    vi.spyOn(wallet.config, "subscribe").mockImplementation(((...args: Parameters<typeof subscribe>) => {
      const unsubscribe = subscribe(...args);
      const stop = () => {
        listening.delete(stop);
        unsubscribe();
      };
      listening.add(stop);
      return stop;
    }) as typeof subscribe);
    const reader = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    expect(reader.result.current).toEqual(connectedOn(1));
    expect(listening.size).toBeGreaterThan(0);
    reader.unmount();
    expect(listening.size).toBe(0);
  });

  it("gives a connection through another connector no chain remembered from the one before it", async () => {
    const chain = defineChain({
      id: 1,
      name: "Chain 1",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: ["https://wallet.invalid/1"] } },
    });
    const config = createConfig({
      chains: [chain],
      transports: { 1: custom({ request: () => Promise.reject(new Error("Tests never read through wagmi.")) }) },
      connectors: [mock({ accounts: [TEST_ACCOUNT] }), mock({ accounts: [TEST_ACCOUNT] })],
      storage: null,
      multiInjectedProviderDiscovery: false,
      ssr: false,
    });
    const [first, second] = config.connectors;
    if (first === undefined || second === undefined) throw new Error("The mock connectors were not created.");
    await connect(config, { connector: first });
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(config) });
    expect(result.current).toEqual(connectedOn(1));
    vi.spyOn(second, "getChainId").mockResolvedValue(0);
    await act(() => connect(config, { connector: second }));
    expect(config.state.current).toBe(second.uid);
    expect(result.current).toEqual(connectedOn(undefined));
  });

  it("forgets the remembered chain on a disconnect", async () => {
    const wallet = await createConnectedTestWallet();
    const { result } = renderHook(() => useWallet(), { wrapper: wrapper(wallet.config) });
    act(() => {
      wallet.connector.onChainChanged("0x");
    });
    await act(() => wallet.disconnect());
    expect(result.current).toEqual({ kind: "none", settled: true });
    wallet.setChainSilently(0);
    await act(() => wallet.connect());
    expect(result.current).toEqual(connectedOn(undefined));
  });
});
