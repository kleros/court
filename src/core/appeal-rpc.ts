import {
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  numberToHex,
  pad,
  type AbiFunction,
  type AbiParameter,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { classifyLogError, logClient } from "./binding.ts";
import type { CourtConfig } from "./config.ts";

/**
 * The JSON-RPC layer of the appeal reads (core/appeal-reads.ts, core/appeal-funding.ts) and of the notification scan
 * (core/notifications.ts): master's createRpc, getLogs, findLogs, findAllLogs and getBlockHeader
 * (src/temp/reality-question.js, origin/master 6df637a) on the court's read RPC through core/binding.ts logClient, with
 * these rules on top:
 * - One read context per read: at most 1500 requests (retries included) and 30 s, checked before each request; each
 *   request has the log client's 20 s timeout. Errors other than a log search refused for its range are retried after
 *   500 ms and 2000 ms. Requests a read sends through another client are counted with `spend` before they go out.
 * - D-57: an answer with no `result`, a `null` log list, a header that is missing or for another block, a transaction
 *   that is missing or another one, code or a storage word that is not hex: errors, never an empty value.
 * - Every returned log is checked here: a log whose address is not 20 bytes of hex, whose topics are not a list of
 *   32-byte hex words, or without a block number, log index or transaction hash is an error (D-57: never left out); a
 *   well-formed log is used only when emitted by the filter's address with the filter's topics, inside the requested
 *   blocks, not removed and not repeated (transaction hash and log index); other well-formed logs are ignored. A log's
 *   transaction index and block time are kept when the provider sends them as quantities.
 * - eth_call answers are used only when they are the canonical ABI encoding of the values they decode to (trailing
 *   bytes allowed); any other answer is unreadable. `string` outputs are decoded as their bytes (the same encoding)
 *   and given as 0x hex, so text that is not UTF-8 is read like any other.
 * - Error kinds stay apart: `budget`, `deadline` (LimitError), `range` (a log search refused even at the smallest
 *   window), `rpc` (any other request failure), and UnreadableError for chain data that gives no value.
 *
 * Exports (used by core/appeal-reads.ts, core/appeal-funding.ts and core/notifications.ts; not re-exported by
 * core/index.ts): createRpc, Rpc, AppealClock, UnreadableError, UnreadableReason, ReadErrorKind, readFailure,
 * isRangeLimitError, spend, getBlockHeader, BlockHeader, getTransaction, Transaction, getLogs, findLogs, findAllLogs,
 * LogFilter, Log, callFunction, callRaw, decodeAnswer, getCode, getStorage, uintTopic, addressTopic.
 */

const APPEAL_READ_LIMITS = {
  deadlineMs: 30_000,
  requestBudget: 1500,
  retryDelaysMs: [500, 2000],
  windowSize: 10_000,
  minWindowSize: 100,
  windowShrinkFactor: 5,
  concurrency: 8,
} as const;

/** Time source of the read deadline and the retry waits; tests pass a fake one. */
export interface AppealClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export type ReadErrorKind = "budget" | "deadline" | "range" | "rpc";

/**
 * Why chain data gives no value: `head-before-start` (the RPC's newest block is older than the execution period's
 * start), `start-before-first-block` (block 1 is not before the start), `window-outside-range` (the blocks to scan are
 * not inside [first block at the start, head]), `too-many-logs` (more Ruling logs than headers read for them),
 * `undecodable-answer` / `non-canonical-answer` (an eth_call answer), `unexpected` (a funding check failed; `what`
 * names it).
 */
export type UnreadableReason =
  | "head-before-start"
  | "start-before-first-block"
  | "window-outside-range"
  | "too-many-logs"
  | "undecodable-answer"
  | "non-canonical-answer"
  | "unexpected";

class LimitError extends Error {
  readonly kind: "budget" | "deadline";
  constructor(kind: "budget" | "deadline") {
    super(`Appeal read: ${kind} spent`);
    this.kind = kind;
  }
}

export class UnreadableError extends Error {
  readonly reason: UnreadableReason;
  readonly what?: string;
  constructor(reason: UnreadableReason, what?: string) {
    super(`Appeal read: ${reason}${what === undefined ? "" : ` (${what})`}`);
    this.reason = reason;
    if (what !== undefined) this.what = what;
  }
}

/** D-57: a JSON-RPC answer with no result, or of the wrong shape. */
class AnswerError extends Error {}

/** A request other than eth_getLogs that failed after its retries. */
class RequestError extends Error {
  constructor(method: string, cause: unknown) {
    super(`Appeal read: ${method} failed`, { cause });
  }
}

interface ReadContext {
  requests: number;
  readonly limit: number;
  readonly deadline: number;
  readonly clock: AppealClock;
}

export interface Rpc {
  readonly client: PublicClient;
  readonly context: ReadContext;
  /** The accepted log window size, remembered for the rest of the read (master's rpc.windowSize). */
  windowSize?: number;
}

/** A read context on the chain's read RPC. Throws `Unsupported chain ID` for a chain without one. */
export function createRpc(config: CourtConfig, chainId: number, clock: AppealClock): Rpc {
  const client = logClient(config, chainId);
  return {
    client,
    context: {
      requests: 0,
      limit: APPEAL_READ_LIMITS.requestBudget,
      deadline: clock.now() + APPEAL_READ_LIMITS.deadlineMs,
      clock,
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A log search refused for its range or size (master's isRangeLimitError, via core/binding.ts classifyLogError). */
export function isRangeLimitError(error: unknown): boolean {
  if (error instanceof LimitError || error instanceof AnswerError || error instanceof RequestError) return false;
  if (error instanceof UnreadableError) return false;
  return classifyLogError(error) === "range";
}

type ReadFailure =
  | { readonly status: "error"; readonly kind: ReadErrorKind }
  | { readonly status: "unreadable"; readonly reason: UnreadableReason; readonly what?: string };

/** The value a read that threw ends with. */
export function readFailure(error: unknown): ReadFailure {
  if (error instanceof LimitError) return { status: "error", kind: error.kind };
  if (error instanceof UnreadableError)
    return error.what === undefined
      ? { status: "unreadable", reason: error.reason }
      : { status: "unreadable", reason: error.reason, what: error.what };
  if (isRangeLimitError(error)) return { status: "error", kind: "range" };
  return { status: "error", kind: "rpc" };
}

type RawRequest = (
  args: { method: string; params: unknown },
  options: { retryCount: number; dedupe: boolean },
) => Promise<unknown>;

/** Counts `requests` requests against the read context before they are sent; LimitError once that would pass its
 * budget, or its time is spent. */
export function spend(rpc: Rpc, requests: number): void {
  const { context } = rpc;
  if (context.requests + requests > context.limit) throw new LimitError("budget");
  if (context.clock.now() > context.deadline) throw new LimitError("deadline");
  context.requests += requests;
}

async function sendOnce(rpc: Rpc, method: string, params: unknown): Promise<unknown> {
  spend(rpc, 1);
  const result = await (rpc.client.request as unknown as RawRequest)(
    { method, params },
    { retryCount: 0, dedupe: false },
  );
  if (result === undefined) throw new AnswerError(`The ${method} answer has no result`);
  return result;
}

/** Range-limit errors of log searches go back to the caller (which narrows the range); others are retried. */
async function send(rpc: Rpc, method: string, params: unknown): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sendOnce(rpc, method, params);
    } catch (error) {
      if (error instanceof LimitError) throw error;
      const rangeLimited = method === "eth_getLogs" && isRangeLimitError(error);
      if (attempt >= APPEAL_READ_LIMITS.retryDelaysMs.length || rangeLimited)
        throw method === "eth_getLogs" ? error : new RequestError(method, error);
      await rpc.context.clock.sleep(APPEAL_READ_LIMITS.retryDelaysMs[attempt] ?? 0);
    }
  }
}

function quantity(value: unknown): number {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) throw new AnswerError("Not a quantity");
  const number = Number(BigInt(value));
  if (!Number.isSafeInteger(number)) throw new AnswerError("Quantity too large");
  return number;
}

export interface BlockHeader {
  readonly number: number;
  readonly timestamp: number;
}

/** eth_getBlockByNumber(block, false): its number and timestamp; a missing header, or one for another block, is an
 * error. */
export async function getBlockHeader(rpc: Rpc, block: number | "latest"): Promise<BlockHeader> {
  const header = await send(rpc, "eth_getBlockByNumber", [block === "latest" ? block : numberToHex(block), false]);
  if (!isRecord(header)) throw new AnswerError(`Block ${block} not found`);
  const parsed = { number: quantity(header.number), timestamp: quantity(header.timestamp) };
  if (block !== "latest" && parsed.number !== block) throw new AnswerError(`Block ${block} answered as another block`);
  return parsed;
}

export interface Transaction {
  /** Lowercase; null for a contract creation. */
  readonly to: Address | null;
  /** Lowercase. */
  readonly input: Hex;
}

/** eth_getTransactionByHash(hash): its recipient and input; a missing transaction, or one answered for another hash,
 * is an error. */
export async function getTransaction(rpc: Rpc, hash: string): Promise<Transaction> {
  const transaction = await send(rpc, "eth_getTransactionByHash", [hash]);
  if (!isRecord(transaction)) throw new AnswerError(`Transaction ${hash} not found`);
  const { to, input } = transaction;
  if (typeof transaction.hash !== "string" || transaction.hash.toLowerCase() !== hash.toLowerCase())
    throw new AnswerError(`Transaction ${hash} answered as another transaction`);
  if (to !== null && (typeof to !== "string" || !ADDRESS.test(to)))
    throw new AnswerError("A transaction without its recipient");
  if (typeof input !== "string" || !HEX_DATA.test(input)) throw new AnswerError("A transaction without its input");
  return { to: to === null ? null : (to.toLowerCase() as Address), input: input.toLowerCase() as Hex };
}

export interface LogFilter {
  /** Lowercase. */
  readonly address: Address;
  /** The leading topics, lowercase. */
  readonly topics: readonly Hex[];
}

export interface Log {
  readonly blockNumber: number;
  readonly logIndex: number;
  readonly transactionHash: string;
  /** The transaction's index in its block, when the provider sends a quantity for it. */
  readonly transactionIndex?: number;
  /** The block's time in seconds, when the provider sends a quantity for it with the log. */
  readonly blockTimestamp?: number;
  readonly topics: readonly string[];
  /** As answered; checked by its reader. */
  readonly data: unknown;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WORD = /^0x[0-9a-fA-F]{64}$/;

function checkLogs(raw: unknown, filter: LogFilter, from: number, to: number): Log[] {
  if (!Array.isArray(raw)) throw new AnswerError("eth_getLogs answered without a list of logs");
  const seen = new Set<string>();
  const logs: Log[] = [];
  for (const log of raw) {
    if (!isRecord(log)) throw new AnswerError("eth_getLogs answered a log that is not an object");
    if (log.removed === true) continue;
    const { address, topics, blockNumber, logIndex, transactionHash } = log;
    if (typeof address !== "string" || !ADDRESS.test(address)) throw new AnswerError("A log without its address");
    if (!Array.isArray(topics) || !topics.every((topic) => typeof topic === "string" && WORD.test(topic)))
      throw new AnswerError("A log without its topics");
    if (typeof transactionHash !== "string" || !WORD.test(transactionHash))
      throw new AnswerError("A log without a transaction hash");
    const block = quantity(blockNumber);
    const index = quantity(logIndex);
    if (address.toLowerCase() !== filter.address) continue;
    if (filter.topics.some((topic, i) => String(topics[i]).toLowerCase() !== topic)) continue;
    if (block < from || block > to) continue;
    const id = `${transactionHash.toLowerCase()}:${index}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const transactionIndex = optionalQuantity(log.transactionIndex);
    const blockTimestamp = optionalQuantity(log.blockTimestamp);
    logs.push({
      blockNumber: block,
      logIndex: index,
      transactionHash,
      ...(transactionIndex === undefined ? {} : { transactionIndex }),
      ...(blockTimestamp === undefined ? {} : { blockTimestamp }),
      topics: topics as string[],
      data: log.data,
    });
  }
  return logs;
}

/** A quantity field providers may leave out: its value, or undefined when it is missing or not a quantity. */
function optionalQuantity(value: unknown): number | undefined {
  try {
    return quantity(value);
  } catch {
    return undefined;
  }
}

/** One eth_getLogs over [fromBlock, toBlock] (retries as above), checked. */
export async function getLogs(rpc: Rpc, filter: LogFilter, fromBlock: number, toBlock: number): Promise<Log[]> {
  const params = [
    {
      address: filter.address,
      topics: filter.topics,
      fromBlock: numberToHex(fromBlock),
      toBlock: numberToHex(toBlock),
    },
  ];
  return checkLogs(await send(rpc, "eth_getLogs", params), filter, fromBlock, toBlock);
}

/**
 * Master's findLogs: the logs matching `filter` in [fromBlock, toBlock]. The whole range is tried in one request first;
 * if the provider refuses it for its range or size, the range is scanned backwards (newest blocks first) in windows
 * fetched `concurrency` at a time, shrinking the windows while they are refused, and the scan stops at the newest
 * window with matching logs. Other errors are thrown, never split.
 */
export async function findLogs(rpc: Rpc, filter: LogFilter, fromBlock: number, toBlock: number): Promise<Log[]> {
  if (toBlock < fromBlock) return [];
  let windowSize = rpc.windowSize ?? APPEAL_READ_LIMITS.windowSize;
  if (rpc.windowSize === undefined || toBlock - fromBlock + 1 <= windowSize) {
    try {
      return await getLogs(rpc, filter, fromBlock, toBlock);
    } catch (error) {
      if (!isRangeLimitError(error) || toBlock === fromBlock) throw error;
    }
  }

  rpc.windowSize = windowSize;
  let high = toBlock;
  while (high >= fromBlock) {
    const windows: { from: number; to: number }[] = [];
    for (let end = high; end >= fromBlock && windows.length < APPEAL_READ_LIMITS.concurrency; end -= windowSize)
      windows.push({ from: Math.max(fromBlock, end - windowSize + 1), to: end });

    const results = await Promise.allSettled(windows.map((window) => getLogs(rpc, filter, window.from, window.to)));

    let refused: number | undefined;
    for (let i = 0; i < windows.length; i++) {
      const result = results[i] as PromiseSettledResult<Log[]>;
      if (result.status === "rejected") {
        if (!isRangeLimitError(result.reason)) throw result.reason;
        refused = i;
        break;
      }
      if (result.value.length > 0) return result.value;
      high = (windows[i] as { from: number }).from - 1;
    }

    if (refused !== undefined) {
      const window = windows[refused] as { from: number; to: number };
      if (windowSize <= APPEAL_READ_LIMITS.minWindowSize || window.from === window.to)
        throw (results[refused] as PromiseRejectedResult).reason;
      windowSize = Math.max(
        APPEAL_READ_LIMITS.minWindowSize,
        Math.floor(windowSize / APPEAL_READ_LIMITS.windowShrinkFactor),
      );
      high = window.to;
      rpc.windowSize = windowSize;
    }
  }
  return [];
}

/**
 * Master's findAllLogs: every log matching `filter` in [fromBlock, toBlock]. The whole range is tried in one request
 * first and refused ranges are split into shrinking windows, but every window must be answered: the scan never stops
 * early and any other error is thrown, so an empty result means that the range has no such log.
 */
export async function findAllLogs(rpc: Rpc, filter: LogFilter, fromBlock: number, toBlock: number): Promise<Log[]> {
  if (toBlock < fromBlock) return [];
  let windowSize = rpc.windowSize ?? APPEAL_READ_LIMITS.windowSize;
  if (rpc.windowSize === undefined || toBlock - fromBlock + 1 <= windowSize) {
    try {
      return await getLogs(rpc, filter, fromBlock, toBlock);
    } catch (error) {
      if (!isRangeLimitError(error) || toBlock === fromBlock) throw error;
    }
  }

  const logs: Log[] = [];
  for (let from = fromBlock; from <= toBlock;) {
    const to = Math.min(toBlock, from + windowSize - 1);
    try {
      logs.push(...(await getLogs(rpc, filter, from, to)));
      from = to + 1;
    } catch (error) {
      if (!isRangeLimitError(error) || windowSize <= APPEAL_READ_LIMITS.minWindowSize || from === to) throw error;
      windowSize = Math.max(
        APPEAL_READ_LIMITS.minWindowSize,
        Math.floor(windowSize / APPEAL_READ_LIMITS.windowShrinkFactor),
      );
    }
  }
  rpc.windowSize = windowSize;
  const seen = new Set<string>();
  return logs.filter((log) => {
    const id = `${log.transactionHash.toLowerCase()}:${log.logIndex}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/;

/** `params` with every `string` (alone, in an array or in a tuple) typed `bytes`, whose encoding is the same. */
function stringsAsBytes(params: readonly AbiParameter[]): readonly AbiParameter[] {
  return params.map((param) => {
    const type = param.type.startsWith("string") ? `bytes${param.type.slice("string".length)}` : param.type;
    return (
      "components" in param ? { ...param, type, components: stringsAsBytes(param.components) } : { ...param, type }
    ) as AbiParameter;
  });
}

/** Decodes an eth_call answer for `fn`'s outputs, each `string` as its bytes (0x hex); unreadable unless the answer is
 * their canonical encoding (trailing bytes allowed). */
export function decodeAnswer(fn: AbiFunction, answer: unknown): readonly unknown[] {
  if (typeof answer !== "string" || !HEX_DATA.test(answer)) throw new AnswerError(`The ${fn.name} answer is not data`);
  const outputs = stringsAsBytes(fn.outputs);
  let values: readonly unknown[];
  let canonical: string;
  try {
    values = decodeAbiParameters(outputs, answer as Hex);
  } catch {
    throw new UnreadableError("undecodable-answer", fn.name);
  }
  try {
    canonical = encodeAbiParameters(outputs, values as never);
  } catch {
    throw new UnreadableError("non-canonical-answer", fn.name);
  }
  if (!answer.toLowerCase().startsWith(canonical.toLowerCase()))
    throw new UnreadableError("non-canonical-answer", fn.name);
  return values;
}

/** eth_call `fn(...args)` at `to`, at the latest block; the decoded outputs in order. */
export async function callFunction(
  rpc: Rpc,
  to: Address,
  fn: AbiFunction,
  args: readonly unknown[],
): Promise<readonly unknown[]> {
  return decodeAnswer(fn, await callRaw(rpc, to, fn, args));
}

/** eth_call `fn(...args)` at `to`, at the latest block; the answer as sent. */
export async function callRaw(rpc: Rpc, to: Address, fn: AbiFunction, args: readonly unknown[]): Promise<unknown> {
  const data = encodeFunctionData({ abi: [fn], functionName: fn.name, args: args as never });
  return send(rpc, "eth_call", [{ to, data }, "latest"]);
}

/** eth_getCode(address, latest), lowercase. */
export async function getCode(rpc: Rpc, address: Address): Promise<string> {
  const code = await send(rpc, "eth_getCode", [address, "latest"]);
  if (typeof code !== "string" || !HEX_DATA.test(code)) throw new AnswerError("The code is not hex");
  return code.toLowerCase();
}

/** eth_getStorageAt(address, slot, latest) as a number. */
export async function getStorage(rpc: Rpc, address: Address, slot: bigint): Promise<bigint> {
  const word = await send(rpc, "eth_getStorageAt", [address, numberToHex(slot), "latest"]);
  if (typeof word !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(word)) throw new AnswerError("The word is not hex");
  return BigInt(word);
}

/** A uint256 topic: 32 bytes, big-endian, lowercase. */
export function uintTopic(value: bigint): Hex {
  return numberToHex(value, { size: 32 });
}

/** An address topic: the address left-padded to 32 bytes, lowercase. */
export function addressTopic(address: Address): Hex {
  return pad(address.toLowerCase() as Hex, { size: 32 });
}
