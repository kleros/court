import { useSyncExternalStore } from "react";
import { useConfig, type Config } from "wagmi";
import { getAccount, switchChain } from "wagmi/actions";
import { walletConnection } from "./connection.ts";

export type SwitchResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: "no-wallet" | "rejected" | "failed" | "pending" };

export interface NetworkSwitch {
  /** The chain a switch request is waiting in the wallet for, or null. */
  switching(): number | null;
  /** Calls `listener` whenever `switching` changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /**
   * Asks the connected wallet to change to `chainId` through wagmi, which offers the chain to a wallet that lacks it.
   * One request at a time: a wallet shows one prompt, so a second request while one waits is answered `pending` and
   * never sent. Never rejects.
   */
  switchTo(chainId: number): Promise<SwitchResult>;
}

/** A wallet's "user rejected" answer (EIP-1193 code 4001) anywhere along the cause chain, as core reads it. */
export function isUserRejection(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth++) {
    const { code, name, cause } = current as { code?: unknown; name?: unknown; cause?: unknown };
    if (code === 4001 || name === "UserRejectedRequestError") return true;
    current = cause;
  }
  return false;
}

const switches = new WeakMap<Config, NetworkSwitch>();

/** The one switch of a wagmi config, so every switch control sees a request any of them started. */
export function networkSwitch(config: Config): NetworkSwitch {
  const existing = switches.get(config);
  if (existing !== undefined) return existing;
  let switching: number | null = null;
  const listeners = new Set<() => void>();
  const setSwitching = (value: number | null) => {
    switching = value;
    for (const listener of listeners) listener();
  };
  const created: NetworkSwitch = {
    switching: () => switching,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async switchTo(chainId) {
      if (walletConnection(getAccount(config)) === undefined) return { ok: false, reason: "no-wallet" };
      if (switching !== null) return { ok: false, reason: "pending" };
      setSwitching(chainId);
      try {
        await switchChain(config, { chainId });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: isUserRejection(error) ? "rejected" : "failed" };
      } finally {
        setSwitching(null);
      }
    },
  };
  switches.set(config, created);
  return created;
}

/** The document's network switch for a screen's switch control: the chain a request waits for, and the request. */
export function useNetworkSwitch(): {
  readonly switching: number | null;
  readonly switchTo: NetworkSwitch["switchTo"];
} {
  const switcher = networkSwitch(useConfig());
  const switching = useSyncExternalStore(switcher.subscribe, switcher.switching);
  return { switching, switchTo: (chainId) => switcher.switchTo(chainId) };
}
