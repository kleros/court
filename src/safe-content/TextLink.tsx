import { cn } from "@kleros/ui-components-library/kit";
import { createContext, useContext, type ComponentType, type MouseEvent, type ReactNode } from "react";
import { linkTarget } from "./linkTarget.ts";

/** What the page's link policy gets for a link that leaves the court. */
export interface LeavingLinkProps {
  /** The parsed address (http, https, mailto or tel, on another origin). */
  readonly href: string;
  /** The link's words, or a picture it wraps. */
  readonly children: ReactNode;
  /** The title the text gives the link, shown when it is hovered. */
  readonly title?: string;
  /** The link's look, whatever its press does. */
  readonly className: string;
  /** The icon the page draws before the words. */
  readonly icon?: "image";
}

/** How the links of one text open: the page's two hooks. */
export interface TextLinks {
  /** Shows a path of the app (path, search and fragment) in the same tab, through the router. */
  readonly onNavigate: (to: string) => void;
  /** Draws a link that leaves the court: the page's policy decides whether it opens directly or warns first. */
  readonly LeavingLink: ComponentType<LeavingLinkProps>;
}

export const TextLinksContext = createContext<TextLinks | undefined>(undefined);

/** Links in creator text: the link token, underlined, no arrow, a thicker line on hover, the focus ring on the glyphs. */
const TEXT_LINK_CLASS = cn(
  "text-klerosUIComponentsPrimaryBlue underline decoration-1 underline-offset-4 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-klerosUIComponentsPrimaryBlue",
);

/** A press the router takes: the main button with no key that asks the browser for another tab or window. */
function isPlainPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * One link of creator text, judged by linkTarget against the page's address at the moment it is drawn: a path of the
 * app is a link that the router shows in the same tab; one that leaves goes to the page's LeavingLink; any other is its
 * words as text, with no target.
 */
export function TextLink({
  href,
  title,
  icon,
  className = TEXT_LINK_CLASS,
  children,
}: {
  readonly href: unknown;
  readonly title?: string;
  readonly icon?: LeavingLinkProps["icon"];
  /** A look of its own, in place of the look of a link in the text. */
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const links = useContext(TextLinksContext);
  const target = linkTarget(href, window.location.href);
  if (links === undefined || target.kind === "text") return <>{children}</>;
  if (target.kind === "leave")
    return (
      <links.LeavingLink href={target.href} className={className} title={title} icon={icon}>
        {children}
      </links.LeavingLink>
    );
  return (
    <a
      href={target.to}
      className={className}
      title={title}
      onClick={(event) => {
        if (event.defaultPrevented || !isPlainPress(event)) return;
        event.preventDefault();
        links.onNavigate(target.to);
      }}
    >
      {children}
    </a>
  );
}
