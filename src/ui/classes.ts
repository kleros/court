import { cn } from "@kleros/ui-components-library/kit";

/**
 * Passed to the kit Page of every screen, which also passes `gap={4}`: the screen's own top and bottom padding in
 * place of the Page's, the 16 px gutter kept at every width (the Page widens it from 900 px), and a 24 px gap from
 * 900 px.
 */
export const SCREEN_PAGE = cn("pt-2 pb-6 lg:gap-6 lg:px-4 lg:pt-6 lg:pb-12");

export const CAPS_LABEL = cn("text-xs font-semibold tracking-widest uppercase font-stretch-125%");

/**
 * A library Button's label passed as its children, so the whole label shows, wrapping inside the button, never cut: the
 * stock label never wraps (whitespace-pre). As children it also keeps the Button's name while it is loading.
 */
export const BUTTON_LABEL = cn("block leading-snug whitespace-normal wrap-anywhere");

/**
 * The ink focus ring of a native link. No `outline-none` beside it: Tailwind's `outline-2` takes its style from
 * `outline-none`, which would hide the ring.
 */
export const LINK_FOCUS_RING = cn(
  "focus-visible:outline-klerosUIComponentsPrimaryText focus-visible:outline-2 focus-visible:outline-offset-2",
);

/** A link in the link colour, on a card's white ground only (never on the page's ground). */
export const CARD_LINK = cn(
  "text-klerosUIComponentsPrimaryBlue text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-klerosUIComponentsPrimaryBlue",
);
