import type { ReactNode } from "react";
import { cn, StatusBadge } from "@kleros/ui-components-library/kit";

export interface QueuedFigureProps {
  /** The figure the mark stands beside. */
  children: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A figure with the Queued mark beside it, for a stake or staked total that is not what the contract applies now. The
 * two sit side by side and wrap under each other when narrow. A span, so it can sit where a figure is drawn inside a
 * span; display flex keeps it the block-level row the kit's Inline (a div) is.
 */
export function QueuedFigure({ children, className }: Readonly<QueuedFigureProps>) {
  return (
    <span className={cn("flex flex-wrap items-center gap-2", className)}>
      {children}
      <StatusBadge tone="neutral">Queued</StatusBadge>
    </span>
  );
}
