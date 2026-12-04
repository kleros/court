import { cn } from "@kleros/ui-components-library/kit";
import type { ComponentType, ReactNode } from "react";

export interface MenuLink {
  readonly key: string;
  readonly label: string;
  /** The in-app path. */
  readonly to: string;
  /** The open page's item: marked with aria-current="page". */
  readonly current: boolean;
}

/** What the router's link component takes here; src/ui imports no router, so the caller passes its own. */
export interface MenuLinkComponentProps {
  readonly to: string;
  readonly className: string;
  readonly "aria-current"?: "page";
  readonly "aria-label"?: string;
  readonly onClick?: () => void;
  readonly children: ReactNode;
}

export interface MenuLinksProps {
  links: readonly MenuLink[];
  /** The router's Link. */
  linkAs: ComponentType<MenuLinkComponentProps>;
  /** `bar`: the header's row from 900 px; `list`: the rows of the menu button's popover. */
  variant: "bar" | "list";
  /** Called after a link is followed (the popover closes). */
  onFollow?: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

const LABEL = "text-xs font-semibold tracking-widest whitespace-nowrap uppercase font-stretch-125%";
/** The ink focus ring. No `outline-none` beside it: Tailwind's `outline-2` takes its style from `outline-none`. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-klerosUIComponentsPrimaryText";

/** The main menu: one nav named Main with the app's pages, the open page's item selected. */
export function MenuLinks({ links, linkAs: Link, variant, onFollow, className }: Readonly<MenuLinksProps>) {
  return (
    <nav aria-label="Main" className={className}>
      <ul className={variant === "bar" ? "flex items-center gap-1" : "py-1"}>
        {links.map((link) => (
          <li key={link.key}>
            <Link
              to={link.to}
              aria-current={link.current ? "page" : undefined}
              onClick={onFollow}
              className={cn(
                LABEL,
                FOCUS,
                "ease-ease motion-safe:transition-colors",
                variant === "bar"
                  ? [
                      "rounded-base block h-8.5 border px-4 py-2 lg:max-xl:px-3",
                      link.current
                        ? "bg-klerosUIComponentsLightBlue border-klerosUIComponentsStroke"
                        : "hover:bg-klerosUIComponentsWhiteBackground/50 border-transparent",
                    ]
                  : [
                      "flex min-h-12 w-full items-center px-4 py-2 focus-visible:-outline-offset-2",
                      link.current ? "bg-klerosUIComponentsMediumPurple" : "hover:bg-klerosUIComponentsMediumBlue",
                    ],
              )}
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
