import { createPublicClient, http, type PublicClient } from "viem";
import { readRpcUrl, type CourtConfig } from "./config.ts";

/**
 * One viem read client per config and chain, on the chain's configured read RPC.
 */

const clients = new WeakMap<CourtConfig, Map<number, PublicClient>>();

export function readClient(config: CourtConfig, chainId: number): PublicClient {
  let perChain = clients.get(config);
  if (perChain === undefined) {
    perChain = new Map();
    clients.set(config, perChain);
  }
  let client = perChain.get(chainId);
  if (client === undefined) {
    // readRpcUrl throws "Unsupported chain ID" for a chain without a read RPC, before any transport exists.
    const url = readRpcUrl(config, chainId);
    client = createPublicClient({ transport: config.transport?.(url, chainId) ?? http(url) });
    perChain.set(chainId, client);
  }
  return client;
}
