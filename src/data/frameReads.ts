import { useQuery } from "@tanstack/react-query";
import { isContractWallet, readClient, readPnkBalance, type CourtChainId } from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { queryKey } from "./queryKeys.ts";
import { LIVE, readableAccount, unlessCancelled } from "./readRules.ts";
import { sectionData, type SectionData } from "./sectionData.ts";

/**
 * The account's balance in the chain's native currency, on the court's read RPC; live; no read without an account or
 * for the zero address.
 */
export function useNativeBalance(
  chainId: CourtChainId,
  subject: `0x${string}` | undefined,
  errorTitle: string,
): SectionData<bigint> {
  const account = readableAccount(subject);
  const query = useQuery({
    queryKey: queryKey("native-balance", chainId, account),
    queryFn: ({ signal }) =>
      unlessCancelled(signal, readClient(courtConfig, chainId).getBalance({ address: account as `0x${string}` })),
    enabled: account !== undefined,
    ...LIVE,
  });
  return sectionData(query, errorTitle);
}

/**
 * The account's balance of the token the chain stakes (PNK, or stPNK on Gnosis and Chiado); live; no read without an
 * account or for the zero address.
 */
export function usePnkBalance(
  chainId: CourtChainId,
  subject: `0x${string}` | undefined,
  errorTitle: string,
): SectionData<bigint> {
  const account = readableAccount(subject);
  const query = useQuery({
    queryKey: queryKey("pnk-balance", chainId, account),
    queryFn: ({ signal }) => unlessCancelled(signal, readPnkBalance(courtConfig, chainId, account as `0x${string}`)),
    enabled: account !== undefined,
    ...LIVE,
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
