import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { stubTestEnv, type TestEnvName } from "../test/env.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createFakeInjectedWallet } from "../test/wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";

/** setup.ts as loaded with these settings (src/env.ts reads them when first imported). */
async function loadSetup(overrides: Partial<Record<TestEnvName, string>>) {
  stubTestEnv(overrides);
  vi.resetModules();
  return import("./setup.ts");
}

let fetch: ReturnType<typeof stubOfflineFetch>;

beforeEach(() => {
  fetch = stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  stubTestEnv();
});

describe("without a Reown project id", () => {
  it("the wallet is read-only: no connector, and Connect answers not-configured", async () => {
    const { createWallet } = await loadSetup({ REACT_APP_WALLETCONNECT_PROJECT_ID: "" });
    const wallet = createWallet("https://court.invalid", "light");
    expect(wallet.canConnect).toBe(false);
    expect(wallet.config.connectors).toEqual([]);
    await expect(wallet.connect.open(1)).resolves.toEqual({ ok: false, reason: "not-configured" });
    await expect(wallet.connect.hasEmbeddedWallet()).resolves.toBe(false);
  });

  it("a browser wallet announcing itself is neither added nor asked anything", async () => {
    const { createWallet } = await loadSetup({ REACT_APP_WALLETCONNECT_PROJECT_ID: "" });
    const browserWallet = createFakeInjectedWallet({ accounts: [TEST_ACCOUNT], authorized: true, knownChains: [1] });
    browserWallet.announce();
    const wallet = createWallet("https://court.invalid", "light");
    // wagmi reconnects, and would add announced wallets, once its provider mounts.
    render(<WagmiProvider config={wallet.config} />);
    await waitFor(() => {
      expect(wallet.config.state.status).toBe("disconnected");
    });
    browserWallet.announce();
    expect(wallet.config.connectors).toEqual([]);
    expect(browserWallet.methods).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("a chain without an RPC configured", () => {
  it("gets a transport that rejects every request and fetches nothing, never a public default", async () => {
    const { walletTransports } = await loadSetup({ REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL: "" });
    const transports = walletTransports();
    expect(transports[1]?.({}).config.type).toBe("http");
    const missing = transports[10200]?.({});
    expect(missing?.config.type).toBe("custom");
    await expect(missing?.request({ method: "eth_blockNumber" })).rejects.toThrow(
      "No RPC is configured for this chain.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("the read-only config's client for that chain rejects too and fetches nothing", async () => {
    const { readOnlyWallet } = await loadSetup({ REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL: "" });
    const client = readOnlyWallet().config.getClient({ chainId: 10200 });
    await expect(client.request({ method: "eth_blockNumber" })).rejects.toThrow("No RPC is configured for this chain.");
    expect(fetch).not.toHaveBeenCalled();
  });
});
