import type { ReactNode } from "react";
import { AccountRow, Button, Identicon, shortenAddress } from "../ui/index.ts";

interface AccountPanelProps {
  /** The connected account. */
  address: string;
  /** What follows the address, at the panel's full width: the balance rows, or why none shows. */
  children?: ReactNode;
  onDisconnect: () => void;
}

/** The address is plain text: the explorer link waits for a library link without the outside-link arrow. */
export function AccountPanel({ address, children, onDisconnect }: Readonly<AccountPanelProps>) {
  return (
    <div className="grid gap-3 px-4 pt-3 pb-4 text-sm">
      <div className="grid gap-2">
        <AccountRow label="Address">
          <Identicon address={address} />
          <span className="tabular-nums font-stretch-112%">{shortenAddress(address)}</span>
        </AccountRow>
        {children}
      </div>
      <Button variant="secondary" small text="Disconnect" onPress={onDisconnect} className="w-full" />
    </div>
  );
}
