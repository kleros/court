import { cn, Spinner } from "@kleros/ui-components-library/kit";

export interface BusyLineProps {
  /** What is happening ("Checking the latest figures..."), shown and announced once. */
  text: string;
  /** The id of the words, for the controls they explain. */
  id?: string;
  /** Extra classes, merged last. */
  className?: string;
}

/** One line of something the app is doing now: the kit Spinner, then its words in SecondaryText. */
export function BusyLine({ text, id, className }: Readonly<BusyLineProps>) {
  return (
    <p className={cn("text-klerosUIComponentsSecondaryText flex items-center gap-2 text-sm", className)}>
      {/* A status announces its text when that changes. The Spinner's own status has none, only a label. */}
      <span aria-hidden="true" className="flex">
        <Spinner size={16} />
      </span>
      <span role="status" id={id}>
        {text}
      </span>
    </p>
  );
}
