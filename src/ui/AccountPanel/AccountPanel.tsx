import { Button } from "@kleros/ui-components-library";
import { cn, shortenAddress } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { Identicon } from "../Identicon/index.ts";

export interface AccountRowProps {
  label: string;
  children: ReactNode;
}

/**
 * One fact of the account, a list of its own so a failed read can take a row's place with no list around it: the label
 * left, the value right, or under the label when the two do not fit on one line.
 */
export function AccountRow({ label, children }: Readonly<AccountRowProps>) {
  return (
    <dl className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <dt className="text-klerosUIComponentsSecondaryText">{label}</dt>
      <dd className="inline-flex min-w-0 items-center gap-2 font-semibold">{children}</dd>
    </dl>
  );
}

export interface AccountPanelProps {
  /** The connected account. */
  address: string;
  /** What follows the address, at the panel's full width: the balance rows, a failed read's block, or why none shows. */
  children?: ReactNode;
  onDisconnect: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The account popover's body: the address with its picture, the balance rows and a full-width Disconnect. The address
 * is plain text: the explorer link waits for a library link without the outside-link arrow.
 */
export function AccountPanel({ address, children, onDisconnect, className }: Readonly<AccountPanelProps>) {
  return (
    <div className={cn("grid gap-3 px-4 pt-3 pb-4 text-sm", className)}>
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
