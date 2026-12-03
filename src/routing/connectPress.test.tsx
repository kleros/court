import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconnect } from "wagmi/actions";
import { PlaceholderRoutes } from "../test/routing/placeholderRoutes.tsx";
import { rejection } from "../core/testing/vote-fixture.ts";
import { renderRouting, settle, urlOf, type RoutingRender } from "../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createReturningTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { markingConnectPresses, type ConnectResult, type WalletConnect } from "../wallet/index.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type TestWallet = ReturnType<typeof createTestWallet>;

/** What the Connect window does after a press: the user picks the wallet, closes the window, or no window opens. */
type WindowOutcome = "connects" | "closed" | "fails";

/** The wallet's Connect as the app builds it, over a window that ends as `outcome()` says. */
function connectWindow(wallet: TestWallet, outcome: () => WindowOutcome): WalletConnect {
  return markingConnectPresses(wallet.config, {
    hasEmbeddedWallet: () => Promise.resolve(false),
    async open(): Promise<ConnectResult> {
      const now = outcome();
      if (now === "fails") return { ok: false, reason: "failed" };
      if (now === "connects") {
        try {
          await wallet.connect();
        } catch {
          return { ok: false, reason: "failed" };
        }
      }
      return { ok: true };
    },
  });
}

async function openAt(entries: readonly string[], options: { chainId?: number; outcome?: () => WindowOutcome } = {}) {
  const wallet = createTestWallet({ chainId: options.chainId ?? 100 });
  const connect = connectWindow(wallet, options.outcome ?? (() => "connects"));
  const view = renderRouting(PlaceholderRoutes, { config: wallet.config, entries, wallet: { connect } });
  await settle();
  return { wallet, view, connect };
}

async function press(connect: WalletConnect, chainId = 1) {
  await act(async () => {
    await connect.open(chainId);
  });
  await settle();
}

async function push(view: RoutingRender, path: string) {
  await act(async () => {
    await view.navigate()(path);
  });
  await settle();
}

async function back(view: RoutingRender) {
  await act(async () => {
    await view.navigate()(-1);
  });
  await settle();
}

const dialog = () => screen.queryByRole("dialog");
const heading = () => screen.queryByRole("heading", { level: 1 })?.textContent;

describe("a connection a Connect press brought, on another court chain than the page's", () => {
  it("moves Courts to the wallet's chain by a replace, with no dialog", async () => {
    const { view, connect } = await openAt(["/1/courts"]);
    await press(connect);
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
    expect(heading()).toBe("Courts");
  });

  it("moves Home to the wallet's chain", async () => {
    const { view, connect } = await openAt(["/1/"]);
    await press(connect);
    expect(view.current()).toMatchObject({ pathname: "/100/", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });

  it("shows the switch dialog on a case, which keeps its address", async () => {
    const { view, connect } = await openAt(["/1/cases/5"]);
    await press(connect);
    expect(urlOf(view.current())).toBe("/1/cases/5");
    expect(dialog()).not.toBeNull();
  });

  it("leaves a 404 under a chain where it is", async () => {
    const { view, connect } = await openAt(["/1/nope"]);
    await press(connect);
    expect(urlOf(view.current())).toBe("/1/nope");
    expect(heading()).toBe("Page not found");
    expect(dialog()).toBeNull();
  });

  it("applies once: a later link on that connection is an arrival, which meets the dialog", async () => {
    const { view, connect } = await openAt(["/1/courts"]);
    await press(connect);
    expect(view.current().pathname).toBe("/100/courts");
    await push(view, "/1/cases");
    expect(urlOf(view.current())).toBe("/1/cases");
    expect(dialog()).not.toBeNull();
  });

  it("is used up once decided: after a Disconnect, a connection made without a press meets the dialog", async () => {
    const { wallet, view, connect } = await openAt(["/1/courts"]);
    await press(connect);
    expect(view.current().pathname).toBe("/100/courts");
    await act(async () => {
      await wallet.disconnect();
    });
    await settle();
    await push(view, "/1/courts");
    await act(async () => {
      await wallet.connect();
    });
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(dialog()).not.toBeNull();
  });

  it("makes every path count as not shown, so Back to a page shown before follows the wallet", async () => {
    const { view, connect } = await openAt(["/1/courts"]);
    await push(view, "/1/cases");
    await press(connect);
    expect(view.current().pathname).toBe("/100/cases");
    await back(view);
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });
});

describe("a connection a Connect press brought, on the page's own chain", () => {
  it("makes every path count as not shown, so Back to a page shown before follows the wallet", async () => {
    const { view, connect } = await openAt(["/100/courts"], { chainId: 1 });
    await push(view, "/1/cases");
    await press(connect);
    expect(view.current().pathname).toBe("/1/cases");
    expect(dialog()).toBeNull();
    await back(view);
    expect(view.current()).toMatchObject({ pathname: "/1/courts", action: "REPLACE" });
    expect(dialog()).toBeNull();
  });
});

describe("a Connect press that brings no connection", () => {
  it("keeps the paths shown: a connection the wallet makes later by itself then meets the dialog on Back", async () => {
    let outcome: WindowOutcome = "fails";
    const { wallet, view, connect } = await openAt(["/1/courts"], { outcome: () => outcome });
    await push(view, "/1/cases");
    await press(connect);
    expect(urlOf(view.current())).toBe("/1/cases");
    outcome = "connects";
    await act(async () => {
      await wallet.connect();
    });
    await settle();
    // No press brought this connection: the shown page keeps its kind and meets the dialog.
    expect(urlOf(view.current())).toBe("/1/cases");
    expect(dialog()).not.toBeNull();
    await back(view);
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(dialog()).not.toBeNull();
  });

  it("with its window closed, counts the next connection as the press's, the one the user asked for", async () => {
    let outcome: WindowOutcome = "closed";
    const { wallet, view, connect } = await openAt(["/1/courts"], { outcome: () => outcome });
    await press(connect);
    expect(urlOf(view.current())).toBe("/1/courts");
    outcome = "connects";
    await act(async () => {
      await wallet.connect();
    });
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
  });
});

describe("a connection wagmi restored without a press", () => {
  it("on a plain load of Courts meets the dialog", async () => {
    const wallet = await createReturningTestWallet();
    const view = renderRouting(PlaceholderRoutes, {
      config: wallet.config,
      entries: ["/1/courts"],
      reconnectOnMount: true,
    });
    await settle();
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(dialog()).not.toBeNull();
  });
});

describe("switch requests after a Connect press", () => {
  const switchRequests = (wallet: TestWallet) =>
    wallet.count("wallet_switchEthereumChain") + wallet.count("wallet_addEthereumChain");

  it("are none from the app's own code through a connection, a refused connection and wagmi's reconnect", async () => {
    const { wallet, view, connect } = await openAt(["/1/courts"]);
    await press(connect);
    expect(view.current().pathname).toBe("/100/courts");
    await push(view, "/1/cases/5");
    expect(dialog()).not.toBeNull();
    expect(switchRequests(wallet)).toBe(0);

    await act(async () => {
      await wallet.disconnect();
    });
    await settle();
    wallet.holdNext("eth_requestAccounts").reject(rejection());
    await press(connect);
    expect(wallet.config.state.status).toBe("disconnected");
    expect(switchRequests(wallet)).toBe(0);

    // wagmi restores the connection by itself, as on a later load of a site the wallet still authorises.
    vi.spyOn(wallet.connector, "isAuthorized").mockResolvedValue(true);
    await act(async () => {
      await reconnect(wallet.config, { connectors: [wallet.connector] });
    });
    await settle();
    expect(wallet.config.state.status).toBe("connected");
    expect(switchRequests(wallet)).toBe(0);
  });

  it("are none without a press: the page asks the wallet nothing", async () => {
    const { wallet } = await openAt(["/1/courts"]);
    expect(wallet.requests).toEqual([]);
  });
});
