import { cn } from "@kleros/ui-components-library/kit";
import type { ComponentType, ReactNode } from "react";
import { StrokeIcon } from "../StrokeIcon/index.ts";

/** What the router's link component takes here; src/ui imports no router, so the caller passes its own. */
export interface PageLinkComponentProps {
  readonly to: string;
  readonly className: string;
  readonly "aria-label"?: string;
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
  /** `card`: a link on a card ("Court Details"); `back`: the way back from a page, with a chevron, 40 px high. */
  variant: "card" | "back";
  /** Extra classes, merged last. */
  className?: string;
}

const LINK =
  "text-klerosUIComponentsPrimaryBlue text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-klerosUIComponentsPrimaryBlue";

/** An in-app link in the link colour, on a card's white ground only (never on the page's ground). */
export function PageLink({ to, children, linkAs: Link, variant, className, ...rest }: Readonly<PageLinkProps>) {
  return (
    <Link
      to={to}
      aria-label={rest["aria-label"]}
      className={cn(
        LINK,
        variant === "back" ? "inline-flex min-h-10 items-center gap-1 whitespace-nowrap" : "inline-block",
        className,
      )}
    >
      {variant === "back" && <StrokeIcon name="back" className="size-3" />}
      {children}
    </Link>
  );
}
