import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { FacetTab } from "../FacetTab/index.ts";

export interface SectionBarProps {
  /** The section's 24 px stroke icon, in the tab. */
  icon: ReactNode;
  /** The section's title. */
  title: string;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The head of a section inside a card, or of a dialog: the Facet tab with the section's icon, then its title (h2) at
 * 18/28. A hairline under it starts the section's body.
 */
export function SectionBar({ icon, title, className }: Readonly<SectionBarProps>) {
  return (
    <div
      className={cn(
        "border-klerosUIComponentsStroke flex min-h-10 items-stretch gap-2 border-b sm:min-h-14",
        className,
      )}
    >
      <FacetTab icon={icon} variant="head" className="self-start" />
      <h2 className="min-w-0 self-center py-2 pr-4 text-lg font-semibold sm:py-3 sm:pr-6">{title}</h2>
    </div>
  );
}
