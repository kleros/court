import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { Button } from "react-aria-components";

export interface HeaderTriggerProps {
  /** A plate (chain, account) or a 40 px icon button (the menu button). */
  variant: "plate" | "icon";
  /** The trigger's accessible name, for a trigger that shows no text; without it the trigger is named by its text. */
  label?: string;
  /** What the trigger shows. */
  children: ReactNode;
  /** True while the action it started waits (a network switch): react-aria's pending state, not pressable. */
  isBusy?: boolean;
  /** Not pressable, for a moment the control cannot act in. */
  isDisabled?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A header control that opens a menu or a popover: react-aria's Button, so the MenuTrigger or DialogTrigger around it
 * wires its press, `aria-expanded` and focus return. A plate stands on the ground (light fill, Stroke edge, ink label);
 * an icon button has no fill. Open, a plate takes the PrimaryBlue edge and an icon button the half-white fill.
 */
export function HeaderTrigger({
  variant,
  label,
  children,
  isBusy = false,
  isDisabled = false,
  className,
}: Readonly<HeaderTriggerProps>) {
  return (
    <Button
      aria-label={label}
      isPending={isBusy}
      isDisabled={isDisabled}
      className={cn(
        "text-klerosUIComponentsPrimaryText rounded-base cursor-pointer",
        // The ink focus ring for the keyboard. No `outline-none` beside it: Tailwind's `outline-2` takes its style from
        // `outline-none`, which would hide the ring.
        "data-focus-visible:outline-klerosUIComponentsPrimaryText data-focus-visible:outline-2 data-focus-visible:outline-offset-2",
        "ease-ease motion-safe:transition-colors",
        variant === "plate"
          ? [
              "group bg-klerosUIComponentsLightBlue border-klerosUIComponentsStroke flex h-8.5 items-center gap-2 border px-3",
              "text-sm font-semibold whitespace-nowrap",
              "data-hovered:border-klerosUIComponentsPrimaryBlue aria-expanded:border-klerosUIComponentsPrimaryBlue",
            ]
          : [
              "grid size-10 place-items-center",
              "data-hovered:bg-klerosUIComponentsWhiteBackground/50 aria-expanded:bg-klerosUIComponentsWhiteBackground/50",
            ],
        isBusy && "cursor-progress",
        isDisabled && !isBusy && "cursor-default",
        className,
      )}
    >
      {children}
    </Button>
  );
}
