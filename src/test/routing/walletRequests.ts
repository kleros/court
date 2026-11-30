import { ApiController } from "@reown/appkit-controllers";
import { mainnet } from "@reown/appkit/networks";
import { act, render, waitFor } from "@testing-library/react";
import { createElement, useEffect, type ComponentType } from "react";
import { BrowserRouter, useLocation } from "react-router";
import { expect, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { AppRoutes } from "../../AppRoutes.tsx";
import { captureEmailConfirmation, type AppRoutingProps } from "../../routing/index.ts";
import { createWallet, type Wallet } from "../../wallet/index.ts";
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

/**
 * What a connection through `rdns` on chain 1 leaves in localStorage for the next visit, as a connect through AppKit's
 * wagmi config writes it (AppKit's caches left out).
 */
export function storeConnection(rdns: string): void {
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
 * wallet created, the routes rendered; the header's AppKit button left out, whose image loads fail offline), and waits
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
  const wallet = createWallet(window.location.origin);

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
  render(
    createElement(
      WagmiProvider,
      { config: wallet.config },
      createElement(
        BrowserRouter,
        null,
        createElement(Routes, { wallet, storage: window.localStorage }),
        createElement(Probe),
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
