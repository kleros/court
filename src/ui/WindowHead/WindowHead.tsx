import { Button } from "@kleros/ui-components-library";
import { cn, Skeleton } from "@kleros/ui-components-library/kit";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { FacetTab } from "../FacetTab/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface WindowHeadProps {
  /** The window's 24 px stroke icon, in the tab. */
  icon: ReactNode;
  /** The window's title (h2). */
  title: ReactNode;
  /** A name in the title is still loading: a Skeleton follows the title. */
  titlePending?: boolean;
  /** Closes the window: the icon-only X ("Close") in the head's top right. No X without it. */
  onClose?: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * After every render of the window: when the control that had focus was disabled or removed (a press that starts a
 * send, a result that replaces the buttons, a result's own Close), the browser leaves focus on the page body, outside
 * the window, where Escape no longer reaches it and Tab can reach the page behind. The window then takes it, as
 * react-aria gives it at the open. The head runs it because every window renders one head inside its dialog.
 */
function useFocusKeptIn(inside: RefObject<HTMLElement>) {
  useLayoutEffect(() => {
    const dialog = inside.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
    const active = document.activeElement;
    if (dialog === null) return;
    if (active === null || active === document.body || (dialog.contains(active) && active.matches(":disabled")))
      dialog.focus({ preventScroll: true });
  });
}

/**
 * The head of a window. SectionBar draws the same bar for a card's sections; a window's title can hold a loading name
 * and leaves room for the X. It keeps focus in the window when the control that had it is disabled or removed
 * (useFocusKeptIn).
 */
export function WindowHead({ icon, title, titlePending = false, onClose, className }: Readonly<WindowHeadProps>) {
  const head = useRef<HTMLDivElement>(null);
  useFocusKeptIn(head);
  return (
    <div
      ref={head}
      className={cn(
        "border-klerosUIComponentsStroke @container relative flex min-h-10 flex-wrap items-stretch gap-x-2 border-b sm:min-h-14",
        className,
      )}
    >
      <FacetTab icon={icon} variant="head" className="self-start" />
      <h2
        className={cn(
          // With large text on a phone there is no room beside the tab and the X, so the title stands under them.
          "min-w-0 flex-1 self-center py-2 text-lg font-semibold sm:py-3 @max-3xs:basis-full @max-3xs:px-4",
          onClose === undefined ? "pr-4 sm:pr-6" : "pr-12 sm:pr-16",
        )}
      >
        {titlePending ? (
          <>
            {title} <Skeleton className="inline-block h-6 w-32 align-middle" />
          </>
        ) : (
          title
        )}
      </h2>
      {onClose === undefined ? null : (
        <Button
          variant="secondary"
          small
          text="Close"
          onPress={onClose}
          className="absolute top-0 right-0 size-10 p-0 sm:top-2 sm:right-2"
        >
          <StrokeIcon name="close" className="size-5" />
        </Button>
      )}
    </div>
  );
}
