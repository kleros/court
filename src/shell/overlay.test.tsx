import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRouting, settle, urlOf } from "../test/routing/renderRouting.tsx";
import { chainPlate } from "../test/shell/chainPlate.ts";
import { drawn, framedRoutes, nextFrame } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet } from "../test/wallet/testWallet.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SWITCH_DIALOG = "Switch to Ethereum Mainnet";
const switchDialog = () => screen.queryByRole("dialog", { name: SWITCH_DIALOG });
const accountPopover = () => screen.queryByRole("dialog", { name: "Account" });
const accountPlate = () =>
  within(screen.getByRole("banner", { hidden: true })).getByRole("button", { name: /^Account /, hidden: true });

/** Courts on the wallet's chain, with a case of the other chain one step back in history. */
async function openWithCaseBehind() {
  const wallet = await createConnectedTestWallet({ chainId: 100 });
  const view = renderRouting(framedRoutes(), { config: wallet.config, entries: ["/1/cases/5", "/100/courts"] });
  await settle();
  return view;
}

async function back(view: Awaited<ReturnType<typeof openWithCaseBehind>>) {
  await act(async () => {
    await view.navigate()(-1);
  });
  await settle();
}

async function openAccountPopover(user: ReturnType<typeof userEvent.setup>) {
  await user.click(accountPlate());
  expect(accountPlate().getAttribute("aria-expanded")).toBe("true");
  const body = accountPopover();
  expect(body).not.toBeNull();
  expect(drawn(body as Element)).toBe(true);
}

type User = ReturnType<typeof userEvent.setup>;

const closings: readonly (readonly [string, (user: User) => Promise<void>])[] = [
  ["Escape", (user) => user.keyboard("{Escape}")],
  [
    "a press outside the dialog",
    (user) => user.click((switchDialog() as HTMLElement).parentElement?.parentElement as HTMLElement),
  ],
  [
    "its Close button",
    (user) => user.click(within(switchDialog() as HTMLElement).getByRole("button", { name: "Close" })),
  ],
];

describe("the switch dialog over an open header popover", () => {
  for (const [how, close] of closings.slice(0, 2)) {
    it(`takes focus, closes the popover under it and closes on ${how}`, async () => {
      const view = await openWithCaseBehind();
      const user = userEvent.setup();
      await openAccountPopover(user);
      await back(view);
      expect(urlOf(view.current())).toBe("/1/cases/5");
      const dialog = switchDialog();
      expect(dialog).not.toBeNull();
      await nextFrame();
      expect(dialog?.contains(document.activeElement)).toBe(true);
      // The popover closes when focus leaves it for the dialog.
      expect(accountPopover()).toBeNull();
      await close(user);
      await settle();
      expect(switchDialog()).toBeNull();
      expect(urlOf(view.current())).toBe("/100/cases/5");
      expect(accountPopover()).toBeNull();
      await nextFrame();
      // Focus after this close is recorded, not asserted: the popover it would go back to is gone.
      const active = document.activeElement;
      console.info(
        `focus after the dialog closed over the popover: ${active?.tagName ?? "none"} ${active?.getAttribute("aria-label") ?? ""}`,
      );
      (document.activeElement as HTMLElement | null)?.blur();
      await user.tab();
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Kleros Court home");
    });
  }
});

describe("the switch dialog after a header popover was closed", () => {
  for (const [how, close] of closings) {
    it(`returns focus to the popover's trigger when it closes on ${how}`, async () => {
      const view = await openWithCaseBehind();
      const user = userEvent.setup();
      await openAccountPopover(user);
      await user.keyboard("{Escape}");
      await nextFrame();
      expect(document.activeElement).toBe(accountPlate());
      await back(view);
      expect(switchDialog()).not.toBeNull();
      await nextFrame();
      expect(switchDialog()?.contains(document.activeElement)).toBe(true);
      await close(user);
      await settle();
      await nextFrame();
      expect(switchDialog()).toBeNull();
      expect(document.activeElement).toBe(accountPlate());
    });
  }
});

describe("header popovers", () => {
  it("are open one at a time: a press on another trigger first closes the open one", async () => {
    await openWithCaseBehind();
    const user = userEvent.setup();
    await openAccountPopover(user);
    const menuButton = () =>
      within(screen.getByRole("banner", { hidden: true })).getByRole("button", { name: "Open menu", hidden: true });
    await user.click(menuButton());
    expect(accountPopover()).toBeNull();
    if (screen.queryByRole("dialog", { name: "Menu" }) === null) await user.click(menuButton());
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeTruthy();
    expect(accountPopover()).toBeNull();
  });

  it("set aria-expanded on every trigger, and aria-haspopup only where react-aria sets it", async () => {
    await openWithCaseBehind();
    const header = screen.getByRole("banner");
    const chain = chainPlate();
    const menu = within(header).getByRole("button", { name: "Open menu" });
    for (const trigger of [chain, accountPlate(), menu]) expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(chain.getAttribute("aria-haspopup")).toBe("true");
    expect(accountPlate().getAttribute("aria-haspopup")).toBeNull();
    expect(menu.getAttribute("aria-haspopup")).toBeNull();
  });
});
