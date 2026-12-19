import type { Connector } from "wagmi";
import type { GetAccountReturnType } from "wagmi/actions";

export interface WalletConnection {
  /** EIP-55, as wagmi reports it. */
  readonly address: `0x${string}`;
  /** The chain in wagmi's state; a send reads the connector's own chain instead. */
  readonly chainId: number;
  readonly connector: Connector;
}

/**
 * The connected wallet in one wagmi account read, or undefined: the one rule for every caller, applied to the read it
 * already has (getAccount at a call, or the account a component renders with). A connection counts once wagmi has
 * restored it, even while its reconnect still checks the other installed wallets, which can take many seconds. While
 * wagmi has only read the connection back from storage, its connector is a stored stub without methods, and that does
 * not count: nothing could be asked of it yet.
 */
export function walletConnection(
  account: Pick<GetAccountReturnType, "status" | "address" | "chainId" | "connector">,
): WalletConnection | undefined {
  const { status, address, chainId, connector } = account;
  if (address === undefined || chainId === undefined || connector === undefined) return undefined;
  const restored = typeof connector.getAccounts === "function" || typeof connector.getChainId === "function";
  return status === "connected" || restored ? { address, chainId, connector } : undefined;
}
