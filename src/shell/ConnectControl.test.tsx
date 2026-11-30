import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRouting, settle } from "../test/routing/renderRouting.tsx";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createReturningTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { markingConnectPresses, type ConnectResult, type WalletConnect } from "../wallet/index.ts";

const reports = vi.hoisted(() => ({ embedded: vi.fn() }));

vi.mock("./sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sentry.ts")>()),
  reportEmbeddedWallet: reports.embedded,
}));

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reports.embedded.mockReset();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settleOk) => {
    resolve = settleOk;
  });
  return { promise, resolve };
}

async function openFramed(path: string, connect: Partial<WalletConnect> = {}, canConnect = true) {
  const wallet = createTestWallet({ chainId: 100 });
  const open = vi.fn<WalletConnect["open"]>(connect.open ?? (() => Promise.resolve({ ok: true })));
  const view = renderRouting(framedRoutes(), {
    config: wallet.config,
    entries: [path],
    wallet: { canConnect, connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
  });
  await settle();
  return { wallet, view, open };
}

const connectButton = () => within(screen.getByRole("banner")).getByRole("button", { name: /^Connect/ });
const isDisabled = (button: HTMLElement) =>
  button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";

describe("Connect Wallet", () => {
  it("opens the wallet window on the page's chain", async () => {
    const { open } = await openFramed("/100/courts");
    await userEvent.setup().click(connectButton());
    expect(open.mock.calls).toEqual([[100]]);
  });

  it("is busy while its window opens, so a second press opens nothing more", async () => {
    const pending = deferred<ConnectResult>();
    const { open } = await openFramed("/1/courts", { open: () => pending.promise });
    const user = userEvent.setup();
    await user.click(connectButton());
    expect(connectButton().getAttribute("aria-label")).toBe("Connecting");
    expect(isDisabled(connectButton())).toBe(true);
    await user.click(connectButton());
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ ok: true });
    });
    expect(connectButton().textContent).toBe("Connect Wallet");
  });

  it("shows a window that failed to open, and can be pressed again", async () => {
    const { open } = await openFramed("/1/courts", { open: () => Promise.resolve({ ok: false, reason: "failed" }) });
    const user = userEvent.setup();
    await user.click(connectButton());
    await settle();
    expect(
      screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("The wallet window did not open")),
    ).toBe(true);
    expect(isDisabled(connectButton())).toBe(false);
    await user.click(connectButton());
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("is turned off with a message and reported once when AppKit holds an embedded wallet", async () => {
    await openFramed("/1/courts", { open: () => Promise.resolve({ ok: false, reason: "embedded-wallet" }) });
    await userEvent.setup().click(connectButton());
    await settle();
    expect(isDisabled(connectButton())).toBe(true);
    expect(
      screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("Connecting a wallet is not available")),
    ).toBe(true);
    expect(reports.embedded).toHaveBeenCalledTimes(1);
    expect(reports.embedded.mock.calls[0]).toEqual([]);
  });

  it("is turned off with a message without a project id", async () => {
    const { open } = await openFramed("/1/courts", {}, false);
    expect(isDisabled(connectButton())).toBe(true);
    expect(
      screen
        .getAllByRole("status")
        .some((status) => status.textContent?.includes("This site is not set up to connect a wallet.")),
    ).toBe(true);
    await userEvent.setup().click(connectButton());
    expect(open).not.toHaveBeenCalled();
  });

  it("is busy while wagmi restores a remembered wallet", async () => {
    const wallet = await createReturningTestWallet();
    const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
    renderRouting(framedRoutes(), {
      config: wallet.config,
      entries: ["/1/courts"],
      reconnectOnMount: true,
      wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
    });
    await settle();
    expect(connectButton().getAttribute("aria-label")).toBe("Connecting");
    expect(isDisabled(connectButton())).toBe(true);
    await userEvent.setup().click(connectButton());
    expect(open).not.toHaveBeenCalled();
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
    expect(
      within(screen.getByRole("banner", { hidden: true })).getByRole("button", { name: /^Account /, hidden: true }),
    ).toBeTruthy();
  });

  it("is busy while wagmi checks the installed wallets at load, so a press opens nothing", async () => {
    const wallet = createTestWallet({ chainId: 100 });
    let answer!: (authorised: boolean) => void;
    vi.spyOn(wallet.connector, "isAuthorized").mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
    renderRouting(framedRoutes(), {
      config: wallet.config,
      entries: ["/1/courts"],
      reconnectOnMount: true,
      wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
    });
    await settle();
    expect(wallet.config.state.status).toBe("connecting");
    expect(connectButton().getAttribute("aria-label")).toBe("Connecting");
    expect(isDisabled(connectButton())).toBe(true);
    await userEvent.setup().click(connectButton());
    expect(open).not.toHaveBeenCalled();
    act(() => {
      answer(false);
    });
    await settle();
    expect(wallet.config.state.status).toBe("disconnected");
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Connect Wallet" })).toBe(connectButton());
  });

  it("stays pressable while a connection the user started is unanswered, so a press opens the window again", async () => {
    let connecting: Promise<void> | undefined;
    const framed = await openFramed("/1/courts", {
      open() {
        // The window's first open starts a connection that stays waiting in wagmi after the window closes.
        connecting ??= framed.wallet.connect().catch(() => undefined);
        return Promise.resolve({ ok: true });
      },
    });
    const held = framed.wallet.holdNext("eth_requestAccounts");
    const user = userEvent.setup();
    await user.click(connectButton());
    await settle();
    expect(framed.wallet.config.state.status).toBe("connecting");
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Connect Wallet" })).toBe(connectButton());
    expect(isDisabled(connectButton())).toBe(false);
    await user.click(connectButton());
    expect(framed.open.mock.calls).toEqual([[1], [1]]);
    await act(async () => {
      held.reject(new Error("closed"));
      await connecting;
    });
    await settle();
  });

  it("brings a connection that moves Courts to the wallet's chain with no dialog and no switch request", async () => {
    const wallet = createTestWallet({ chainId: 100 });
    const connect = markingConnectPresses(wallet.config, {
      hasEmbeddedWallet: () => Promise.resolve(false),
      async open() {
        await wallet.connect();
        return { ok: true };
      },
    });
    const view = renderRouting(framedRoutes(), { config: wallet.config, entries: ["/1/courts"], wallet: { connect } });
    await settle();
    await userEvent.setup().click(connectButton());
    await settle();
    await waitFor(() => expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(wallet.count("wallet_switchEthereumChain") + wallet.count("wallet_addEthereumChain")).toBe(0);
  });
});
