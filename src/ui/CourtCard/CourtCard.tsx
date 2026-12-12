import { Card } from "@kleros/ui-components-library";
import { cn, QueryState, Skeleton } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { FacetTab } from "../FacetTab/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

/** One figure of a court card: a caps label and its value (or that read's own state). */
export interface CourtCardFigure {
  readonly label: string;
  readonly value: ReactNode;
}

export interface CourtCardProps {
  /** The court's name; undefined while it loads (a Skeleton in its place). Long names wrap. */
  name: string | undefined;
  /** Under the name: why it is a number ("could not load", with Retry), when it is. */
  nameNote?: ReactNode;
  /** The card's link to the court's details. */
  details?: ReactNode;
  /** The court's two figures: Current Stake, then Coherence Reward. */
  figures: readonly [CourtCardFigure, CourtCardFigure];
  /** The court's buttons, when it has any. */
  actions?: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A court the juror stakes in: the scales tab, the name with the details link, two figures and the court's buttons.
 * From 1280 px one line; from 640 px the figures under the name, all 24 px right of the tab; below it everything
 * stacked. The card itself is not pressable: its details link is the way in.
 */
export function CourtCard({ name, nameNote, details, figures, actions, className }: Readonly<CourtCardProps>) {
  const [first, second] = figures;
  return (
    <Card
      fluid
      className={cn("relative flex min-w-0 flex-wrap items-start overflow-hidden sm:flex-nowrap sm:gap-x-6", className)}
    >
      <FacetTab variant="court" icon={<StrokeIcon name="scales" />} />
      {/* On a phone its parts sit in the card's own rows, under the tab; from 640 px beside it. */}
      <div className="max-sm:contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-2 sm:self-center sm:py-4 sm:pr-6 xl:min-h-22 xl:flex-nowrap xl:py-0">
        <div className="min-w-0 flex-1 max-sm:self-center max-sm:pt-2 max-sm:pr-4 max-sm:pl-2">
          <QueryState
            isLoading={name === undefined}
            isPending={name === undefined}
            data={name}
            isEmpty={() => false}
            loading={<Skeleton className="h-7 w-48 max-w-full" />}
          >
            {(loaded) => (
              <h2 className="text-lg font-semibold wrap-anywhere sm:text-xl">
                {/* A policy's name is creator text: isolated, so its own direction cannot reorder what is around it. */}
                <bdi>{loaded}</bdi>
              </h2>
            )}
          </QueryState>
          {nameNote}
          {details}
        </div>
        <dl
          className={cn(
            "flex basis-full flex-col gap-1 max-sm:px-4 max-sm:pt-2 sm:order-3 sm:flex-row sm:flex-wrap sm:gap-x-8 xl:order-2 xl:basis-auto xl:flex-nowrap xl:gap-6",
            actions === undefined && "max-sm:pb-4",
          )}
        >
          {[first, second].map((figure, index) => (
            <div
              key={figure.label}
              className={cn(
                "flex items-baseline justify-between gap-4 sm:justify-start sm:gap-2 xl:grid xl:gap-1",
                index === 0 ? "xl:w-46" : "xl:w-52",
              )}
            >
              <dt className="text-klerosUIComponentsSecondaryText text-xs font-semibold tracking-widest uppercase font-stretch-125%">
                {figure.label}
              </dt>
              <dd className="text-xl">{figure.value}</dd>
            </div>
          ))}
        </dl>
        {actions !== undefined && (
          <div className="flex gap-2 max-sm:grid max-sm:basis-full max-sm:grid-cols-2 max-sm:px-4 max-sm:pt-3 max-sm:pb-4 sm:order-2 xl:order-3">
            {actions}
          </div>
        )}
      </div>
    </Card>
  );
}
