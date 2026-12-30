import { Card } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { Children, type ReactNode } from "react";
import { FacetTab } from "../FacetTab/index.ts";

/** The row that holds the tab and the head. */
interface CardHeadRow {
  readonly className: string;
  readonly children: ReactNode;
}

export interface CardFrameProps {
  /** The card's 24 px stroke icon, in the tab. */
  icon: ReactNode;
  /** What stands beside the tab. */
  head: ReactNode;
  /** Draws the row of the tab and the head, for a head that is a button; a div when left out. */
  headRow?: (row: CardHeadRow) => ReactNode;
  /** The body's parts, one under the other; without any the card is its head alone. */
  children?: ReactNode;
  /** The body's id, for what controls it. */
  bodyId?: string;
  /** The body edge to edge: rows with a line between them. */
  rows?: boolean;
  /** A violet head: the reader can send something from this card now. */
  live?: boolean;
}

/** A full-width card with its icon in a corner tab, its head beside the tab, and its body in line with the head. */
export function CardFrame({
  icon,
  head,
  headRow = (row) => <div {...row} />,
  children,
  bodyId,
  rows = false,
  live = false,
}: Readonly<CardFrameProps>) {
  const parts = Children.toArray(children);
  const filled = parts.length > 0;
  return (
    <Card fluid className="relative min-w-0 overflow-clip">
      <div
        className={cn(
          live
            ? "bg-klerosUIComponentsVioletPurple text-klerosUIComponentsLightPurple"
            : filled && "border-klerosUIComponentsStroke border-b",
        )}
      >
        {headRow({
          className: "relative isolate sm:flex sm:min-h-14 sm:items-start sm:gap-2",
          children: (
            <>
              {/* On a phone the tab floats, so a longer head goes on under it. It stands behind a focus ring. */}
              <FacetTab icon={icon} variant="head" live={live} className="-z-10 max-sm:float-left max-sm:mr-2" />
              {head}
            </>
          ),
        })}
      </div>
      {filled && rows && (
        <div id={bodyId} className="divide-klerosUIComponentsStroke divide-y">
          {parts}
        </div>
      )}
      {filled && !rows && (
        <div id={bodyId} className="flex">
          {/* The space under the tab, so the body stands in line with the head. */}
          <span aria-hidden="true" className="hidden w-16 flex-none xl:block" />
          <div className="flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">{parts}</div>
        </div>
      )}
    </Card>
  );
}
