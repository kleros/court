import { cn, Skeleton } from "@kleros/ui-components-library/kit";
import { Fragment } from "react";

export interface CourtPathProps {
  /** The courts from the top one down, each by its id and name (no name while it loads: a Skeleton in its place). */
  courts: readonly { readonly id: string; readonly name: string | undefined }[];
  /** The court at the end stands out in the text's ink and size, with more room around the slashes. */
  strongEnd?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The way down the court tree to a court, every name whole. Each name is isolated, so its own direction cannot reorder
 * the others.
 */
export function CourtPath({ courts, strongEnd = false, className }: Readonly<CourtPathProps>) {
  return (
    <div className={cn("wrap-anywhere", className)}>
      {courts.map(({ id, name }, index) => (
        // Each name and the slash after it stay together, so a line never starts with the slash; the space after the
        // slash stays outside, where an inline block would drop it.
        <Fragment key={id}>
          <span
            className={cn(
              "inline-block max-w-full",
              strongEnd && index === courts.length - 1 && "text-klerosUIComponentsPrimaryText text-base font-semibold",
            )}
          >
            {name === undefined ? <Skeleton className="inline-block h-5 w-24 align-middle" /> : <bdi>{name}</bdi>}
            {index < courts.length - 1 && (strongEnd ? <span className="px-1"> /</span> : " /")}
          </span>
          {index < courts.length - 1 && " "}
        </Fragment>
      ))}
    </div>
  );
}
