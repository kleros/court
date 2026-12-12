import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { useMediaQuery } from "./useMediaQuery.ts";

export interface SiteHeaderProps {
  /** The brand: the logo as a link home. */
  logo: ReactNode;
  /** The menu links, shown in the header from 900 px. */
  nav: ReactNode;
  /** The chain plate. */
  chain: ReactNode;
  /** The account plate, or Connect without a wallet. */
  account: ReactNode;
  /** The notification-settings trigger's place, between the account and the theme button; empty until it exists. */
  mail?: ReactNode;
  /** The theme button. */
  theme: ReactNode;
  /** The menu button, below 900 px. */
  menu: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * Below 40rem (640 px at the default font size) each plate gets half the row: the slot takes the share and the control
 * fills it, so a plate's own padding and edge do not make it wider than Connect beside it.
 */
const PLATE_SLOT = "flex max-sm:min-w-0 max-sm:flex-1 max-sm:*:w-full";

/**
 * Tailwind's `sm`, the width from which the tray is one row. In rem as Tailwind writes it, so the group order switches
 * where the CSS layout does at any default font size.
 */
const SM_UP = "(min-width: 40rem)";

/**
 * The header on the page grid. From 900 px one row: logo, menu links, then the tray (chain, account or Connect, mail,
 * theme). From 40rem (640 px at the default font size) one row, the links in the menu button's popover. Below it two
 * rows: the logo and the icons, then the chain plate and the account or Connect at equal width. The keyboard meets the
 * controls in the order drawn: from 40rem chain, account, mail, theme, menu; below it mail, theme, menu, then chain and
 * account.
 */
export function SiteHeader({ logo, nav, chain, account, mail, theme, menu, className }: Readonly<SiteHeaderProps>) {
  // The two groups are reordered, never rendered again, so a popover or menu open across a resize stays open.
  const wide = useMediaQuery(SM_UP);
  const plates = (
    <div key="plates" className="flex h-12 items-start gap-2 max-sm:basis-full sm:h-auto sm:items-center">
      <div className={PLATE_SLOT}>{chain}</div>
      <div className={PLATE_SLOT}>{account}</div>
    </div>
  );
  const icons = (
    <div key="icons" className="-mr-2 flex h-12 items-center sm:h-auto">
      {mail}
      {theme}
      <div className="lg:hidden">{menu}</div>
    </div>
  );
  return (
    <header className={cn("relative h-24 sm:h-18", className)}>
      <div className="mx-auto flex h-full w-full max-w-6xl flex-wrap content-start items-center px-4 sm:flex-nowrap sm:content-center sm:gap-4">
        <div className="flex h-12 min-w-0 flex-1 items-center sm:h-auto">{logo}</div>
        <div className="hidden lg:block">{nav}</div>
        <div className="max-sm:contents sm:flex sm:flex-1 sm:items-center sm:justify-end sm:gap-2">
          {wide ? [plates, icons] : [icons, plates]}
        </div>
      </div>
    </header>
  );
}
