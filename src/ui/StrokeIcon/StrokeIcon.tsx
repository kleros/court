import { cn } from "@kleros/ui-components-library/kit";

/** The drawings, each on a 24 px grid but the help, close and info marks (16) and the back chevron (12), drawn with a
 * heavier line. */
const ICONS = {
  scales: { box: 24, d: "M12 3v18M7 21h10M4 7h16M5.5 7l-3 7a3 3 0 0 0 6 0zM18.5 7l-3 7a3 3 0 0 0 6 0z" },
  wallet: { box: 24, d: "M17.5 8.5v-3H6a2 2 0 0 0 0 4h13.5v10H6a2 2 0 0 1-2-2v-10M15.5 14.5h1" },
  document: { box: 24, d: "M6.5 3.5H14l3.5 3.5v13.5h-11zM14 3.5V7h3.5M9.5 11.5h5M9.5 15h5" },
  skills: {
    box: 24,
    d: "M10 6.5h10M10 12h10M10 17.5h10M3.8 6.6l1.4 1.4 2.6-2.8M3.8 12.1l1.4 1.4 2.6-2.8M3.8 17.6l1.4 1.4 2.6-2.8",
  },
  alert: { box: 24, d: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7.5v6M12 16.5v.5" },
  retry: { box: 24, d: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3M18 2.5V7h-4.5" },
  help: {
    box: 16,
    d: "M8 1.4a6.6 6.6 0 1 0 0 13.2a6.6 6.6 0 1 0 0-13.2M6.1 6.4a1.9 1.9 0 1 1 2.8 1.7c-.6.3-.9.7-.9 1.3v.3M8 11.3v.4",
  },
  back: { box: 12, d: "M7.5 2.5L4 6l3.5 3.5" },
  close: { box: 16, d: "M4 4l8 8M12 4l-8 8" },
  info: { box: 16, d: "M8 1.4a6.6 6.6 0 1 0 0 13.2a6.6 6.6 0 1 0 0-13.2M8 7.3v3.9M8 4.8v.3" },
} as const;

export interface StrokeIconProps {
  /** Which drawing. */
  name: keyof typeof ICONS;
  /** Extra classes, merged last: its size (`size-6`) and colour (`text-*`, drawn in currentColor). */
  className?: string;
}

/** One of the court's line icons, in the text colour; decorative, so the control or text beside it names it. */
export function StrokeIcon({ name, className }: Readonly<StrokeIconProps>) {
  const { box, d } = ICONS[name];
  return (
    <svg
      viewBox={`0 0 ${String(box)} ${String(box)}`}
      strokeWidth={box === 24 ? 1.6 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cn("size-full flex-none fill-none stroke-current", className)}
    >
      <path d={d} />
    </svg>
  );
}
