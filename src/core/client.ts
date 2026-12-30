import { createPublicClient, hexToBigInt, http, type PublicClient } from "viem";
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

/**
 * The latest block's number, from a request made now. viem's getBlockNumber joins a request still under way, even with
 * `cacheTime: 0`, so a read started after a transaction could get a block from before it.
 */
export async function latestBlock(client: PublicClient): Promise<bigint> {
  return hexToBigInt(await client.request({ method: "eth_blockNumber" }));
}

/**
 * The latest block's number and time, in seconds; one without either rejects, because BigInt reads an empty text as 0.
 * `retryCount`: how often a request that failed is made again, viem's own number by default.
 */
export async function latestHeader(client: PublicClient, options?: { readonly retryCount: number }) {
  const block = await client.request({ method: "eth_getBlockByNumber", params: ["latest", false] }, options);
  if (!block?.number || !block.timestamp) throw new Error("The chain answered an incomplete block");
  return { number: BigInt(block.number), timestamp: BigInt(block.timestamp) };
}
