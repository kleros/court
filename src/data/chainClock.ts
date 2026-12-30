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
}

/**
 * The most, in ms, by which a block older than the device's clock says nothing against that clock: the node that gave
 * it can be this late, and taking its lag for an error of the clock would show more time left than there is.
 */
const LATE_NODE_MS = 5 * 60_000;

/** Each chain's time, from the blocks the app reads anyway: it sends no request of its own. */
export function createChainClock(): ChainClock {
  const samples = new Map<number, { readonly number: bigint; readonly offset: number }>();
  return {
    sample(chainId, { number, timestamp }) {
      const last = samples.get(chainId);
      if (last !== undefined && number <= last.number) return;
      const ahead = Number(timestamp) * 1000 - Date.now();
      samples.set(chainId, { number, offset: ahead < 0 && ahead >= -LATE_NODE_MS ? 0 : ahead });
    },
    offset: (chainId) => samples.get(chainId)?.offset,
  };
}
