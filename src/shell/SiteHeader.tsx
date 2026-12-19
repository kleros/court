import type { ReactNode } from "react";
import { cn } from "../ui/index.ts";
import { useMediaQuery } from "./useMediaQuery.ts";

interface SiteHeaderProps {
  /** The brand: the logo as a link home. */
  logo: ReactNode;
  /** The menu links, shown in the header from 900 px. */
  nav: ReactNode;
  chain: ReactNode;
  /** The account plate, or Connect without a wallet. */
  account: ReactNode;
  /** The notification-settings trigger's place, between the account and the theme button; empty until it exists. */
  mail?: ReactNode;
  theme: ReactNode;
  /** The menu button, below 900 px. */
  menu: ReactNode;
}

/**
 * Below 40rem (640 px at the default font size) each plate gets half the row: the slot takes the share and the control
 * fills it, so a plate's own padding and edge do not make it wider than Connect beside it.
 */
const PLATE_SLOT = cn("flex max-sm:min-w-0 max-sm:flex-1 max-sm:*:w-full");

/**
 * Tailwind's `sm`, the width from which the tray is one row. In rem as Tailwind writes it, so the group order switches
 * where the CSS layout does at any default font size.
 */
const SM_UP = "(min-width: 40rem)";

/**
 * The keyboard meets the controls in the order drawn: from 40rem chain, account, mail, theme, menu; below it mail,
 * theme, menu, then chain and account.
 */
export function SiteHeader({ logo, nav, chain, account, mail, theme, menu }: Readonly<SiteHeaderProps>) {
  // The two groups keep their keys when reordered, so a resize moves them without remounting and a popover or menu
  // open across it stays open.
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
    <header className="relative h-24 sm:h-18">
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
