import { createPublicClient, http, type PublicClient } from "viem";
import { readRpcUrl, type CourtConfig } from "./config.ts";

/**
 * One viem read client per config and chain, on the chain's configured read RPC.
 *
 * Exports and the screens that use them:
 * - readClient: court tree 05.1-05.5, juror 05.1-05.7, balances 05.7-05.10, token stats 05.12, the case reads 06, 07.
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
