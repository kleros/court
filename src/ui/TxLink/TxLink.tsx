import { cn, ExternalLink, shortenAddress } from "@kleros/ui-components-library/kit";
import { explorerTransactionUrl, type CourtChainId } from "../../core/index.ts";

export interface TxLinkProps {
  /** The chain the transaction was sent on: the link goes to that chain's explorer. */
  chainId: CourtChainId;
  /** The transaction hash as the wallet answered it; only 0x and 64 hex digits make a link. */
  hash: string;
  /** Extra classes, merged last (a toast sets its own text colour). */
  className?: string;
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * A transaction as its short hash, a link to the transaction on its chain's explorer, opened in a new tab with no
 * referrer. The kit link's trailing arrow is hidden. Nothing for an answer that is not a transaction hash, because
 * some wallets answer with an id of their own that no explorer knows.
 */
export function TxLink({ chainId, hash, className }: Readonly<TxLinkProps>) {
  if (!TX_HASH.test(hash)) return null;
  return (
    <ExternalLink
      href={explorerTransactionUrl(chainId, hash)}
      className={cn("tabular-nums underline [&>span:last-child]:hidden", className)}
    >
      {shortenAddress(hash)}
    </ExternalLink>
  );
}
