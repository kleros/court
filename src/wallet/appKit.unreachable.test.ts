import { ApiController, ConnectorController, OptionsController } from "@reown/appkit-controllers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { installOfflineAppKitEnvironment, isEmbeddedWalletConnector } from "../test/wallet/appKitEnvironment.ts";
import { createWallet, type Wallet } from "./setup.ts";

// AppKit's controllers are module singletons, and vitest isolates files, not tests: each remote-settings case has a
// file of its own.

describe("AppKit created offline when the Reown project settings cannot be fetched", () => {
  let wallet: Wallet;

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
    wallet = createWallet(window.location.origin, "light");
    await wallet.connect.hasEmbeddedWallet();
  });

  it("keeps every optional feature off", () => {
    expect(OptionsController.state.features).toEqual(
      expect.objectContaining({ analytics: false, email: false, socials: [], swaps: false, onramp: false }),
    );
  });

  it("registers no embedded wallet, in AppKit or in the wagmi config, so Connect stays available", async () => {
    expect(ConnectorController.state.connectors.length).toBeGreaterThan(0);
    expect(ConnectorController.state.connectors.filter(isEmbeddedWalletConnector)).toEqual([]);
    expect(wallet.config.connectors.filter(isEmbeddedWalletConnector)).toEqual([]);
    await expect(wallet.connect.hasEmbeddedWallet()).resolves.toBe(false);
  });

  it("preloads no font, because the modal uses the page's font", () => {
    // AppKit sets each link's `as` property, which jsdom does not reflect as an attribute.
    const preloads = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"]'));
    expect(preloads.filter((link) => link.as === "font")).toEqual([]);
  });
});
