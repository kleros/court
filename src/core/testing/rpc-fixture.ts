import { custom, toFunctionSelector, type Hex, type Transport } from "viem";
import type { CourtConfig, CourtContracts } from "../config.ts";
import type { CourtChainId } from "../chains.ts";

// Answers are written out word by word from the contract source,
// never encoded with the ABIs under test, so a wrong ABI copy cannot agree with its own fixture.

export type Word = bigint | number | boolean | Hex;

/** One 32-byte ABI word: unsigned integers and booleans big-endian, addresses left-padded. */
export function word(value: Word): string {
  if (typeof value === "boolean") return value ? "1".padStart(64, "0") : "".padStart(64, "0");
  if (typeof value === "string") return value.slice(2).toLowerCase().padStart(64, "0");
  return BigInt(value).toString(16).padStart(64, "0");
}

export function words(...values: Word[]): Hex {
  return `0x${values.map(word).join("")}`;
}

/** An ABI-encoded `string` return value: offset 0x20, byte length, UTF-8 bytes right-padded to 32 bytes. */
export function stringResult(text: string): Hex {
  const bytes = Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
  return `0x${word(0x20)}${word(bytes.length / 2)}${padded}`;
}

/** eth_call data: the selector of a signature written from the contract source, then the arguments as words. */
export function calldata(signature: string, ...args: Word[]): Hex {
  return `${toFunctionSelector(signature)}${args.map(word).join("")}`;
}

export interface Answer {
  readonly chainId: number;
  readonly to: Hex;
  readonly data: Hex;
  readonly result: Hex;
  /** Answers only an eth_call at this block; an answer without one answers at any block. */
  readonly block?: bigint;
}

export interface Call {
  readonly chainId: number;
  readonly method: string;
  readonly to?: string;
  readonly data?: string;
  /** eth_call's block argument as sent: a hex block number or a tag. */
  readonly block?: unknown;
  /** A Multicall3 aggregate3 call: the calls it carried, decoded word by word. */
  readonly inner?: readonly { readonly to: string; readonly data: string }[];
}

/** Multicall3, the same address on every chain (viem's chain definitions; mds1/multicall deployments). */
export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

/** aggregate3((address target, bool allowFailure, bytes callData)[]) from the Multicall3 source. */
const AGGREGATE3 = toFunctionSelector("aggregate3((address,bool,bytes)[])");

export interface FixtureOptions {
  /** eth_blockNumber's answer (default 0x100); a promise = an answer the test holds. */
  readonly blockNumber?: bigint | Promise<bigint>;
  /** Answers another method (eth_getCode, eth_getTransactionReceipt...); undefined = not handled (the fixture
   * throws). */
  readonly handle?: (request: { chainId: number; method: string; params: readonly unknown[] }) => unknown;
  /** Fails the n-th (0-based) aggregate3 request as a whole, as a transport error would. */
  readonly failAggregate?: (index: number) => boolean;
}

/** Reads aggregate3 calldata word by word: offset, length, one offset per tuple, then each (address, bool, bytes). */
function decodeAggregate3(data: string): { to: string; data: string }[] {
  const body = data.slice(10);
  const at = (byte: number) => Number(BigInt(`0x${body.slice(byte * 2, byte * 2 + 64)}`));
  const array = at(0);
  const length = at(array);
  const base = array + 32;
  const calls: { to: string; data: string }[] = [];
  for (let i = 0; i < length; i++) {
    const tuple = base + at(base + 32 * i);
    const bytes = tuple + at(tuple + 64);
    const size = at(bytes);
    calls.push({
      to: `0x${body.slice(tuple * 2 + 24, tuple * 2 + 64)}`,
      data: `0x${body.slice((bytes + 32) * 2, (bytes + 32 + size) * 2)}`,
    });
  }
  return calls;
}

/** aggregate3's return value written word by word: (bool success, bytes returnData)[]. */
function encodeAggregate3Result(results: readonly { success: boolean; data: string }[]): Hex {
  const tuples = results.map(({ success, data }) => {
    const bytes = data.slice(2);
    const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
    return `${word(success)}${word(0x40)}${word(bytes.length / 2)}${padded}`;
  });
  let offset = 32 * tuples.length;
  const offsets = tuples.map((tuple) => {
    const current = offset;
    offset += tuple.length / 2;
    return word(current);
  });
  return `0x${word(0x20)}${word(results.length)}${offsets.join("")}${tuples.join("")}`;
}

/**
 * A transport factory for CourtConfig.transport that answers eth_call from a fixed list and records every request.
 * Multicall3 aggregate3 calls are answered call by call from the same list (a call with no answer fails inside the
 * aggregate, as a revert would); eth_blockNumber answers `options.blockNumber`.
 */
export function rpcFixture(answers: readonly Answer[], options: FixtureOptions = {}) {
  const calls: Call[] = [];
  let aggregates = 0;
  const transport = (_url: string, chainId: number): Transport =>
    custom(
      {
        async request({ method, params }: { method: string; params?: unknown }) {
          const list = (Array.isArray(params) ? params : []) as unknown[];
          if (method === "eth_blockNumber") {
            calls.push({ chainId, method });
            return `0x${(await (options.blockNumber ?? 0x100n)).toString(16)}`;
          }
          if (method !== "eth_call") {
            calls.push({ chainId, method });
            const handled = options.handle?.({ chainId, method, params: list });
            if (handled === undefined) throw new Error(`fixture: unexpected ${method}`);
            return handled;
          }
          const [tx, block] = list as [{ to?: string; data?: string }?, unknown?];
          const atBlock = typeof block === "string" && /^0x[0-9a-f]+$/i.test(block) ? BigInt(block) : undefined;
          const find = (to: string | undefined, data: string | undefined) => {
            const same = answers.filter(
              (a) => a.chainId === chainId && a.to.toLowerCase() === to?.toLowerCase() && a.data === data,
            );
            return (
              same.find((a) => a.block !== undefined && a.block === atBlock) ?? same.find((a) => a.block === undefined)
            );
          };
          if (tx?.to?.toLowerCase() === MULTICALL3 && tx.data?.startsWith(AGGREGATE3)) {
            const inner = decodeAggregate3(tx.data);
            calls.push({ chainId, method, to: tx.to, data: tx.data, block, inner });
            if (options.failAggregate?.(aggregates++)) throw new Error("fixture: aggregate3 request failed");
            return encodeAggregate3Result(
              inner.map((call) => {
                const answer = find(call.to, call.data);
                return answer === undefined ? { success: false, data: "0x" } : { success: true, data: answer.result };
              }),
            );
          }
          calls.push({ chainId, method, to: tx?.to, data: tx?.data, block });
          if (tx === undefined) throw new Error(`fixture: unexpected ${method}`);
          const answer = find(tx.to, tx.data);
          if (answer === undefined) throw new Error(`fixture: no answer for ${tx.to} ${tx.data} on ${chainId}`);
          return answer.result;
        },
      },
      { retryCount: 0 },
    );
  return { transport, calls };
}

/** Made-up contract addresses, one set per chain, so a read against the wrong contract or chain finds no answer. */
export const addresses = {
  1: {
    klerosLiquid: "0x1000000000000000000000000000000000000001",
    klerosLiquidExtraViews: "0x1000000000000000000000000000000000000002",
    pinakion: "0x1000000000000000000000000000000000000003",
    policyRegistry: "0x1000000000000000000000000000000000000004",
    uniswapV2Router02: "0x1000000000000000000000000000000000000005",
    uniswapV2Factory: "0x1000000000000000000000000000000000000006",
    merkleRedeem: "0x100000000000000000000000000000000000000a",
  },
  100: {
    klerosLiquid: "0x6400000000000000000000000000000000000001",
    klerosLiquidExtraViews: "0x6400000000000000000000000000000000000002",
    pinakion: "0x6400000000000000000000000000000000000003",
    policyRegistry: "0x6400000000000000000000000000000000000004",
    rawPinakion: "0x6400000000000000000000000000000000000005",
    merkleRedeem: "0x640000000000000000000000000000000000000a",
  },
} as const satisfies Partial<Record<CourtChainId, CourtContracts>>;

/** A config for chains 1 and 100 on the fixture transport; the RPC URLs are never contacted. */
export function fixtureConfig(
  answers: readonly Answer[],
  options: FixtureOptions = {},
): { config: CourtConfig; calls: Call[] } {
  const { transport, calls } = rpcFixture(answers, options);
  return {
    config: {
      rpcUrls: { 1: "https://rpc.invalid/1", 100: "https://rpc.invalid/100" },
      contracts: addresses,
      transport,
    },
    calls,
  };
}
