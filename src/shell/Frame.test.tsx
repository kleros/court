import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../test/deferred.ts";
import { renderRouting, settle, testStorage } from "../test/routing/renderRouting.tsx";
import { chainPlate } from "../test/shell/chainPlate.ts";
import { framedRoutes, nextFrame } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { setViewportWidth } from "../test/viewport.ts";
import { stockRender } from "../test/ui/libraryLook.tsx";
import { createConnectedTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { ConnectButton, StrokeIcon } from "../ui/index.ts";
import type { ConnectResult, WalletConnect } from "../wallet/index.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openFramed(entries: readonly string[], options: { walletChain?: number; storage?: Storage } = {}) {
  const wallet =
    options.walletChain === undefined
      ? createTestWallet()
      : await createConnectedTestWallet({ chainId: options.walletChain });
  const view = renderRouting(framedRoutes(), {
    config: wallet.config,
    entries,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  });
  await settle();
  return { view };
}

const header = (options: { hidden?: boolean } = {}) => screen.getByRole("banner", options);
const plate = chainPlate;
const pageHead = () => screen.getByRole("main").textContent;
const hrefOf = (name: string) => within(header()).getByRole("link", { name }).getAttribute("href");

describe("the frame", () => {
  it("has one header, one main and one footer, with the ground hidden from assistive tech", async () => {
    await openFramed(["/1/courts"]);
    expect(screen.getAllByRole("banner")).toHaveLength(1);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getAllByRole("contentinfo")).toHaveLength(1);
    const faces = document.querySelectorAll("polygon");
    expect(faces.length).toBeGreaterThan(0);
    for (const face of faces) expect(face.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("has a footer that names Kleros Court in text and holds no link", async () => {
    await openFramed(["/1/courts"]);
    const footer = screen.getByRole("contentinfo");
    expect(footer.textContent).toBe("Kleros Court");
    expect(footer.querySelector("a")).toBeNull();
  });

  it("renders no link that leaves the app, and every link opens in the same tab", async () => {
    await openFramed(["/1/courts"], { walletChain: 1 });
    for (const link of document.querySelectorAll("a")) {
      expect(link.getAttribute("href")?.startsWith("/")).toBe(true);
      expect(link.getAttribute("target")).toBeNull();
    }
  });
});

describe("the header", () => {
  it("links the brand and the menu to the page's chain without a wallet", async () => {
    await openFramed(["/100/courts"]);
    expect(hrefOf("Kleros Court home")).toBe("/100/");
    expect(hrefOf("Home")).toBe("/100/");
    expect(hrefOf("Courts")).toBe("/100/courts");
    expect(hrefOf("My Cases")).toBe("/100/cases");
    expect(within(header()).queryByRole("link", { name: "Guide" })).toBeNull();
  });

  it("links an unprefixed 404 to the chain it is shown on", async () => {
    await openFramed(["/nope"], { storage: testStorage({ "@@kleros/court/fallback-chain-id": "100" }) });
    expect(hrefOf("Courts")).toBe("/100/courts");
    expect(within(plate()).getByText("Gnosis Chain")).toBeTruthy();
    expect(pageHead()).toContain("Gnosis Chain");
  });

  it("names in an unprefixed 404's page head the chain its legacy parameter names, the wallet's chain on the plate", async () => {
    await openFramed(["/nope?requiredChainId=100"], { walletChain: 1 });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Page not found");
    expect(pageHead()).toContain("Gnosis Chain");
    expect(within(plate()).getByText("Mainnet")).toBeTruthy();
  });

  it("links to the wallet's chain on a 404 under another chain, never to the address's segment", async () => {
    await openFramed(["/1/nope"], { walletChain: 100 });
    expect(hrefOf("Courts")).toBe("/100/courts");
    expect(hrefOf("Kleros Court home")).toBe("/100/");
  });

  it("marks My Cases on a case of another chain, linking it to the wallet's chain", async () => {
    await openFramed(["/1/cases/0156"], { walletChain: 100 });
    const cases = within(header()).getByRole("link", { name: "My Cases" });
    expect(cases.getAttribute("href")).toBe("/100/cases");
    expect(cases.getAttribute("aria-current")).toBe("page");
    expect(within(header()).getByRole("link", { name: "Courts" }).getAttribute("aria-current")).toBeNull();
  });

  for (const [path, item] of [
    ["/1/", "Home"],
    ["/1/courts", "Courts"],
    ["/1/cases/5", "My Cases"],
    ["/1/tokens", undefined],
    ["/1/nope", undefined],
  ] as const) {
    it(`marks ${String(item)} at ${path}`, async () => {
      await openFramed([path]);
      const current = within(header())
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.textContent);
      expect(current).toEqual(item === undefined ? [] : [item]);
    });
  }

  for (const path of ["/1/nope", "/1/cases/0156"]) {
    it(`at ${path} with the wallet on Gnosis Chain names Gnosis Chain on the plate and Ethereum Mainnet in the page head`, async () => {
      await openFramed([path], { walletChain: 100 });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(within(plate()).getByText("Gnosis Chain")).toBeTruthy();
      expect(pageHead()).toContain("Ethereum Mainnet");
    });
  }

  it("on the unsupported-network screen names the page's chain on the plate, and keeps the header usable", async () => {
    await openFramed(["/100/courts"], { walletChain: 137 });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Unsupported network");
    expect(within(plate()).getByText("Gnosis Chain")).toBeTruthy();
    expect(within(header()).getByRole("button", { name: /^Account / })).toBeTruthy();
    expect(pageHead()).toContain("Gnosis Chain");
  });

  it("keeps its controls in one order, Connect Wallet in the account's place without a wallet", async () => {
    await openFramed(["/1/courts"]);
    const user = userEvent.setup();
    const names: string[] = [];
    await user.tab();
    for (let index = 0; index < 9; index++) {
      const active = document.activeElement as HTMLElement;
      names.push(active.getAttribute("aria-label") ?? active.textContent ?? "");
      await user.tab();
    }
    expect(names).toEqual([
      "Kleros Court home",
      "Home",
      "Courts",
      "My Cases",
      "Mainnet",
      "Connect Wallet",
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
    ]);
  });

  it("below 640 px keeps the keyboard in the drawn order: logo, notification settings, theme, menu, then the chain plate and Connect Wallet", async () => {
    setViewportWidth(375);
    await openFramed(["/1/courts"]);
    const user = userEvent.setup();
    const names: string[] = [];
    await user.tab();
    for (let index = 0; index < 9; index++) {
      const active = document.activeElement as HTMLElement;
      // The menu links are hidden below 900 px by CSS, which jsdom does not apply.
      if (active.closest("nav") === null) names.push(active.getAttribute("aria-label") ?? active.textContent ?? "");
      await user.tab();
    }
    expect(names).toEqual([
      "Kleros Court home",
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
      "Mainnet",
      "Connect Wallet",
    ]);
  });

  it("keeps an open popover and its trigger across a resize past 640 px, the groups reordered", async () => {
    await openFramed(["/1/courts"], { walletChain: 1 });
    const user = userEvent.setup();
    const account = within(header()).getByRole("button", { name: /^Account / });
    const chain = plate();
    await user.click(account);
    expect(screen.getByRole("dialog", { name: "Account" })).toBeTruthy();
    setViewportWidth(375);
    const order = () =>
      within(header({ hidden: true }))
        .getAllByRole("button", { hidden: true })
        .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(order()).toEqual([
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
      "Mainnet",
      "Account 0x0000…11cE",
    ]);
    expect(within(header({ hidden: true })).getByRole("button", { name: /^Account /, hidden: true })).toBe(account);
    expect(within(header({ hidden: true })).getByRole("button", { name: "Mainnet", hidden: true })).toBe(chain);
    expect(account.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Account" })).toBeTruthy();
    setViewportWidth(1024);
    expect(order()).toEqual([
      "Mainnet",
      "Account 0x0000…11cE",
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
    ]);
    expect(account.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Account" })).toBeTruthy();
  });

  for (const [path, name] of [
    ["/1/courts", "Mainnet"],
    ["/100/courts", "Gnosis Chain"],
  ] as const)
    it(`names the chain plate by the chain it shows, ${name}, and by nothing else`, async () => {
      await openFramed([path]);
      const chain = within(header()).getByRole("button", { name });
      expect(chain).toBe(plate());
      expect(chain.hasAttribute("aria-label")).toBe(false);
      expect(chain.textContent).toBe(name);
    });

  it("below 640 px without a wallet, opens the page chain's Connect from the notification settings too, in full width, closing the popover; busy with the header's", async () => {
    setViewportWidth(375);
    const opening = deferred<ConnectResult>();
    const open = vi.fn<WalletConnect["open"]>(() => opening.promise);
    try {
      renderRouting(framedRoutes(), {
        config: createTestWallet().config,
        entries: ["/100/courts"],
        wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
      });
      await settle();
      const user = userEvent.setup();
      const trigger = within(header()).getByRole("button", { name: "Notification settings" });
      await user.click(trigger);
      const connect = within(screen.getByRole("dialog", { name: "Notification Settings" })).getByRole("button", {
        name: "Connect Wallet",
      });
      const fullWidth = stockRender(
        <ConnectButton busy={false} isDisabled={false} onPress={() => undefined} className="w-full" />,
      );
      expect(connect.className).toBe(fullWidth.className);
      await user.click(connect);
      expect(open.mock.calls).toEqual([[100]]);
      // The open popover would keep the wallet's window inert, so the press closes it.
      expect(screen.queryByRole("dialog", { name: "Notification Settings" })).toBeNull();
      // One Connect for the document: the header's shows the press, and so does the popover's when it is reopened.
      const headerBusy = within(header()).getByRole("button", { name: "Connecting" }) as HTMLButtonElement;
      expect(headerBusy.disabled).toBe(true);
      await user.click(trigger);
      const popoverBusy = within(screen.getByRole("dialog", { name: "Notification Settings" })).getByRole("button", {
        name: "Connecting",
      }) as HTMLButtonElement;
      expect(popoverBusy.disabled).toBe(true);
    } finally {
      opening.resolve({ ok: true });
      await settle();
    }
  });

  it("puts the account plate in Connect's place with a wallet", async () => {
    await openFramed(["/1/courts"], { walletChain: 1 });
    const controls = within(header())
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(controls).toEqual([
      "Mainnet",
      "Account 0x0000…11cE",
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
    ]);
  });

  it("opens the menu button's popover with the same links, the open page marked; following one closes it", async () => {
    const { view } = await openFramed(["/1/courts"]);
    const user = userEvent.setup();
    const button = within(header()).getByRole("button", { name: "Open menu" });
    expect(button.querySelector("path")?.getAttribute("d")).toBe(
      stockRender(<StrokeIcon name="menu" />)
        .querySelector("path")
        ?.getAttribute("d"),
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("dialog", { name: "Menu" });
    const links = within(menu).getAllByRole("link");
    expect(
      links.map((link) => [link.textContent, link.getAttribute("href"), link.getAttribute("aria-current")]),
    ).toEqual([
      ["Home", "/1/", null],
      ["Courts", "/1/courts", "page"],
      ["My Cases", "/1/cases", null],
    ]);
    for (const link of links) {
      await user.tab();
      expect(document.activeElement).toBe(link);
    }
    await user.click(links[2] as HTMLElement);
    await settle();
    expect(view.current().pathname).toBe("/1/cases");
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  for (const [how, close] of [
    ["Escape", (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
    // The open popover hides the rest of the page from assistive tech.
    [
      "a press outside",
      (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("main", { hidden: true })),
    ],
  ] as const) {
    it(`closes the menu button's popover on ${how}, focus back on the button`, async () => {
      await openFramed(["/1/courts"]);
      const user = userEvent.setup();
      const button = within(header()).getByRole("button", { name: "Open menu" });
      await user.click(button);
      expect(screen.getByRole("dialog", { name: "Menu" })).toBeTruthy();
      await close(user);
      expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      await nextFrame();
      expect(document.activeElement).toBe(button);
    });
  }

  // Tailwind's outline-2 takes its line style from outline-none, so a control carrying both shows no ring.
  for (const [state, walletChain] of [
    ["without a wallet", undefined],
    ["with a wallet", 1],
  ] as const) {
    it(`gives every header control ${state} the ink focus ring, with nothing hiding it`, async () => {
      await openFramed(["/1/courts"], walletChain === undefined ? {} : { walletChain });
      const controls = [...header().querySelectorAll("a, button")];
      // The library's Connect Wallet Button keeps the browser's own ring.
      const own = controls.filter((control) => control.textContent !== "Connect Wallet");
      expect(own.length).toBeGreaterThanOrEqual(7);
      for (const control of controls) expect(control.className.split(/\s+/)).not.toContain("outline-none");
      for (const control of own) {
        const classes = control.className.split(/\s+/);
        expect(classes.some((name) => /^(?:focus-visible|data-focus-visible):outline-2$/.test(name))).toBe(true);
        expect(
          classes.some((name) =>
            /^(?:focus-visible|data-focus-visible):outline-klerosUIComponentsPrimaryText$/.test(name),
          ),
        ).toBe(true);
      }
    });
  }

  it("flips the theme with its button, named for what it does", async () => {
    await openFramed(["/1/courts"]);
    const user = userEvent.setup();
    await user.click(within(header()).getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    await user.click(within(header()).getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("keeps the menu button's popover opened by the keyboard below 640 px, and its focused link, across 640 px and back; Escape then returns focus to the button", async () => {
    setViewportWidth(639);
    await openFramed(["/1/courts"]);
    const user = userEvent.setup();
    const menuButton = () => within(header({ hidden: true })).getByRole("button", { name: "Open menu", hidden: true });
    const button = menuButton();
    button.focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await user.tab();
    const link = within(dialog).getAllByRole("link")[0];
    expect(document.activeElement).toBe(link);
    for (const width of [640, 639, 1024, 375]) {
      setViewportWidth(width);
      expect(menuButton()).toBe(button);
      expect(screen.getByRole("dialog", { name: "Menu" })).toBe(dialog);
      expect(document.activeElement).toBe(link);
      expect(button.getAttribute("aria-expanded")).toBe("true");
    }
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    await nextFrame();
    expect(document.activeElement).toBe(button);
  });
});
