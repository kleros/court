import type { CourtChainId } from "../../core/index.ts";
import { isTxHash, TxLink } from "../TxLink/index.ts";

export interface TransactionLineProps {
  /** The chain the transaction was sent on. */
  chainId: CourtChainId;
  /** The transaction hash as the wallet answered it. */
  hash: string;
  /** Extra classes for the link, merged last (a toast sets its own text colour). */
  className?: string;
}

/**
 * "Transaction" and the transaction's link. Nothing for an answer not shaped like a transaction hash, because
 * TxLink shows nothing then and the label must never stand alone.
 */
export function TransactionLine({ chainId, hash, className }: Readonly<TransactionLineProps>) {
  if (!isTxHash(hash)) return null;
  return (
    <>
      {"Transaction "}
      <TxLink chainId={chainId} hash={hash} className={className} />
    </>
  );
}
