import { numberToHex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureConfig } from "../core/testing/rpc-fixture.ts";
import { createChainClock } from "./chainClock.ts";

/** The latest block's time, in seconds. */
const BLOCK_TIME = 1_700_000_000;

/**
 * A chain whose latest block has BLOCK_TIME, or whose block read fails while `failing.on`; `answering` runs as the RPC
 * answers a block read.
 */
function chain(answering = () => {}) {
  const failing = { on: false };
  const { config, calls } = fixtureConfig([], {
    handle: ({ method }) => {
      if (method !== "eth_getBlockByNumber") return undefined;
      if (failing.on) throw new Error("The RPC is down.");
      answering();
      return { number: "0x10", hash: `0x${"00".repeat(32)}`, timestamp: numberToHex(BLOCK_TIME), transactions: [] };
    },
  });
  const blockReads = () => calls.filter((call) => call.method === "eth_getBlockByNumber").length;
  return { config, failing, blockReads };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the chain clock", () => {
  it("is device time before a chain's first sample", () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    expect(createChainClock(chain().config).now(1)).toBe(5_000);
  });

  it("after a sample runs at the latest block's time, measured against the device's clock when the block arrived", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(BLOCK_TIME * 1000 - 40_000);
    // The read takes 10 s of device time.
    const clock = createChainClock(chain(() => now.mockReturnValue(BLOCK_TIME * 1000 - 30_000)).config);
    await clock.sync(1);
    expect(clock.now(1)).toBe(BLOCK_TIME * 1000);
    now.mockReturnValue(BLOCK_TIME * 1000 - 25_000);
    expect(clock.now(1)).toBe(BLOCK_TIME * 1000 + 5_000);
    expect(clock.now(100)).toBe(BLOCK_TIME * 1000 - 25_000);
  });

  it("falls back to device time after a failed sample", async () => {
    vi.spyOn(Date, "now").mockReturnValue(BLOCK_TIME * 1000 - 30_000);
    const { config, failing } = chain();
    const clock = createChainClock(config);
    await clock.sync(1);
    failing.on = true;
    await expect(clock.sync(1)).resolves.toBeUndefined();
    expect(clock.now(1)).toBe(BLOCK_TIME * 1000 - 30_000);
  });

  it("is device time on a chain with no RPC configured, and samples it again when asked again", async () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    const clock = createChainClock(chain().config);
    const first = clock.sync(10200);
    await expect(first).resolves.toBeUndefined();
    expect(clock.now(10200)).toBe(5_000);
    expect(clock.sync(10200)).not.toBe(first);
  });

  it("joins a sample already in flight for the chain: one block read", async () => {
    const { config, blockReads } = chain();
    const clock = createChainClock(config);
    const first = clock.sync(1);
    expect(clock.sync(1)).toBe(first);
    await first;
    expect(blockReads()).toBe(1);
    await clock.sync(1);
    expect(blockReads()).toBe(2);
  });
});
