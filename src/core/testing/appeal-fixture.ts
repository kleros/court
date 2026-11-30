import { custom, keccak256, toBytes, type Hex, type Transport } from "viem";
import type { CourtConfig } from "../config.ts";

// Test support only (no app code imports it). A fake chain for the appeal reads (block headers at fixed seconds per
// block, logs with a largest eth_getLogs range, code, storage and eth_call answers), and a transport that replays the
// requests the oracle recorded from master's code, in order or by request. topic0 values are hashed here from the
// event signatures (ERC-792 IArbitrable / IArbitrator, the Dispute Resolver's and Reality proxies' RulingFunded), not
// taken from the code under test.

export const appealTopics = {
  Ruling: keccak256(toBytes("Ruling(address,uint256,uint256)")),
  RulingFunded: keccak256(toBytes("RulingFunded(uint256,uint256,uint256)")),
  AppealPossible: keccak256(toBytes("AppealPossible(uint256,address)")),
} as const;

/** The fixture's KlerosLiquid per chain (chains 1 and 100: the rpc-fixture addresses; the oracle uses the same). */
export const ARBITRATORS = {
  1: "0x1000000000000000000000000000000000000001",
  100: "0x6400000000000000000000000000000000000001",
  11155111: "0xaa36a70000000000000000000000000000000001",
} as const;

/** A config for chains 1, 100 and 11155111 on `transport`; the RPC URLs are never contacted. */
export function appealConfig(transport: (url: string, chainId: number) => Transport): CourtConfig {
  return {
    rpcUrls: { 1: "http://rpc.invalid/1", 100: "http://rpc.invalid/100", 11155111: "http://rpc.invalid/11155111" },
    contracts: {
      1: { klerosLiquid: ARBITRATORS[1] },
      100: { klerosLiquid: ARBITRATORS[100] },
      11155111: { klerosLiquid: ARBITRATORS[11155111] },
    },
    transport,
  };
}

/** One 32-byte word, lowercase hex with 0x. */
export const word = (value: bigint | number | string): Hex =>
  `0x${BigInt(value).toString(16).padStart(64, "0")}` as Hex;

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });

export const appealErrors = {
  range: () => rpcError(-32005, "query exceeds max block range"),
  internal: () => rpcError(-32000, "internal server error"),
  reverted: () => rpcError(3, "execution reverted"),
};

// ---------------------------------------------------------------------------------------------------------------
// Replay of the oracle's recorded requests

interface Recorded {
  readonly method: string;
  readonly params: unknown;
  readonly answer: { readonly result?: unknown; readonly error?: { readonly code: number; readonly message: string } };
}

/** JSON with sorted keys and lowercase strings: requests compare equal whatever their key order and hex case. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "string") return item.toLowerCase();
    if (item && typeof item === "object" && !Array.isArray(item))
      return Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)));
    return item;
  });
}

/**
 * A transport answering from master's recorded requests. "sequence": the n-th request must equal the n-th recorded one
 * (else it fails and the mismatch is listed); "lookup": a request gets the answer of the first equal recorded one.
 */
export function replayTransport(recorded: readonly string[], mode: "sequence" | "lookup") {
  const entries = recorded.map((text) => JSON.parse(text) as Recorded);
  const sent: { method: string; params: unknown }[] = [];
  const mismatches: string[] = [];
  const transport = (): Transport =>
    custom({
      async request({ method, params }: { method: string; params?: unknown }) {
        const index = sent.length;
        sent.push({ method, params });
        await Promise.resolve();
        const key = canonical({ method, params });
        const entry =
          mode === "sequence"
            ? entries[index]
            : entries.find((candidate) => canonical({ method: candidate.method, params: candidate.params }) === key);
        if (entry === undefined || canonical({ method: entry.method, params: entry.params }) !== key) {
          mismatches.push(`#${index} ${method} ${JSON.stringify(params)}`);
          throw new Error("fixture: request not recorded");
        }
        if (entry.answer.error) throw rpcError(entry.answer.error.code, entry.answer.error.message);
        if (!("result" in entry.answer)) return undefined;
        return entry.answer.result;
      },
    });
  return { transport, sent, mismatches, entries };
}

// ---------------------------------------------------------------------------------------------------------------
// A fake chain (master's appeal-display-reads.test.js harness, ported)

export interface RawLog {
  readonly address: string;
  readonly blockNumber: string;
  readonly topics: readonly string[];
  readonly data: string;
  readonly transactionHash: string;
  readonly logIndex: string;
  readonly removed?: boolean;
}

let logCounter = 0;
export function rawLog(
  address: string,
  block: number,
  topics: readonly string[],
  data: string = "0x",
  logIndex = 0,
): RawLog {
  return {
    address,
    blockNumber: `0x${block.toString(16)}`,
    topics,
    data,
    transactionHash: word(++logCounter),
    logIndex: `0x${logIndex.toString(16)}`,
  };
}

export interface AppealChain {
  latest: number;
  /** Largest eth_getLogs range answered; a larger one gets a -32005 range error. */
  maxRange: number;
  /** Timestamp of block n: T0 + secondsPerBlock · n. */
  secondsPerBlock: number;
  logs: RawLog[];
  /** Lowercase address -> code. */
  code: Record<string, string>;
  /** Lowercase address -> decimal slot -> value. */
  storage: Record<string, Record<string, bigint>>;
  /** Lowercase address -> eth_call data (lowercase) -> answer data, or an error to throw. */
  calls: Record<string, Record<string, Hex | Error>>;
  /** An answer to use instead (`{ result }`, `{ error }`, `{ noResult: true }`), or undefined. */
  override?: (method: string, params: readonly unknown[]) => ChainAnswer | undefined;
}

export type ChainAnswer = { readonly result: unknown } | { readonly error: Error } | { readonly noResult: true };

export const T0 = 1_600_000_000;
export const timestampOf = (chain: AppealChain, block: number) => T0 + chain.secondsPerBlock * block;

export function appealChain(overrides: Partial<AppealChain> = {}): AppealChain {
  return {
    latest: 600000,
    maxRange: Infinity,
    secondsPerBlock: 12,
    logs: [],
    code: {},
    storage: {},
    calls: {},
    ...overrides,
  };
}

function answer(chain: AppealChain, method: string, params: readonly unknown[]): ChainAnswer {
  const override = chain.override?.(method, params);
  if (override) return override;
  if (method === "eth_getBlockByNumber") {
    const block = params[0] === "latest" ? chain.latest : Number(params[0]);
    if (block > chain.latest) return { result: null };
    return { result: { number: `0x${block.toString(16)}`, timestamp: `0x${timestampOf(chain, block).toString(16)}` } };
  }
  if (method === "eth_getLogs") {
    const filter = params[0] as { address: string; topics: (string | null)[]; fromBlock: string; toBlock: string };
    const [from, to] = [Number(filter.fromBlock), Number(filter.toBlock)];
    if (to - from + 1 > chain.maxRange) return { error: appealErrors.range() };
    return {
      result: chain.logs.filter((log) => {
        const block = Number(log.blockNumber);
        return (
          log.address.toLowerCase() === filter.address.toLowerCase() &&
          block >= from &&
          block <= to &&
          filter.topics.every((t, i) => t === null || log.topics[i]?.toLowerCase() === t.toLowerCase())
        );
      }),
    };
  }
  if (method === "eth_getCode") return { result: chain.code[String(params[0]).toLowerCase()] ?? "0x" };
  if (method === "eth_getStorageAt") {
    const slots = chain.storage[String(params[0]).toLowerCase()] ?? {};
    return { result: word(slots[BigInt(params[1] as string).toString()] ?? 0n) };
  }
  if (method === "eth_call") {
    const { to, data } = params[0] as { to: string; data: string };
    const found = chain.calls[to.toLowerCase()]?.[data.toLowerCase()];
    if (found === undefined) return { error: appealErrors.reverted() };
    return found instanceof Error ? { error: found } : { result: found };
  }
  throw new Error(`fixture: unexpected ${method}`);
}

export interface ChainCall {
  readonly method: string;
  readonly params: readonly unknown[];
}

/** A transport over a fake chain, recording every request as it reaches the transport. */
export function appealChainTransport(chain: AppealChain) {
  const calls: ChainCall[] = [];
  const transport = (): Transport =>
    custom({
      async request({ method, params }: { method: string; params?: unknown }) {
        const list = (params ?? []) as readonly unknown[];
        calls.push({ method, params: list });
        await Promise.resolve();
        const result = answer(chain, method, list);
        if ("error" in result) throw result.error;
        if ("noResult" in result) return undefined;
        return result.result;
      },
    });
  return { transport, calls, getLogs: () => calls.filter((call) => call.method === "eth_getLogs") };
}

/** The [fromBlock, toBlock] of a recorded eth_getLogs call. */
export const logRange = (call: ChainCall): [number, number] => {
  const filter = call.params[0] as { fromBlock: string; toBlock: string };
  return [Number(filter.fromBlock), Number(filter.toBlock)];
};

/** A clock whose sleep moves time forward at once. */
export function fakeClock(start = 0) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

/** An in-memory Web Storage stand-in with key enumeration. */
export function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}
