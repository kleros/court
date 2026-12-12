import { ApiController } from "@reown/appkit-controllers";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../App.tsx";
import { createAppServices, createQueryClient } from "../data/index.ts";
import { createThemeStore } from "../shell/theme.ts";
import { installOfflineAppKitEnvironment } from "../test/wallet/appKitEnvironment.ts";
import { storeConnection } from "../test/wallet/appKitFixtures.ts";
import { createFakeInjectedWallet, type FakeInjectedWallet } from "../test/wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createWallet, type Wallet } from "../wallet/index.ts";
import { READ_METHODS } from "../test/routing/walletRequests.ts";

// A file of its own: AppKit's controllers are module singletons (src/wallet/appKit.unreachable.test.ts).

describe("a returning visit to a browser wallet that still authorises the site, on another chain than the page's: the app opened at /100/courts", () => {
  let browserWallet: FakeInjectedWallet;
  let wallet: Wallet;
  let dialog = "";

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
    browserWallet = createFakeInjectedWallet({ accounts: [TEST_ACCOUNT], authorized: true, knownChains: [1, 100] });
    storeConnection(browserWallet.info.rdns);
    browserWallet.announce();
    window.history.replaceState(null, "", "/100/courts");
    wallet = createWallet(window.location.origin, "light");
    // The whole app, the frame's header and banner included, as the boot renders it.
    const storage = window.localStorage;
    render(
      <App
        theme={createThemeStore(window, storage)}
        wallet={wallet}
        storage={storage}
        services={createAppServices(wallet, storage)}
        queryClient={createQueryClient()}
      />,
    );
    await wallet.connect.hasEmbeddedWallet();
    await waitFor(() => {
      expect(wallet.config.state.status).toBe("connected");
    });
    dialog = (await screen.findByRole("dialog")).textContent;
  });

  it("asks the wallet only methods of the read set, so nothing prompts", () => {
    expect(browserWallet.methods.length).toBeGreaterThan(0);
    expect(browserWallet.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });

  it("shows the switch dialog, asking nothing until a press", () => {
    expect(dialog).toContain("This page shows Gnosis Chain. Your wallet is on Ethereum Mainnet.");
    expect(browserWallet.methods).not.toContain("wallet_switchEthereumChain");
    expect(window.location.pathname).toBe("/100/courts");
  });
});
