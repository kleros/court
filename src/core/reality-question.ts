import {
  decodeAbiParameters,
  hexToBytes,
  keccak256,
  numberToHex,
  toBytes,
  toFunctionSelector,
  type AbiParameter,
  type DecodeAbiParametersReturnType,
  type Hex,
  type PublicClient,
} from "viem";
import { classifyLogError, isHexData, logClient, type CaseFileClock, type CaseFileSession } from "./binding.ts";
import type { CourtChainId } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import { knownQuestion } from "./reality-known-questions.ts";
import type { RealityProxy } from "./reality-proxies.ts";

/**
 * The Reality.eth question behind a registry Reality dispute, read from the chain: master's fetchRealityQuestion
 * (src/temp/reality-question.js, origin/master 6df637a) on the court's own read RPC of each chain (A10; the Reality
 * chains 137, 130 and 8453 included), with these rules on top:
 * - P13: KNOWN_QUESTION_ROWS is a speed-up only; a dispute missing there is searched from its proxy's deployment
 *   block (master: from the snapshot block).
 * - P15: a whole-range log search that timed out is sent once more before the search switches to windows.
 * - D-57 (A11): a 2xx JSON-RPC answer with no `result` is an RPC error (retried and counted like one); `result: null`
 *   stays an answer.
 * - Every returned log is checked here (address, filtered topics, block within the range, mined, not removed, no
 *   repeats); a log that fails is ignored.
 * - S-B2: question and template text are decoded as strict UTF-8; text that is not valid UTF-8 is decoded with
 *   U+FFFD replacements and flagged (`invalidText`), never refused.
 * - T10#1: a locator (no text) is kept in storage for disputes found by a search, under its own key, and re-verified
 *   on every use: the dispute's mapping log at its block (the dispute id -> question id link) and the question log
 *   at its block; master's `@@kleros/court/reality-question/v1` entries are never read. T01#7: only a lookup that
 *   succeeded writes it.
 * - The result is never a throw: `unavailable` (transport, an attempt's spent deadline included: retried by the caller
 *   while `retry`; no read RPC or the shared budget spent: not retried) or `invalid` (data that a retry cannot change:
 *   a log that does not decode, a question whose template differs from the known one).
 *
 * Limits (master's LOOKUP_LIMITS): 20 s per request (the log client's timeout, core/binding.ts), 90 s per attempt, at
 * most 1500 requests (retries included) shared by every attempt of one case page load, 2 retries after 500 ms and
 * 2000 ms for errors other than a log search refused for its range, log windows of 10000 blocks shrinking by 5 down to
 * 100, 8 windows at a time, newest first.
 *
 * Exports and the screens that use them (spec 03.2):
 * - fetchRealityQuestion, createLookupBudget, LookupBudget, RealityLookup, RealityQuestionData, UnavailableReason,
 *   InvalidReason: core/casefile.ts (case page 06.5: options, question line and notice 03.7; round history 06.10).
 * - LOOKUP_LIMITS: tests.
 */

export const LOOKUP_LIMITS = {
  deadlineMs: 90_000,
  requestBudget: 1500,
  retryDelaysMs: [500, 2000],
  windowSize: 10_000,
  minWindowSize: 100,
  windowShrinkFactor: 5,
  concurrency: 8,
} as const;

const TOPICS = {
  // Single-chain proxies (Realitio_v2_1_ArbitratorWithAppeals, RealitioArbitratorProxy...).
  DisputeIDToQuestionID: keccak256(toBytes("DisputeIDToQuestionID(uint256,bytes32)")),
  // Cross-chain foreign proxies (RealitioForeignArbitrationProxy...).
  ArbitrationCreated: keccak256(toBytes("ArbitrationCreated(bytes32,address,uint256)")),
  // Reality.eth v2 / v3.
  LogNewQuestion: keccak256(
    toBytes("LogNewQuestion(bytes32,address,uint256,string,bytes32,address,uint32,uint32,uint256,uint256)"),
  ),
  LogNewTemplate: keccak256(toBytes("LogNewTemplate(uint256,address,string)")),
};

const TEMPLATES = toFunctionSelector("templates(uint256)");
const ARBITRATION_CREATED_BLOCK = toFunctionSelector("arbitrationCreatedBlock(uint256)");

const LOCATOR_PREFIX = "@@kleros/court/reality-locator/v1";

const CLOCK_SKEW_MARGIN_S = 3600;
const MAX_BLOCK_SEARCH_STEPS = 8;

export interface RealityQuestionData {
  readonly questionId: Hex;
  readonly templateId: string;
  readonly templateText: string;
  readonly questionText: string;
  readonly reality: string;
  readonly realityChainId: number;
  /** S-B2: the question or template bytes were not valid UTF-8 (decoded with U+FFFD replacements). */
  readonly invalidText: boolean;
}

/**
 * `no-rpc`: no read RPC for a chain the lookup reads; `budget`, `deadline`: the load's request budget or the
 * attempt's deadline is spent; `rpc-error`, `throttled`, `range-error`: request failures after their retries (a range
 * error = refused even at the smallest window); `log-count`: an expected log missing from an answer, or more than one.
 */
export type UnavailableReason =
  "no-rpc" | "budget" | "deadline" | "rpc-error" | "throttled" | "range-error" | "log-count";

/** `undecodable-log`: a matching log whose data does not decode; `template-mismatch`: the question's template differs
 * from the known one. */
export type InvalidReason = "undecodable-log" | "template-mismatch";

export type RealityLookup =
  | { readonly ok: true; readonly question: RealityQuestionData }
  | {
      readonly ok: false;
      readonly failure: "unavailable";
      readonly reason: UnavailableReason;
      /** Whether another attempt may succeed: transport failures and a spent deadline (each attempt has its own) yes;
       * no read RPC or a spent budget no. */
      readonly retry: boolean;
    }
  | { readonly ok: false; readonly failure: "invalid"; readonly reason: InvalidReason };

/** Requests sent so far by the attempts of one case page load. */
export interface LookupBudget {
  requests: number;
  readonly limit: number;
}

export function createLookupBudget(limit: number = LOOKUP_LIMITS.requestBudget): LookupBudget {
  return { requests: 0, limit };
}

export interface RealityRequest {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  /** getRealityProxy(chainId, disputes(id).arbitrated). */
  readonly entry: RealityProxy;
}

// ---------------------------------------------------------------------------------------------------------------
// Errors (internal: every one ends as a RealityLookup result)

class LookupLimitError extends Error {
  readonly reason: "budget" | "deadline";
  constructor(reason: "budget" | "deadline") {
    super(`Reality question lookup: ${reason} spent`);
    this.reason = reason;
  }
}

class InvalidDataError extends Error {
  readonly reason: InvalidReason;
  constructor(reason: InvalidReason) {
    super(`Reality question lookup: ${reason}`);
    this.reason = reason;
  }
}

class LogCountError extends Error {}

/** D-57: a JSON-RPC answer with no `result`, or an answer of the wrong shape. */
class AnswerError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isRangeLimitError(error: unknown): boolean {
  return !(error instanceof LookupLimitError) && classifyLogError(error) === "range";
}

/** A request that ran out of time (viem's TimeoutError, or a provider's timeout text), along the cause chain. */
function isTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && isRecord(current); depth++) {
    if (current.name === "TimeoutError") return true;
    for (const field of ["shortMessage", "details"] as const)
      if (typeof current[field] === "string" && /timeout|timed out/i.test(current[field] as string)) return true;
    if (typeof current.shortMessage !== "string" && typeof current.message === "string")
      if (/timeout|timed out/i.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// JSON-RPC

interface Attempt {
  readonly budget: LookupBudget;
  readonly deadline: number;
  readonly clock: CaseFileClock;
}

interface Rpc {
  readonly client: PublicClient;
  readonly attempt: Attempt;
  /** The accepted log window size, remembered for the rest of the attempt on this chain. */
  windowSize?: number;
}

type RawRequest = (
  args: { method: string; params: unknown },
  options: { retryCount: number; dedupe: boolean },
) => Promise<unknown>;

async function sendOnce(rpc: Rpc, method: string, params: unknown): Promise<unknown> {
  const { budget, deadline, clock } = rpc.attempt;
  if (budget.requests >= budget.limit) throw new LookupLimitError("budget");
  if (clock.now() > deadline) throw new LookupLimitError("deadline");
  budget.requests++;
  const result = await (rpc.client.request as unknown as RawRequest)(
    { method, params },
    { retryCount: 0, dedupe: false },
  );
  if (result === undefined) throw new AnswerError(`The ${method} answer has no result`);
  return result;
}

/** Range-limit errors of log searches go back to the caller (which narrows the range); others are retried. */
async function send(
  rpc: Rpc,
  method: string,
  params: unknown,
  retries: number = LOOKUP_LIMITS.retryDelaysMs.length,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sendOnce(rpc, method, params);
    } catch (error) {
      const rangeLimited = method === "eth_getLogs" && isRangeLimitError(error);
      if (attempt >= retries || rangeLimited || error instanceof LookupLimitError) throw error;
      await rpc.attempt.clock.sleep(LOOKUP_LIMITS.retryDelaysMs[attempt] ?? 0);
    }
  }
}

function quantity(value: unknown): number {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) throw new AnswerError("Not a quantity");
  const number = Number(BigInt(value));
  if (!Number.isSafeInteger(number)) throw new AnswerError("Quantity too large");
  return number;
}

const getBlockNumber = async (rpc: Rpc) => quantity(await send(rpc, "eth_blockNumber", []));

const uintTopic = (value: bigint | number): Hex => numberToHex(value, { size: 32 });

async function callUint(rpc: Rpc, to: string, selector: Hex, arg: bigint, retries?: number): Promise<bigint> {
  const data = `${selector}${uintTopic(arg).slice(2)}`;
  const result = await send(rpc, "eth_call", [{ to, data }, "latest"], retries);
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(result)) throw new AnswerError("Not one word");
  return BigInt(result);
}

interface LogFilter {
  readonly address: string;
  readonly topics: readonly (Hex | null)[];
}

interface Log {
  readonly topics: readonly string[];
  readonly data: Hex;
  readonly blockNumber: number;
}

/**
 * The logs of one eth_getLogs answer that pass the local check: emitted by the filter's address, with the filter's
 * topics, in [from, to], mined, not removed, data in hex (isHexData: any length, one loop, the same answer in every
 * engine), and not repeated (transaction hash and log index). A null answer is no logs (`result: null` is an
 * answer); any other shape is an error.
 */
function checkLogs(raw: unknown, filter: LogFilter, from: number, to: number): Log[] {
  if (raw === null) return [];
  if (!Array.isArray(raw)) throw new AnswerError("eth_getLogs answered without a list of logs");
  const seen = new Set<string>();
  const logs: Log[] = [];
  for (const log of raw) {
    if (!isRecord(log) || log.removed === true) continue;
    if (typeof log.address !== "string" || log.address.toLowerCase() !== filter.address.toLowerCase()) continue;
    const { topics, data, blockNumber, logIndex, transactionHash } = log;
    if (!Array.isArray(topics) || !topics.every((topic) => typeof topic === "string")) continue;
    if (filter.topics.some((topic, i) => topic !== null && String(topics[i]).toLowerCase() !== topic.toLowerCase()))
      continue;
    if (!isHexData(data)) continue;
    if (typeof blockNumber !== "string" || !/^0x[0-9a-fA-F]+$/.test(blockNumber)) continue;
    if (typeof logIndex !== "string" || !/^0x[0-9a-fA-F]+$/.test(logIndex)) continue;
    if (typeof transactionHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) continue;
    const block = Number(BigInt(blockNumber));
    if (block < from || block > to) continue;
    const id = `${transactionHash.toLowerCase()}:${BigInt(logIndex)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    logs.push({ topics: topics as string[], data: data as Hex, blockNumber: block });
  }
  return logs;
}

async function getLogs(rpc: Rpc, filter: LogFilter, fromBlock: number, toBlock: number): Promise<Log[]> {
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
 * The logs matching `filter` in [fromBlock, toBlock]. The whole range is tried in one request first (P15: once more
 * when it timed out). If the provider refuses it for its range or size, the range is scanned backwards (newest blocks
 * first) in windows fetched `concurrency` at a time, shrinking the windows while they are refused, and the scan stops
 * at the newest window with matching logs. Other errors are retried by `send` and then thrown, never split. The
 * accepted window size is remembered on `rpc` for the next searches of the attempt.
 */
async function findLogs(rpc: Rpc, filter: LogFilter, fromBlock: number, toBlock: number): Promise<Log[]> {
  if (toBlock < fromBlock) return [];
  let windowSize = rpc.windowSize ?? LOOKUP_LIMITS.windowSize;
  if (rpc.windowSize === undefined || toBlock - fromBlock + 1 <= windowSize) {
    const wholeRange = rpc.windowSize === undefined;
    for (let tries = 0; ; tries++) {
      try {
        return await getLogs(rpc, filter, fromBlock, toBlock);
      } catch (error) {
        if (!isRangeLimitError(error) || toBlock === fromBlock) throw error;
        if (!(wholeRange && tries === 0 && isTimeout(error))) break;
      }
    }
  }

  rpc.windowSize = windowSize;
  let high = toBlock;
  while (high >= fromBlock) {
    const windows: { from: number; to: number }[] = [];
    for (let end = high; end >= fromBlock && windows.length < LOOKUP_LIMITS.concurrency; end -= windowSize)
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
      if (windowSize <= LOOKUP_LIMITS.minWindowSize || window.from === window.to)
        throw (results[refused] as PromiseRejectedResult).reason;
      windowSize = Math.max(LOOKUP_LIMITS.minWindowSize, Math.floor(windowSize / LOOKUP_LIMITS.windowShrinkFactor));
      high = window.to;
      rpc.windowSize = windowSize;
    }
  }
  return [];
}

function requireSingleLog(logs: readonly Log[]): Log {
  const [only] = logs;
  if (logs.length !== 1 || only === undefined)
    throw new LogCountError(`Expected exactly one log, found ${logs.length}`);
  return only;
}

// ---------------------------------------------------------------------------------------------------------------
// Decoding

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const lenientUtf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** S-B2: strict UTF-8, else U+FFFD replacements and `valid: false`. A leading BOM is kept, as a character. */
function utf8(bytes: Hex): { text: string; valid: boolean } {
  const data = hexToBytes(bytes);
  try {
    return { text: strictUtf8.decode(data), valid: true };
  } catch {
    return { text: lenientUtf8.decode(data), valid: false };
  }
}

function decode<const T extends readonly AbiParameter[]>(types: T, data: Hex): DecodeAbiParametersReturnType<T> {
  try {
    return decodeAbiParameters(types, data);
  } catch {
    throw new InvalidDataError("undecodable-log");
  }
}

/** LogNewQuestion data: (uint256 template_id, string question, address arbitrator, uint32 timeout, uint32 opening_ts,
 * uint256 nonce, uint256 created); the string read as bytes so its UTF-8 is checked here. */
function decodeQuestionLog(log: Log): { templateId: bigint; question: { text: string; valid: boolean } } {
  const [templateId, question] = decode(
    [
      { type: "uint256" },
      { type: "bytes" },
      { type: "address" },
      { type: "uint32" },
      { type: "uint32" },
      { type: "uint256" },
      { type: "uint256" },
    ] as const,
    log.data,
  );
  return { templateId, question: utf8(question) };
}

/** The template text: LogNewTemplate data (one string, read as bytes) at the block `templates(id)` names. */
async function getTemplateText(rpc: Rpc, entry: RealityProxy, templateId: bigint) {
  const block = await callUint(rpc, entry.reality, TEMPLATES, templateId);
  if (block === 0n) throw new LogCountError(`Template ${templateId} not found`);
  if (block > BigInt(Number.MAX_SAFE_INTEGER)) throw new AnswerError("Block number too large");
  const filter = { address: entry.reality, topics: [TOPICS.LogNewTemplate, uintTopic(templateId)] };
  const log = requireSingleLog(await getLogs(rpc, filter, Number(block), Number(block)));
  const [text] = decode([{ type: "bytes" }] as const, log.data);
  return utf8(text);
}

// ---------------------------------------------------------------------------------------------------------------
// Lookup

const questionFilter = (entry: RealityProxy, questionId: Hex): LogFilter => ({
  address: entry.reality,
  topics: [TOPICS.LogNewQuestion, questionId],
});

const mappingFilter = (entry: RealityProxy, disputeId: bigint): LogFilter =>
  entry.kind === "single-chain"
    ? { address: entry.proxy, topics: [TOPICS.DisputeIDToQuestionID, uintTopic(disputeId)] }
    : { address: entry.proxy, topics: [TOPICS.ArbitrationCreated, null, null, uintTopic(disputeId)] };

/** The question id a mapping log names: the data word (single-chain) or topic 1 (cross-chain). */
function mappedQuestionId(entry: RealityProxy, log: Log): Hex {
  if (entry.kind === "single-chain") {
    const [questionId] = decode([{ type: "bytes32" }] as const, log.data);
    return questionId.toLowerCase() as Hex;
  }
  const topic = log.topics[1];
  if (topic === undefined || !/^0x[0-9a-fA-F]{64}$/.test(topic)) throw new InvalidDataError("undecodable-log");
  return topic.toLowerCase() as Hex;
}

interface Located {
  readonly questionId: Hex;
  /** Upper bound of the question block: the mapping block (single-chain), or undefined (cross-chain). */
  readonly questionBlockUpperBound?: number;
  readonly mappingBlock: number;
}

/** The question id of a dispute missing from KNOWN_QUESTION_ROWS (P13: searched from the proxy's deployment block). */
async function findQuestionId(entry: RealityProxy, arbitratorRpc: Rpc, disputeId: bigint): Promise<Located> {
  const fromBlock = entry.proxyDeployBlock;
  const filter = mappingFilter(entry, disputeId);

  if (entry.kind === "single-chain") {
    const latest = await getBlockNumber(arbitratorRpc);
    const log = requireSingleLog(await findLogs(arbitratorRpc, filter, fromBlock, latest));
    return {
      questionId: mappedQuestionId(entry, log),
      questionBlockUpperBound: log.blockNumber,
      mappingBlock: log.blockNumber,
    };
  }

  let log: Log | undefined;
  if (entry.hasArbitrationCreatedBlock) {
    try {
      const block = await callUint(arbitratorRpc, entry.proxy, ARBITRATION_CREATED_BLOCK, disputeId, 0);
      if (block > 0n && block <= BigInt(Number.MAX_SAFE_INTEGER)) {
        const logs = await getLogs(arbitratorRpc, filter, Number(block), Number(block));
        if (logs.length === 1) log = logs[0];
      }
    } catch (error) {
      if (error instanceof LookupLimitError) throw error;
      // Fall back to the search.
    }
  }
  if (!log) {
    const latest = await getBlockNumber(arbitratorRpc);
    log = requireSingleLog(await findLogs(arbitratorRpc, filter, fromBlock, latest));
  }
  return { questionId: mappedQuestionId(entry, log), mappingBlock: log.blockNumber };
}

async function getBlockHeader(rpc: Rpc, block: number): Promise<{ number: number; timestamp: number }> {
  const header = await send(rpc, "eth_getBlockByNumber", [numberToHex(block), false]);
  if (!isRecord(header)) throw new AnswerError(`Block ${block} not found`);
  return { number: quantity(header.number), timestamp: quantity(header.timestamp) };
}

// Upper bound of the LogNewQuestion block of a cross-chain dispute (master's comment): the question was created on the
// Reality.eth chain before the arbitration was created on the arbitrator chain (after a bridge round trip), so the
// first Reality.eth chain block at or after the ArbitrationCreated timestamp (plus a margin for clock skew) bounds it.
// Found by interpolation search in a few requests, any block at or after the timestamp being a valid (if looser)
// bound. Falls back to the Reality.eth chain head, which is always a valid bound.
async function crossChainQuestionBlockUpperBound(
  arbitratorRpc: Rpc,
  realityRpc: Rpc,
  entry: RealityProxy,
  mappingBlock: number,
): Promise<number> {
  const latest = await getBlockNumber(realityRpc);
  try {
    const target = (await getBlockHeader(arbitratorRpc, mappingBlock)).timestamp + CLOCK_SKEW_MARGIN_S;
    let [low, high] = await Promise.all([
      getBlockHeader(realityRpc, entry.realityDeployBlock),
      getBlockHeader(realityRpc, latest),
    ]);
    if (high.timestamp <= target) return latest;
    if (low.timestamp >= target) return low.number;
    for (let step = 0; step < MAX_BLOCK_SEARCH_STEPS && high.number - low.number > 1; step++) {
      const ratio = (target - low.timestamp) / (high.timestamp - low.timestamp);
      const guess = Math.min(
        high.number - 1,
        Math.max(low.number + 1, Math.ceil(low.number + ratio * (high.number - low.number))),
      );
      const block = await getBlockHeader(realityRpc, guess);
      if (block.timestamp >= target) high = block;
      else low = block;
    }
    return high.number;
  } catch (error) {
    if (error instanceof LookupLimitError) throw error;
    return latest;
  }
}

interface Read {
  readonly question: RealityQuestionData;
  readonly questionBlock: number;
}

/** The question log at `questionBlock` and the template it names; `undefined` when the block has no such question. */
async function readAt(
  realityRpc: Rpc,
  entry: RealityProxy,
  questionId: Hex,
  questionBlock: number,
  templateId: bigint,
): Promise<Read> {
  const [questionLogs, template] = await Promise.all([
    getLogs(realityRpc, questionFilter(entry, questionId), questionBlock, questionBlock),
    getTemplateText(realityRpc, entry, templateId),
  ]);
  const decoded = decodeQuestionLog(requireSingleLog(questionLogs));
  if (decoded.templateId !== templateId) throw new InvalidDataError("template-mismatch");
  return { question: data(entry, questionId, templateId, template, decoded.question), questionBlock };
}

function data(
  entry: RealityProxy,
  questionId: Hex,
  templateId: bigint,
  template: { text: string; valid: boolean },
  question: { text: string; valid: boolean },
): RealityQuestionData {
  return {
    questionId: questionId.toLowerCase() as Hex,
    templateId: templateId.toString(),
    templateText: template.text,
    questionText: question.text,
    reality: entry.reality,
    realityChainId: entry.realityChainId,
    invalidText: !template.valid || !question.valid,
  };
}

/** The search path: the mapping log, then the question log below its bound, then the template. */
async function search(arbitratorRpc: Rpc, realityRpc: Rpc, entry: RealityProxy, disputeId: bigint) {
  const found = await findQuestionId(entry, arbitratorRpc, disputeId);
  const upperBound =
    found.questionBlockUpperBound ??
    (await crossChainQuestionBlockUpperBound(arbitratorRpc, realityRpc, entry, found.mappingBlock));
  const questionLog = requireSingleLog(
    await findLogs(realityRpc, questionFilter(entry, found.questionId), entry.realityDeployBlock, upperBound),
  );
  const decoded = decodeQuestionLog(questionLog);
  const template = await getTemplateText(realityRpc, entry, decoded.templateId);
  return {
    question: data(entry, found.questionId, decoded.templateId, template, decoded.question),
    locator: {
      questionId: found.questionId,
      questionBlock: questionLog.blockNumber,
      templateId: decoded.templateId,
      mappingBlock: found.mappingBlock,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Locator (T10#1)

interface Locator {
  readonly questionId: Hex;
  readonly questionBlock: number;
  readonly templateId: bigint;
  readonly mappingBlock: number;
}

const locatorKey = (request: RealityRequest) =>
  `${LOCATOR_PREFIX}/${request.chainId}/${request.entry.proxy}/${request.disputeId}`;

const isBlock = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function readLocator(session: CaseFileSession, request: RealityRequest): Locator | undefined {
  const { storage } = session;
  if (storage === undefined) return undefined;
  const key = locatorKey(request);
  let stored: unknown;
  try {
    const text = storage.getItem(key);
    if (text === null) return undefined;
    stored = JSON.parse(text);
  } catch {
    stored = undefined;
  }
  if (
    isRecord(stored) &&
    stored.v === 1 &&
    typeof stored.questionId === "string" &&
    /^0x[0-9a-f]{64}$/.test(stored.questionId) &&
    isBlock(stored.questionBlock) &&
    isBlock(stored.mappingBlock) &&
    typeof stored.templateId === "string" &&
    /^(0|[1-9][0-9]*)$/.test(stored.templateId) &&
    stored.realityChainId === request.entry.realityChainId &&
    stored.reality === request.entry.reality
  )
    return {
      questionId: stored.questionId as Hex,
      questionBlock: stored.questionBlock,
      templateId: BigInt(stored.templateId),
      mappingBlock: stored.mappingBlock,
    };
  removeLocator(session, request);
  return undefined;
}

function removeLocator(session: CaseFileSession, request: RealityRequest): void {
  try {
    session.storage?.removeItem(locatorKey(request));
  } catch {
    // Storage unavailable: nothing to remove.
  }
}

function writeLocator(session: CaseFileSession, request: RealityRequest, locator: Locator): void {
  const stored = {
    v: 1,
    questionId: locator.questionId,
    questionBlock: locator.questionBlock,
    templateId: locator.templateId.toString(),
    mappingBlock: locator.mappingBlock,
    realityChainId: request.entry.realityChainId,
    reality: request.entry.reality,
  };
  try {
    session.storage?.setItem(locatorKey(request), JSON.stringify(stored));
  } catch {
    // Storing a locator is best-effort.
  }
}

/** The question through a stored locator, re-verified: undefined (and the locator removed) when the chain disagrees. */
async function viaLocator(
  arbitratorRpc: Rpc,
  realityRpc: Rpc,
  request: RealityRequest,
  locator: Locator,
  session: CaseFileSession,
): Promise<RealityQuestionData | undefined> {
  const { entry, disputeId } = request;
  try {
    const [mappingLogs, read] = await Promise.all([
      getLogs(arbitratorRpc, mappingFilter(entry, disputeId), locator.mappingBlock, locator.mappingBlock),
      readAt(realityRpc, entry, locator.questionId, locator.questionBlock, locator.templateId),
    ]);
    const mapping = requireSingleLog(mappingLogs);
    if (mappedQuestionId(entry, mapping) === locator.questionId) return read.question;
  } catch (error) {
    if (!(error instanceof LogCountError) && !(error instanceof InvalidDataError)) throw error;
  }
  removeLocator(session, request);
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Attempts and sharing

interface RealityLedger {
  /** Successful lookups, kept for the session (the question of a dispute never changes). */
  readonly results: Map<string, RealityQuestionData>;
  readonly inFlight: Map<string, Promise<RealityLookup>>;
}

const ledgers = new WeakMap<CaseFileSession, RealityLedger>();

function ledgerOf(session: CaseFileSession): RealityLedger {
  let ledger = ledgers.get(session);
  if (ledger === undefined) {
    ledger = { results: new Map(), inFlight: new Map() };
    ledgers.set(session, ledger);
  }
  return ledger;
}

async function attemptLookup(
  config: CourtConfig,
  session: CaseFileSession,
  request: RealityRequest,
  budget: LookupBudget,
  deadlineMs: number,
): Promise<RealityLookup> {
  const { chainId, disputeId, entry } = request;
  const attempt: Attempt = { budget, deadline: session.clock.now() + deadlineMs, clock: session.clock };
  let arbitratorRpc: Rpc;
  let realityRpc: Rpc;
  try {
    arbitratorRpc = { client: logClient(config, chainId), attempt };
    realityRpc =
      entry.realityChainId === chainId ? arbitratorRpc : { client: logClient(config, entry.realityChainId), attempt };
  } catch {
    return { ok: false, failure: "unavailable", reason: "no-rpc", retry: false };
  }
  try {
    const known = knownQuestion(chainId, entry.proxy, disputeId);
    if (known !== undefined) {
      const read = await readAt(realityRpc, entry, known.questionId, known.questionBlock, BigInt(known.templateId));
      return { ok: true, question: read.question };
    }
    const locator = readLocator(session, request);
    const located = locator && (await viaLocator(arbitratorRpc, realityRpc, request, locator, session));
    if (located) return { ok: true, question: located };
    const found = await search(arbitratorRpc, realityRpc, entry, disputeId);
    writeLocator(session, request, found.locator);
    return { ok: true, question: found.question };
  } catch (error) {
    return failure(error);
  }
}

function failure(error: unknown): RealityLookup {
  if (error instanceof LookupLimitError)
    return { ok: false, failure: "unavailable", reason: error.reason, retry: error.reason === "deadline" };
  if (error instanceof InvalidDataError) return { ok: false, failure: "invalid", reason: error.reason };
  if (error instanceof LogCountError) return { ok: false, failure: "unavailable", reason: "log-count", retry: true };
  const kind = classifyLogError(error);
  const reason = kind === "throttled" ? "throttled" : kind === "range" ? "range-error" : "rpc-error";
  return { ok: false, failure: "unavailable", reason, retry: true };
}

/**
 * One lookup attempt for a registry dispute, shared per session: a question found in this session is returned with
 * no request; a load arriving while an attempt is in flight shares it, and after a shared attempt fails it starts
 * its own (a failure is never inherited). Never rejects. `budget` is the calling load's: its attempts spend it.
 */
export async function fetchRealityQuestion(
  config: CourtConfig,
  session: CaseFileSession,
  request: RealityRequest,
  budget: LookupBudget,
  options: { readonly deadlineMs?: number } = {},
): Promise<RealityLookup> {
  const ledger = ledgerOf(session);
  const key = `${request.chainId}/${request.entry.proxy}/${request.disputeId}`;
  const kept = ledger.results.get(key);
  if (kept !== undefined) return { ok: true, question: kept };
  const shared = ledger.inFlight.get(key);
  if (shared !== undefined) {
    const result = await shared;
    if (result.ok) return result;
  }
  const own = attemptLookup(config, session, request, budget, options.deadlineMs ?? LOOKUP_LIMITS.deadlineMs)
    .then((result) => {
      if (result.ok) ledger.results.set(key, result.question);
      return result;
    })
    .finally(() => {
      if (ledger.inFlight.get(key) === own) ledger.inFlight.delete(key);
    });
  ledger.inFlight.set(key, own);
  return own;
}
