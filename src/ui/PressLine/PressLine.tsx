import { cn } from "@kleros/ui-components-library/kit";
import { ClosableAlert } from "../ClosableAlert/index.ts";

export interface PressLineProps {
  /** The result's kind: a success is announced politely, a warning or an error at once. */
  tone: "success" | "warning" | "error";
  /** The result in words, shown whole as plain text; a long run with no space breaks anywhere. */
  text: string;
  /** Pressed on the Close beside the text. */
  onClose: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

/** A press's result in its view, until Close: a ClosableAlert in the tone's variant. */
export function PressLine({ tone, text, onClose, className }: Readonly<PressLineProps>) {
  return (
    <ClosableAlert
      variant={tone}
      role={tone === "success" ? "status" : "alert"}
      title={text}
      onClose={onClose}
      className={cn("wrap-anywhere", className)}
    />
  );
}
