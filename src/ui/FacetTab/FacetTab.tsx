import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";

export interface FacetTabProps {
  /** The 24 px stroke icon the tab holds. */
  icon: ReactNode;
  /**
   * `head`: a section bar's tab, 80 x 56 (56 x 40 on a phone); `court`: a court card's, 88 px wide and 86 px high (56 x
   * 56 on a phone), its slant fixed, so a taller card never widens it.
   */
  variant: "head" | "court";
  /** On a violet head: a purple face and a light icon. */
  live?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

const CUT = {
  head: { viewBox: "0 0 80 56", points: "0,0 80,0 47.67,56 0,56" },
  court: { viewBox: "0 0 104 104", points: "0,0 104,0 44,104 0,104" },
} as const;

/** The corner cut at a card's or section's top left: a light face with the slant, holding an icon. Decorative. */
export function FacetTab({ icon, variant, live = false, className }: Readonly<FacetTabProps>) {
  const cut = CUT[variant];
  return (
    <span
      aria-hidden="true"
      className={cn(
        live ? "text-klerosUIComponentsLightPurple" : "text-klerosUIComponentsSecondaryPurple",
        "relative flex flex-none items-center",
        variant === "head" ? "h-10 w-14 pl-3 sm:h-14 sm:w-20 sm:pl-6" : "h-14 w-14 pl-3 sm:h-21.5 sm:w-22 sm:pl-6",
        className,
      )}
    >
      <svg
        viewBox={cut.viewBox}
        preserveAspectRatio="none"
        className={cn(
          live ? "fill-klerosUIComponentsPrimaryPurple" : "fill-klerosUIComponentsMediumPurple",
          "absolute inset-0 h-full w-full",
        )}
      >
        <polygon points={cut.points} />
      </svg>
      <span className="relative flex size-5 sm:size-6">{icon}</span>
    </span>
  );
}
