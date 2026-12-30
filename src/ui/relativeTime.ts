const DAY = 86_400_000;

/** From the largest; a month and a year at their longest, so neither shows an instant further away than it is. */
const UNITS = [
  ["year", 366 * DAY],
  ["month", 31 * DAY],
  ["day", DAY],
  ["hour", 3_600_000],
  ["minute", 60_000],
] as const;

const FORMAT = new Intl.RelativeTimeFormat("en", { numeric: "always" });

/**
 * How far an instant (ms) is from now on the device's clock, in the largest unit that fits: "in 3 days", "9 days ago".
 * Cut, not rounded, so a deadline never looks further away than it is.
 */
export function relativeTime(at: number): string {
  const away = at - Date.now();
  const [unit, length] = UNITS.find(([, ms]) => Math.abs(away) >= ms) ?? ["second", 1_000];
  return FORMAT.format(Math.trunc(away / length), unit);
}

const FULL_DATE = new Intl.DateTimeFormat("en", { dateStyle: "full", timeStyle: "medium" });

/** An instant (ms) with its whole date, in the device's time zone: "Monday, January 18, 2027 at 9:00:05 AM". */
export function fullDate(at: number): string {
  return FULL_DATE.format(at);
}
