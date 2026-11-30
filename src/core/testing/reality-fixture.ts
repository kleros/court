import { custom, keccak256, toBytes, toFunctionSelector, type Hex, type Transport } from "viem";
import type { RawLog } from "./log-fixture.ts";
import { word } from "./rpc-fixture.ts";

// Test support only (no app code imports it). Reality.eth and proxy logs written word by word from the event
// signatures of the Reality.eth v3 and Kleros proxy sources (as master's lookup names them), never encoded with the
// code under test, and fake chains that answer the lookup's JSON-RPC methods and record every request.

export const realityTopics = {
  mapping: keccak256(toBytes("DisputeIDToQuestionID(uint256,bytes32)")),
  created: keccak256(toBytes("ArbitrationCreated(bytes32,address,uint256)")),
  question: keccak256(
    toBytes("LogNewQuestion(bytes32,address,uint256,string,bytes32,address,uint32,uint32,uint256,uint256)"),
  ),
  template: keccak256(toBytes("LogNewTemplate(uint256,address,string)")),
} as const;

export const selectors = {
  templates: toFunctionSelector("templates(uint256)"),
  arbitrationCreatedBlock: toFunctionSelector("arbitrationCreatedBlock(uint256)"),
} as const;

export const D = "␟";

const topic = (value: bigint | number | Hex) => `0x${word(value)}`;
const utf8Hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** ABI tail of one dynamic `string`/`bytes`: length word, then the bytes right-padded to 32-byte words. */
function tail(bytes: string): string {
  return `${word(bytes.length / 2)}${bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0")}`;
}

/** Text as UTF-8, or raw bytes given as `{ hex }` (to write bytes that are not valid UTF-8). */
export type Text = string | { readonly hex: string };
const bytesOf = (text: Text) => (typeof text === "string" ? utf8Hex(text) : text.hex);

/** LogNewQuestion data: (uint256 template_id, string question, address, uint32, uint32, uint256, uint256). */
export function questionData(templateId: bigint | number, question: Text): Hex {
  const head = [word(templateId), word(7 * 32), word("0x00000000000000000000000000000000000000aa" as Hex)];
  return `0x${head.join("")}${word(86400)}${word(0)}${word(0)}${word(1)}${tail(bytesOf(question))}`;
}

/** LogNewTemplate data: one string. */
export function templateData(template: Text): Hex {
  return `0x${word(32)}${tail(bytesOf(template))}`;
}

let counter = 0;
function raw(address: string, topics: string[], data: string, block: number): RawLog {
  counter++;
  return {
    address,
    topics,
    data,
    blockNumber: `0x${block.toString(16)}`,
    logIndex: "0x0",
    transactionHash: `0x${word(BigInt(block) * 100000n + BigInt(counter))}`,
    blockHash: `0x${word(BigInt(block) + 7n)}`,
    transactionIndex: "0x0",
    removed: false,
  };
}

export function questionLog(p: {
  reality: string;
  block: number;
  questionId: Hex;
  templateId: bigint | number;
  question: Text;
}): RawLog {
  return raw(
    p.reality,
    [realityTopics.question, p.questionId, topic(0), topic(0)],
    questionData(p.templateId, p.question),
    p.block,
  );
}

export function templateLog(p: {
  reality: string;
  block: number;
  templateId: bigint | number;
  template: Text;
}): RawLog {
  return raw(p.reality, [realityTopics.template, topic(p.templateId), topic(0)], templateData(p.template), p.block);
}

/** DisputeIDToQuestionID(uint256 indexed disputeID, bytes32 questionID) of a single-chain proxy. */
export function mappingLog(p: { proxy: string; block: number; disputeId: bigint; questionId: Hex }): RawLog {
  return raw(p.proxy, [realityTopics.mapping, topic(p.disputeId)], p.questionId, p.block);
}

/** ArbitrationCreated(bytes32 indexed questionID, address indexed requester, uint256 indexed disputeID). */
export function createdLog(p: { proxy: string; block: number; disputeId: bigint; questionId: Hex }): RawLog {
  return raw(p.proxy, [realityTopics.created, p.questionId, topic(0), topic(p.disputeId)], "0x", p.block);
}

/** eth_call data and answer of `templates(id)` and `arbitrationCreatedBlock(id)`. */
export const callData = (selector: Hex, arg: bigint | number): Hex => `${selector}${word(arg)}`;
export const uintResult = (value: bigint | number): Hex => `0x${word(value)}`;

// ---------------------------------------------------------------------------------------------------------------
// Fake chains (master's reality-question.test.js harness, ported)

export interface FakeChain {
  latest: number;
  /** Largest eth_getLogs range answered; a larger one gets a -32005 range error. */
  maxRange: number;
  logs: RawLog[];
  /** templates(id) => block. */
  templates: Record<string, number>;
  /** arbitrationCreatedBlock(id) => block, answered for `createdBlockProxy` only. */
  createdBlocks: Record<string, number>;
  createdBlockProxy?: string;
  /** Seconds per block (timestamps = 1e9 + secondsPerBlock * block). */
  secondsPerBlock: number;
  duplicateLogs?: boolean;
  /** Returns an answer (`{ result }`, `{ error }`, `{ noResult: true }`) to use instead, or undefined. */
  onRequest?: (method: string, params: readonly unknown[]) => RpcAnswer | undefined;
}

export type RpcAnswer = { readonly result: unknown } | { readonly error: Error } | { readonly noResult: true };

export interface RpcCall {
  readonly chainId: number;
  readonly method: string;
  readonly params: readonly unknown[];
}

export const timestampOf = (chain: FakeChain, block: number) => 1e9 + chain.secondsPerBlock * block;

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });
export const errors = {
  range: (max: number) => rpcError(-32005, `query exceeds max block range ${max}`),
  internal: () => rpcError(-32000, "internal server error"),
  rateLimited: () => rpcError(-32005, "rate limit exceeded"),
  reverted: () => rpcError(3, "execution reverted"),
};

function matches(log: RawLog, filter: { address?: string; topics?: (string | null)[] }, from: number, to: number) {
  const block = Number(log.blockNumber);
  return (
    log.address.toLowerCase() === filter.address?.toLowerCase() &&
    block >= from &&
    block <= to &&
    (filter.topics ?? []).every((t, i) => t === null || log.topics[i]?.toLowerCase() === t.toLowerCase())
  );
}

function answer(chainId: number, chain: FakeChain, method: string, params: readonly unknown[]): RpcAnswer {
  const override = chain.onRequest?.(method, params);
  if (override) return override;
  if (method === "eth_blockNumber") return { result: `0x${chain.latest.toString(16)}` };
  if (method === "eth_getBlockByNumber") {
    const block = params[0] === "latest" ? chain.latest : Number(params[0]);
    if (block > chain.latest) return { result: null };
    return {
      result: { number: `0x${block.toString(16)}`, timestamp: `0x${timestampOf(chain, block).toString(16)}` },
    };
  }
  if (method === "eth_call") {
    const { to, data } = params[0] as { to: string; data: string };
    const arg = BigInt(`0x${data.slice(10)}`).toString();
    if (data.startsWith(selectors.templates)) return { result: uintResult(chain.templates[arg] ?? 0) };
    if (data.startsWith(selectors.arbitrationCreatedBlock) && to.toLowerCase() === chain.createdBlockProxy)
      return { result: uintResult(chain.createdBlocks[arg] ?? 0) };
    return { error: errors.reverted() };
  }
  if (method === "eth_getLogs") {
    const filter = params[0] as { address?: string; topics?: (string | null)[]; fromBlock: string; toBlock: string };
    const from = Number(filter.fromBlock);
    const to = Number(filter.toBlock);
    if (to - from + 1 > chain.maxRange) return { error: errors.range(chain.maxRange) };
    const result = chain.logs.filter((log) => matches(log, filter, from, to));
    return { result: chain.duplicateLogs ? [...result, ...result] : result };
  }
  throw new Error(`fixture: unexpected ${method} on ${chainId}`);
}

/** A CourtConfig transport over fake chains, recording every request as it reaches the transport. */
export function fakeChains(chains: Record<number, FakeChain>) {
  const calls: RpcCall[] = [];
  const transport = (_url: string, chainId: number): Transport =>
    custom({
      async request({ method, params }: { method: string; params?: unknown }) {
        const list = (params ?? []) as readonly unknown[];
        calls.push({ chainId, method, params: list });
        await Promise.resolve();
        const chain = chains[chainId];
        if (chain === undefined) throw new Error(`fixture: no chain ${chainId}`);
        const result = answer(chainId, chain, method, list);
        if ("error" in result) throw result.error;
        if ("noResult" in result) return undefined;
        return result.result;
      },
    });
  return {
    transport,
    calls,
    count: (predicate: (call: RpcCall) => boolean = () => true) => calls.filter(predicate).length,
    getLogs: (chainId?: number) =>
      calls.filter((call) => call.method === "eth_getLogs" && (chainId === undefined || call.chainId === chainId)),
  };
}

/** The filter of a recorded eth_getLogs call. */
export const filterOf = (call: RpcCall) =>
  call.params[0] as { address: string; topics: (string | null)[]; fromBlock: string; toBlock: string };
