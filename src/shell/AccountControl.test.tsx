import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saltStorageKey, storedVoteKey } from "../core/vote-secrets.ts";
import { storedSignIn } from "../test/atlas/atlasServices.tsx";
import { deferred } from "../test/deferred.ts";
import { renderRouting, settle, testStorage, urlOf } from "../test/routing/renderRouting.tsx";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stockRender } from "../test/ui/libraryLook.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import {
  createConnectedTestWallet,
  createReturningTestWallet,
  createReturningTwoWallets,
  createTwoRestoredWallets,
  OTHER_ACCOUNT,
  TEST_ACCOUNT,
} from "../test/wallet/testWallet.ts";
import { Identicon } from "../ui/index.ts";

const reads = vi.hoisted(() => ({
  native: vi.fn<(chainId: number, account: string) => Promise<bigint>>(),
  pnk: vi.fn<(chainId: number, account: string) => Promise<bigint>>(),
}));

vi.mock("../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/index.ts")>()),
  readClient: (_config: unknown, chainId: number) => ({
    getBalance: ({ address }: { address: string }) => reads.native(chainId, address),
  }),
  readPnkBalance: (_config: unknown, chainId: number, account: string) => reads.pnk(chainId, account),
}));

const KEY = "@@kleros/court/fallback-chain-id";
const ETH = 10n ** 18n;
const SENTINEL = "SENTINEL-rpc-error-text";

beforeEach(() => {
  stubOfflineFetch();
  reads.native.mockResolvedValue(1_234_550_000_000_000_000n);
  reads.pnk.mockResolvedValue(287_936_990_000_000_000_000_000n);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reads.native.mockReset();
  reads.pnk.mockReset();
});

async function openConnected(path: string, walletChain: number, storage?: Storage) {
  const wallet = await createConnectedTestWallet({ chainId: walletChain, accounts: [TEST_ACCOUNT, OTHER_ACCOUNT] });
  const view = renderRouting(framedRoutes(), {
    config: wallet.config,
    entries: [path],
    ...(storage === undefined ? {} : { storage }),
  });
  await settle();
  return { wallet, view };
}

// An open popover hides the rest of the page, the plate included, from assistive tech.
const accountPlate = () =>
  within(screen.getByRole("banner", { hidden: true })).getByRole("button", { name: /^Account /, hidden: true });
const popover = () => screen.queryByRole("dialog", { name: "Account" });

async function openPopover() {
  const user = userEvent.setup();
  await user.click(accountPlate());
  await settle();
  return user;
}

/**
 * The popover's rows in document order, each [label, value]: in each list, every dt paired with the dd at the same
 * place, a duplicate pair included; a missing side, or a list with neither, shows as undefined. The value is the text a
 * reader sees: only the visually hidden alerts are left out, so a visible alert stays in it.
 */
function rowList() {
  const dialog = popover();
  if (dialog === null) throw new Error("The account popover is closed.");
  return [...dialog.querySelectorAll("dl")].flatMap((list) => {
    const labels = [...list.querySelectorAll("dt")];
    const values = [...list.querySelectorAll("dd")];
    return Array.from({ length: Math.max(labels.length, values.length, 1) }, (_, index) => {
      const value = values[index]?.cloneNode(true) as HTMLElement | undefined;
      for (const alert of value?.querySelectorAll("[role='alert'].sr-only") ?? []) alert.remove();
      return [labels[index]?.textContent, value?.textContent];
    });
  });
}

/** The popover's rows as label: value. A label shown twice throws, because one of its values would hide the other. */
function rows() {
  const pairs = rowList();
  if (new Set(pairs.map(([label]) => label)).size !== pairs.length)
    throw new Error(`A label shows more than once: ${JSON.stringify(pairs)}`);
  return Object.fromEntries(pairs);
}

describe("the account plate", () => {
  it("shows the short address and opens the popover titled Account", async () => {
    await openConnected("/1/courts", 1);
    expect(accountPlate().textContent).toBe("0x0000…11cE");
    expect(accountPlate().getAttribute("aria-expanded")).toBe("false");
    await openPopover();
    expect(accountPlate().getAttribute("aria-expanded")).toBe("true");
    expect(popover()).not.toBeNull();
    expect(within(popover() as HTMLElement).getByRole("heading", { name: "Account" })).toBeTruthy();
    const address = [...(popover()?.querySelectorAll("dt") ?? [])].find((term) => term.textContent === "Address");
    expect(address?.nextElementSibling?.querySelector("svg")?.outerHTML).toBe(
      stockRender(<Identicon address={TEST_ACCOUNT} />).outerHTML,
    );
  });

  it("reads nothing before the popover opens", async () => {
    await openConnected("/1/courts", 1);
    expect(reads.native).not.toHaveBeenCalled();
    expect(reads.pnk).not.toHaveBeenCalled();
  });
});

describe("the account popover's rows", () => {
  for (const [path, chainId, rowsShown] of [
    ["/1/courts", 1, { Address: "0x0000…11cE", Balance: "1.2346ETH", "PNK Balance": "287,936PNK" }],
    ["/100/courts", 100, { Address: "0x0000…11cE", Balance: "1.23xDAI", "stPNK Balance": "287,936stPNK" }],
    ["/10200/courts", 10200, { Address: "0x0000…11cE", Balance: "1.23xDAI", "stPNK Balance": "287,936stPNK" }],
    ["/11155111/courts", 11155111, { Address: "0x0000…11cE", Balance: "1.2346sETH", "PNK Balance": "287,936PNK" }],
  ] as const) {
    it(`on chain ${String(chainId)} read that chain and show its native symbol and digits`, async () => {
      await openConnected(path, chainId);
      await openPopover();
      await waitFor(() => expect(rows()).toEqual(rowsShown));
      expect(reads.native).toHaveBeenCalledWith(chainId, TEST_ACCOUNT);
      expect(reads.pnk).toHaveBeenCalledWith(chainId, TEST_ACCOUNT);
    });
  }

  it("show half an ether with four digits and a zero PNK balance as 0", async () => {
    reads.native.mockResolvedValue(ETH / 2n);
    reads.pnk.mockResolvedValue(0n);
    await openConnected("/1/courts", 1);
    await openPopover();
    await waitFor(() => expect(rows()).toMatchObject({ Balance: "0.5000ETH", "PNK Balance": "0PNK" }));
  });

  it("show a skeleton while the first read loads", async () => {
    reads.native.mockReturnValue(new Promise(() => undefined));
    await openConnected("/1/courts", 1);
    await openPopover();
    const balance = [...(popover() as HTMLElement).querySelectorAll("dl")][1] as HTMLElement;
    expect(balance.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(balance.textContent).toBe("Balance");
  });

  /** The popover's failure titles, one per alert. */
  const alerts = () =>
    within(popover() as HTMLElement)
      .queryAllByRole("alert")
      .map((alert) => alert.textContent);
  /** The popover's Retry buttons, each named by the read it reads again. */
  const retries = () => within(popover() as HTMLElement).queryAllByRole("button", { name: /^Retry/ });

  /** The row holding the alerts titled `titles`, one alert each: its label, its value and the value's Retry named `retry`. */
  function failedRow(titles: readonly string[], retry: string) {
    const shown = within(popover() as HTMLElement).getAllByRole("alert");
    expect(shown.map((alert) => [alert.textContent, alert.classList.contains("sr-only")])).toEqual(
      titles.map((title) => [title, true]),
    );
    const row = shown[0]?.closest("dl") as HTMLElement;
    expect(shown.every((alert) => alert.closest("dl") === row)).toBe(true);
    return {
      label: row.querySelector("dt")?.textContent,
      value: row.querySelector("dd") as HTMLElement,
      retry: within(row).getByRole("button", { name: retry }),
    };
  }

  /** No failure block: the library's block draws its title as a heading and a Retry named only Retry. */
  function expectNoFailureBlock() {
    expect(
      within(popover() as HTMLElement)
        .queryAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["Account"]);
    expect(within(popover() as HTMLElement).queryByRole("button", { name: "Retry" })).toBeNull();
  }

  it("show a failed read in its row, the label kept and Not loaded as the value, never 0 or the error's text", async () => {
    reads.pnk.mockRejectedValueOnce(new Error(SENTINEL)).mockResolvedValue(7n * ETH);
    await openConnected("/1/courts", 1);
    const user = await openPopover();
    await waitFor(() => expect(alerts()).toEqual(["PNK balance not loaded"]));
    const { label, value, retry } = failedRow(["PNK balance not loaded"], "Retry PNK balance");
    expect(label).toBe("PNK Balance");
    expect(within(value).getByText("Not loaded")).toBeTruthy();
    expect(rowList()).toEqual([
      ["Address", "0x0000…11cE"],
      ["Balance", "1.2346ETH"],
      ["PNK Balance", "Not loaded"],
    ]);
    expect(retries()).toEqual([retry]);
    expectNoFailureBlock();
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(value.textContent).not.toMatch(/\b0\b/);
    await user.click(retry);
    await waitFor(() => expect(rows()["PNK Balance"]).toBe("7PNK"));
    expect(alerts()).toEqual([]);
    expect(reads.pnk).toHaveBeenCalledTimes(2);
    expect(reads.native).toHaveBeenCalledTimes(1);
  });

  it("show both reads failed as one Balances row, Not loaded, with one Retry that reads both again, each read's title in its own alert", async () => {
    reads.native.mockRejectedValueOnce(new Error(SENTINEL)).mockResolvedValue(ETH);
    reads.pnk.mockRejectedValue(new Error(SENTINEL));
    await openConnected("/100/courts", 100);
    const user = await openPopover();
    const titles = ["xDAI balance not loaded", "stPNK balance not loaded"];
    await waitFor(() => expect(alerts()).toEqual(titles));
    const { label, value, retry } = failedRow(titles, "Retry both balances");
    expect(label).toBe("Balances");
    expect(within(value).getByText("Not loaded")).toBeTruthy();
    expect((popover() as HTMLElement).textContent).not.toContain("Balances not loaded");
    expect(rowList()).toEqual([
      ["Address", "0x0000…11cE"],
      ["Balances", "Not loaded"],
    ]);
    expect(retries()).toEqual([retry]);
    expectNoFailureBlock();
    expect(document.body.textContent).not.toContain(SENTINEL);
    await user.click(retry);
    // Only the token read fails again: its own row, after the Balance row.
    await waitFor(() => expect(rows()["Balance"]).toBe("1.00xDAI"));
    expect(reads.native).toHaveBeenCalledTimes(2);
    expect(reads.pnk).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(alerts()).toEqual(["stPNK balance not loaded"]));
    expect(failedRow(["stPNK balance not loaded"], "Retry stPNK balance").label).toBe("stPNK Balance");
    expect(rowList()).toEqual([
      ["Address", "0x0000…11cE"],
      ["Balance", "1.00xDAI"],
      ["stPNK Balance", "Not loaded"],
    ]);
  });

  it("reach a failed read's Retry with Tab and read it again with Enter", async () => {
    reads.native.mockRejectedValueOnce(new Error(SENTINEL)).mockResolvedValue(ETH);
    await openConnected("/1/courts", 1);
    const user = await openPopover();
    await waitFor(() => expect(alerts()).toEqual(["ETH balance not loaded"]));
    const { label, retry } = failedRow(["ETH balance not loaded"], "Retry ETH balance");
    expect(label).toBe("Balance");
    await waitFor(() =>
      expect(rowList()).toEqual([
        ["Address", "0x0000…11cE"],
        ["Balance", "Not loaded"],
        ["PNK Balance", "287,936PNK"],
      ]),
    );
    for (let step = 0; step < 10 && document.activeElement !== retry; step += 1) await user.tab();
    expect(document.activeElement).toBe(retry);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(rows()["Balance"]).toBe("1.0000ETH"));
    expect(reads.native).toHaveBeenCalledTimes(2);
    expect(reads.pnk).toHaveBeenCalledTimes(1);
  });

  it("keep a loaded balance when a later read fails", async () => {
    await openConnected("/1/courts", 1);
    const user = await openPopover();
    await waitFor(() => expect(rows()["PNK Balance"]).toBe("287,936PNK"));
    await user.keyboard("{Escape}");
    reads.pnk.mockRejectedValue(new Error(SENTINEL));
    await openPopover();
    await waitFor(() => expect(reads.pnk).toHaveBeenCalledTimes(2));
    await settle();
    expect(rows()["PNK Balance"]).toBe("287,936PNK");
  });

  it("say the balances are not available on a network Court does not run on, and read nothing", async () => {
    await openConnected("/1/courts", 137);
    await openPopover();
    expect(rows()).toEqual({ Address: "0x0000…11cE", Balance: "Not available on this network" });
    // The value goes under its label when the two do not fit on one line, so the sentence is not wrapped beside it.
    expect(
      [...(popover() as HTMLElement).querySelectorAll("dl")].map((row) => row.classList.contains("flex-wrap")),
    ).toEqual([true, true]);
    expect(reads.native).not.toHaveBeenCalled();
    expect(reads.pnk).not.toHaveBeenCalled();
  });
});

describe("answers that arrive late", () => {
  it("for the account before a switch never show for the new account", async () => {
    const held = deferred<bigint>();
    reads.pnk.mockImplementation((_chain, account) =>
      account === TEST_ACCOUNT ? held.promise : Promise.resolve(2n * ETH),
    );
    const { wallet } = await openConnected("/1/courts", 1);
    await openPopover();
    act(() => {
      wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    });
    await waitFor(() => expect(rows()["PNK Balance"]).toBe("2PNK"));
    await act(async () => {
      held.resolve(9n * ETH);
    });
    await settle();
    expect(rows()["PNK Balance"]).toBe("2PNK");
  });

  it("for the chain before a switch never show on the new chain", async () => {
    const held = deferred<bigint>();
    reads.pnk.mockImplementation((chainId) => (chainId === 1 ? held.promise : Promise.resolve(3n * ETH)));
    const { wallet } = await openConnected("/1/courts", 1);
    await openPopover();
    await act(async () => {
      wallet.changeChain(100);
    });
    await settle();
    if (popover() === null) await openPopover();
    await waitFor(() => expect(rows()["stPNK Balance"]).toBe("3stPNK"));
    await act(async () => {
      held.resolve(9n * ETH);
    });
    await settle();
    expect(rows()["stPNK Balance"]).toBe("3stPNK");
  });

  it("after a Disconnect show nowhere", async () => {
    const held = deferred<bigint>();
    reads.pnk.mockReturnValue(held.promise);
    await openConnected("/1/courts", 1);
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    await act(async () => {
      held.resolve(9n * ETH);
    });
    await settle();
    expect(popover()).toBeNull();
    expect(document.body.textContent).not.toContain("9PNK");
  });

  it("for an account, after a switch away and back, come from a read made on the return, never the first visit's", async () => {
    const held = deferred<bigint>();
    let visits = 0;
    reads.pnk.mockImplementation((_chain, account) => {
      if (account !== TEST_ACCOUNT) return Promise.resolve(2n * ETH);
      visits += 1;
      return visits === 1 ? held.promise : Promise.resolve(4n * ETH);
    });
    const { wallet } = await openConnected("/1/courts", 1);
    await openPopover();
    act(() => {
      wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    });
    await waitFor(() => expect(rows()["PNK Balance"]).toBe("2PNK"));
    act(() => {
      wallet.changeAccount([TEST_ACCOUNT, OTHER_ACCOUNT]);
    });
    await waitFor(() => expect(rows()["PNK Balance"]).toBe("4PNK"));
    await act(async () => {
      held.resolve(9n * ETH);
    });
    await settle();
    expect(rows()["PNK Balance"]).toBe("4PNK");
  });
});

describe("Disconnect", () => {
  it("stores the wallet's court chain, disconnects once, signs the account out of email notifications, and leaves the page on its address with nothing reloaded", async () => {
    const vote = storedVoteKey(TEST_ACCOUNT, 5n) as string;
    const salt = saltStorageKey(TEST_ACCOUNT) as string;
    const storage = testStorage({
      [KEY]: "1",
      [vote]: "vote-record",
      [salt]: "salt-record",
      ...storedSignIn(TEST_ACCOUNT, Date.now() + 3_600_000),
    });
    const { wallet, view } = await openConnected("/100/courts", 100, storage);
    // The account's own sign-in, which decodes: the page keeps it until the press.
    expect(storage.items.has("atlas_auth_token")).toBe(true);
    expect(storage.items.has("atlas_auth_account")).toBe(true);
    const disconnects = vi.spyOn(wallet.connector, "disconnect");
    const user = await openPopover();
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(storage.items.get(KEY)).toBe("100");
    expect(disconnects).toHaveBeenCalledTimes(1);
    expect(wallet.config.state.status).toBe("disconnected");
    expect(view.seen.map(urlOf)).toEqual(["/100/courts"]);
    expect(reload).not.toHaveBeenCalled();
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
    expect(storage.items.get(vote)).toBe("vote-record");
    expect(storage.items.get(salt)).toBe("salt-record");
    expect(storage.items.has("atlas_auth_token")).toBe(false);
    expect(storage.items.has("atlas_auth_account")).toBe(false);
  });

  it("with two wallets connected, one press ends both and keeps the case page, never following the other wallet", async () => {
    const storage = testStorage({ [KEY]: "100" });
    const { config } = await createTwoRestoredWallets();
    const view = renderRouting(framedRoutes(), { config, entries: ["/1/cases/5"], storage });
    await settle();
    expect(accountPlate().textContent).toBe("0x0000…11cE");
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(config.state.status).toBe("disconnected");
    expect(view.seen.map(urlOf)).toEqual(["/1/cases/5"]);
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storage.items.get(KEY)).toBe("1");
  });

  it("pressed while wagmi's reconnect at load still checks another wallet, ends the restored connection", async () => {
    const wallet = await createReturningTestWallet();
    renderRouting(framedRoutes(), {
      config: wallet.config,
      entries: ["/100/courts"],
      reconnectOnMount: true,
      storage: testStorage({ [KEY]: "1" }),
    });
    await settle();
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    expect(wallet.config.state.status).toBe("reconnecting");
    const disconnects = vi.spyOn(wallet.remembered, "disconnect");
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(disconnects).toHaveBeenCalledTimes(1);
    // What the reconnect still running does after the press is wagmi's; it is ended so the next test can reconnect.
    act(() => {
      wallet.endProbe();
    });
    await settle();
  });

  it("pressed while wagmi's reconnect at load has restored two wallets and still checks a third, ends both and keeps the case page", async () => {
    const { config, first, other, endProbe } = await createReturningTwoWallets();
    const view = renderRouting(framedRoutes(), {
      config,
      entries: ["/1/cases/5"],
      reconnectOnMount: true,
      storage: testStorage({ [KEY]: "100" }),
    });
    await settle();
    expect(config.state.connections.size).toBe(2);
    expect(config.state.status).toBe("reconnecting");
    const firstEnds = vi.spyOn(first, "disconnect");
    const otherEnds = vi.spyOn(other, "disconnect");
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(firstEnds).toHaveBeenCalledTimes(1);
    expect(otherEnds).toHaveBeenCalledTimes(1);
    expect(config.state.status).toBe("disconnected");
    expect(view.seen.map(urlOf)).toEqual(["/1/cases/5"]);
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
    // The third wallet declines, which ends wagmi's reconnect.
    act(() => {
      endProbe();
    });
    await settle();
  });

  it("stores the wallet's chain over the page's, and stores it before it disconnects", async () => {
    const storage = testStorage({ [KEY]: "1" });
    const { wallet, view } = await openConnected("/1/nope", 100, storage);
    const storedAtDisconnect: (string | undefined)[] = [];
    const disconnect = wallet.connector.disconnect.bind(wallet.connector);
    vi.spyOn(wallet.connector, "disconnect").mockImplementation(() => {
      storedAtDisconnect.push(storage.items.get(KEY));
      return disconnect();
    });
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(storedAtDisconnect).toEqual(["100"]);
    expect(storage.items.get(KEY)).toBe("100");
    expect(urlOf(view.current())).toBe("/1/nope");
  });

  it("stores the page's chain for a wallet on a network Court does not run on", async () => {
    const storage = testStorage({ [KEY]: "100" });
    await openConnected("/1/courts", 137, storage);
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    expect(storage.items.get(KEY)).toBe("1");
  });

  for (const [name, storage] of [
    ["throws", testStorage({}, true)],
    ["is missing", undefined],
  ] as const) {
    it(`still disconnects when storage ${name}`, async () => {
      const { wallet } = await openConnected("/1/courts", 1, storage);
      const user = await openPopover();
      await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
      await settle();
      expect(wallet.config.state.status).toBe("disconnected");
    });
  }

  it("then Back shows the earlier address on its own chain, with no dialog", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const view = renderRouting(framedRoutes(), { config: wallet.config, entries: ["/1/cases/5", "/100/courts"] });
    await settle();
    const user = await openPopover();
    await user.click(within(popover() as HTMLElement).getByRole("button", { name: "Disconnect" }));
    await settle();
    await act(async () => {
      await view.navigate()(-1);
    });
    await settle();
    expect(urlOf(view.current())).toBe("/1/cases/5");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("main").textContent).toContain("Ethereum Mainnet");
  });
});
