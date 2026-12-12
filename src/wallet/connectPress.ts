import type { Config } from "wagmi";
import type { WalletConnect } from "./setup.ts";

/** Per wagmi config: a Connect press whose connection has not been decided yet. */
const pressed = new WeakSet<Config>();

/**
 * `connect` with every open() marked as a user's Connect press on `config`, so routing can tell a connection the user
 * asked for from one wagmi restored by itself. An open() that shows no window (an embedded wallet, a failure, no
 * project id) clears its mark, because no connection can come from it.
 */
export function markingConnectPresses(config: Config, connect: WalletConnect): WalletConnect {
  return {
    hasEmbeddedWallet: connect.hasEmbeddedWallet,
    async open(chainId) {
      pressed.add(config);
      const result = await connect.open(chainId);
      if (!result.ok) pressed.delete(config);
      return result;
    },
  };
}

/** A Connect press on `config` is waiting for the connection it may bring. */
export function hasConnectPress(config: Config): boolean {
  return pressed.has(config);
}

/** The connection a press brought has been decided: the next connection is the press's no longer. */
export function consumeConnectPress(config: Config): void {
  pressed.delete(config);
}
