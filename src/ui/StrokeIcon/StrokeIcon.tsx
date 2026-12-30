import { cn } from "@kleros/ui-components-library/kit";

interface Drawing {
  box: number;
  d: string;
  stroke?: number;
  circle?: { cx: number; cy: number; r: number };
}

/**
 * The drawings. `cross` has longer arms and a lighter line than `close`, so neither stands in for the other. The sun's
 * disc is a `circle` element, because arcs drawn as a path render differently from a circle.
 */
const ICONS = {
  scales: { box: 24, d: "M12 3v18M7 21h10M4 7h16M5.5 7l-3 7a3 3 0 0 0 6 0zM18.5 7l-3 7a3 3 0 0 0 6 0z" },
  wallet: { box: 24, d: "M17.5 8.5v-3H6a2 2 0 0 0 0 4h13.5v10H6a2 2 0 0 1-2-2v-10M15.5 14.5h1" },
  document: { box: 24, d: "M6.5 3.5H14l3.5 3.5v13.5h-11zM14 3.5V7h3.5M9.5 11.5h5M9.5 15h5" },
  pdf: { box: 24, d: "M6.5 3.5H14l3.5 3.5v13.5h-11zM14 3.5V7h3.5M9.5 12h5M9.5 14.5h5M9.5 17h3" },
  image: {
    box: 24,
    d: "M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5zM4 17.5l5-5 4 4 2.5-2.5 5 5",
    circle: { cx: 9, cy: 9.5, r: 1.8 },
  },
  video: { box: 24, d: "M3.5 6.5h12v11h-12zM15.5 11l5-3v8l-5-3" },
  link: {
    box: 24,
    d: "M10 13a4.5 4.5 0 0 0 6.8.5l2.7-2.7a4.5 4.5 0 0 0-6.4-6.4l-1.5 1.5M14 11a4.5 4.5 0 0 0-6.8-.5l-2.7 2.7a4.5 4.5 0 0 0 6.4 6.4l1.5-1.5",
  },
  folder: { box: 24, d: "M3.5 6.5a1 1 0 0 1 1-1h4.6l2 2.5h8.4a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" },
  gavel: { box: 24, d: "M8.5 8.5l6-6M15.5 15.5l6-6M9.5 7.5l7 7M13.5 3.5l7 7M12.5 11.5l-8.5 8.5" },
  award: { box: 24, d: "M8.6 13.4L7 21l5-2.6 5 2.6-1.6-7.6", circle: { cx: 12, cy: 9, r: 5.5 } },
  ballot: { box: 24, d: "M3.5 13h17v7.5h-17zM7.5 13V3.5h9V13M9.8 7.9l1.7 1.7 2.8-3.2" },
  bell: { box: 24, d: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" },
  clock: { box: 24, d: "M12 7.5V12l3 2", circle: { cx: 12, cy: 12, r: 8.5 } },
  hourglass: {
    box: 24,
    d: "M7 3.5h10M7 20.5h10M8 3.5v3c0 2 4 3.7 4 5.5s-4 3.5-4 5.5v3M16 3.5v3c0 2-4 3.7-4 5.5s4 3.5 4 5.5v3",
  },
  check: { box: 16, d: "M3 8.5l3.2 3.2L13 4.8" },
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
  menu: { box: 24, d: "M4 7h16M4 12h16M4 17h16" },
  mail: { box: 24, d: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3.5 7l8.5 6.5L20.5 7" },
  chevronDown: { box: 12, d: "M2.5 4.5L6 8l3.5-3.5", stroke: 1.6 },
  cross: { box: 16, d: "M3.5 3.5l9 9M12.5 3.5l-9 9", stroke: 1.6 },
  sun: {
    box: 24,
    d: "M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M4.9 19.1l2.2-2.2M16.9 7.1l2.2-2.2",
    circle: { cx: 12, cy: 12, r: 4 },
  },
  moon: { box: 24, d: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" },
} satisfies Record<string, Drawing>;

export interface StrokeIconProps {
  /** Which drawing. */
  name: keyof typeof ICONS;
  /** Extra classes, merged last: its size (`size-6`) and colour (`text-*`, drawn in currentColor). */
  className?: string;
}

/** One of the court's line icons, in the text colour; decorative, so the control or text beside it names it. */
export function StrokeIcon({ name, className }: Readonly<StrokeIconProps>) {
  const { box, d, stroke, circle }: Drawing = ICONS[name];
  return (
    <svg
      viewBox={`0 0 ${String(box)} ${String(box)}`}
      strokeWidth={stroke ?? (box === 24 ? 1.6 : 1.8)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cn("size-full flex-none fill-none stroke-current", className)}
    >
      {circle === undefined ? null : <circle cx={circle.cx} cy={circle.cy} r={circle.r} />}
      <path d={d} />
    </svg>
  );
}
