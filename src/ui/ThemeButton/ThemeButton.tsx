import { Button } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";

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
      <svg
        className="size-5 fill-none stroke-klerosUIComponentsPrimaryText"
        viewBox="0 0 24 24"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {theme === "dark" ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M4.9 19.1l2.2-2.2M16.9 7.1l2.2-2.2" />
          </>
        ) : (
          <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" />
        )}
      </svg>
    </Button>
  );
}
