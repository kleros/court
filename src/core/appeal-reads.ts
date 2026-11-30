import { keccak256, parseAbiItem, toBytes, type Address, type Hex } from "viem";
import { FAMILIES, RECOGNISED_CODE, type Family } from "./appeal-families.ts";
import { FUNDING_READERS } from "./appeal-funding.ts";
import {
  appliedRuling,
  cloneTarget,
  familyOf,
  isReasonConfirmed,
  isRecognisedProxy,
  loserDeadline,
} from "./appeal-rules.ts";
import {
  addressTopic,
  callFunction,
  findAllLogs,
  getBlockHeader,
  getCode,
  getLogs,
  getStorage,
  isRangeLimitError,
  readFailure,
  uintTopic,
  UnreadableError,
  createRpc,
  type AppealClock,
  type BlockHeader,
  type Log,
  type LogFilter,
  type ReadErrorKind,
  type Rpc,
  type UnreadableReason,
} from "./appeal-rpc.ts";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { Period, type Dispute } from "./dispute.ts";

/**
 * The appeal reads of the case page, as master after #640 (src/temp/appeal-display-reads.js and
 * src/hooks/use-appeal-display.js, origin/master 6df637a), from the chain only:
 * - readLoserDeadline (appeal period): the arbitrable's family by code hash and, for the "multiplier" families, its
 *   live loserAppealPeriodMultiplier, read again on every call (C6), then the losing side's deadline (bigint, C13).
 * - readExecutedRuling (execution period, once ruled): the ruling the dispute's arbitrable applied, read only from the
 *   Ruling logs of the dispute's own arbitrable (topics [Ruling, KlerosLiquid, dispute id]) dated at or after the
 *   execution period's start (disputes(id).lastPeriodChange, C10); and, only when it differs from the court's ruling,
 *   whether the last round's funding confirms it (13 readers, core/appeal-funding.ts), in the same read budget.
 *
 * Every function takes its inputs (the dispute as readDispute reads it, currentRuling (C5), timesPerPeriod[3] of the
 * dispute's current court, the last round) and can be called again at any time (D-33). None rejects; every result
 * keeps "no read in this period", unknown, unreadable and error apart (P21, D-57). Loading is the promise that has not
 * settled yet: no result stands for it.
 *
 * Ruling log scan (C8): one eth_getLogs over blocks 0..head first; each log's block header is read (at most 64 logs)
 * and only logs of blocks dated at or after the start count. When the provider refuses that range, block 1 must be
 * before the start, the first block at or after the start is searched (interpolation alternating with bisection), and
 * every block from it to 7 days after the start (or the head) is scanned in windows that must all answer. Exactly one
 * distinct value is the applied ruling (any uint256, C14). Budget per call: 30 s and 1500 requests
 * (core/appeal-rpc.ts).
 *
 * Verified rulings (C7): the applied ruling of a full read is kept in memory for the page session (at most 256, per
 * chain, KlerosLiquid and dispute, used only for the same arbitrable and execution start), so a later call needs no log
 * read. Nothing is kept across page sessions: every applied ruling comes from a full read of the chain in the page
 * session, and the page's storage is never read or written. The funding confirmation is never kept: when the applied
 * ruling differs from the court's it is read again on every call.
 *
 * Exports and the screens that use them:
 * - createAppealSession, AppealSession: one per page session, passed to both reads (case page).
 * - readLoserDeadline, LoserDeadlineInput, LoserDeadlineResult: the losing side's deadline notice below the timeline
 *   during the appeal period (06.9).
 * - readExecutedRuling, ExecutedRulingInput, ExecutedRulingResult, FundingReason, RulingPosition: the decision box in
 *   the execution period (06.12) and its spinner (it waits for this read).
 * - AppealReadError, AppealUnreadable, ReadErrorKind, UnreadableReason, Family: their result values.
 * - readAppealRules, AppealRules: readLoserDeadline only (not re-exported by core/index.ts).
 * - blockAtTime, systemClock: also the notification scan's first block and default clock (core/notifications.ts; not
 *   re-exported by core/index.ts).
 */

const RULING_TOPIC: Hex = keccak256(toBytes("Ruling(address,uint256,uint256)"));
const EIP1967_IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbcn;
const LOSER_MULTIPLIER = parseAbiItem("function loserAppealPeriodMultiplier() view returns (uint256)");

/** On providers that refuse to search the whole chain, the Ruling log is searched for up to 7 days after the execution
 * period starts. */
const MAX_EXECUTION_DELAY_S = 7 * 24 * 3600;
/** Ruling logs whose block headers are read on a whole-range answer; more = unreadable. */
const MAX_RULING_LOGS = 64;
const MAX_SESSION_ENTRIES = 256;

export type { Family } from "./appeal-families.ts";
export type { ReadErrorKind, UnreadableReason } from "./appeal-rpc.ts";

export type AppealReadError = { readonly status: "error"; readonly kind: ReadErrorKind };

export type AppealUnreadable = {
  readonly status: "unreadable";
  readonly reason: UnreadableReason | "no-ruling-log" | "several-values" | "malformed-data";
  /** For `unexpected`: which funding check failed (master's name for it). */
  readonly what?: string;
};

// ---------------------------------------------------------------------------------------------------------------
// Session

/** One page session: the clock of the reads, and (internally) its verified rulings and reads in flight. */
export interface AppealSession {
  readonly clock: AppealClock;
}

interface Verified {
  readonly arbitrable: Address;
  readonly lastPeriodChange: bigint;
  readonly applied: bigint;
  readonly position: RulingPosition;
}

interface Ledger {
  readonly verified: Map<string, Verified>;
  readonly inFlight: Map<string, Promise<ExecutedRulingResult>>;
}

const ledgers = new WeakMap<AppealSession, Ledger>();

function ledgerOf(session: AppealSession): Ledger {
  let ledger = ledgers.get(session);
  if (ledger === undefined) {
    ledger = { verified: new Map(), inFlight: new Map() };
    ledgers.set(session, ledger);
  }
  return ledger;
}

export const systemClock: AppealClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export function createAppealSession(options: { readonly clock?: AppealClock } = {}): AppealSession {
  return { clock: options.clock ?? systemClock };
}

const lower = (address: string) => address.toLowerCase() as Address;

// ---------------------------------------------------------------------------------------------------------------
// Recognition and the appeal-period rules

const EIP1967_IMPLEMENTATION_HEX = 40;

/** The family of `address` by code hash: its code, its EIP-1167 clone target's code, or its recognised proxy code plus
 * the implementation in its EIP-1967 slot. undefined when not recognised; no request on a chain without a table. */
async function recogniseArbitrable(rpc: Rpc, chainId: number, address: Address): Promise<Family | undefined> {
  if (!RECOGNISED_CODE[chainId]) return undefined;
  const code = await getCode(rpc, address);
  const target = cloneTarget(code);
  if (target) return familyOf(chainId, { cloneTargetCodeHash: keccak256((await getCode(rpc, target)) as Hex) });
  const codeHash = keccak256(code as Hex);
  const implementation = isRecognisedProxy(chainId, codeHash)
    ? `0x${(await getStorage(rpc, address, EIP1967_IMPLEMENTATION_SLOT)).toString(16).padStart(EIP1967_IMPLEMENTATION_HEX, "0")}`
    : undefined;
  return familyOf(chainId, { codeHash, implementation });
}

export type AppealRules =
  | { readonly status: "known"; readonly family: Family; readonly multiplier?: bigint }
  | { readonly status: "unknown" }
  | AppealUnreadable
  | AppealReadError;

/** The arbitrable's family and, when its losing side's deadline depends on it, its live loser multiplier (C6: read on
 * every call). `unknown` when the code is not recognised, with no request on a chain without a table (C9). */
export async function readAppealRules(
  config: CourtConfig,
  session: AppealSession,
  chainId: CourtChainId,
  arbitrable: Address,
): Promise<AppealRules> {
  try {
    if (!RECOGNISED_CODE[chainId]) return { status: "unknown" };
    const rpc = createRpc(config, chainId, session.clock);
    const address = lower(arbitrable);
    const family = await recogniseArbitrable(rpc, chainId, address);
    if (family === undefined) return { status: "unknown" };
    if (FAMILIES[family].loserWindow !== "multiplier") return { status: "known", family };
    const [multiplier] = await callFunction(rpc, address, LOSER_MULTIPLIER, []);
    if (typeof multiplier !== "bigint") throw new UnreadableError("undecodable-answer", LOSER_MULTIPLIER.name);
    return { status: "known", family, multiplier };
  } catch (error) {
    return readFailure(error);
  }
}

export interface LoserDeadlineInput {
  readonly dispute: Pick<Dispute, "period" | "arbitrated" | "lastPeriodChange">;
  /** readCurrentRuling (C5). */
  readonly courtRuling: bigint;
  /** readSubcourt(dispute.subcourtID).timesPerPeriod[3]: the current court's appeal period, seconds. */
  readonly appealPeriodTime: bigint;
}

export type LoserDeadlineResult =
  /** Not the appeal period: nothing is read. */
  | { readonly status: "not-appeal-period" }
  /** The arbitrable's rules are not known (not recognised, or a chain without a table). */
  | { readonly status: "unknown" }
  /** `deadline`: unix seconds, funding accepted strictly before it; null when every side has the same time. */
  | {
      readonly status: "known";
      readonly family: Family;
      readonly multiplier?: bigint;
      readonly deadline: bigint | null;
    }
  | AppealUnreadable
  | AppealReadError;

/** The losing side's deadline to fund an appeal, during the appeal period only. */
export async function readLoserDeadline(
  config: CourtConfig,
  session: AppealSession,
  chainId: CourtChainId,
  input: LoserDeadlineInput,
): Promise<LoserDeadlineResult> {
  try {
    const { dispute, courtRuling, appealPeriodTime } = input;
    if (dispute.period !== Period.appeal) return { status: "not-appeal-period" };
    const rules = await readAppealRules(config, session, chainId, dispute.arbitrated);
    if (rules.status !== "known") return rules;
    const deadline = loserDeadline({
      family: rules.family,
      multiplier: rules.multiplier,
      courtRuling,
      lastPeriodChange: dispute.lastPeriodChange,
      appealPeriodTime,
    });
    return { ...rules, deadline };
  } catch (error) {
    return readFailure(error);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Executed ruling

export interface ExecutedRulingInput {
  readonly disputeId: bigint;
  readonly dispute: Pick<Dispute, "period" | "ruled" | "arbitrated" | "lastPeriodChange">;
  /** readCurrentRuling (C5). */
  readonly courtRuling: bigint;
  /** readDisputeRounds(id).votesLengths.length − 1. */
  readonly lastRound: bigint;
}

/** Where the applied ruling's (first) Ruling log is. */
export interface RulingPosition {
  readonly blockNumber: number;
  readonly logIndex: number;
}

export type FundingReason =
  /** The applied ruling is the only one fully funded in the last round. */
  | { readonly status: "confirmed" }
  /** The funding read answered, and it is not only the applied ruling (`funded`: the rulings fully funded). */
  | { readonly status: "not-confirmed"; readonly funded: readonly bigint[] }
  /** The arbitrable is not recognised, or its family has no funding reader. */
  | { readonly status: "unknown"; readonly family?: Family }
  | AppealUnreadable
  | AppealReadError;

interface Applied {
  readonly status: "applied";
  readonly applied: bigint;
  readonly courtRuling: bigint;
  readonly position: RulingPosition;
  /** `chain`: a full read in this call; `session`: a full read earlier in this page session. */
  readonly source: "chain" | "session";
}

export type ExecutedRulingResult =
  /** Not the execution period: nothing is read. */
  | { readonly status: "not-execution-period" }
  /** Execution period, not ruled yet: nothing is read. */
  | { readonly status: "not-executed" }
  | (Applied & { readonly sameAsCourt: true })
  | (Applied & { readonly sameAsCourt: false; readonly reason: FundingReason })
  | AppealUnreadable
  | AppealReadError;

/**
 * What the dispute's arbitrable applied once the dispute is ruled, from its own Ruling logs; with, when it differs from
 * the court's ruling, whether the last round's funding confirms it. A call while an identical one is in flight in the
 * session shares it.
 */
export async function readExecutedRuling(
  config: CourtConfig,
  session: AppealSession,
  chainId: CourtChainId,
  input: ExecutedRulingInput,
): Promise<ExecutedRulingResult> {
  try {
    const { dispute, disputeId, courtRuling, lastRound } = input;
    if (dispute.period !== Period.execution) return { status: "not-execution-period" };
    if (dispute.ruled !== true) return { status: "not-executed" };
    const request: RulingRequest = {
      chainId,
      arbitrator: lower(contractAddress(config, chainId, "klerosLiquid")),
      arbitrable: lower(dispute.arbitrated),
      disputeId,
      start: dispute.lastPeriodChange,
      courtRuling,
      lastRound,
    };
    const ledger = ledgerOf(session);
    const flightKey = `${sessionKey(request)}/${request.arbitrable}/${request.start}/${courtRuling}/${lastRound}`;
    const shared = ledger.inFlight.get(flightKey);
    if (shared !== undefined) return shared;
    const own: Promise<ExecutedRulingResult> = executedRuling(config, session, ledger, request).finally(() => {
      if (ledger.inFlight.get(flightKey) === own) ledger.inFlight.delete(flightKey);
    });
    ledger.inFlight.set(flightKey, own);
    return own;
  } catch (error) {
    return readFailure(error);
  }
}

interface RulingRequest {
  readonly chainId: CourtChainId;
  readonly arbitrator: Address;
  readonly arbitrable: Address;
  readonly disputeId: bigint;
  /** disputes(id).lastPeriodChange: the execution period's start. */
  readonly start: bigint;
  readonly courtRuling: bigint;
  readonly lastRound: bigint;
}

const rulingFilter = (request: RulingRequest): LogFilter => ({
  address: request.arbitrable,
  topics: [RULING_TOPIC, addressTopic(request.arbitrator), uintTopic(request.disputeId)],
});

interface Found {
  readonly applied: bigint;
  readonly position: RulingPosition;
  readonly source: Applied["source"];
}

async function executedRuling(
  config: CourtConfig,
  session: AppealSession,
  ledger: Ledger,
  request: RulingRequest,
): Promise<ExecutedRulingResult> {
  try {
    const rpc = createRpc(config, request.chainId, session.clock);
    let found = knownRuling(ledger, request);
    if (found === undefined) {
      const logs = await findExecutionLogs(rpc, rulingFilter(request), request.start);
      const applied = appliedRuling(logs.map((log) => log.data));
      if (!applied.ok) return { status: "unreadable", reason: applied.reason };
      const [first] = [...logs].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex) as [Log];
      found = {
        applied: applied.applied,
        position: { blockNumber: first.blockNumber, logIndex: first.logIndex },
        source: "chain",
      };
    }
    remember(ledger, request, found);

    const result: Applied = {
      status: "applied",
      applied: found.applied,
      courtRuling: request.courtRuling,
      position: found.position,
      source: found.source,
    };
    if (found.applied === request.courtRuling) return { ...result, sameAsCourt: true };
    const reason = await fundingReason(rpc, request, found);
    return { ...result, sameAsCourt: false, reason };
  } catch (error) {
    return readFailure(error);
  }
}

/** The last round's funding, read in the call's budget: never stored (C7). */
async function fundingReason(rpc: Rpc, request: RulingRequest, found: Found): Promise<FundingReason> {
  try {
    const family = await recogniseArbitrable(rpc, request.chainId, request.arbitrable);
    const reader = family === undefined ? undefined : FUNDING_READERS[family];
    if (reader === undefined) return family === undefined ? { status: "unknown" } : { status: "unknown", family };
    const funded = await reader({
      rpc,
      arbitrable: request.arbitrable,
      arbitrator: request.arbitrator,
      disputeId: request.disputeId,
      lastRound: request.lastRound,
      executionBlock: found.position.blockNumber,
    });
    return isReasonConfirmed(funded, found.applied) ? { status: "confirmed" } : { status: "not-confirmed", funded };
  } catch (error) {
    return readFailure(error);
  }
}

/**
 * The logs matching `filter` from the execution period's start: the whole chain in one request, keeping the logs of
 * blocks dated at or after the start; a provider that refuses it is scanned from the start instead.
 */
async function findExecutionLogs(rpc: Rpc, filter: LogFilter, start: bigint): Promise<Log[]> {
  const head = await getBlockHeader(rpc, "latest");
  if (BigInt(head.timestamp) < start) throw new UnreadableError("head-before-start");
  let logs: Log[];
  try {
    logs = await getLogs(rpc, filter, 0, head.number);
  } catch (error) {
    if (!isRangeLimitError(error)) throw error;
    const blocks = await executionBlocks(rpc, Number(start), head);
    return findAllLogs(rpc, filter, blocks.from, blocks.to);
  }
  if (logs.length > MAX_RULING_LOGS) throw new UnreadableError("too-many-logs");
  const executionLogs: Log[] = [];
  for (const log of logs)
    if (BigInt((await getBlockHeader(rpc, log.blockNumber)).timestamp) >= start) executionLogs.push(log);
  return executionLogs;
}

/**
 * The first block whose timestamp is at or after `timestamp`, given a block before it (`low`) and one at or after it
 * (`high`). Interpolating takes few requests on regular block times; every other step bisects, so it always converges.
 */
export async function blockAtTime(
  rpc: Rpc,
  timestamp: number,
  low: BlockHeader,
  high: BlockHeader,
): Promise<BlockHeader> {
  let bisect = false;
  while (high.number - low.number > 1) {
    const middle = Math.floor((low.number + high.number) / 2);
    const interpolated =
      low.number +
      Math.floor(((timestamp - low.timestamp) * (high.number - low.number)) / (high.timestamp - low.timestamp));
    const guess = Math.min(high.number - 1, Math.max(low.number + 1, bisect ? middle : interpolated));
    const block = await getBlockHeader(rpc, Number.isNaN(guess) ? middle : guess);
    if (block.timestamp >= timestamp) high = block;
    else low = block;
    bisect = !bisect;
  }
  return high;
}

/** The blocks searched when the whole chain can't be: from the first block of the execution period to 7 days later or
 * the head. */
async function executionBlocks(rpc: Rpc, start: number, head: BlockHeader): Promise<{ from: number; to: number }> {
  const first = await getBlockHeader(rpc, 1);
  if (!(first.timestamp < start)) throw new UnreadableError("start-before-first-block");
  const from = await blockAtTime(rpc, start, first, head);
  const end = start + MAX_EXECUTION_DELAY_S;
  const to = head.timestamp < end ? head : await blockAtTime(rpc, end, from, head);
  if (!(from.timestamp >= start && from.number >= 1 && from.number <= to.number && to.number <= head.number))
    throw new UnreadableError("window-outside-range");
  return { from: from.number, to: to.number };
}

// ---------------------------------------------------------------------------------------------------------------
// Verified rulings: the full reads of this page session

const sessionKey = (request: RulingRequest) => `${request.chainId}/${request.arbitrator}/${request.disputeId}`;

function remember(ledger: Ledger, request: RulingRequest, found: Found): void {
  const key = sessionKey(request);
  ledger.verified.delete(key);
  ledger.verified.set(key, {
    arbitrable: request.arbitrable,
    lastPeriodChange: request.start,
    applied: found.applied,
    position: found.position,
  });
  while (ledger.verified.size > MAX_SESSION_ENTRIES) {
    const [oldest] = ledger.verified.keys();
    if (oldest === undefined) break;
    ledger.verified.delete(oldest);
  }
}

/** The applied ruling a full read of this page session gave for the same arbitrable and execution start. */
function knownRuling(ledger: Ledger, request: RulingRequest): Found | undefined {
  const kept = ledger.verified.get(sessionKey(request));
  if (kept === undefined || kept.arbitrable !== request.arbitrable || kept.lastPeriodChange !== request.start)
    return undefined;
  return { applied: kept.applied, position: kept.position, source: "session" };
}
