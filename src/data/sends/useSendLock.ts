import { useCallback, useSyncExternalStore } from "react";
import { stakeInFlight, type CourtChainId } from "../../core/index.ts";
import { useServices } from "../ServicesProvider.tsx";
import { subscribeSends } from "./outcomes.ts";
import { subscribePeriods } from "./periodOutcomes.ts";
import { isVoteRunning, subscribeVotes } from "./voteOutcomes.ts";

/** The notice while a wallet request for the chain and account is open: the juror answers it in the wallet. */
export const OPEN_REQUEST_NOTICE = "A request is still open in your wallet. Answer or reject it there.";

export interface SendLock {
  /** The send controls it is for are disabled. */
  readonly disabled: boolean;
  /** OPEN_REQUEST_NOTICE while the wallet holds a request for them; none while only a send is in flight. */
  readonly notice?: string;
}

/**
 * The one rule of every send control: disabled while the wallet holds a request for the chain and account (any kind,
 * any page's: the adapter's mark, kept until the wallet answers) or a send of the control's own kind is in flight. The
 * two clear at different times: the wallet's answer clears the mark while core still waits for the receipt.
 * `isSending` is read again on each change `subscribe` reports.
 */
function useLock(
  chainId: number,
  account: string | undefined,
  subscribe: (listener: () => void) => () => void,
  isSending: (account: string) => boolean,
): SendLock {
  const { wallet } = useServices();
  const subscribeBoth = useCallback(
    (listener: () => void) => {
      const stopWallet = wallet.subscribe(listener);
      const stopSends = subscribe(listener);
      return () => {
        stopWallet();
        stopSends();
      };
    },
    [wallet, subscribe],
  );
  const state = useSyncExternalStore(subscribeBoth, () => {
    if (account === undefined) return "free";
    if (wallet.hasOpenRequest(chainId, account)) return "open";
    return isSending(account) ? "busy" : "free";
  });
  return state === "open" ? { disabled: true, notice: OPEN_REQUEST_NOTICE } : { disabled: state === "busy" };
}

/** Hears each stake, token, period and ruling send start and end. */
function subscribeStakeLock(listener: () => void): () => void {
  const stopStakes = subscribeSends(listener);
  const stopPeriods = subscribePeriods(listener);
  return () => {
    stopStakes();
    stopPeriods();
  };
}

/**
 * The lock of the stake, token, period and ruling send controls: every one of the chain and account, by core's lock,
 * which is kept until the send's result.
 */
export function useSendLock(chainId: number, account: string | undefined): SendLock {
  const { stake } = useServices();
  return useLock(chainId, account, subscribeStakeLock, (sender) => stakeInFlight(stake, chainId, sender) !== undefined);
}

/** The lock of the controls that vote in one case. While a vote runs, its own line stands before the notice. */
export function useVoteLock(chainId: CourtChainId, account: `0x${string}` | undefined, disputeId: bigint): SendLock {
  return useLock(
    chainId,
    account,
    subscribeVotes,
    () => account !== undefined && isVoteRunning({ chainId, account, disputeId }),
  );
}
