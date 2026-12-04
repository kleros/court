import { Tooltip } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { FacetSeam } from "../FacetSeam/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface BalanceBandProps {
  /** The wallet face's figures: the staked token's balance, then the native balance (each its read's own state). */
  wallet: ReactNode;
  /** The amount staked in every court together. */
  staked: ReactNode;
  /** The amount locked in cases. */
  locked: ReactNode;
  /** The Staked help mark's lines, each its own paragraph. */
  stakedHelp: readonly string[];
  /** The Locked help mark's lines, each its own paragraph. */
  lockedHelp: readonly string[];
  /** Extra classes, merged last. */
  className?: string;
}

const CAP = "text-xs font-semibold tracking-widest uppercase font-stretch-125%";

/** A face's help mark: core Tooltip on a 24 px target that takes no line height of its own. */
function HelpMark({ label, lines }: { readonly label: string; readonly lines: readonly string[] }) {
  const text = lines.join(" ");
  return (
    <Tooltip
      // Until the library measures its tooltip's whole box: it measures the scroll size, which leaves out the border and
      // counts the arrow only while drawn above. Where the room above is within 2 px of the tooltip's height, the max
      // height it writes shrinks the tooltip, the next measure moves it below, and it alternates every frame. With no
      // max height it stops alternating; where neither side has room, part of it runs past the window edge.
      className="max-h-none!"
      text={text}
      content={
        <span className="grid gap-1">
          {lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      }
      wrapperProps={{
        className:
          "-my-1 inline-flex size-6 items-center justify-center rounded-full ease-ease motion-safe:transition-colors hover:bg-klerosUIComponentsLightPurple/20 focus-visible:outline-2 focus-visible:outline-klerosUIComponentsLightPurple",
        "aria-label": `About ${label}`,
        "aria-description": text,
      }}
    >
      <StrokeIcon name="help" className="size-4" />
    </Tooltip>
  );
}

/** A violet or dark face: "You Have", the figure, and its label with the help mark. */
function TotalFace({
  label,
  figure,
  help,
  className,
  seamClassName,
}: {
  readonly label: string;
  readonly figure: ReactNode;
  readonly help: readonly string[];
  readonly className: string;
  readonly seamClassName: string;
}) {
  return (
    <div
      className={cn(
        "text-klerosUIComponentsLightPurple relative flex min-w-0 basis-1/2 flex-col justify-center gap-1 px-4 py-3 sm:px-6",
        className,
      )}
    >
      {/* Into the face by 2 px: where a face starts between two pixels, its edge and the seam's would each blend with
          the face behind them and leave a light line. */}
      <FacetSeam fillClassName={seamClassName} className="-mr-0.5" />
      <span className={CAP}>You Have</span>
      <span className="text-xl">{figure}</span>
      <span className="inline-flex h-4 items-center gap-1">
        <span className={CAP}>{label}</span>
        <HelpMark label={label} lines={help} />
      </span>
    </div>
  );
}

/**
 * The juror's PNK as the Courts page head's lower part: three faces of one solid. Light = the wallet's balances,
 * violet = staked, dark = locked; side by side and at least 112 px high from 900 px, a failed balance included, and
 * below it the light face a full-width strip with the other two sharing the next row. From 640 px the wallet's two
 * figures stand side by side; on a phone the native balance goes to the right edge.
 */
export function BalanceBand({ wallet, staked, locked, stakedHelp, lockedHelp, className }: Readonly<BalanceBandProps>) {
  return (
    <div role="group" aria-label="Your PNK" className={cn("flex flex-wrap lg:min-h-28 lg:flex-nowrap", className)}>
      <div className="bg-klerosUIComponentsMediumPurple flex min-w-0 basis-full flex-col justify-center gap-1 px-4 py-3 sm:px-6 lg:basis-8/25">
        <span className={cn(CAP, "text-klerosUIComponentsSecondaryText")}>Your wallet balance</span>
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 sm:justify-start lg:flex-col lg:items-start">
          {wallet}
        </div>
      </div>
      <TotalFace
        label="Staked"
        figure={staked}
        help={stakedHelp}
        className="bg-klerosUIComponentsVioletPurple lg:basis-9/25"
        // Below 900 px this face starts its row, so it meets no face before it.
        seamClassName="fill-klerosUIComponentsVioletPurple max-lg:hidden"
      />
      <TotalFace
        label="Locked"
        figure={locked}
        help={lockedHelp}
        className="bg-klerosUIComponentsDarkPurple lg:flex-1"
        seamClassName="fill-klerosUIComponentsDarkPurple"
      />
    </div>
  );
}
