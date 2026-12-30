import { cn } from "@kleros/ui-components-library/kit";
import { FailedFigure } from "../FailedFigure/index.ts";

export interface FailedLineProps {
  /** The failure sentence: shown in its own line and, unless `quiet`, announced once as the alert's title. */
  text: string;
  /** Retry's accessible name, naming what it reads again. */
  retryLabel: string;
  /** Reads it again. */
  onRetry: () => void;
  /** That read runs now: Retry shows busy but stays enabled. */
  retrying?: boolean;
  /** Not announced, because the page says it elsewhere or shows many of them: the shown sentence is read instead. */
  quiet?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A read that failed or could not be checked, said as a sentence in a line of its own: FailedFigure's sentence form in
 * the small type size, with the sentence also as the alert's title, so the message is given once.
 */
export function FailedLine({ text, retryLabel, onRetry, retrying, quiet, className }: Readonly<FailedLineProps>) {
  return (
    <FailedFigure
      sentence
      text={text}
      title={quiet ? [] : text}
      retryLabel={retryLabel}
      onRetry={onRetry}
      retrying={retrying}
      className={cn("text-sm", className)}
    />
  );
}
