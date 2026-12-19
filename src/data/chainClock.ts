import { readClient, type CourtConfig } from "../core/index.ts";

export interface ChainClock {
  /** The chain's time in ms: the device's clock corrected by the last sample of that chain. */
  now(chainId: number): number;
  /** Samples the chain's latest block; one read per chain at a time, later calls join it. Never rejects. */
  sync(chainId: number): Promise<void>;
}

/**
 * Chain time from the latest block's timestamp, read through core's read client (the chain's configured RPC). Device
 * time until a chain's first sample and after a failed one. A sample's offset is the returned block's timestamp minus
 * the device time when the answer arrives. It samples only when asked: no polling.
 */
export function createChainClock(config: CourtConfig): ChainClock {
  const offsets = new Map<number, number>();
  const reads = new Map<number, Promise<void>>();

  async function sample(chainId: number): Promise<void> {
    try {
      // readClient throws for a chain with no RPC configured: device time, as for any failed read.
      const block = await readClient(config, chainId).getBlock();
      offsets.set(chainId, Number(block.timestamp) * 1000 - Date.now());
    } catch {
      offsets.delete(chainId);
    }
  }

  return {
    now: (chainId) => Date.now() + (offsets.get(chainId) ?? 0),
    sync(chainId) {
      const running = reads.get(chainId);
      if (running !== undefined) return running;
      const read = sample(chainId).finally(() => reads.delete(chainId));
      reads.set(chainId, read);
      return read;
    },
  };
}
