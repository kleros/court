import { ApiController } from "@reown/appkit-controllers";
import { act, render, waitFor } from "@testing-library/react";
import { createElement, useEffect, type ComponentType } from "react";
import { BrowserRouter, useLocation } from "react-router";
import { expect, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { AppRoutes } from "../../AppRoutes.tsx";
import { createAppServices, createQueryClient, QueryProvider, ServicesProvider } from "../../data/index.ts";
import { captureEmailConfirmation, type AppRoutingProps } from "../../routing/index.ts";
import { Frame } from "../../shell/Frame.tsx";
import { reportEmbeddedWallet } from "../../shell/sentry.ts";
import { createThemeStore } from "../../shell/theme.ts";
import { ThemeProvider } from "../../shell/ThemeProvider.tsx";
import { ToastHost } from "../../shell/ToastHost.tsx";
import { ConnectProvider, createWallet, type Wallet } from "../../wallet/index.ts";
import { installOfflineAppKitEnvironment } from "../wallet/appKitEnvironment.ts";
import { createFakeInjectedWallet, type FakeInjectedWallet } from "../wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../wallet/testWallet.ts";

/**
 * The wallet methods that read and never prompt. A method outside them at load would be a request the user did not
 * make.
 */
export const READ_METHODS: ReadonlySet<string> = new Set([
  "eth_accounts",
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_getBalance",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getCode",
  "net_version",
  "eth_getBlockByNumber",
]);

/** A URL the router showed, with wagmi's connection status and the main element's text (null: no main) at that time. */
interface ShownUrl {
  readonly url: string;
  readonly status: Wallet["config"]["state"]["status"];
  readonly main: string | null;
}

export interface Visit {
  /** The browser's wallet; undefined for a browser without one. */
  readonly browserWallet: FakeInjectedWallet | undefined;
  /** Every URL the router showed, in order, with what was on screen then. */
  readonly shown: readonly ShownUrl[];
  /** How many switch dialogs were added to the page since it opened. */
  readonly dialogsAdded: () => number;
}

/**
 * Opens the app at `url` with nothing in storage, as boot and App.tsx do (the email confirmation link captured, the
 * wallet and the services created, the routes rendered in the frame), and waits
 * until wagmi has checked the installed wallets. The browser's wallet knows Gnosis Chain and Ethereum Mainnet and starts
 * on the first of `walletChains` (default Gnosis Chain); "authorised" allows the site already, as after an earlier
 * visit. One visit per file: AppKit's controllers are module singletons (src/wallet/appKit.unreachable.test.ts).
 */
export async function openWithNothingStored(
  url: string,
  browserWallet: "authorised" | "not authorised" | "none",
  {
    Routes = AppRoutes,
    walletChains = [100, 1],
  }: { Routes?: ComponentType<AppRoutingProps>; walletChains?: readonly [100, 1] | readonly [1, 100] } = {},
): Promise<Visit> {
  installOfflineAppKitEnvironment();
  vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
  localStorage.clear();
  const fake =
    browserWallet === "none"
      ? undefined
      : createFakeInjectedWallet({
          accounts: [TEST_ACCOUNT],
          authorized: browserWallet === "authorised",
          knownChains: walletChains,
        });
  fake?.announce();
  window.history.replaceState(null, "", url);
  captureEmailConfirmation(window);
  const wallet = createWallet(window.location.origin, "light");

  let dialogs = 0;
  new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes]))
      if (node instanceof Element)
        dialogs += node.querySelectorAll('[role="dialog"]').length + Number(node.matches('[role="dialog"]'));
  }).observe(document.body, { childList: true, subtree: true });

  const shown: ShownUrl[] = [];
  function Probe() {
    const { pathname, search, hash, key } = useLocation();
    useEffect(() => {
      shown.push({
        url: `${pathname}${search}${hash}`,
        status: wallet.config.state.status,
        main: document.querySelector("main")?.textContent ?? null,
      });
    }, [pathname, search, hash, key]);
    return null;
  }
  const storage = window.localStorage;
  render(
    createElement(
      WagmiProvider,
      { config: wallet.config },
      createElement(
        ConnectProvider,
        { wallet, onEmbeddedWallet: reportEmbeddedWallet },
        createElement(
          QueryProvider,
          { client: createQueryClient() },
          createElement(
            ServicesProvider,
            { services: createAppServices(wallet, storage) },
            createElement(
              BrowserRouter,
              null,
              createElement(
                ThemeProvider,
                { store: createThemeStore(window, storage) },
                createElement(
                  ToastHost,
                  null,
                  createElement(Frame, { wallet, storage, children: createElement(Routes, { wallet, storage }) }),
                ),
              ),
              createElement(Probe),
            ),
          ),
        ),
      ),
    ),
  );
  await wallet.connect.hasEmbeddedWallet();
  await waitFor(() => {
    expect(wallet.config.state.status).toBe(browserWallet === "authorised" ? "connected" : "disconnected");
  });
  // The renders that follow wagmi's last update.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  return { browserWallet: fake, shown, dialogsAdded: () => dialogs };
}
