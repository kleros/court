import { Button } from "@kleros/ui-components-library";
import { Inline } from "@kleros/ui-components-library/kit";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface FailedFigureProps {
  /** The short words shown where the figure would be ("PNK not loaded", "Not loaded"). */
  text: string;
  /**
   * The read's failure title, announced in an alert. A figure that stands for several failed reads takes each read's
   * title, in the order the figures show when loaded; each gets an alert of its own.
   */
  title: string | readonly string[];
  /** Retry's accessible name, naming the read ("Retry PNK balance"). */
  retryLabel: string;
  /** Reads it again: the read's own refetch. */
  onRetry: () => void;
  /** Extra classes, merged last: the figure's own type size reaches the words. */
  className?: string;
}

/**
 * A figure whose read failed with nothing loaded, in the figure's own slot: the alert mark in Error and the short
 * words, then a small square Retry with the circular arrow and the native tooltip "Retry". The words are hidden from
 * assistive tech because the alerts already say them as the reads' titles.
 */
export function FailedFigure({ text, title, retryLabel, onRetry, className }: Readonly<FailedFigureProps>) {
  const titles = typeof title === "string" ? [title] : title;
  return (
    <Inline gap={2} align="center" className={className}>
      {titles.map((each) => (
        <span key={each} role="alert" className="sr-only">
          {each}
        </span>
      ))}
      <Inline gap={1} align="center" aria-hidden="true" className="font-semibold whitespace-nowrap">
        <StrokeIcon name="alert" className="text-klerosUIComponentsError size-4" />
        {text}
      </Inline>
      <Button variant="secondary" small text={retryLabel} title="Retry" onPress={onRetry} className="p-1">
        <StrokeIcon name="retry" className="size-4" />
      </Button>
    </Inline>
  );
}
