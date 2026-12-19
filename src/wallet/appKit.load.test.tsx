import { ApiController } from "@reown/appkit-controllers";
import { render, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { installOfflineAppKitEnvironment } from "../test/wallet/appKitEnvironment.ts";
import { createFakeInjectedWallet, type FakeInjectedWallet } from "../test/wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createWallet, type Wallet } from "./setup.ts";

// A file of its own: AppKit's controllers are module singletons (see appKit.unreachable.test.ts). The returning visit
// is appKit.reload.test.tsx.

describe("a first visit with a browser wallet installed: AppKit created and wagmi mounted", () => {
  let browserWallet: FakeInjectedWallet;
  let wallet: Wallet;

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
    browserWallet = createFakeInjectedWallet({ accounts: [TEST_ACCOUNT], knownChains: [1] });
    browserWallet.announce();
    wallet = createWallet(window.location.origin, "light");
    // wagmi reconnects when its provider mounts, as in App.tsx.
    render(<WagmiProvider config={wallet.config} />);
    await wallet.connect.hasEmbeddedWallet();
    await waitFor(() => {
      expect(wallet.config.state.status).toBe("disconnected");
    });
  });

  it("discovers the announced wallet and checks whether it authorises the site", () => {
    expect(wallet.config.connectors.map((connector) => connector.id)).toContain(browserWallet.info.rdns);
    expect(browserWallet.methods).toContain("eth_accounts");
  });

  it("asks the wallet for no account and no permission", () => {
    expect(browserWallet.methods).not.toContain("eth_requestAccounts");
    expect(browserWallet.methods).not.toContain("wallet_requestPermissions");
  });
});
