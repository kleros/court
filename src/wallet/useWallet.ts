import { useEffect } from "react";
import { useAccount, useConfig, type Config } from "wagmi";
import { walletConnection } from "./connection.ts";

/** The wallet as the app's screens read it. */
export type WalletState =
  | {
      readonly kind: "connected";
      readonly address: `0x${string}`;
      /** The wallet's chain; undefined when the connection has not named a usable chain (an unknown network). */
      readonly chainId: number | undefined;
    }
  /** wagmi is restoring a connection it remembered from an earlier visit. */
  | { readonly kind: "restoring" }
  /**
   * No wallet. `settled` is false while wagmi checks the installed wallets at load or a connection is being made, so a
   * wallet may still appear; true once wagmi reports none.
   */
  | { readonly kind: "none"; readonly settled: boolean };

/** A wallet's chain is a positive integer; wallets have sent "0x", "" and "0x0" as a chain, which name none. */
function isChainNumber(chainId: number): boolean {
  return Number.isSafeInteger(chainId) && chainId > 0;
}

/**
 * The last usable chain of each wagmi config's connection, shared so every screen reads the same chain: a later
 * unusable chain on that connection is ignored, a connection whose first chain is unusable is on an unknown network,
 * and a disconnect forgets it. Written after a screen showed a usable chain, read by the renders after it.
 */
const lastUsableChain = new WeakMap<Config, { readonly uid: string; readonly chainId: number }>();

/** The wallet of the WagmiProvider above, from wagmi's account by the app's connection rule (walletConnection). */
export function useWallet(): WalletState {
  const config = useConfig();
  const account = useAccount();
  const connection = walletConnection(account);
  const uid = connection?.connector.uid;
  const usableChain = connection !== undefined && isChainNumber(connection.chainId) ? connection.chainId : undefined;
  useEffect(() => {
    if (uid === undefined) lastUsableChain.delete(config);
    else if (usableChain !== undefined) lastUsableChain.set(config, { uid, chainId: usableChain });
  }, [config, uid, usableChain]);
  if (connection === undefined)
    return account.status === "reconnecting"
      ? { kind: "restoring" }
      : { kind: "none", settled: account.status === "disconnected" };
  const last = lastUsableChain.get(config);
  return {
    kind: "connected",
    address: connection.address,
    chainId: usableChain ?? (last?.uid === connection.connector.uid ? last.chainId : undefined),
  };
}
