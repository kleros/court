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
  /** The page's actions, right of the title; under it on a phone, and on a tablet when both do not fit. */
  actions?: ReactNode;
  /** A row under the title at the head's full width. */
  below?: ReactNode;
  /** The card's lower part at its full width, edge to edge. */
  lower?: ReactNode;
  /**
   * On a phone, the description hidden and the actions on the chain's line when both fit, so the row under the title
   * (a field whose popover opens downward) starts as high as the head allows.
   */
  compactOnPhone?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

export function PageHead({
  title,
  chain,
  children,
  actions,
  below,
  lower,
  compactOnPhone = false,
  className,
}: Readonly<PageHeadProps>) {
  return (
    <Card fluid className={cn("relative min-w-0 overflow-hidden", className)}>
      <div
        className={cn(
          "flex gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-6 sm:max-lg:flex-wrap",
          compactOnPhone ? "max-sm:flex-wrap max-sm:items-center max-sm:gap-y-1" : "flex-col",
        )}
      >
        <Stack gap={1} className={cn("min-w-0", compactOnPhone && "max-sm:contents")}>
          <h1
            className={cn(
              "text-2xl font-semibold tracking-widest uppercase font-stretch-125%",
              compactOnPhone && "max-sm:basis-full",
            )}
          >
            {title}
          </h1>
          {(chain !== undefined || children !== undefined) && (
            <div className="text-klerosUIComponentsSecondaryText flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              {chain !== undefined && <StatusBadge tone="accent">{chain}</StatusBadge>}
              {children !== undefined && (
                <div className={cn("contents", compactOnPhone && "max-sm:hidden")}>{children}</div>
              )}
            </div>
          )}
        </Stack>
        {actions !== undefined && <div className="flex flex-none flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {below !== undefined && <div className="min-w-0 px-4 pb-4 sm:px-6 sm:pb-6">{below}</div>}
      {lower}
    </Card>
  );
}
