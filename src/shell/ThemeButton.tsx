import { ARIA_FOCUS_RING, Button, cn, StrokeIcon } from "../ui/index.ts";

interface ThemeButtonProps {
  /** The page's theme: light shows the moon, dark the sun. */
  theme: "light" | "dark";
  onToggle: () => void;
}

export function ThemeButton({ theme, onToggle }: Readonly<ThemeButtonProps>) {
  const name = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  return (
    <Button
      text={name}
      title={name}
      onPress={onToggle}
      className={cn(
        "size-10 bg-transparent p-0 hover:bg-klerosUIComponentsWhiteBackground/50",
        // Tailwind's default transition list eases both the hover fill and the Button's own press shrink, at the
        // Button's duration and curve.
        "motion-safe:transition",
        ARIA_FOCUS_RING,
      )}
    >
      <StrokeIcon name={theme === "dark" ? "sun" : "moon"} className="text-klerosUIComponentsPrimaryText size-5" />
    </Button>
  );
}
