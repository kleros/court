import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { Dialog, DialogTrigger, Heading, Popover } from "react-aria-components";
import { HeaderTrigger, type HeaderTriggerProps } from "../HeaderTrigger/index.ts";

/** The drawn popover widths: 280 px (the account), and `grid`, which spans the page grid below 640 px and is 240 px
 * from there (the menu). */
type PopoverWidth = "w-70" | "grid";

// Below 640 px: the viewport less its two 16 px gutters, an arbitrary value because the library has no full-width popover.
const WIDTHS: Record<PopoverWidth, string> = {
  "w-70": "w-70 max-sm:max-w-[calc(100vw-2rem)]",
  grid: "w-60 max-sm:w-[calc(100vw-2rem)]",
};

/**
 * The surface every header popover and menu shares: the library's dropdown surface with a PrimaryBlue edge. It opens
 * with the library's scale-in from its top edge, the side that hangs from the trigger, and only for a user who has not
 * asked for reduced motion; it closes at once, as the library's own dropdowns do, so it never outlasts its trigger's
 * next popover.
 */
export const POPOVER_SURFACE = cn(
  "bg-klerosUIComponentsWhiteBackground text-klerosUIComponentsPrimaryText border-klerosUIComponentsPrimaryBlue",
  "rounded-base shadow-default box-border overflow-hidden border outline-none",
  "motion-safe:data-entering:animate-scale-in origin-top",
);

export interface HeaderPopoverProps {
  /** The trigger's look, name and content. */
  trigger: Pick<HeaderTriggerProps, "variant" | "label" | "children" | "className">;
  /** The popover's title, shown at its top and naming it. */
  title?: string;
  /** The popover's accessible name when it shows no title. */
  label?: string;
  /** Edges together with the trigger's: left (`start`) or right (`end`). */
  placement: "start" | "end";
  width: PopoverWidth;
  /** The popover's content; a function gets `close`, for content that closes it (a followed link). */
  children: ReactNode | ((close: () => void) => ReactNode);
}

/**
 * A header trigger and the small panel it opens 4 px under it, with no scrim: react-aria's DialogTrigger and Popover.
 * The panel closes on Escape, a press outside it and a second press of its trigger, and focus returns to the trigger.
 * One open at a time: opening another moves focus out, which closes this one.
 */
export function HeaderPopover({ trigger, title, label, placement, width, children }: Readonly<HeaderPopoverProps>) {
  return (
    <DialogTrigger>
      <HeaderTrigger {...trigger} />
      <Popover
        placement={placement === "start" ? "bottom start" : "bottom end"}
        offset={4}
        containerPadding={16}
        className={cn(POPOVER_SURFACE, WIDTHS[width])}
      >
        <Dialog aria-label={title === undefined ? label : undefined} className="outline-none">
          {({ close }) => (
            <>
              {title !== undefined && (
                <Heading slot="title" className="px-4 pt-4 text-base font-semibold">
                  {title}
                </Heading>
              )}
              {typeof children === "function" ? children(close) : children}
            </>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
