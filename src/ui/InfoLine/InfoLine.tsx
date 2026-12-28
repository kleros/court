import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface InfoLineProps {
  /** The sentence, with its links. */
  children: ReactNode;
  /** The small type size, in the secondary ink. */
  muted?: boolean;
}

/** A sentence of the app beside the info mark, for what the reader should know but need not act on. */
export function InfoLine({ children, muted = false }: Readonly<InfoLineProps>) {
  return (
    <p className={cn("flex items-start gap-2", muted ? "text-klerosUIComponentsSecondaryText text-sm" : "text-base")}>
      <StrokeIcon
        name="info"
        className={cn("text-klerosUIComponentsPrimaryBlue mt-0.5 flex-none", muted ? "size-4" : "size-5")}
      />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}
