import { cn, ExternalLink, shortenAddress } from "@kleros/ui-components-library/kit";
import { explorerTransactionUrl, type CourtChainId } from "../../core/index.ts";

export interface TransactionLineProps {
  /** The chain the transaction was sent on. */
  chainId: CourtChainId;
  /** The transaction hash as the wallet answered it. */
  hash: string;
  /** Extra classes for the link, merged last (a toast sets its own text colour). */
  className?: string;
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/** True only for 0x and 64 hex digits, the shape of a transaction hash. It checks the shape only. */
export function isTxHash(value: string): boolean {
  return TX_HASH.test(value);
}

/**
 * "Transaction" and the transaction's link. Nothing for an answer not shaped like a transaction hash, because some
 * wallets answer with an id of their own that no explorer knows, and the label must never stand alone.
 */
export function TransactionLine({ chainId, hash, className }: Readonly<TransactionLineProps>) {
  if (!isTxHash(hash)) return null;
  return (
    <>
      {"Transaction "}
      <ExternalLink
        href={explorerTransactionUrl(chainId, hash)}
        // The kit link's trailing arrow (its last span) is hidden.
        className={cn("tabular-nums underline [&>span:last-child]:hidden", className)}
      >
        {shortenAddress(hash)}
      </ExternalLink>
    </>
  );
}
