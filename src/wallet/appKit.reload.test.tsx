import { mainnet } from "@reown/appkit/networks";
import { ApiController } from "@reown/appkit-controllers";
import { render, waitFor } from "@testing-library/react";
import { getAccount } from "wagmi/actions";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { installOfflineAppKitEnvironment } from "../test/wallet/appKitEnvironment.ts";
import { createFakeInjectedWallet, type FakeInjectedWallet } from "../test/wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createWallet, type Wallet } from "./setup.ts";

// A file of its own: AppKit's controllers are module singletons (see appKit.unreachable.test.ts).

/**
 * What a connection through `rdns` leaves in localStorage for the next visit, as a connect through AppKit's wagmi
 * config writes it (AppKit's caches left out).
 */
function storeConnection(rdns: string): void {
  const connection = {
    accounts: [TEST_ACCOUNT],
    chainId: 1,
    connector: { id: rdns, name: "Test Wallet", type: "injected", uid: "stored" },
  };
  const items: Record<string, string> = {
    "wagmi.store": JSON.stringify({
      state: { connections: { __type: "Map", value: [["stored", connection]] }, chainId: 1, current: "stored" },
      version: 2,
    }),
    "wagmi.recentConnectorId": JSON.stringify(rdns),
    "@appkit/active_caip_network_id": "eip155:1",
    "@appkit/active_namespace": "eip155",
    "@appkit/connected_namespaces": "eip155",
    "@appkit/connection_status": "connected",
    "@appkit/eip155:connected_connector_id": rdns,
    "@appkit/connections": JSON.stringify({
      eip155: [{ accounts: [{ address: TEST_ACCOUNT }], caipNetwork: mainnet, connectorId: rdns }],
    }),
  };
  for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
}

describe("a returning visit to a browser wallet that still authorises the site: AppKit created and wagmi mounted", () => {
  let browserWallet: FakeInjectedWallet;
  let wallet: Wallet;

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
    browserWallet = createFakeInjectedWallet({ accounts: [TEST_ACCOUNT], authorized: true, knownChains: [1] });
    storeConnection(browserWallet.info.rdns);
    browserWallet.announce();
    wallet = createWallet(window.location.origin);
    // wagmi reconnects when its provider mounts, as in App.tsx.
    render(<WagmiProvider config={wallet.config} />);
    await wallet.connect.hasEmbeddedWallet();
    await waitFor(() => {
      expect(wallet.config.state.status).toBe("connected");
    });
  });

  it("restores the stored connection to the announced wallet", () => {
    const account = getAccount(wallet.config);
    expect(account.address).toBe(TEST_ACCOUNT);
    expect(account.connector?.id).toBe(browserWallet.info.rdns);
  });

  it("asks the wallet for no account and no permission", () => {
    expect(browserWallet.methods).toContain("eth_accounts");
    expect(browserWallet.methods).not.toContain("eth_requestAccounts");
    expect(browserWallet.methods).not.toContain("wallet_requestPermissions");
  });
});
