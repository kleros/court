import { cn, useCountdown } from "@kleros/ui-components-library/kit";
import { fullDate, relativeTime } from "../relativeTime.ts";

export interface TimeLeftProps {
  /** When it is, in ms. */
  deadline: number;
  /** The same moment on this device's clock, which may be wrong; the time left is counted by it. */
  endsAt: number;
  className?: string;
}

/** How far away a deadline is. */
export function TimeLeft({ deadline, endsAt, className }: Readonly<TimeLeftProps>) {
  // Draws this again each second until the deadline, so the text is also true between two reads.
  useCountdown(endsAt);
  return (
    <time
      dateTime={new Date(deadline).toISOString()}
      title={fullDate(deadline)}
      className={cn("font-semibold", className)}
    >
      {relativeTime(endsAt)}
    </time>
  );
}
