import { cn } from "@kleros/ui-components-library/kit";
import { forwardRef, type ReactNode } from "react";
import { Button } from "react-aria-components";
import { ARIA_FOCUS_RING } from "../HeaderPopover/index.ts";

export interface TextButtonProps {
  /** The words, with an icon beside them when there is one. */
  children: ReactNode;
  onPress: () => void;
}

/** A button that looks like a card's link, for a press that stays on the page. Its ref is the button, to focus it. */
export const TextButton = forwardRef<HTMLButtonElement, Readonly<TextButtonProps>>(function TextButton(
  { children, onPress },
  ref,
) {
  return (
    <Button
      ref={ref}
      onPress={onPress}
      className={cn(
        "text-klerosUIComponentsPrimaryBlue inline-flex cursor-pointer items-center gap-1 text-sm font-semibold whitespace-nowrap underline-offset-4 data-hovered:underline",
        ARIA_FOCUS_RING,
      )}
    >
      {children}
    </Button>
  );
});
