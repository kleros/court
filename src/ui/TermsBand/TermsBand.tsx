import { cn, Skeleton } from "@kleros/ui-components-library/kit";
import { Fragment, type ReactNode } from "react";
import { FacetSeam } from "../FacetSeam/index.ts";

/** One term of a court: a caps label over its figure. */
export interface TermsFace {
  readonly label: string;
  readonly value: ReactNode;
}

export interface TermsBandProps {
  /** The court's terms in order: Min Stake, Stake per vote, Votes, Reward per coherent vote. */
  faces: readonly TermsFace[];
  /**
   * The courts above it, the General Court first, each by its id and name (no name while it loads: a Skeleton in its
   * place); empty or none for the General Court.
   */
  partOf?: readonly { readonly id: string; readonly name: string | undefined }[];
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The band's classes for the width from which its faces stand in one row: 900 px for the four terms; 1280 px with "Part
 * of", because five faces with it (at least 200 px) do not fit one row at 900 px. Below that width two columns.
 * Tailwind reads each class as written here, so each width has its own list.
 */
const LAYOUTS = {
  lg: {
    row: "lg:grid-flow-col lg:grid-cols-none lg:auto-cols-auto lg:gap-y-0 lg:min-h-22",
    order: ["max-lg:order-1", "max-lg:order-2", "max-lg:order-3", "max-lg:order-4", "max-lg:order-5"],
    narrowLeft: "max-lg:pr-12 max-lg:pl-6",
    narrowRight: "max-lg:pr-4 max-lg:pl-2",
    narrowAlone: "max-lg:col-span-2",
    narrowSeamless: "max-lg:hidden",
    rowFirst: "lg:pl-6",
    rowOther: "lg:pl-4",
    rowLast: "lg:pr-6",
    rowBeforeLast: "lg:pr-12",
    rowMiddle: "lg:pr-16",
    rowPath: "lg:min-w-50",
  },
  xl: {
    row: "xl:grid-flow-col xl:grid-cols-none xl:auto-cols-auto xl:gap-y-0 xl:min-h-22",
    order: ["max-xl:order-1", "max-xl:order-2", "max-xl:order-3", "max-xl:order-4", "max-xl:order-5"],
    narrowLeft: "max-xl:pr-12 max-xl:pl-6",
    narrowRight: "max-xl:pr-4 max-xl:pl-2",
    narrowAlone: "max-xl:col-span-2",
    narrowSeamless: "max-xl:hidden",
    rowFirst: "xl:pl-6",
    rowOther: "xl:pl-4",
    rowLast: "xl:pr-6",
    rowBeforeLast: "xl:pr-12",
    rowMiddle: "xl:pr-16",
    rowPath: "xl:min-w-50",
  },
} as const;

interface Cell {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly path: boolean;
}

/**
 * A court's terms as one band of light faces with seams, every label on one shared row and every value on the next
 * (each face spans both rows of the band's grid as a subgrid): in one row from 900 px, or from 1280 px with "Part of",
 * which comes last and is at least 200 px wide; below that two columns, Min Stake beside Stake per vote, Votes beside
 * "Part of", the reward alone on the third row (or two rows of two without "Part of"). "Part of" names the courts above
 * as plain text, each name isolated so a name's own direction cannot reorder the others, " / " between them; nothing in
 * it is pressable.
 */
export function TermsBand({ faces, partOf = [], className }: Readonly<TermsBandProps>) {
  const cells: Cell[] = faces.map((face) => ({ key: face.label, label: face.label, value: face.value, path: false }));
  const withPath = partOf.length > 0;
  const layout = withPath ? LAYOUTS.xl : LAYOUTS.lg;
  const path: Cell = {
    key: "part-of",
    label: "Part of",
    path: true,
    value: partOf.map(({ id, name }, index) => (
      // Each name and the slash after it stay together, so a line never starts with the slash; the space after the
      // slash stays outside, where an inline block would drop it.
      <Fragment key={id}>
        <span className="inline-block max-w-full">
          {name === undefined ? <Skeleton className="inline-block h-5 w-24 align-middle" /> : <bdi>{name}</bdi>}
          {index < partOf.length - 1 && " /"}
        </span>
        {index < partOf.length - 1 && " "}
      </Fragment>
    )),
  };
  const all = withPath ? [...cells, path] : cells;
  // The narrow order: with "Part of", it moves before the reward (the last term).
  const narrow = withPath ? [...cells.slice(0, -1), path, ...cells.slice(-1)] : cells;
  return (
    <dl className={cn("bg-klerosUIComponentsWhiteBackground grid grid-cols-2 gap-y-0.5", layout.row, className)}>
      {all.map((cell, index) => {
        const position = narrow.indexOf(cell);
        const leftColumn = position % 2 === 0;
        const last = index === all.length - 1;
        let rowEnd: string = layout.rowMiddle;
        if (last) rowEnd = layout.rowLast;
        else if (withPath && index === all.length - 2) rowEnd = layout.rowBeforeLast;
        return (
          <div
            key={cell.key}
            className={cn(
              "bg-klerosUIComponentsMediumPurple relative row-span-2 grid min-w-0 grid-rows-subgrid gap-y-1 py-4",
              layout.order[position],
              leftColumn ? layout.narrowLeft : layout.narrowRight,
              withPath && position === narrow.length - 1 && layout.narrowAlone,
              index === 0 ? layout.rowFirst : layout.rowOther,
              rowEnd,
              cell.path && layout.rowPath,
            )}
          >
            {index > 0 && (
              <FacetSeam
                edge
                fillClassName="fill-klerosUIComponentsMediumPurple"
                className={leftColumn ? layout.narrowSeamless : undefined}
              />
            )}
            <dt className="text-klerosUIComponentsSecondaryText self-end text-xs font-semibold tracking-widest text-balance uppercase font-stretch-125%">
              {cell.label}
            </dt>
            <dd
              className={cn("self-start", cell.path ? "text-base wrap-anywhere" : "inline-flex items-center text-xl")}
            >
              {cell.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
