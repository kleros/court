import { useQuery } from "@tanstack/react-query";
import { isContractWallet, readClient, readPnkBalance, type CourtChainId } from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { queryKey } from "./queryKeys.ts";
import { sectionData, type SectionData } from "./sectionData.ts";

/**
 * `read`'s answer, unless the read was cancelled first. Taking the query's signal is what makes TanStack cancel a read
 * that no view shows any more (its query cancellation): the answer of a read begun for an account or chain the user
 * left is dropped, and a return to that subject starts a new read instead of joining the old one. Core's reads take no
 * signal, so the request itself runs to its end.
 */
async function unlessCancelled<T>(signal: AbortSignal, read: Promise<T>): Promise<T> {
  const answer = await read;
  signal.throwIfAborted();
  return answer;
}

/** The account's balance in the chain's native currency, on the court's read RPC. */
export function useNativeBalance(
  chainId: CourtChainId,
  account: `0x${string}`,
  errorTitle: string,
): SectionData<bigint> {
  const query = useQuery({
    queryKey: queryKey("native-balance", chainId, account),
    queryFn: ({ signal }) => unlessCancelled(signal, readClient(courtConfig, chainId).getBalance({ address: account })),
  });
  return sectionData(query, errorTitle);
}

/** The account's balance of the token the chain stakes (PNK, or stPNK on Gnosis and Chiado). */
export function usePnkBalance(chainId: CourtChainId, account: `0x${string}`, errorTitle: string): SectionData<bigint> {
  const query = useQuery({
    queryKey: queryKey("pnk-balance", chainId, account),
    queryFn: ({ signal }) => unlessCancelled(signal, readPnkBalance(courtConfig, chainId, account)),
  });
  return sectionData(query, errorTitle);
}

/**
 * Whether the account is a contract wallet on the chain (core's rule: a failed read counts as not one). Read again each
 * time a view of the account mounts, so a failed read is not kept as the answer.
 */
export function useContractWallet(chainId: CourtChainId, account: `0x${string}`): boolean {
  const { data } = useQuery({
    queryKey: queryKey("contract-wallet", chainId, account),
    queryFn: ({ signal }) => unlessCancelled(signal, isContractWallet(courtConfig, chainId, account)),
  });
  return data === true;
}
