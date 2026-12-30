import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceholderRoutes } from "../test/routing/placeholderRoutes.tsx";
import {
  loadedByBackForward,
  renderRouting,
  restoreFromBackForwardCache,
  settle,
  urlOf,
  type RoutingRender,
} from "../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createReturningTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { networkSwitch } from "../wallet/index.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Wallet = Awaited<ReturnType<typeof createConnectedTestWallet>>;

async function connectedAt(
  path: string,
  chainId: number,
  options: { switchChain?: "approve" | "decline" | Error } = {},
) {
  const wallet = await createConnectedTestWallet({ chainId, ...options });
  const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries: [path] });
  await settle();
  return { wallet, view };
}

/** Records whether a switch dialog is ever added to the page from now on, one removed again in the same flush included. */
function watchForDialog() {
  let seen = false;
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (
          node instanceof Element &&
          (node.matches('[role="dialog"]') || node.querySelector('[role="dialog"]') !== null)
        )
          seen = true;
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return {
    seen: () => {
      observer.disconnect();
      return seen;
    },
  };
}

const heading = () => screen.queryByRole("heading", { level: 1 })?.textContent;

/** A mouse click as a browser sends it: the pointer and mouse events before the click, which overlays listen to. */
function clickOn(element: Element) {
  fireEvent.pointerDown(element);
  fireEvent.mouseDown(element);
  fireEvent.pointerUp(element);
  fireEvent.mouseUp(element);
  return fireEvent.click(element);
}
const dialog = () => screen.queryByRole("dialog");

/** Whether the element is drawn on screen: neither it nor any ancestor is hidden or has display none. */
function drawn(element: Element) {
  for (let node: Element | null = element; node !== null; node = node.parentElement)
    if ((node instanceof HTMLElement && node.hidden) || getComputedStyle(node).display === "none") return false;
  return true;
}

async function push(view: RoutingRender, path: string) {
  await act(async () => {
    await view.navigate()(path);
  });
  await settle();
}

async function go(view: RoutingRender, delta: number) {
  await act(async () => {
    await view.navigate()(delta);
  });
  await settle();
}

async function changeChain(wallet: Wallet, chainId: number) {
  act(() => {
    wallet.changeChain(chainId);
  });
  await settle();
}

describe("the wallet changing chain", () => {
  it("shows the same page on the new chain by a replace, without a reload", async () => {
    const { wallet, view } = await connectedAt("/1/courts?x=1&requiredChainId=1#top", 1);
    const dialogs = watchForDialog();
    await changeChain(wallet, 100);
    expect(dialogs.seen()).toBe(false);
    expect(view.current()).toMatchObject({ pathname: "/100/courts", search: "?x=1", hash: "#top", action: "REPLACE" });
    expect(heading()).toBe("Courts");
    expect(screen.getByRole("main").textContent).toContain("Gnosis Chain");
    expect(dialog()).toBeNull();
  });

  it("keeps a case's number and says it is another chain's case", async () => {
    const { wallet, view } = await connectedAt("/1/cases/5", 1);
    const dialogs = watchForDialog();
    await changeChain(wallet, 100);
    expect(dialogs.seen()).toBe(false);
    expect(view.current()).toMatchObject({ pathname: "/100/cases/5", state: { followedFrom: 1 }, action: "REPLACE" });
    expect(screen.getByRole("main").textContent).toContain(
      "This is case 5 on Gnosis Chain. It is a different case from case 5 on Ethereum Mainnet.",
    );
  });

  it("keeps unrelated navigation state", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 1 });
    const view = renderRouting(PlaceholderRoutes, {
      config: wallet.config,
      entries: [{ pathname: "/1/courts", state: { from: "menu" } }],
    });
    await settle();
    await changeChain(wallet, 100);
    expect(view.current()).toMatchObject({ pathname: "/100/courts", state: { from: "menu" } });
  });

  it("prepends the chain to a URL outside a chain, which stays a 404", async () => {
    const { wallet, view } = await connectedAt("/137/courts", 1);
    await changeChain(wallet, 100);
    expect(urlOf(view.current())).toBe("/100/137/courts");
    expect(heading()).toBe("Page not found");
  });

  it("leaves a case number that does not parse in place", async () => {
    const { wallet, view } = await connectedAt("/1/cases/0156", 1);
    await changeChain(wallet, 100);
    expect(view.seen.map(urlOf)).toEqual(["/1/cases/0156"]);
    expect(heading()).toBe("Case not found");
  });

  it("leaves a case link without a chain whose number does not parse in place", async () => {
    const { wallet, view } = await connectedAt("/cases/0156", 1);
    await changeChain(wallet, 100);
    expect(view.seen.map(urlOf)).toEqual(["/cases/0156"]);
    expect(heading()).toBe("Case not found");
  });
});

describe("a case's destination keeps the path as written and writes the number from the parsed id", () => {
  it("on a wallet follow", async () => {
    const { wallet, view } = await connectedAt("/1/CASES/5/", 1);
    await changeChain(wallet, 100);
    expect(view.current()).toMatchObject({ pathname: "/100/CASES/5/", state: { followedFrom: 1 }, action: "REPLACE" });
  });

  it("on a wallet follow from a percent-encoded number", async () => {
    const { wallet, view } = await connectedAt("/1/cases/%35", 1);
    await changeChain(wallet, 100);
    expect(view.current()).toMatchObject({ pathname: "/100/cases/5", state: { followedFrom: 1 }, action: "REPLACE" });
  });

  it("on a switch dialog Close", async () => {
    const { view } = await connectedAt("/100/cases/5/", 1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/cases/5/", state: { followedFrom: 100 }, action: "REPLACE" });
  });

  it("on the redirect of a URL without a chain", async () => {
    const { view } = await connectedAt("/cases/5/", 100);
    expect(view.seen.map(urlOf)).toEqual(["/cases/5/", "/100/cases/5/"]);
  });

  it("on the removal of the legacy parameter", async () => {
    const wallet = createTestWallet();
    const view = renderRouting(PlaceholderRoutes, {
      config: wallet.config,
      entries: ["/1/CASES/5/?requiredChainId=1#v"],
    });
    await settle();
    expect(view.seen.map(urlOf)).toEqual(["/1/CASES/5/?requiredChainId=1#v", "/1/CASES/5/#v"]);
  });

  it("on a wallet that leaves the unsupported screen for a court chain, on a URL without a chain", async () => {
    const { wallet, view } = await connectedAt("/cases/%31%32", 137);
    expect(heading()).toBe("Unsupported network");
    await changeChain(wallet, 1);
    expect(view.seen.map(urlOf)).toEqual(["/cases/%31%32", "/1/cases/12"]);
    expect(heading()).toBe("Case 12");
  });
});

describe("the switch dialog", () => {
  it("on Courts shows the page behind a modal dialog, the page inert", async () => {
    const { view } = await connectedAt("/100/courts", 1);
    expect(screen.getByRole("heading", { level: 1, hidden: true }).textContent).toBe("Courts");
    expect(drawn(screen.getByRole("main", { hidden: true }))).toBe(true);
    const gate = dialog();
    expect(screen.getByRole("main", { hidden: true }).closest('[aria-hidden="true"]')).not.toBeNull();
    expect(gate?.textContent).toContain("This page shows Gnosis Chain. Your wallet is on Ethereum Mainnet.");
    expect(screen.getByRole("main", { hidden: true }).closest("[inert]")).not.toBeNull();
    expect(urlOf(view.current())).toBe("/100/courts");
  });

  it("on a case shows the dialog only", async () => {
    await connectedAt("/100/cases/5", 1);
    expect(dialog()).not.toBeNull();
    expect(screen.queryByRole("main", { hidden: true })).toBeNull();
  });

  for (const [name, close] of [
    ["its Close button", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
    ["Escape", () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })],
    ["a click outside it", () => clickOn(screen.getByRole("dialog").parentElement?.parentElement as Element)],
  ] as const) {
    it(`closed by ${name} shows the case on the wallet's chain, saying it is another case`, async () => {
      const { view } = await connectedAt("/100/cases/5?requiredChainId=100#v", 1);
      // react-aria focuses the dialog a frame after it opens when the last input was a virtual click; Escape needs it.
      if (name === "Escape")
        await waitFor(() => {
          expect(dialog()?.contains(document.activeElement)).toBe(true);
        });
      act(close);
      await settle();
      expect(view.current()).toMatchObject({
        pathname: "/1/cases/5",
        search: "",
        hash: "#v",
        state: { followedFrom: 100 },
        action: "REPLACE",
      });
      expect(dialog()).toBeNull();
      expect(screen.getByRole("main").textContent).toContain(
        "This is case 5 on Ethereum Mainnet. It is a different case from case 5 on Gnosis Chain.",
      );
    });
  }

  it("stays open on a click inside it", async () => {
    const { view } = await connectedAt("/100/courts", 1);
    clickOn(screen.getByRole("dialog"));
    clickOn(screen.getByText("This page shows Gnosis Chain. Your wallet is on Ethereum Mainnet."));
    await settle();
    expect(dialog()).not.toBeNull();
    expect(urlOf(view.current())).toBe("/100/courts");
  });

  it("closed on Courts shows Courts on the wallet's chain, the page no longer inert", async () => {
    const { view } = await connectedAt("/100/courts", 1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(screen.getByRole("main").closest("[inert]")).toBeNull();
  });

  it("Switch asks the wallet once, for the page's chain, and the page then renders on it", async () => {
    const { wallet, view } = await connectedAt("/10200/courts", 1);
    fireEvent.click(screen.getByRole("button", { name: "Switch wallet to Gnosis Testnet Chiado" }));
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    const switches = wallet.requests.filter((request) => request.method === "wallet_switchEthereumChain");
    expect(switches).toEqual([{ method: "wallet_switchEthereumChain", params: [{ chainId: "0x27d8" }] }]);
    expect(urlOf(view.current())).toBe("/10200/courts");
  });

  it("shows that the switch waits in the wallet, and a second press sends nothing", async () => {
    const { wallet } = await connectedAt("/100/courts", 1);
    wallet.holdNext("wallet_switchEthereumChain");
    const button = screen.getByRole("button", { name: "Switch wallet to Gnosis Chain" });
    fireEvent.click(button);
    expect((await screen.findByRole("status")).textContent).toContain("Confirm the switch in your wallet.");
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "A network switch is already waiting in the wallet.",
    );
    expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
  });

  for (const [option, text] of [
    ["decline", "The switch was declined in the wallet."],
    [new Error("Unrecognized chain."), "The wallet could not switch networks."],
  ] as const) {
    it(`shows "${text}" when the wallet answers so`, async () => {
      const { wallet } = await connectedAt("/100/courts", 1, { switchChain: option });
      fireEvent.click(screen.getByRole("button", { name: "Switch wallet to Gnosis Chain" }));
      expect((await screen.findByRole("alert")).textContent).toContain(text);
      expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
      expect(dialog()).not.toBeNull();
    });
  }

  it("shows that no wallet is connected when the switch finds none", async () => {
    const { wallet } = await connectedAt("/100/courts", 1);
    vi.spyOn(networkSwitch(wallet.config), "switchTo").mockResolvedValue({ ok: false, reason: "no-wallet" });
    fireEvent.click(screen.getByRole("button", { name: "Switch wallet to Gnosis Chain" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No wallet is connected.");
  });

  it("shows the switch label in a part that may wrap, the full label staying the button's name", async () => {
    await connectedAt("/1/courts", 100);
    const button = screen.getByRole("button", { name: "Switch wallet to Ethereum Mainnet" });
    const label = within(button).getByText("Switch wallet to Ethereum Mainnet");
    expect(label.classList.contains("whitespace-normal")).toBe(true);
  });

  it("asks the wallet nothing without a press", async () => {
    const { wallet } = await connectedAt("/100/courts", 1);
    expect(wallet.count("wallet_switchEthereumChain")).toBe(0);
  });
});

describe("Buy PNK and Convert PNK", () => {
  for (const page of ["tokens", "convert-pnk"]) {
    it(`/${page} follows the wallet's chain on arrival, by a replace`, async () => {
      const { view } = await connectedAt(`/100/${page}?a=1`, 1);
      expect(view.seen.map(urlOf)).toEqual([`/100/${page}?a=1`, `/1/${page}?a=1`]);
      expect(view.current().action).toBe("REPLACE");
      expect(dialog()).toBeNull();
    });
  }

  it("an unprefixed Buy PNK link with the legacy parameter goes to the wallet's chain in one replace", async () => {
    const { view } = await connectedAt("/tokens?requiredChainId=100", 1);
    expect(view.seen.map(urlOf)).toEqual(["/tokens?requiredChainId=100", "/1/tokens"]);
  });
});

describe("Back and Forward while a wallet is connected", () => {
  it("a path shown before the wallet changed chain follows the wallet", async () => {
    const { wallet, view } = await connectedAt("/1/courts", 1);
    await push(view, "/1/cases");
    await changeChain(wallet, 100);
    expect(urlOf(view.current())).toBe("/100/cases");
    await go(view, -1);
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("a path shown before a switch to the page's own chain follows the wallet", async () => {
    const { view } = await connectedAt("/1/courts", 1);
    await push(view, "/100/cases");
    fireEvent.click(screen.getByRole("button", { name: "Switch wallet to Gnosis Chain" }));
    await waitFor(() => {
      expect(dialog()).toBeNull();
    });
    await go(view, -1);
    expect(urlOf(view.current())).toBe("/100/courts");
  });

  it("a case shown before the wallet changed chain asks to switch, never a silent follow", async () => {
    const { wallet, view } = await connectedAt("/1/cases/5", 1);
    await push(view, "/1/courts");
    await changeChain(wallet, 100);
    await go(view, -1);
    expect(urlOf(view.current())).toBe("/1/cases/5");
    expect(dialog()).not.toBeNull();
  });

  it("a path shown since keeps its chain, with the dialog, after a gate Close", async () => {
    const { view } = await connectedAt("/1/courts", 1);
    await push(view, "/100/cases");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(urlOf(view.current())).toBe("/1/cases");
    await push(view, "/100/courts");
    expect(dialog()).not.toBeNull();
    await go(view, -1);
    expect(urlOf(view.current())).toBe("/1/cases");
    await go(view, 1);
    expect(urlOf(view.current())).toBe("/100/courts");
    expect(dialog()).not.toBeNull();
  });

  it("a path shown before a gate Close keeps its chain, with the dialog", async () => {
    const { view } = await connectedAt("/1/courts", 1);
    await push(view, "/100/cases");
    expect(dialog()).not.toBeNull();
    await push(view, "/100/courts");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    await go(view, -1);
    expect(urlOf(view.current())).toBe("/100/cases");
    expect(dialog()).not.toBeNull();
  });

  it("a path shown since keeps its chain, with the dialog, after a follow on Buy PNK", async () => {
    const { view } = await connectedAt("/1/courts", 1);
    await push(view, "/100/courts");
    await push(view, "/100/tokens");
    expect(urlOf(view.current())).toBe("/1/tokens");
    await go(view, -1);
    expect(urlOf(view.current())).toBe("/100/courts");
    expect(dialog()).not.toBeNull();
  });

  it("after a disconnect, Back shows the address's chain", async () => {
    const { wallet, view } = await connectedAt("/1/courts", 1);
    await push(view, "/100/courts");
    await act(() => wallet.disconnect());
    await settle();
    expect(dialog()).toBeNull();
    await go(view, -1);
    expect(view.current()).toMatchObject({ pathname: "/1/courts", action: "POP" });
    expect(screen.getByRole("main").textContent).toContain("Ethereum Mainnet");
  });

  it("a path shown before a disconnect follows a wallet connected afterwards on another chain", async () => {
    const { wallet, view } = await connectedAt("/1/courts", 1);
    await push(view, "/1/cases");
    await act(() => wallet.disconnect());
    await settle();
    wallet.setChainSilently(100);
    await act(() => wallet.connect());
    await settle();
    expect(urlOf(view.current())).toBe("/1/cases");
    expect(dialog()).not.toBeNull();
    await go(view, -1);
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("a page restored from the back/forward cache is decided again as Back", async () => {
    const { view } = await connectedAt("/1/courts", 1);
    await push(view, "/100/courts");
    expect(dialog()).not.toBeNull();
    await restoreFromBackForwardCache();
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("a path shown before a back/forward cache restore follows the wallet on Back", async () => {
    const { view } = await connectedAt("/100/courts", 1);
    expect(dialog()).not.toBeNull();
    await push(view, "/1/cases");
    await restoreFromBackForwardCache();
    await settle();
    expect(urlOf(view.current())).toBe("/1/cases");
    await go(view, -1);
    expect(view.current()).toMatchObject({ pathname: "/1/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("Back to a URL without a chain shows the page on the wallet's chain in one replace", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const view = renderRouting(PlaceholderRoutes, {
      config: wallet.config,
      entries: ["/courts?requiredChainId=1", "/100/cases"],
    });
    await settle();
    await go(view, -1);
    expect(view.seen.slice(1).map((location) => [location.action, urlOf(location)])).toEqual([
      ["POP", "/courts?requiredChainId=1"],
      ["REPLACE", "/100/courts"],
    ]);
    expect(dialog()).toBeNull();
  });
});

describe("the document's first page", () => {
  async function returningAt(path: string) {
    const wallet = await createReturningTestWallet();
    const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries: [path], reconnectOnMount: true });
    await settle();
    expect(view.seen.map(urlOf)).toEqual([path]);
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
    return view;
  }

  it("loaded by Back or Forward follows a restored wallet's chain on a page other than a case", async () => {
    loadedByBackForward();
    const view = await returningAt("/1/courts");
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("loaded by Back or Forward on a case asks to switch", async () => {
    loadedByBackForward();
    const view = await returningAt("/1/cases/5");
    expect(urlOf(view.current())).toBe("/1/cases/5");
    expect(dialog()).not.toBeNull();
  });

  it("loaded by a link asks to switch", async () => {
    const view = await returningAt("/1/courts");
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(dialog()).not.toBeNull();
  });

  it("an unprefixed URL waits for the restored wallet, never showing Ethereum first", async () => {
    const wallet = await createReturningTestWallet();
    const view = renderRouting(PlaceholderRoutes, {
      config: wallet.config,
      entries: ["/courts"],
      reconnectOnMount: true,
    });
    await settle();
    expect(view.seen.map(urlOf)).toEqual(["/courts"]);
    expect(screen.queryByRole("main")).toBeNull();
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
    expect(view.seen.map(urlOf)).toEqual(["/courts", "/100/courts"]);
    expect(heading()).toBe("Courts");
  });

  it("loaded by Back or Forward, a connection made before any page settled follows the wallet; a later push is an arrival", async () => {
    loadedByBackForward();
    const wallet = createTestWallet({ chainId: 100 });
    const held = wallet.holdNext("eth_requestAccounts");
    const connecting = wallet.connect();
    const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/1/courts"] });
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    held.release();
    await act(() => connecting);
    await settle();
    expect(urlOf(view.current())).toBe("/100/courts");
    await push(view, "/1/cases");
    expect(urlOf(view.current())).toBe("/1/cases");
    expect(dialog()).not.toBeNull();
  });

  it("loaded by Back or Forward, a page shown with no wallet asks to switch when a wallet then connects on another chain", async () => {
    loadedByBackForward();
    const wallet = createTestWallet({ chainId: 100 });
    const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/1/courts"] });
    await settle();
    expect(heading()).toBe("Courts");
    await act(() => wallet.connect());
    await settle();
    expect(view.seen.map(urlOf)).toEqual(["/1/courts"]);
    expect(dialog()).not.toBeNull();
  });

  it("opened by a link whose legacy parameter names no court chain, a connection made before any page settled follows the wallet", async () => {
    const wallet = createTestWallet({ chainId: 100 });
    const held = wallet.holdNext("eth_requestAccounts");
    const connecting = wallet.connect();
    const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries: ["/courts?requiredChainId=137"] });
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    held.release();
    await act(() => connecting);
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("loaded by Back or Forward on a 404, a later link to another chain asks to switch", async () => {
    loadedByBackForward();
    const { view } = await connectedAt("/137/courts", 100);
    expect(heading()).toBe("Page not found");
    await push(view, "/1/courts");
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(dialog()).not.toBeNull();
  });

  it("loaded by Back or Forward on a URL without a chain, shows the page on the wallet's chain in one replace", async () => {
    loadedByBackForward();
    const { view } = await connectedAt("/courts?requiredChainId=1", 100);
    expect(view.seen.map(urlOf)).toEqual(["/courts?requiredChainId=1", "/100/courts"]);
    expect(dialog()).toBeNull();
  });
});

describe("a wallet on a network Court does not run on", () => {
  it("shows the unsupported-network screen with a button for each court chain, the URL kept", async () => {
    const { view } = await connectedAt("/1/courts", 137);
    expect(heading()).toBe("Unsupported network");
    expect(screen.getByRole("main").textContent).toContain("network 137");
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Mainnet",
      "Gnosis Chain",
      "Chiado",
      "Sepolia",
    ]);
    expect(urlOf(view.current())).toBe("/1/courts");
  });

  it("shows it for a first chain the wallet could not name, outside a chain too", async () => {
    const { view } = await connectedAt("/courts", 0);
    expect(heading()).toBe("Unsupported network");
    expect(screen.getByRole("main").textContent).toContain("a network Kleros Court does not support");
    expect(view.seen.map(urlOf)).toEqual(["/courts"]);
  });

  it("keeps the URL as it is, the legacy parameter included", async () => {
    const { view } = await connectedAt("/1/courts?requiredChainId=100", 137);
    expect(heading()).toBe("Unsupported network");
    expect(view.seen.map(urlOf)).toEqual(["/1/courts?requiredChainId=100"]);
  });

  for (const [name, chainId, hex] of [
    ["Mainnet", 1, "0x1"],
    ["Gnosis Chain", 100, "0x64"],
    ["Chiado", 10200, "0x27d8"],
    ["Sepolia", 11155111, "0xaa36a7"],
  ] as const) {
    it(`its ${name} button asks the wallet once, for that chain, and the page then shows on it`, async () => {
      const { wallet, view } = await connectedAt("/1/courts", 137);
      const dialogs = watchForDialog();
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => {
        expect(heading()).toBe("Courts");
      });
      await settle();
      expect(dialogs.seen()).toBe(false);
      expect(wallet.requests.filter((request) => request.method === "wallet_switchEthereumChain")).toEqual([
        { method: "wallet_switchEthereumChain", params: [{ chainId: hex }] },
      ]);
      expect(urlOf(view.current())).toBe(`/${String(chainId)}/courts`);
    });
  }

  it("asks to switch when a wallet whose first chain was unusable then names a court chain other than the page's", async () => {
    const { wallet, view } = await connectedAt("/1/courts", 0);
    expect(heading()).toBe("Unsupported network");
    await changeChain(wallet, 100);
    expect(view.seen.map(urlOf)).toEqual(["/1/courts"]);
    expect(dialog()).not.toBeNull();
  });

  it("shows the switch's failure", async () => {
    await connectedAt("/1/courts", 137, { switchChain: "decline" });
    fireEvent.click(screen.getByRole("button", { name: "Sepolia" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The switch was declined in the wallet.");
  });
});
