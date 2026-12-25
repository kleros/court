import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chainPlate } from "../test/shell/chainPlate.ts";

// One confirmation link per document lives in a module, so each test is a new document: fresh modules, imported after
// the link is captured, as boot does.

const LINK =
  "#/settings/email-confirmation?address=0x00000000000000000000000000000000000A11cE&token=sentinel-token-7e2a";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openConfirmation() {
  vi.resetModules();
  window.history.replaceState(null, "", `/${LINK}`);
  const routing = await import("../routing/index.ts");
  routing.captureEmailConfirmation(window);
  const helper = await import("../test/routing/renderRouting.tsx");
  const { framedRoutes } = await import("../test/shell/framedRoutes.tsx");
  const { stubOfflineFetch } = await import("../test/wallet/appKitEnvironment.ts");
  const wallets = await import("../test/wallet/testWallet.ts");
  stubOfflineFetch();
  const wallet = wallets.createTestWallet({ chainId: 100 });
  const view = helper.renderRouting(framedRoutes(), { config: wallet.config, entries: ["/"] });
  await helper.settle();
  return { view, helper, wallet };
}

const plate = chainPlate;
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

describe("the email confirmation page in the frame", () => {
  it("after the wallet connects on Gnosis Chain names Gnosis Chain on the plate and the page's chain in its head", async () => {
    const { view, helper, wallet } = await openConfirmation();
    expect(view.current().pathname).toBe("/1/");
    await act(async () => {
      await wallet.connect();
    });
    await helper.settle();
    expect(title()).toBe("Email confirmation");
    expect(view.current().pathname).toBe("/1/");
    expect(within(plate()).getByText("Gnosis Chain")).toBeTruthy();
    expect(screen.getByRole("main").textContent).toContain("Ethereum Mainnet");
  });

  it("without a wallet moves to Gnosis Chain from the menu, keeping the entry that holds the link", async () => {
    const { view, helper } = await openConfirmation();
    const entry = (view.current().state as Record<string, unknown>).emailConfirmation;
    expect(typeof entry).toBe("string");
    const user = userEvent.setup();
    await user.click(plate());
    await user.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Gnosis Chain" }));
    await act(async () => {
      await helper.settle();
    });
    expect(view.current()).toMatchObject({ pathname: "/100/", action: "REPLACE", state: { emailConfirmation: entry } });
    expect(title()).toBe("Email confirmation");
  });
});
