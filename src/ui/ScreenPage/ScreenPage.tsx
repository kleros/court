import { Page, cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";

export interface ScreenPageProps {
  /** The page's blocks, its PageHead first. */
  children: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A screen's main element on the frame's grid: the kit Page, 1152 px wide with 16 px gutters at every width, 24 px above
 * the first block and 48 px under the last, 24 px between blocks; 8, 24 and 16 below 900 px.
 */
export function ScreenPage({ children, className }: Readonly<ScreenPageProps>) {
  return (
    <Page gap={4} className={cn("pt-2 pb-6 lg:gap-6 lg:px-4 lg:pt-6 lg:pb-12", className)}>
      {children}
    </Page>
  );
}
