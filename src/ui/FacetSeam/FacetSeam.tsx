import { cn } from "@kleros/ui-components-library/kit";

export interface FacetSeamProps {
  /** The face's own fill, a token class (`fill-klerosUIComponentsVioletPurple`). */
  fillClassName: string;
  /** A 2 px card-coloured line along the slant, where faces of one colour meet (the terms band). */
  edge?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The 60 degree slant where one face of a band meets the face before it: a triangle in the face's own colour over that
 * face's corner, as high as the face. Place it first in a face that is `relative`; it sits just left of the face.
 */
export function FacetSeam({ fillClassName, edge = false, className }: Readonly<FacetSeamProps>) {
  return (
    <svg
      viewBox="0 0 64.66 112"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn("pointer-events-none absolute top-0 right-full h-full w-auto", fillClassName, className)}
    >
      <polygon points="64.66,0 64.66,112 0,112" />
      {edge && (
        <line
          x1="64.66"
          y1="0"
          x2="0"
          y2="112"
          vectorEffect="non-scaling-stroke"
          className="stroke-klerosUIComponentsWhiteBackground stroke-2"
        />
      )}
    </svg>
  );
}
