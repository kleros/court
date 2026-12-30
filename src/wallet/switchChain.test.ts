import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { rejection } from "../core/testing/vote-fixture.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { networkSwitch, useNetworkSwitch } from "./switchChain.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a network switch", () => {
  it("without a connected wallet answers no-wallet and asks nothing", async () => {
    const wallet = createTestWallet();
    expect(await networkSwitch(wallet.config).switchTo(100)).toEqual({ ok: false, reason: "no-wallet" });
    expect(wallet.count("wallet_switchEthereumChain")).toBe(0);
  });

  it("accepted in the wallet answers ok, and the wallet and wagmi are on the chain", async () => {
    const wallet = await createConnectedTestWallet();
    expect(await networkSwitch(wallet.config).switchTo(100)).toEqual({ ok: true });
    await expect(wallet.connector.getChainId()).resolves.toBe(100);
    expect(wallet.config.state.chainId).toBe(100);
  });

  it("declined in the wallet answers rejected", async () => {
    const wallet = await createConnectedTestWallet({ switchChain: "decline" });
    expect(await networkSwitch(wallet.config).switchTo(100)).toEqual({ ok: false, reason: "rejected" });
  });

  for (const [given, declined] of [
    ["by name alone", Object.assign(new Error("Declined."), { name: "UserRejectedRequestError" })],
    ["as the cause of another error", new Error("The request failed.", { cause: rejection() })],
  ] as const) {
    it(`declined in the wallet, with the refusal given ${given}, answers rejected`, async () => {
      const wallet = await createConnectedTestWallet({ switchChain: declined });
      expect(await networkSwitch(wallet.config).switchTo(100)).toEqual({ ok: false, reason: "rejected" });
    });
  }

  it("failing in the wallet answers failed, with no wallet text", async () => {
    const wallet = await createConnectedTestWallet({ switchChain: new Error("Unrecognized chain ID") });
    expect(await networkSwitch(wallet.config).switchTo(100)).toEqual({ ok: false, reason: "failed" });
  });

  it("asked again while one waits in the wallet answers pending and sends nothing", async () => {
    const wallet = await createConnectedTestWallet();
    const switcher = networkSwitch(wallet.config);
    const held = wallet.holdNext("wallet_switchEthereumChain");
    const first = switcher.switchTo(100);
    expect(await switcher.switchTo(11155111)).toEqual({ ok: false, reason: "pending" });
    await vi.waitFor(() => {
      expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
    });
    held.release();
    expect(await first).toEqual({ ok: true });
    expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
  });

  it("asked once the last one settled reaches the wallet", async () => {
    const wallet = await createConnectedTestWallet();
    const switcher = networkSwitch(wallet.config);
    wallet.holdNext("wallet_switchEthereumChain").reject(rejection());
    expect(await switcher.switchTo(100)).toEqual({ ok: false, reason: "rejected" });
    expect(await switcher.switchTo(100)).toEqual({ ok: true });
    expect(wallet.config.state.chainId).toBe(100);
  });

  it("is one per wagmi config, showing the chain it waits for to every subscriber until it settles", async () => {
    const wallet = await createConnectedTestWallet();
    const switcher = networkSwitch(wallet.config);
    expect(networkSwitch(wallet.config)).toBe(switcher);
    const changes = vi.fn();
    const unsubscribe = switcher.subscribe(changes);
    const held = wallet.holdNext("wallet_switchEthereumChain");
    const started = switcher.switchTo(100);
    expect(switcher.switching()).toBe(100);
    held.release();
    await started;
    expect(switcher.switching()).toBeNull();
    expect(changes).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});

describe("the screens' network switch", () => {
  it("is the document's switch: it shows the chain a request waits for, then nothing once it settles", async () => {
    const wallet = await createConnectedTestWallet();
    const { result } = renderHook(() => useNetworkSwitch(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(WagmiProvider, { config: wallet.config, reconnectOnMount: false }, children),
    });
    expect(result.current.switching).toBeNull();
    const held = wallet.holdNext("wallet_switchEthereumChain");
    let started!: ReturnType<typeof result.current.switchTo>;
    act(() => {
      started = result.current.switchTo(100);
    });
    expect(result.current.switching).toBe(100);
    expect(await networkSwitch(wallet.config).switchTo(100)).toEqual({ ok: false, reason: "pending" });
    held.release();
    await act(async () => {
      expect(await started).toEqual({ ok: true });
    });
    expect(result.current.switching).toBeNull();
    expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
  });
});
