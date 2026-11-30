import { Card } from "@kleros/ui-components-library";
import { Stack, StatusBadge, cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";

export interface PageHeadProps {
  /** The page's title, its one h1. */
  title: string;
  /** The full name of the chain the page shows, in the chain badge; none where the page names no chain. */
  chain?: string;
  /** The page's description or lines under the title. */
  children?: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/** The first card of every page: the title in wide caps, then the chain badge and the page's description. */
export function PageHead({ title, chain, children, className }: Readonly<PageHeadProps>) {
  return (
    <Card fluid className={cn("relative min-w-0 overflow-hidden", className)}>
      <Stack gap={1} className="p-4 sm:p-6">
        <h1 className="text-2xl font-semibold tracking-widest uppercase font-stretch-125%">{title}</h1>
        {(chain !== undefined || children !== undefined) && (
          <div className="text-klerosUIComponentsSecondaryText flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {chain !== undefined && <StatusBadge tone="accent">{chain}</StatusBadge>}
            {children}
          </div>
        )}
      </Stack>
    </Card>
  );
}
