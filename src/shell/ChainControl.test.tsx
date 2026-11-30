import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRouting, settle, testStorage, urlOf } from "../test/routing/renderRouting.tsx";
import { READ_METHODS } from "../test/routing/walletRequests.ts";
import { chainPlate } from "../test/shell/chainPlate.ts";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createReturningTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { networkSwitch } from "../wallet/index.ts";

const KEY = "@@kleros/court/fallback-chain-id";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Options = {
  walletChain?: number;
  switchChain?: "approve" | "decline";
  storage?: Storage;
};

async function openFramed(entries: readonly (string | { pathname: string; state?: unknown })[], options: Options = {}) {
  const wallet =
    options.walletChain === undefined
      ? createTestWallet()
      : await createConnectedTestWallet({
          chainId: options.walletChain,
          ...(options.switchChain === undefined ? {} : { switchChain: options.switchChain }),
        });
  const switchTo = vi.spyOn(networkSwitch(wallet.config), "switchTo");
  const requestsBeforeRender = wallet.requests.length;
  const view = renderRouting(framedRoutes(), {
    config: wallet.config,
    entries,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  });
  await settle();
  return { wallet, view, switchTo, requestsBeforeRender };
}

const plate = chainPlate;
const plateLabel = () => plate().textContent;

async function menuItems() {
  const user = userEvent.setup();
  await user.click(plate());
  const items = within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
  await user.keyboard("{Escape}");
  return items;
}

async function press(name: string) {
  const user = userEvent.setup();
  await user.click(plate());
  await user.click(within(screen.getByRole("menu")).getByRole("menuitem", { name }));
  await settle();
}

describe("the chain plate and menu without a wallet", () => {
  for (const [path, label, items] of [
    ["/1/courts", "Mainnet", ["Gnosis Chain"]],
    ["/100/courts", "Gnosis Chain", ["Mainnet"]],
    ["/10200/courts", "Chiado", ["Mainnet", "Gnosis Chain"]],
    ["/11155111/courts", "Sepolia", ["Mainnet", "Gnosis Chain"]],
  ] as const) {
    it(`on ${path} names ${label} and lists ${items.join(", ")}`, async () => {
      await openFramed([path]);
      expect(plateLabel()).toBe(label);
      expect(await menuItems()).toEqual(items);
    });
  }

  it("stores the chain pressed, then shows the same page on it by one replace, the address otherwise kept", async () => {
    const storage = testStorage({ [KEY]: "1" });
    const { view, switchTo } = await openFramed([{ pathname: "/1/courts", state: { from: "menu" } }], { storage });
    const before = view.seen.length;
    await act(async () => {
      await view.navigate()("/1/courts?x=1#top", { replace: true, state: { from: "menu" } });
    });
    await settle();
    await press("Gnosis Chain");
    expect(storage.items.get(KEY)).toBe("100");
    expect(view.seen.slice(before + 1)).toHaveLength(1);
    expect(view.current()).toMatchObject({
      pathname: "/100/courts",
      search: "?x=1",
      hash: "#top",
      state: { from: "menu" },
      action: "REPLACE",
    });
    expect(plateLabel()).toBe("Gnosis Chain");
    expect(switchTo).not.toHaveBeenCalled();
  });

  it("on a case keeps its number and says the page came from the other chain", async () => {
    const { view } = await openFramed(["/1/cases/5"]);
    await press("Gnosis Chain");
    expect(view.current()).toMatchObject({ pathname: "/100/cases/5", state: { followedFrom: 1 }, action: "REPLACE" });
    expect(screen.getByRole("main").textContent).toContain("It is a different case from case 5 on Ethereum Mainnet.");
  });

  it("on a case number that does not parse keeps the address as written", async () => {
    const { view } = await openFramed(["/1/cases/0156"]);
    await press("Gnosis Chain");
    expect(urlOf(view.current())).toBe("/100/cases/0156");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Case not found");
  });

  it("on a 404 outside a chain prepends the chain, still a 404", async () => {
    const { view } = await openFramed(["/nope"]);
    await press("Gnosis Chain");
    expect(urlOf(view.current())).toBe("/100/nope");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Page not found");
  });

  for (const [name, storage] of [
    ["throws", testStorage({}, true)],
    ["is missing", undefined],
  ] as const) {
    it(`still shows the page on the chain when storage ${name}`, async () => {
      const { view } = await openFramed(["/1/courts"], storage === undefined ? {} : { storage });
      await press("Gnosis Chain");
      expect(view.current().pathname).toBe("/100/courts");
    });
  }

  it("cannot be pressed while wagmi restores a wallet, so nothing is stored", async () => {
    const storage = testStorage({ [KEY]: "1" });
    const wallet = await createReturningTestWallet();
    const view = renderRouting(framedRoutes(), {
      config: wallet.config,
      entries: ["/1/courts"],
      reconnectOnMount: true,
      storage,
    });
    await settle();
    expect(plate().hasAttribute("disabled")).toBe(true);
    await userEvent.setup().click(plate());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(storage.items.get(KEY)).toBe("1");
    expect(urlOf(view.current())).toBe("/1/courts");
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
  });

  it("while a connection the user started is unanswered, stores the pressed chain and shows the page on it", async () => {
    const storage = testStorage({ [KEY]: "1" });
    const { wallet, view } = await openFramed(["/1/courts"], { storage });
    const held = wallet.holdNext("eth_requestAccounts");
    let connecting: Promise<void> | undefined;
    act(() => {
      connecting = wallet.connect().catch(() => undefined);
    });
    await settle();
    expect(wallet.config.state.status).toBe("connecting");
    expect(plate().hasAttribute("disabled")).toBe(false);
    await press("Gnosis Chain");
    expect(storage.items.get(KEY)).toBe("100");
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    await act(async () => {
      held.reject(new Error("closed"));
      await connecting;
    });
    await settle();
  });

  it("is disabled while wagmi checks the installed wallets at load, so the chain routing stores then stays", async () => {
    const storage = testStorage({ [KEY]: "100" });
    const wallet = createTestWallet();
    let answer!: (authorised: boolean) => void;
    vi.spyOn(wallet.connector, "isAuthorized").mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    const view = renderRouting(framedRoutes(), {
      config: wallet.config,
      entries: ["/1/courts"],
      reconnectOnMount: true,
      storage,
    });
    await settle();
    expect(wallet.config.state.status).toBe("connecting");
    expect(plate().hasAttribute("disabled")).toBe(true);
    act(() => {
      answer(false);
    });
    await settle();
    expect(wallet.config.state.status).toBe("disconnected");
    expect(storage.items.get(KEY)).toBe("1");
    expect(urlOf(view.current())).toBe("/1/courts");
    await press("Gnosis Chain");
    expect(storage.items.get(KEY)).toBe("100");
    expect(urlOf(view.current())).toBe("/100/courts");
  });

  it("asks the wallet nothing without a press", async () => {
    const { wallet } = await openFramed(["/1/courts"]);
    expect(wallet.requests).toEqual([]);
  });
});

describe("the chain plate and menu with a wallet", () => {
  // Each page on the wallet's own chain, so no switch dialog covers the header.
  for (const [walletChain, path, label, items] of [
    [1, "/1/courts", "Mainnet", ["Gnosis Chain"]],
    [100, "/100/courts", "Gnosis Chain", ["Mainnet"]],
    [11155111, "/11155111/courts", "Sepolia", ["Mainnet", "Gnosis Chain"]],
    [137, "/1/courts", "Mainnet", ["Mainnet", "Gnosis Chain"]],
  ] as const) {
    it(`on chain ${String(walletChain)} names ${label} and lists ${items.join(", ")}`, async () => {
      await openFramed([path], { walletChain });
      expect(plateLabel()).toBe(label);
      expect(await menuItems()).toEqual(items);
    });
  }

  it("on an unknown network names the page's chain and lists both chains", async () => {
    await openFramed(["/1/courts"], { walletChain: 0 });
    expect(plateLabel()).toBe("Mainnet");
    expect(await menuItems()).toEqual(["Mainnet", "Gnosis Chain"]);
  });

  it("asks the wallet to switch once, shows the switch waiting on the plate, then names the new chain", async () => {
    const { wallet, view, switchTo } = await openFramed(["/1/courts"], { walletChain: 1 });
    const held = wallet.holdNext("wallet_switchEthereumChain");
    await press("Gnosis Chain");
    expect(switchTo.mock.calls).toEqual([[100]]);
    expect(plate().getAttribute("data-pending")).toBe("true");
    expect(plate().getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      held.release();
    });
    await settle();
    expect(plate().getAttribute("data-pending")).toBeNull();
    expect(plateLabel()).toBe("Gnosis Chain");
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
  });

  it("after Disconnect with a switch still waiting in the wallet, is not pending and changes the chain without a wallet", async () => {
    const storage = testStorage({ [KEY]: "1" });
    const { wallet, view } = await openFramed(["/1/courts"], { walletChain: 1, storage });
    const held = wallet.holdNext("wallet_switchEthereumChain");
    await press("Gnosis Chain");
    expect(plate().getAttribute("data-pending")).toBe("true");
    await act(async () => {
      await wallet.disconnect();
    });
    await settle();
    expect(plate().getAttribute("data-pending")).toBeNull();
    await press("Gnosis Chain");
    expect(storage.items.get(KEY)).toBe("100");
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    await act(async () => {
      held.release();
    });
    await settle();
  });

  it("shows no toast for a switch that fails after Disconnect, once a chain was chosen without a wallet", async () => {
    const storage = testStorage({ [KEY]: "1" });
    const { wallet, view } = await openFramed(["/1/courts"], { walletChain: 1, storage });
    const held = wallet.holdNext("wallet_switchEthereumChain");
    await press("Gnosis Chain");
    await act(async () => {
      await wallet.disconnect();
    });
    await settle();
    await press("Gnosis Chain");
    expect(urlOf(view.current())).toBe("/100/courts");
    expect(plateLabel()).toBe("Gnosis Chain");
    await act(async () => {
      held.reject(new Error("The wallet closed the request."));
    });
    await settle();
    expect(
      screen
        .queryAllByRole("alert")
        .some((alert) => alert.textContent === "Failed to switch network. Please try again."),
    ).toBe(false);
  });

  it("shows the switch-failed toast for a switch that fails later while the wallet asked is still connected", async () => {
    const { wallet } = await openFramed(["/1/courts"], { walletChain: 1 });
    const held = wallet.holdNext("wallet_switchEthereumChain");
    await press("Gnosis Chain");
    await act(async () => {
      held.reject(new Error("The wallet closed the request."));
    });
    await settle();
    expect(
      screen.getAllByRole("alert").some((alert) => alert.textContent === "Failed to switch network. Please try again."),
    ).toBe(true);
  });

  it("shows the switch-failed toast when the wallet does not switch", async () => {
    const { switchTo } = await openFramed(["/1/courts"], { walletChain: 1, switchChain: "decline" });
    await press("Gnosis Chain");
    expect(switchTo).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("alert")
          .some((alert) => alert.textContent === "Failed to switch network. Please try again."),
      ).toBe(true),
    );
    expect(plateLabel()).toBe("Mainnet");
  });

  it("at a 404 under Mainnet with the wallet on Gnosis Chain switches to Mainnet and keeps the address", async () => {
    const { view, switchTo } = await openFramed(["/1/nope"], { walletChain: 100 });
    expect(plateLabel()).toBe("Gnosis Chain");
    await press("Mainnet");
    expect(switchTo.mock.calls).toEqual([[1]]);
    expect(urlOf(view.current())).toBe("/1/nope");
  });

  it("at a 404 under Mainnet with the wallet on Mainnet follows the switch to the 404 under Gnosis Chain", async () => {
    const { view, switchTo } = await openFramed(["/1/nope"], { walletChain: 1 });
    await press("Gnosis Chain");
    expect(switchTo.mock.calls).toEqual([[100]]);
    expect(view.current()).toMatchObject({ pathname: "/100/nope", action: "REPLACE" });
  });

  it("on a case number that does not parse switches the wallet and keeps the address", async () => {
    const { view, switchTo } = await openFramed(["/1/cases/0156"], { walletChain: 1 });
    await press("Gnosis Chain");
    expect(switchTo.mock.calls).toEqual([[100]]);
    expect(urlOf(view.current())).toBe("/1/cases/0156");
  });

  it("on the unsupported-network screen switches to the page's chain when it is pressed", async () => {
    const { switchTo } = await openFramed(["/100/courts"], { walletChain: 137 });
    expect(plateLabel()).toBe("Gnosis Chain");
    await press("Gnosis Chain");
    expect(switchTo.mock.calls).toEqual([[100]]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Courts");
  });

  it("from an unknown network to the page's chain shows the page with no dialog", async () => {
    const { switchTo } = await openFramed(["/1/courts"], { walletChain: 0 });
    await press("Mainnet");
    expect(switchTo.mock.calls).toEqual([[1]]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Courts");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("from an unknown network to another chain meets the switch dialog", async () => {
    const { view, switchTo } = await openFramed(["/1/courts"], { walletChain: 0 });
    await press("Gnosis Chain");
    expect(switchTo.mock.calls).toEqual([[100]]);
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("asks the wallet nothing beyond reads without a press", async () => {
    const { wallet, requestsBeforeRender } = await openFramed(["/1/courts"], { walletChain: 100 });
    const asked = wallet.requests.slice(requestsBeforeRender).map((request) => request.method);
    expect(asked.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });
});
