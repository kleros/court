interface Block {
  readonly number: bigint;
  /** Seconds. */
  readonly timestamp: bigint;
}

export interface ChainClock {
  /** Takes a block the moment it arrives. One that is not newer than the chain's last block is left out: by now its
   * time is further behind the chain's, so it would turn the clock back. */
  sample(chainId: number, block: Block): void;
  /** What to add to the device's clock to get the chain's, in ms: 0 when the chain's last block says nothing against that
   * clock (LATE_NODE_MS); undefined before the first one. */
  offset(chainId: number): number | undefined;
  /** Whether the device's clock is less than a minute, either way, from where it stood when the chain's last block came. */
  isRecent(chainId: number): boolean;
  /** A time of the chain, in ms, as the moment the device's clock shows then; unchanged before the chain's first block. */
  onDevice(chainId: number, time: number): number;
}

/**
 * The most, in ms, by which a block older than the device's clock says nothing against that clock: the node that gave
 * it can be this late, and taking its lag for an error of the clock would show more time left than there is.
 */
const LATE_NODE_MS = 5 * 60_000;

/** Each chain's time, from the blocks that reads of the chain hand in: it sends no request of its own. */
export function createChainClock(): ChainClock {
  const samples = new Map<number, { readonly number: bigint; readonly offset: number; readonly at: number }>();
  return {
    sample(chainId, { number, timestamp }) {
      const last = samples.get(chainId);
      if (last !== undefined && number <= last.number) return;
      const at = Date.now();
      const ahead = Number(timestamp) * 1000 - at;
      samples.set(chainId, { number, offset: ahead < 0 && ahead >= -LATE_NODE_MS ? 0 : ahead, at });
    },
    offset: (chainId) => samples.get(chainId)?.offset,
    isRecent: (chainId) => Math.abs(Date.now() - (samples.get(chainId)?.at ?? -Infinity)) < 60_000,
    onDevice: (chainId, time) => time - (samples.get(chainId)?.offset ?? 0),
  };
}
