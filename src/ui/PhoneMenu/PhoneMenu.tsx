import type { ComponentType } from "react";
import { HeaderPopover } from "../HeaderPopover/index.ts";
import { MenuLinks, type MenuLink, type MenuLinkComponentProps } from "../MenuLinks/index.ts";

export interface PhoneMenuProps {
  /** The same links the header shows from 900 px. */
  links: readonly MenuLink[];
  /** The router's Link. */
  linkAs: ComponentType<MenuLinkComponentProps>;
}

/**
 * The menu button below 900 px and its popover with the main menu's links: 240 px under the button from 640 px, the
 * grid's width below it. Following a link closes it.
 */
export function PhoneMenu({ links, linkAs }: Readonly<PhoneMenuProps>) {
  return (
    <HeaderPopover
      trigger={{
        variant: "icon",
        label: "Open menu",
        children: (
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
            className="stroke-klerosUIComponentsPrimaryText size-5 fill-none"
            strokeWidth="1.6"
            strokeLinecap="round"
          >
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        ),
      }}
      label="Menu"
      placement="end"
      width="grid"
    >
      {(close) => <MenuLinks links={links} linkAs={linkAs} variant="list" onFollow={close} />}
    </HeaderPopover>
  );
}
