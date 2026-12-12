import type { ComponentType } from "react";
import { HeaderPopover } from "../HeaderPopover/index.ts";
import { MenuLinks, type MenuLink, type MenuLinkComponentProps } from "../MenuLinks/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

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
        children: <StrokeIcon name="menu" className="text-klerosUIComponentsPrimaryText size-5" />,
      }}
      label="Menu"
      placement="end"
      width="grid"
    >
      {(close) => <MenuLinks links={links} linkAs={linkAs} variant="list" onFollow={close} />}
    </HeaderPopover>
  );
}
