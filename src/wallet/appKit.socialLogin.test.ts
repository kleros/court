import { ApiController, ConnectorController, ModalController, OptionsController } from "@reown/appkit-controllers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { installOfflineAppKitEnvironment, isEmbeddedWalletConnector } from "../test/wallet/appKitEnvironment.ts";
import { createWallet, type Wallet } from "./setup.ts";

// A file of its own: AppKit's controllers are module singletons (see appKit.unreachable.test.ts).

/** What the Reown dashboard returns for a project with social login and email enabled. */
const SOCIAL_LOGIN_ENABLED = [{ id: "social_login", isEnabled: true, config: ["email", "google", "x", "github"] }];

describe("AppKit created offline when the Reown dashboard enables social login", () => {
  let wallet: Wallet;

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockResolvedValue(
      SOCIAL_LOGIN_ENABLED as Awaited<ReturnType<typeof ApiController.fetchProjectConfig>>,
    );
    wallet = createWallet(window.location.origin, "light");
    await wallet.connect.hasEmbeddedWallet();
  });

  it("takes the dashboard's social login and email, and keeps the local features off", () => {
    expect(OptionsController.state.remoteFeatures?.socials).toEqual(["google", "x", "github"]);
    expect(OptionsController.state.remoteFeatures?.email).toBe(true);
    expect(OptionsController.state.features).toEqual(
      expect.objectContaining({ analytics: false, email: false, socials: [], swaps: false, onramp: false }),
    );
  });

  it("registers AppKit's embedded wallet, though the wagmi config holds none, so the dashboard must keep social login off", () => {
    expect(ConnectorController.state.connectors.filter(isEmbeddedWalletConnector)).toHaveLength(1);
    expect(wallet.config.connectors.length).toBeGreaterThan(0);
    expect(wallet.config.connectors.filter(isEmbeddedWalletConnector)).toEqual([]);
  });

  it("reports the embedded wallet, and Connect answers embedded-wallet with the modal left closed", async () => {
    await expect(wallet.connect.hasEmbeddedWallet()).resolves.toBe(true);
    await expect(wallet.connect.open(1)).resolves.toEqual({ ok: false, reason: "embedded-wallet" });
    expect(ModalController.state.open).toBe(false);
  });
});
