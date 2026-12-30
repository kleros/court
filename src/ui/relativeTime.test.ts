import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { relativeTime } from "./relativeTime.ts";

const NOW = Date.UTC(2026, 11, 25, 12);
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  [366 * DAY, "in 1 year"],
  [366 * DAY - 1, "in 11 months"],
  [31 * DAY, "in 1 month"],
  [31 * DAY - 1, "in 30 days"],
  [DAY, "in 1 day"],
  [DAY - 1, "in 23 hours"],
  [HOUR, "in 1 hour"],
  [HOUR - 1, "in 59 minutes"],
  [MINUTE, "in 1 minute"],
  [MINUTE - 1, "in 59 seconds"],
  [0, "in 0 seconds"],
  [-(4 * HOUR - 1), "3 hours ago"],
  [-28 * DAY, "28 days ago"],
])("tells an instant %i ms away as %j, cut to whole units and never rounded up", (away, text) => {
  expect(relativeTime(NOW + away)).toBe(text);
});
