import { useCallback, useSyncExternalStore } from "react";
import { stakeInFlight } from "../../core/index.ts";
import { useServices } from "../ServicesProvider.tsx";
import { subscribeSends } from "./outcomes.ts";

/** The notice while a wallet request for the chain and account is open: the juror answers it in the wallet. */
export const OPEN_REQUEST_NOTICE = "A request is still open in your wallet. Answer or reject it there.";

export interface SendLock {
  /** The stake family's send controls for this chain and account are disabled. */
  readonly disabled: boolean;
  /** OPEN_REQUEST_NOTICE while the wallet holds a request for them; none while only a send is in flight. */
  readonly notice?: string;
}

/**
 * The one rule of every stake-family send control: disabled while the wallet holds a request for the chain and
 * account (any kind, any page's: the adapter's mark, kept until the wallet answers) or a send for them is in flight
 * (core's lock, kept until its result). The two clear at different times: the wallet's answer clears the mark while
 * core still waits for the receipt. The mark is read on its own changes, core's lock on the sends' entries, which
 * change when a send starts and when it ends.
 */
export function useSendLock(chainId: number, account: string | undefined): SendLock {
  const { wallet, stake } = useServices();
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopWallet = wallet.subscribe(listener);
      const stopSends = subscribeSends(listener);
      return () => {
        stopWallet();
        stopSends();
      };
    },
    [wallet],
  );
  const state = useSyncExternalStore(subscribe, () => {
    if (account === undefined) return "free";
    if (wallet.hasOpenRequest(chainId, account)) return "open";
    return stakeInFlight(stake, chainId, account) === undefined ? "free" : "busy";
  });
  return state === "open" ? { disabled: true, notice: OPEN_REQUEST_NOTICE } : { disabled: state === "busy" };
}
