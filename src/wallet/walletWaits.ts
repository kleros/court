import { useEffect } from "react";
import type { Wallet } from "./setup.ts";
import { useWallet } from "./useWallet.ts";

/** Per wagmi config, so per document: the wallet state has settled once, which ends wagmi's check at load. */
const settledOnce = new WeakSet<Wallet["config"]>();

/**
 * True while Connect and the header's chain menu wait: while wagmi restores a remembered connection, which the page
 * would follow, and during wagmi's check of the installed wallets at load, which may bring one and at whose end routing
 * stores the URL's chain for a visit without a wallet. A connection the user starts later does not count, since it may
 * never answer (a pairing waits until it expires).
 */
export function useWalletWaits(config: Wallet["config"]): boolean {
  const state = useWallet();
  const settled = state.kind === "connected" || (state.kind === "none" && state.settled);
  useEffect(() => {
    if (settled) settledOnce.add(config);
  }, [settled, config]);
  return state.kind === "restoring" || (!settled && !settledOnce.has(config));
}
