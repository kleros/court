import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { AppRoutingProps } from "../../routing/index.ts";
import { markingConnectPresses, type ConnectResult, type WalletConnect } from "../../wallet/index.ts";
import { renderRouting, settle } from "../routing/renderRouting.tsx";
import { READ_METHODS } from "../routing/walletRequests.ts";
import { createReturningTestWallet, createTestWallet } from "../wallet/testWallet.ts";
import { framedRoutes } from "./framedRoutes.tsx";

// Test support only: the rows every Connect Wallet control passes, the header's and each page's, because they are one
// Connect for the document (the wallet layer's useConnect). The test file mocks the shell's reporter and passes it in.

export interface ConnectSuiteOptions {
  /** The control under test: where it is, and its routes (the app's by default). */
  readonly control: () => HTMLElement;
  /** The control or null, also behind a dialog that hides the page from assistive technology. */
  readonly queryControl: () => HTMLElement | null;
  readonly routes?: () => ComponentType<AppRoutingProps>;
  /** A page where the control shows without a wallet, on chain 1. */
  readonly path: string;
  /** Where a Connect press's connection on chain 100 moves `path`. */
  readonly movedTo: string;
  /** False for a control that is not drawn while the wallet restores or is checked at load. */
  readonly drawnWhileWaiting: boolean;
  /** The mocked embedded-wallet reporter. */
  readonly reportEmbedded: Mock;
  /** What the control's place shows once a restored wallet connected, checked after the control is gone. */
  readonly whenConnected?: () => void;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settleOk) => {
    resolve = settleOk;
  });
  return { promise, resolve };
}

const isDisabled = (button: HTMLElement) =>
  button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";

/** The Connect rows for one control. */
export function describeConnect(name: string, options: ConnectSuiteOptions): void {
  const { control, queryControl, path } = options;
  const routes = options.routes ?? (() => framedRoutes());

  async function openFramed(at: string, connect: Partial<WalletConnect> = {}, canConnect = true) {
    const wallet = createTestWallet({ chainId: 100 });
    const open = vi.fn<WalletConnect["open"]>(connect.open ?? (() => Promise.resolve({ ok: true })));
    const view = renderRouting(routes(), {
      config: wallet.config,
      entries: [at],
      wallet: { canConnect, connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
    });
    await settle();
    return { wallet, view, open };
  }

  describe(name, () => {
    it("asks the wallet nothing beyond reads without a press, and a press's connection is recorded", async () => {
      const framed = await openFramed(path, {
        async open() {
          await framed.wallet.connect();
          return { ok: true };
        },
      });
      const asked = () =>
        framed.wallet.requests.map((request) => request.method).filter((method) => !READ_METHODS.has(method));
      expect(asked()).toEqual([]);
      expect(framed.open).not.toHaveBeenCalled();
      // The positive control: the same recording holds the account request a press makes.
      await userEvent.setup().click(control());
      await settle();
      expect(asked()).toContain("eth_requestAccounts");
    });

    it("opens the wallet window on the page's chain", async () => {
      const { open } = await openFramed(path.replace(/^\/1\//, "/100/"));
      await userEvent.setup().click(control());
      expect(open.mock.calls).toEqual([[100]]);
    });

    it("is busy while its window opens, so a second press opens nothing more", async () => {
      const pending = deferred<ConnectResult>();
      const { open } = await openFramed(path, { open: () => pending.promise });
      const user = userEvent.setup();
      await user.click(control());
      expect(control().getAttribute("aria-label")).toBe("Connecting");
      expect(isDisabled(control())).toBe(true);
      await user.click(control());
      expect(open).toHaveBeenCalledTimes(1);
      await act(async () => {
        pending.resolve({ ok: true });
        await pending.promise;
      });
      expect(control().textContent).toBe("Connect Wallet");
    });

    it("shows a window that failed to open in the frame's banner, and can be pressed again", async () => {
      const { open } = await openFramed(path, { open: () => Promise.resolve({ ok: false, reason: "failed" }) });
      const user = userEvent.setup();
      await user.click(control());
      await settle();
      const notices = screen
        .getAllByRole("alert")
        .filter((alert) => alert.textContent?.includes("The wallet window did not open"));
      expect(notices).toHaveLength(1);
      expect(isDisabled(control())).toBe(false);
      await user.click(control());
      expect(open).toHaveBeenCalledTimes(2);
    });

    it("is turned off with a message and reported once when AppKit holds an embedded wallet", async () => {
      await openFramed(path, { open: () => Promise.resolve({ ok: false, reason: "embedded-wallet" }) });
      await userEvent.setup().click(control());
      await settle();
      expect(isDisabled(control())).toBe(true);
      expect(
        screen
          .getAllByRole("alert")
          .some((alert) => alert.textContent?.includes("Connecting a wallet is not available")),
      ).toBe(true);
      expect(options.reportEmbedded).toHaveBeenCalledTimes(1);
      expect(options.reportEmbedded.mock.calls[0]).toEqual([]);
    });

    it("is turned off with a message without a project id", async () => {
      const { open } = await openFramed(path, {}, false);
      expect(isDisabled(control())).toBe(true);
      expect(
        screen
          .getAllByRole("status")
          .some((status) => status.textContent?.includes("This site is not set up to connect a wallet.")),
      ).toBe(true);
      await userEvent.setup().click(control());
      expect(open).not.toHaveBeenCalled();
    });

    it(`${options.drawnWhileWaiting ? "is busy" : "is not drawn"} while wagmi restores a remembered wallet`, async () => {
      const wallet = await createReturningTestWallet();
      const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
      renderRouting(routes(), {
        config: wallet.config,
        entries: [path],
        reconnectOnMount: true,
        wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
      });
      await settle();
      if (options.drawnWhileWaiting) {
        expect(control().getAttribute("aria-label")).toBe("Connecting");
        expect(isDisabled(control())).toBe(true);
        await userEvent.setup().click(control());
      } else expect(queryControl()).toBeNull();
      expect(open).not.toHaveBeenCalled();
      act(() => {
        wallet.authorizeRemembered();
      });
      await settle();
      act(() => {
        wallet.endProbe();
      });
      await settle();
      expect(queryControl()).toBeNull();
      options.whenConnected?.();
    });

    it(`${options.drawnWhileWaiting ? "is busy" : "is not drawn"} while wagmi checks the installed wallets at load`, async () => {
      const wallet = createTestWallet({ chainId: 100 });
      let answer!: (authorised: boolean) => void;
      vi.spyOn(wallet.connector, "isAuthorized").mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
      );
      const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
      renderRouting(routes(), {
        config: wallet.config,
        entries: [path],
        reconnectOnMount: true,
        wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
      });
      await settle();
      expect(wallet.config.state.status).toBe("connecting");
      if (options.drawnWhileWaiting) {
        expect(control().getAttribute("aria-label")).toBe("Connecting");
        expect(isDisabled(control())).toBe(true);
        await userEvent.setup().click(control());
      } else expect(queryControl()).toBeNull();
      expect(open).not.toHaveBeenCalled();
      act(() => {
        answer(false);
      });
      await settle();
      expect(wallet.config.state.status).toBe("disconnected");
      expect(control().getAttribute("aria-label")).toBe("Connect Wallet");
      expect(isDisabled(control())).toBe(false);
    });

    it("stays pressable while a connection the user started is unanswered, so a press opens the window again", async () => {
      let connecting: Promise<void> | undefined;
      const framed = await openFramed(path, {
        open() {
          // The window's first open starts a connection that stays waiting in wagmi after the window closes.
          connecting ??= framed.wallet.connect().catch(() => undefined);
          return Promise.resolve({ ok: true });
        },
      });
      const held = framed.wallet.holdNext("eth_requestAccounts");
      const user = userEvent.setup();
      await user.click(control());
      await settle();
      expect(framed.wallet.config.state.status).toBe("connecting");
      expect(control().getAttribute("aria-label")).toBe("Connect Wallet");
      expect(isDisabled(control())).toBe(false);
      await user.click(control());
      expect(framed.open.mock.calls).toEqual([[1], [1]]);
      await act(async () => {
        held.reject(new Error("closed"));
        await connecting;
      });
      await settle();
    });

    it("brings a connection that moves the page to the wallet's chain with no dialog and no switch request", async () => {
      const wallet = createTestWallet({ chainId: 100 });
      const connect = markingConnectPresses(wallet.config, {
        hasEmbeddedWallet: () => Promise.resolve(false),
        async open() {
          await wallet.connect();
          return { ok: true };
        },
      });
      const view = renderRouting(routes(), { config: wallet.config, entries: [path], wallet: { connect } });
      await settle();
      await userEvent.setup().click(control());
      await settle();
      await waitFor(() => expect(`${view.current().pathname}${view.current().search}`).toBe(options.movedTo));
      expect(view.current().action).toBe("REPLACE");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(wallet.count("wallet_switchEthereumChain") + wallet.count("wallet_addEthereumChain")).toBe(0);
    });
  });
}
