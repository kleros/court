import { ApiController } from "@reown/appkit-controllers";
import { render, waitFor } from "@testing-library/react";
import { getAccount } from "wagmi/actions";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { installOfflineAppKitEnvironment } from "../test/wallet/appKitEnvironment.ts";
import { storeConnection } from "../test/wallet/appKitFixtures.ts";
import { createFakeInjectedWallet, type FakeInjectedWallet } from "../test/wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createWallet, type Wallet } from "./setup.ts";

// A file of its own: AppKit's controllers are module singletons (see appKit.unreachable.test.ts).

describe("a returning visit to a browser wallet that still authorises the site: AppKit created and wagmi mounted", () => {
  let browserWallet: FakeInjectedWallet;
  let wallet: Wallet;

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
    browserWallet = createFakeInjectedWallet({ accounts: [TEST_ACCOUNT], authorized: true, knownChains: [1] });
    storeConnection(browserWallet.info.rdns);
    browserWallet.announce();
    wallet = createWallet(window.location.origin, "light");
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
