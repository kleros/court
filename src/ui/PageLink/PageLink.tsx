import { cn } from "@kleros/ui-components-library/kit";
import type { ComponentType, ReactNode } from "react";
import { OUTLINED_LINK } from "../../safe-content/index.ts";
import { CARD_LINK } from "../classes.ts";
import { StrokeIcon, type StrokeIconProps } from "../StrokeIcon/index.ts";

/** What the router's link component takes here; src/ui imports no router, so the caller passes its own. */
export interface PageLinkComponentProps {
  readonly to: string;
  readonly className: string;
  readonly "aria-label"?: string;
  readonly onClick?: () => void;
  readonly children: ReactNode;
}

export interface PageLinkProps {
  /** The in-app path. */
  to: string;
  /** The link's words. */
  children: string;
  /** Its accessible name when the words alone do not say where it goes ("Court Details" of which court). */
  "aria-label"?: string;
  /** The router's Link: a real link, so it opens in a new tab like any link, and Back returns. */
  linkAs: ComponentType<PageLinkComponentProps>;
  /**
   * `card`: a link on a card ("Court Details"); `back`: the way back from a page, with a chevron, 40 px high;
   * `outlined`: a link that looks like a small secondary Button.
   */
  variant: "card" | "back" | "outlined";
  /** An icon before the words. */
  icon?: StrokeIconProps["name"];
  /** Extra classes, merged last. */
  className?: string;
}

/** An in-app link in the link colour, on a card's white ground only (never on the page's ground). */
export function PageLink({ to, children, linkAs: Link, variant, icon, className, ...rest }: Readonly<PageLinkProps>) {
  return (
    <Link
      to={to}
      aria-label={rest["aria-label"]}
      className={cn(
        variant === "outlined" ? OUTLINED_LINK : CARD_LINK,
        variant === "card" && "inline-block",
        variant === "back" && "inline-flex min-h-10 items-center gap-1 whitespace-nowrap",
        className,
      )}
    >
      {variant === "back" && <StrokeIcon name="back" className="size-3" />}
      {icon !== undefined && <StrokeIcon name={icon} className="size-4" />}
      {children}
    </Link>
  );
}
