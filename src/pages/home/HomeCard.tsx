import type { ReactNode, Ref } from "react";
import type { DashboardRead, SectionData } from "../../data/index.ts";
import { CardFrame, CardRow, cn, FailedLine, StrokeIcon, type StrokeIconProps } from "../../ui/index.ts";

interface HomeCardProps {
  /** The tab's face: an icon, a count or a percent sign. The tab is decoration, so the title says a count too. */
  readonly tab: StrokeIconProps["name"] | number | "%";
  readonly title: string;
  /** The title, for a card that moves focus to it. */
  readonly titleRef?: Ref<HTMLHeadingElement>;
  /** Shown beside the title. */
  readonly count?: ReactNode;
  /** Stands at the head's right end, or under the title when both do not fit. */
  readonly end?: ReactNode;
  /** A violet head: a case waits for the juror. */
  readonly live?: boolean;
  /** The body's rows; without any the card is its head alone. */
  readonly children?: ReactNode;
}

/** A card of the home page: its title beside the tab, its body in rows. */
export function HomeCard({ tab, title, titleRef, count, end, live = false, children }: HomeCardProps) {
  return (
    <CardFrame
      rows
      live={live}
      icon={
        typeof tab === "number" || tab === "%" ? (
          <span
            className={cn(
              "text-klerosUIComponentsPrimaryText self-center leading-none font-semibold tabular-nums",
              // Three digits in the larger size cross the tab's slant.
              typeof tab === "number" && tab > 99 ? "text-base" : "text-xl",
            )}
          >
            {tab}
          </span>
        ) : (
          <StrokeIcon name={tab} />
        )
      }
      head={
        <div className="flex min-h-13 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-2 pr-4 sm:min-h-14 sm:gap-x-3 sm:pr-6">
          <h2
            ref={titleRef}
            tabIndex={titleRef === undefined ? undefined : -1}
            className="text-lg font-semibold text-inherit"
          >
            {title}
            {typeof tab === "number" && <span className="sr-only"> {tab}</span>}
          </h2>
          {count !== undefined && (
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-sm font-semibold tabular-nums",
                live ? "bg-klerosUIComponentsLightPurple/20" : "bg-klerosUIComponentsMediumPurple",
              )}
            >
              {count}
            </span>
          )}
          {end !== undefined && <div className="ml-auto text-sm">{end}</div>}
        </div>
      }
    >
      {children}
    </CardFrame>
  );
}

interface FailedRowProps {
  readonly read: SectionData<unknown> & Partial<Pick<DashboardRead<unknown>, "retrying">>;
  readonly text: string;
  readonly retryLabel: string;
}

/** The row of a read that has only failed so far; it stays while the read runs again. */
export function FailedRow({ read, ...words }: FailedRowProps) {
  return (
    <CardRow>
      <FailedLine {...words} onRetry={read.onRetry} retrying={read.retrying} />
    </CardRow>
  );
}
