interface Block {
  readonly number: bigint;
  /** Seconds. */
  readonly timestamp: bigint;
}

export interface ChainClock {
  /** Takes a block the moment it arrives. One that is not newer than the chain's last block is left out: by now its
   * time is further behind the chain's, so it would turn the clock back. */
  sample(chainId: number, block: Block): void;
  /** What to add to the device's clock to get the chain's, in ms; undefined before the chain's first block. */
  offset(chainId: number): number | undefined;
}

/** Each chain's time, from the blocks the app reads anyway: it sends no request of its own. */
export function createChainClock(): ChainClock {
  const samples = new Map<number, { readonly number: bigint; readonly offset: number }>();
  return {
    sample(chainId, { number, timestamp }) {
      const last = samples.get(chainId);
      if (last !== undefined && number <= last.number) return;
      samples.set(chainId, { number, offset: Number(timestamp) * 1000 - Date.now() });
    },
    offset: (chainId) => samples.get(chainId)?.offset,
  };
}
