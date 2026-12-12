import { Button } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface ThemeButtonProps {
  /** The page's theme: light shows the moon, dark the sun. */
  theme: "light" | "dark";
  /** Flips the theme. */
  onToggle: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The header's theme button: the moon in light mode, the sun in dark, named "Switch to dark mode" or "Switch to light
 * mode", in its title too. The library's Button, with the drawn 40 px icon look of the header's other icon
 * button through className: no fill, a half-white plate on hover and the ink focus ring. Tailwind's default transition
 * list eases both the hover fill and the Button's own press shrink, at the Button's duration and curve.
 */
export function ThemeButton({ theme, onToggle, className }: Readonly<ThemeButtonProps>) {
  const name = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  return (
    <Button
      text={name}
      title={name}
      onPress={onToggle}
      className={cn(
        "size-10 bg-transparent p-0 hover:bg-klerosUIComponentsWhiteBackground/50",
        "motion-safe:transition",
        "data-focus-visible:outline-klerosUIComponentsPrimaryText data-focus-visible:outline-2 data-focus-visible:outline-offset-2",
        className,
      )}
    >
      <StrokeIcon name={theme === "dark" ? "sun" : "moon"} className="text-klerosUIComponentsPrimaryText size-5" />
    </Button>
  );
}
