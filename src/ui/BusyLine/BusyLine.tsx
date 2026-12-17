import { cn, Spinner } from "@kleros/ui-components-library/kit";

export interface BusyLineProps {
  /** What is happening ("Checking the latest figures..."), shown and announced once. */
  text: string;
  /** Extra classes, merged last. */
  className?: string;
}

/** One line of something the app is doing now: the kit Spinner, then its words in SecondaryText. */
export function BusyLine({ text, className }: Readonly<BusyLineProps>) {
  return (
    <p className={cn("text-klerosUIComponentsSecondaryText flex items-center gap-2 text-sm", className)}>
      <Spinner size={16} label={text} />
      {/* The Spinner's status already says the words. */}
      <span aria-hidden="true">{text}</span>
    </p>
  );
}
