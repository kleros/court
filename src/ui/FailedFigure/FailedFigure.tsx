import { Button } from "@kleros/ui-components-library";
import { cn, Inline } from "@kleros/ui-components-library/kit";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface FailedFigureProps {
  /** The short words shown where the figure would be ("PNK not loaded", "Not loaded"). */
  text: string;
  /**
   * The read's failure title, announced in an alert. A figure that stands for several failed reads takes each read's
   * title, in the order the figures show when loaded; each gets an alert of its own. An empty list announces nothing: a
   * sentence is then read where it stands, and a figure's short words stay hidden.
   */
  title: string | readonly string[];
  /** Retry's accessible name, naming the read ("Retry PNK balance"). */
  retryLabel: string;
  /** Reads it again: the read's own refetch. */
  onRetry: () => void;
  /** That read runs now: Retry shows busy but stays enabled, so keyboard focus stays on it. */
  retrying?: boolean;
  /** A sentence in a line of its own rather than a figure's short words: it wraps beside its mark and Retry. */
  sentence?: boolean;
  /** Extra classes, merged last: the figure's own type size reaches the words. */
  className?: string;
}

/**
 * A figure whose read failed with nothing loaded, in the figure's own slot: the alert mark in Error and the short
 * words, then a small square Retry with the circular arrow and the native tooltip "Retry". The words are hidden from
 * assistive tech, but for a sentence whose failure no alert here announces.
 */
export function FailedFigure({
  text,
  title,
  retryLabel,
  onRetry,
  retrying = false,
  sentence = false,
  className,
}: Readonly<FailedFigureProps>) {
  const titles = typeof title === "string" ? [title] : title;
  return (
    <Inline gap={2} align="center" className={cn(sentence && "flex-nowrap", className)}>
      {titles.map((each) => (
        <span key={each} role="alert" className="sr-only">
          {each}
        </span>
      ))}
      <Inline
        gap={1}
        align={sentence ? "start" : "center"}
        aria-hidden={!sentence || titles.length > 0 || undefined}
        className={cn("font-semibold", sentence ? "min-w-0 flex-nowrap" : "whitespace-nowrap")}
      >
        <StrokeIcon name="alert" className={cn("text-klerosUIComponentsError size-4", sentence && "mt-0.5 shrink-0")} />
        {text}
      </Inline>
      <Button
        variant="secondary"
        small
        text={retryLabel}
        title="Retry"
        isLoading={retrying}
        onPress={onRetry}
        className="p-1"
      >
        <StrokeIcon name="retry" className="size-4" />
      </Button>
    </Inline>
  );
}
