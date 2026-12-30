import { cn } from "@kleros/ui-components-library/kit";
import type { ComponentType, ReactNode } from "react";
import { LINK_FOCUS_RING } from "../classes.ts";
import type { PageLinkComponentProps } from "../PageLink/index.ts";

export interface CardRowProps {
  children: ReactNode;
  /** What stands at the row's right end, or under the content when both do not fit side by side. */
  end?: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/** One row of a card whose `rows` reach its edges. */
export function CardRow({ children, end, className }: Readonly<CardRowProps>) {
  return (
    <div
      className={cn(
        "has-[a]:hover:bg-klerosUIComponentsMediumBlue relative px-4 py-3 wrap-anywhere sm:px-6",
        end !== undefined && "flex flex-wrap items-center justify-between gap-x-4 gap-y-1",
        className,
      )}
    >
      {end === undefined ? (
        children
      ) : (
        <>
          <div className="min-w-0">{children}</div>
          {end}
        </>
      )}
    </div>
  );
}

interface CardRowLinkProps {
  /** The in-app path. */
  to: string;
  /** The link's words. */
  children: ReactNode;
  /** The router's Link: a real link, so it opens in a new tab like any link, and Back returns. */
  linkAs: ComponentType<PageLinkComponentProps>;
  /** Its accessible name when the words alone do not say where it goes. */
  "aria-label"?: string;
  /** Called when the link is clicked, before it opens. */
  onClick?: () => void;
}

/** The link of a CardRow, on a part of its text. The whole row is its target, but for a library Button after it. */
export function CardRowLink({ linkAs: Link, ...link }: Readonly<CardRowLinkProps>) {
  return <Link {...link} className={cn("after:absolute after:inset-0", LINK_FOCUS_RING)} />;
}
