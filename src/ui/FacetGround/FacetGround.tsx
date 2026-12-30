import { cn } from "@kleros/ui-components-library/kit";

const FACE_10 = "fill-klerosUIComponentsPrimaryPurple/10";
const FACE_20 = "fill-klerosUIComponentsPrimaryPurple/20";

/** The wide drawing's diamonds: two columns of faces repeated down an 8000 px tall drawing. */
const TALL_FACES: readonly (readonly [string, string])[] = [
  [FACE_20, "345,-60 922,940 345,1940 -232,940"],
  [FACE_20, "345,1940 922,2940 345,3940 -232,2940"],
  [FACE_20, "345,3940 922,4940 345,5940 -232,4940"],
  [FACE_20, "345,5940 922,6940 345,7940 -232,6940"],
  [FACE_20, "345,7940 922,8940 345,9940 -232,8940"],
  [FACE_10, "922,-1060 1500,-60 922,940 345,-60"],
  [FACE_10, "922,940 1500,1940 922,2940 345,1940"],
  [FACE_10, "922,2940 1500,3940 922,4940 345,3940"],
  [FACE_10, "922,4940 1500,5940 922,6940 345,5940"],
  [FACE_10, "922,6940 1500,7940 922,8940 345,7940"],
];

export interface FacetGroundProps {
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The page's ground: LightBackground with PrimaryPurple faces at 10% and 20%, hidden from assistive tech. From 900 px
 * one tall drawing at a fixed scale, so a long page keeps the same faces; below it a top and a bottom drawing only.
 */
export function FacetGround({ className }: Readonly<FacetGroundProps>) {
  return (
    <div
      aria-hidden="true"
      className={cn("bg-klerosUIComponentsLightBackground absolute inset-0 overflow-hidden", className)}
    >
      <svg
        viewBox="0 0 1440 8000"
        className="absolute top-0 left-1/2 hidden h-auto w-full min-w-360 -translate-x-1/2 lg:block"
      >
        {TALL_FACES.map(([fill, points]) => (
          <polygon key={points} className={fill} points={points} />
        ))}
      </svg>
      <svg
        viewBox="0 0 375 128"
        preserveAspectRatio="xMidYMin slice"
        className="absolute top-0 left-0 h-32 w-full lg:hidden"
      >
        <polygon className={FACE_20} points="0,0 73.9,0 0,128" />
        <polygon className={FACE_10} points="270,0 375,0 375,54 338.1,118" />
        <polygon className={FACE_20} points="375,54 375,128 332.3,128 338.1,118" />
      </svg>
      <svg
        viewBox="0 0 375 148"
        preserveAspectRatio="xMidYMax slice"
        className="absolute bottom-0 left-0 h-37 w-full lg:hidden"
      >
        <polygon className={FACE_10} points="0,0 35,0 0,60.6" />
        <polygon className={FACE_20} points="35,0 120.4,148 0,148 0,60.6" />
        <polygon className={FACE_10} points="375,0 375,148 289.6,148" />
      </svg>
    </div>
  );
}
