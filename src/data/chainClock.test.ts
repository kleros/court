import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChainClock } from "./chainClock.ts";

/** A block's time, in seconds. */
const BLOCK_TIME = 1_700_000_000n;
const FIVE_MINUTES = 5 * 60_000;
const THREE_HOURS = 3 * 60 * 60_000;

/** The device's clock, in ms from BLOCK_TIME. */
const deviceClock = (ms: number) => vi.setSystemTime(Number(BLOCK_TIME) * 1000 + ms);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the chain clock", () => {
  it("has no offset before a chain's first block", () => {
    const clock = createChainClock();
    clock.sample(100, { number: 1n, timestamp: BLOCK_TIME });
    expect(clock.offset(1)).toBeUndefined();
  });

  for (const [device, ms] of [
    ["3 hours fast", THREE_HOURS],
    ["3 hours slow", -THREE_HOURS],
  ] as const)
    it(`on a device ${device} gives what brings its clock to the block's time`, () => {
      const clock = createChainClock();
      deviceClock(ms);
      clock.sample(1, { number: 1n, timestamp: BLOCK_TIME });
      expect(clock.offset(1)).toBe(-ms);
    });

  it("lets a block at most 5 minutes older than the device's clock change nothing; any other gives its whole difference", () => {
    for (const [age, offset] of [
      [0, 0],
      [1_000, 0],
      [14_000, 0],
      [FIVE_MINUTES, 0],
      [FIVE_MINUTES + 1_000, -FIVE_MINUTES - 1_000],
      [-1_000, 1_000],
      [-FIVE_MINUTES, FIVE_MINUTES],
    ] as const) {
      const clock = createChainClock();
      deviceClock(age);
      clock.sample(1, { number: 1n, timestamp: BLOCK_TIME });
      expect([age, clock.offset(1)]).toEqual([age, offset]);
    }
  });

  it("follows each newer block, also when the device's clock was set in between", () => {
    const clock = createChainClock();
    deviceClock(THREE_HOURS);
    clock.sample(1, { number: 1n, timestamp: BLOCK_TIME });
    deviceClock(14_000);
    clock.sample(1, { number: 2n, timestamp: BLOCK_TIME + 12n });
    expect(clock.offset(1)).toBe(0);
    deviceClock(24_000 - THREE_HOURS);
    clock.sample(1, { number: 3n, timestamp: BLOCK_TIME + 24n });
    expect(clock.offset(1)).toBe(THREE_HOURS);
  });

  it("keeps its offset when the same block, or an older one, arrives later", () => {
    const clock = createChainClock();
    deviceClock(THREE_HOURS);
    clock.sample(1, { number: 5n, timestamp: BLOCK_TIME });
    deviceClock(THREE_HOURS + 30_000);
    clock.sample(1, { number: 5n, timestamp: BLOCK_TIME });
    clock.sample(1, { number: 4n, timestamp: BLOCK_TIME - 12n });
    expect(clock.offset(1)).toBe(-THREE_HOURS);
  });
});
