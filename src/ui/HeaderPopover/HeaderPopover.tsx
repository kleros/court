import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { Button, Dialog, DialogTrigger, Heading, Popover } from "react-aria-components";

/** The drawn popover widths: 280 px (the account), 320 px (notification settings) and `grid`, 240 px (the menu). The
 * 320 px and `grid` ones span the page grid below 640 px. */
type PopoverWidth = "w-70" | "w-80" | "grid";

// Below 640 px: the viewport less its two 16 px gutters, an arbitrary value because the library has no full-width popover.
const PHONE_GRID_WIDTH = "max-sm:w-[calc(100vw-2rem)]";

const WIDTHS: Record<PopoverWidth, string> = {
  "w-70": "w-70 max-sm:max-w-[calc(100vw-2rem)]",
  "w-80": cn("w-80", PHONE_GRID_WIDTH),
  grid: cn("w-60", PHONE_GRID_WIDTH),
};

/**
 * The surface every header popover and menu shares: the library's dropdown surface with a PrimaryBlue edge. It opens
 * with the library's scale-in from its top edge, the side that hangs from the trigger, and only for a user who has not
 * asked for reduced motion; it closes at once, as the library's own dropdowns do, so it never outlasts its trigger's
 * next popover. react-aria caps its height at the viewport, so it scrolls down past that height, never sideways.
 */
export const POPOVER_SURFACE = cn(
  "bg-klerosUIComponentsWhiteBackground text-klerosUIComponentsPrimaryText border-klerosUIComponentsPrimaryBlue",
  "rounded-base shadow-default box-border overflow-x-hidden overflow-y-auto border outline-none",
  "motion-safe:data-entering:animate-scale-in origin-top",
);

/**
 * The ink focus ring of a react-aria control, which marks keyboard focus with `data-focus-visible`. No `outline-none`
 * beside it: Tailwind's `outline-2` takes its style from `outline-none`, which would hide the ring.
 */
export const ARIA_FOCUS_RING = cn(
  "data-focus-visible:outline-klerosUIComponentsPrimaryText data-focus-visible:outline-2 data-focus-visible:outline-offset-2",
);

/**
 * The classes every header trigger starts from. The trigger must be react-aria's Button: these classes and the plate's
 * key on its state attributes, and the MenuTrigger or DialogTrigger around it wires its press and focus return.
 */
export const HEADER_TRIGGER = cn(
  "text-klerosUIComponentsPrimaryText rounded-base cursor-pointer",
  ARIA_FOCUS_RING,
  "ease-ease motion-safe:transition-colors",
);

/** The ink and size of an icon in a header trigger. */
export const HEADER_ICON = "text-klerosUIComponentsPrimaryText size-5";

export const HEADER_PLATE = cn(
  "group bg-klerosUIComponentsLightBlue border-klerosUIComponentsStroke flex h-8.5 items-center gap-2 border px-3",
  "text-sm font-semibold whitespace-nowrap",
  "data-hovered:border-klerosUIComponentsPrimaryBlue aria-expanded:border-klerosUIComponentsPrimaryBlue",
);

export interface HeaderPopoverProps {
  /** The trigger's look, name and content. */
  trigger: {
    /** A plate or a 40 px icon button. */
    readonly variant: "plate" | "icon";
    /** The trigger's accessible name, for a trigger that shows no text; without it the trigger is named by its text. */
    readonly label?: string;
    /** What the trigger shows. */
    readonly children: ReactNode;
    /** Extra classes, merged last. */
    readonly className?: string;
  };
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
      <Button
        aria-label={trigger.label}
        className={cn(
          HEADER_TRIGGER,
          trigger.variant === "plate"
            ? HEADER_PLATE
            : [
                "grid size-10 place-items-center",
                "data-hovered:bg-klerosUIComponentsWhiteBackground/50 aria-expanded:bg-klerosUIComponentsWhiteBackground/50",
              ],
          trigger.className,
        )}
      >
        {trigger.children}
      </Button>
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
