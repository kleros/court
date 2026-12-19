import { ApiController, ConnectorController, OptionsController } from "@reown/appkit-controllers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { installOfflineAppKitEnvironment, isEmbeddedWalletConnector } from "../test/wallet/appKitEnvironment.ts";
import { createWallet, type Wallet } from "./setup.ts";

// A file of its own: AppKit's controllers are module singletons (see appKit.unreachable.test.ts).

/**
 * What the Reown dashboard returns for a project set up as Court needs it: social login (which carries email), swaps and
 * onramp present but disabled.
 */
const ALL_DISABLED = [
  { id: "social_login", isEnabled: false, config: ["email", "google"] },
  { id: "swap", isEnabled: false, config: ["1inch"] },
  { id: "onramp", isEnabled: false, config: ["meld"] },
];

describe("AppKit created offline when the Reown dashboard disables social login, email, swaps and onramp", () => {
  let wallet: Wallet;

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockResolvedValue(
      ALL_DISABLED as Awaited<ReturnType<typeof ApiController.fetchProjectConfig>>,
    );
    wallet = createWallet(window.location.origin, "light");
    await wallet.connect.hasEmbeddedWallet();
  });

  it("takes the dashboard's disabled settings", () => {
    expect(OptionsController.state.remoteFeatures?.email).toBe(false);
    expect(OptionsController.state.remoteFeatures?.socials).toBe(false);
    expect(OptionsController.state.remoteFeatures?.swaps).toBe(false);
    expect(OptionsController.state.remoteFeatures?.onramp).toBe(false);
  });

  it("registers no embedded wallet, so Connect stays available", async () => {
    expect(ConnectorController.state.connectors.length).toBeGreaterThan(0);
    expect(ConnectorController.state.connectors.filter(isEmbeddedWalletConnector)).toEqual([]);
    await expect(wallet.connect.hasEmbeddedWallet()).resolves.toBe(false);
  });
});
