import {
  createPublicClient,
  decodeAbiParameters,
  http,
  numberToHex,
  pad,
  size,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, readRpcUrl, type CourtConfig } from "./config.ts";
import { MAX_FILE_BYTES } from "./ipfs.ts";
import { readEvidenceList, type EvidenceListItem } from "./subgraph.ts";

/**
 * S-B-bind: the on-chain facts that bind a dispute to its case file and evidence group, read from the ERC-1497 events
 * of the dispute's own arbitrable (`disputes(id).arbitrated`), under hard per-session caps. Also the page session these
 * reads are counted in, and the case-file cache entries that keep the facts of ruled disputes (core/casefile.ts).
 *
 * Events (kleros/erc-792 contracts/erc-1497/IEvidence.sol, sha256 b66d737f…): MetaEvidence(uint256 indexed
 * _metaEvidenceID, string _evidence) :22; Evidence(address indexed _arbitrator, uint256 indexed _evidenceGroupID,
 * address indexed _party, string _evidence) :31-36; Dispute(address indexed _arbitrator, uint256 indexed _disputeID,
 * uint256 _metaEvidenceID, uint256 _evidenceGroupID) :45-50. topic0 values: keccak256 of these signatures.
 *
 * Rules:
 * 1. The binding Dispute log is the one Dispute log emitted by `arbitrated` with topics [Dispute, KlerosLiquid, id];
 *    any other count is unverifiable.
 * 2. Every filter names `arbitrated` as the address; every returned log is checked again here. A log that is not
 *    the requested log (another address or other filtered topics, removed, pending, or a repeat of a log already
 *    returned: same transaction hash and log index) is ignored and counted. A requested log whose shape fails the
 *    check (topic count, data that decodes) ends a Dispute or MetaEvidence read unverifiable (`invalid-log`); the
 *    Evidence read ignores and counts it (rule 7). Ids and groups are written out as 32-byte topics, 0 included. Log
 *    data is checked by length first (at most LOG_DATA_MAX_BYTES), then character by character, never by one regular
 *    expression over the whole text, so every engine gives the same answer; string data is offset 0x20, the length
 *    word and the string's bytes, with no byte past the string padded to a whole word (unpadded data is accepted: 34
 *    of the 1,221 real MetaEvidence logs on chains 1 and 100 are unpadded). A check that throws is not caught here:
 *    the read ends with no facts (unverifiable), the log is never silently ignored.
 * 3. The creation-time MetaEvidence is the last MetaEvidence(metaEvidenceID) log of `arbitrated` at or before the
 *    Dispute log, by (block, log index).
 * 4. None at or before is unverifiable. The read still returns the binding Dispute log (`disputeLogFacts`): no case
 *    file is bound, and only the evidence list uses it (rule 7).
 * 7. Evidence = Evidence logs of `arbitrated` with topics [Evidence, KlerosLiquid, evidenceGroupID], full range, for
 *    the group of the binding Dispute log. A URI over EVIDENCE_URI_MAX_LENGTH bytes is not decoded (its log is kept,
 *    with no URI text).
 *
 * Caps (per dispute and page session, failed and throttled requests included; a binding attempt is at most 2
 * eth_getLogs, and within one read a Dispute read that succeeded is not sent again by its second attempt):
 * - Card loads share one binding budget: at most 2 attempts, counting every attempt of the session for the dispute
 *   (the case page's too). They see every outcome of the session, and run at most `cardConcurrency` reads at a time.
 * - The case page has its own binding budget: at most 2 attempts of its own reads. It takes facts (a read that bound)
 *   and a read in progress from any load, but never an outcome or spent attempts of a card read: after a card read
 *   ends unverifiable (any reason), the page reads itself within its own budget. Outcomes of its own reads stay for
 *   the session. It never sends a read while one is in progress (it waits for it), and never waits behind queued
 *   card reads: it starts the read when the dispute's card read is still queued, and that card then uses it.
 * - Worst case per dispute and session: cards 2 attempts + case page 2 attempts.
 * - Evidence: the case page alone reads it: at most 2 attempts of 1 eth_getLogs. Reading it again
 *   (readEvidenceAgain) is outside these attempts: 1 eth_getLogs per call, never a second attempt, shared by the
 *   calls made while it runs, and none once the provider refused the range. How often it is called is the caller's.
 * Then unverifiable (`cap-reached` once the caller's attempts are spent). A provider range error ends the read at
 * once as unverifiable: no windowed or chunked scan (within these caps a scan cannot cover the range).
 */

const DISPUTE_TOPIC: Hex = "0x74baab670a4015ab2f1b467c5252a96141a2573f2908e58a92081e80d3cfde3d";
const META_EVIDENCE_TOPIC: Hex = "0x61606860eb6c87306811e2695215385101daab53bd6ab4e9f9049aead9363c7d";
const EVIDENCE_TOPIC: Hex = "0xdccf2f8b2cc26eafcd61905cba744cff4b81d14740725f6376390dc6298a6a3c";

const MAX_ATTEMPTS = 2;
/**
 * Longest log data rule 2 accepts (64 KiB), far above the longest real MetaEvidence data on chains 1 and 100: 224
 * bytes, over the 1,221 MetaEvidence logs of every arbitrable with a dispute there.
 */
const LOG_DATA_MAX_BYTES = 64 * 1024;
/**
 * Longest evidence URI the Evidence read decodes and holds, in bytes, and the longest evidence URI and gateway URL
 * core/evidence.ts fetches, in characters.
 */
export const EVIDENCE_URI_MAX_LENGTH = 8_192;
/** Wait before a second attempt. */
const RETRY_DELAY_MS = 500;
/** Per-request timeout of chain log reads. */
const LOG_REQUEST_TIMEOUT_MS = 20_000;
/** Card binding reads in flight at once, per page session (default of createCaseFileSession). */
const DEFAULT_CARD_CONCURRENCY = 4;

/** "page": the case page and its round history; "card": case cards and the Ongoing Cases card. */
export type ReadContext = "page" | "card";

/**
 * Why a binding or evidence read gives no facts: `dispute-log-count` (rule 1), `no-metaevidence-before` (rule 4),
 * `invalid-log` (a requested Dispute or MetaEvidence log fails rule 2's check), `range-error` (the provider refused the
 * range or timed out, as the previous app's classifier reads it), `throttled`, `failed` (any other error, after the
 * second attempt), `cap-reached` (the caller's attempts for this dispute are spent in this session: the case page's
 * own, or every attempt for a card load).
 */
export type UnverifiableReason =
  | "dispute-log-count"
  | "no-metaevidence-before"
  | "invalid-log"
  | "range-error"
  | "throttled"
  | "failed"
  | "cap-reached";

/** Where a log sits on chain. */
export interface LogPosition {
  readonly blockNumber: bigint;
  readonly logIndex: number;
  readonly transactionHash: Hex;
}

/** The binding Dispute log of a dispute (rules 1-2): what binds its evidence group (rule 7). */
export interface DisputeLogFacts {
  /** `disputes(id).arbitrated`, the emitter of every log below. */
  readonly arbitrated: Address;
  /** KlerosLiquid (xKlerosLiquid on Gnosis) of the chain, the `_arbitrator` topic of the Dispute log. */
  readonly arbitrator: Address;
  readonly disputeLog: LogPosition & { readonly metaEvidenceId: bigint; readonly evidenceGroupId: bigint };
}

/** What binds a dispute to its case file and evidence group (rules 1-3). */
export interface BindingFacts extends DisputeLogFacts {
  /** The creation-time MetaEvidence log: its URI is the case file. */
  readonly metaEvidence: LogPosition & { readonly uri: string };
  /** MetaEvidence(metaEvidenceId) logs of `arbitrated` at or before the Dispute log; rule 3 takes the last. */
  readonly metaEvidenceCandidates: number;
}

export type BindingRead =
  | { readonly ok: true; readonly facts: BindingFacts; readonly ignoredLogs: number }
  | {
      readonly ok: false;
      readonly reason: Exclude<UnverifiableReason, "no-metaevidence-before">;
      readonly ignoredLogs: number;
      /** Dispute logs that passed the local check, when that read answered. */
      readonly disputeLogs?: number;
    }
  | {
      /** Rule 4: no case file is bound. */
      readonly ok: false;
      readonly reason: "no-metaevidence-before";
      readonly ignoredLogs: number;
      readonly disputeLogs: 1;
      /** The binding Dispute log: the evidence list's group (rule 7) and nothing else. */
      readonly disputeLogFacts: DisputeLogFacts;
    };

export interface EvidenceLog extends LogPosition {
  /** `_party`, lowercase hex. */
  readonly party: string;
  /** `_evidence`, the evidence file URI as emitted; undefined when longer than EVIDENCE_URI_MAX_LENGTH bytes (not
   * decoded). */
  readonly uri: string | undefined;
}

export type EvidenceRead =
  /** `unreadableLogs`: the ignored ones that are the group's Evidence logs, their shape failing the check. */
  | {
      readonly ok: true;
      readonly logs: readonly EvidenceLog[];
      readonly ignoredLogs: number;
      readonly unreadableLogs: number;
    }
  | { readonly ok: false; readonly reason: UnverifiableReason; readonly ignoredLogs: number };

/** The get/set/remove part of the Web Storage API (the app passes window.localStorage); errors are ignored. */
export interface CaseFileStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Time source of the retry waits (5 s / 120 s loop, attempt delays); tests pass a fake one. */
export interface CaseFileClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Attempts started for one dispute in the session (each attempt sends its requests whatever their outcome). */
interface Budget {
  attempts: number;
  /** The provider refused the range of an Evidence read and answered none since; a timeout is no refusal. */
  refused: boolean;
}

/** Binding attempts started for one dispute in the session, by the context whose read started them. */
type BindingBudget = Record<ReadContext, number>;

/** A binding read and the context whose load started it. */
interface ContextRead<Read> {
  readonly by: ReadContext;
  readonly read: Read;
}

/** One page session: the case-file cache storage, the clock, and the read ledger below. */
export interface CaseFileSession {
  readonly storage?: CaseFileStorage;
  readonly clock: CaseFileClock;
  /** Internal: facts read and budgets spent in this session. */
  readonly ledger: Ledger;
}

interface Ledger {
  /** Successful binding reads and rule 1 / rule 4 outcomes; the maps below are all keyed by dispute. */
  readonly bindings: Map<string, ContextRead<BindingRead>>;
  readonly bindingsInFlight: Map<string, ContextRead<Promise<BindingRead>>>;
  readonly bindingBudgets: Map<string, BindingBudget>;
  readonly evidence: Map<string, EvidenceRead>;
  readonly evidenceInFlight: Map<string, Promise<EvidenceRead>>;
  readonly evidenceAgainInFlight: Map<string, Promise<EvidenceAgain>>;
  readonly evidenceBudgets: Map<string, Budget>;
  /** Disputes whose binding or evidence read ended with `range-error` in this session. */
  readonly rangeLimited: Set<string>;
  readonly cardSlot: <T>(task: () => Promise<T>) => Promise<T>;
}

/**
 * A page session. `storage` absent = no case-file cache. `cardConcurrency` = card binding reads in flight at once
 * (default 4).
 */
export function createCaseFileSession(
  options: { storage?: CaseFileStorage; clock?: CaseFileClock; cardConcurrency?: number } = {},
): CaseFileSession {
  const cardConcurrency = options.cardConcurrency ?? DEFAULT_CARD_CONCURRENCY;
  if (!Number.isSafeInteger(cardConcurrency) || cardConcurrency < 1)
    throw new RangeError("cardConcurrency must be a positive integer");
  return {
    storage: options.storage,
    clock: options.clock ?? systemClock,
    ledger: {
      bindings: new Map(),
      bindingsInFlight: new Map(),
      bindingBudgets: new Map(),
      evidence: new Map(),
      evidenceInFlight: new Map(),
      evidenceAgainInFlight: new Map(),
      evidenceBudgets: new Map(),
      rangeLimited: new Set(),
      cardSlot: limiter(cardConcurrency),
    },
  };
}

const systemClock: CaseFileClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Runs at most `max` tasks at once; a freed slot goes to the next waiting task. */
function limiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active < max) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

function disputeKey(chainId: CourtChainId, arbitrator: Address, disputeId: bigint, arbitrated: Address): string {
  return `${chainId}/${arbitrator.toLowerCase()}/${disputeId}/${arbitrated.toLowerCase()}`;
}

function budget(budgets: Map<string, Budget>, key: string): Budget {
  let spent = budgets.get(key);
  if (spent === undefined) {
    spent = { attempts: 0, refused: false };
    budgets.set(key, spent);
  }
  return spent;
}

function bindingBudget(budgets: Map<string, BindingBudget>, key: string): BindingBudget {
  let spent = budgets.get(key);
  if (spent === undefined) {
    spent = { card: 0, page: 0 };
    budgets.set(key, spent);
  }
  return spent;
}

/** Whether a `context` read may start another attempt: the case page counts its own, cards count every attempt. */
function attemptsLeft(spent: BindingBudget, context: ReadContext): boolean {
  return (context === "page" ? spent.page : spent.card + spent.page) < MAX_ATTEMPTS;
}

const capReached = (): BindingRead => ({ ok: false, reason: "cap-reached", ignoredLogs: 0 });

/**
 * The binding facts of a dispute (rules 1-4) under the caps above. Facts and rule 1 / rule 2 (`invalid-log`) / rule 4
 * outcomes are kept for the session; a load while a read is in progress shares it; a load whose budget is spent gets
 * `cap-reached` with no request. Card loads take every kept outcome. A case page load takes facts and its own reads'
 * outcomes; after a card read it shared ends unverifiable, it checks again and reads itself. A card read waits for a
 * card slot only when it would send requests, and checks again once it has one, so a queued card whose dispute was read
 * meanwhile sends nothing.
 */
export async function readBinding(
  config: CourtConfig,
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  arbitrated: Address,
  context: ReadContext,
): Promise<BindingRead> {
  const arbitrator = contractAddress(config, chainId, "klerosLiquid");
  const key = disputeKey(chainId, arbitrator, disputeId, arbitrated);
  const { ledger } = session;
  const spent = bindingBudget(ledger.bindingBudgets, key);
  const start = (by: ReadContext): Promise<BindingRead> => {
    const client = logClient(config, chainId);
    const read = bindingAttempts(client, session.clock, spent, by, arbitrated, arbitrator, disputeId)
      .then((result) => {
        if (
          result.ok ||
          result.reason === "dispute-log-count" ||
          result.reason === "invalid-log" ||
          result.reason === "no-metaevidence-before"
        )
          ledger.bindings.set(key, { by, read: result });
        else if (result.reason === "range-error") ledger.rangeLimited.add(key);
        return result;
      })
      .finally(() => ledger.bindingsInFlight.delete(key));
    ledger.bindingsInFlight.set(key, { by, read });
    return read;
  };

  if (context === "card") {
    const settled = (): BindingRead | Promise<BindingRead> | undefined =>
      ledger.bindings.get(key)?.read ??
      ledger.bindingsInFlight.get(key)?.read ??
      (attemptsLeft(spent, "card") ? undefined : capReached());
    return settled() ?? ledger.cardSlot(async () => settled() ?? start("card"));
  }

  // Each pass either returns or waits for a read in progress, and card reads are bounded by their budget.
  for (;;) {
    const kept = ledger.bindings.get(key);
    if (kept !== undefined && (kept.read.ok || kept.by === "page")) return kept.read;
    const inFlight = ledger.bindingsInFlight.get(key);
    if (inFlight === undefined) return attemptsLeft(spent, "page") ? start("page") : capReached();
    const shared = await inFlight.read;
    if (shared.ok || inFlight.by === "page") return shared;
  }
}

async function bindingAttempts(
  client: PublicClient,
  clock: CaseFileClock,
  spent: BindingBudget,
  context: ReadContext,
  arbitrated: Address,
  arbitrator: Address,
  disputeId: bigint,
): Promise<BindingRead> {
  let disputeLog: (LogPosition & { metaEvidenceId: bigint; evidenceGroupId: bigint }) | undefined;
  let ignoredLogs = 0;
  let failure: "throttled" | "failed" = "failed";
  for (let attempt = 0; attemptsLeft(spent, context); attempt++) {
    if (attempt > 0) await clock.sleep(RETRY_DELAY_MS);
    spent[context]++;
    try {
      if (disputeLog === undefined) {
        const topics = [DISPUTE_TOPIC, addressTopic(arbitrator), uintTopic(disputeId)];
        const raw = await getLogs(client, { address: arbitrated, topics, fromBlock: "0x0", toBlock: "latest" });
        const checked = checkLogs(raw, arbitrated, topics, 3, decodeDisputeData);
        ignoredLogs += checked.ignored;
        if (checked.invalid > 0) return { ok: false, reason: "invalid-log", ignoredLogs };
        const [only] = checked.logs;
        if (checked.logs.length !== 1 || only === undefined)
          return { ok: false, reason: "dispute-log-count", disputeLogs: checked.logs.length, ignoredLogs };
        const { blockNumber, logIndex, transactionHash, metaEvidenceId, evidenceGroupId } = only;
        disputeLog = { blockNumber, logIndex, transactionHash, metaEvidenceId, evidenceGroupId };
      }
      const topics = [META_EVIDENCE_TOPIC, uintTopic(disputeLog.metaEvidenceId)];
      // MetaEvidence after the Dispute log never binds (rule 4), so the range ends at the Dispute log's block.
      const raw = await getLogs(client, {
        address: arbitrated,
        topics,
        fromBlock: "0x0",
        toBlock: numberToHex(disputeLog.blockNumber),
      });
      const checked = checkLogs(raw, arbitrated, topics, 2, decodeStringData);
      ignoredLogs += checked.ignored;
      if (checked.invalid > 0) return { ok: false, reason: "invalid-log", ignoredLogs };
      const anchor = disputeLog;
      const candidates = checked.logs.filter((log) => comparePositions(log, anchor) <= 0);
      const last = candidates.reduce<(typeof candidates)[number] | undefined>(
        (latest, log) => (latest === undefined || comparePositions(log, latest) > 0 ? log : latest),
        undefined,
      );
      if (last === undefined)
        return {
          ok: false,
          reason: "no-metaevidence-before",
          disputeLogs: 1,
          ignoredLogs,
          disputeLogFacts: { arbitrated, arbitrator, disputeLog },
        };
      return {
        ok: true,
        ignoredLogs,
        facts: {
          arbitrated,
          arbitrator,
          disputeLog,
          metaEvidence: {
            blockNumber: last.blockNumber,
            logIndex: last.logIndex,
            transactionHash: last.transactionHash,
            uri: last.text,
          },
          metaEvidenceCandidates: candidates.length,
        },
      };
    } catch (error) {
      const kind = classifyLogError(error);
      if (kind === "range") return { ok: false, reason: "range-error", ignoredLogs };
      failure = kind;
    }
  }
  return { ok: false, reason: failure, ignoredLogs };
}

/**
 * The Evidence logs of the evidence group the binding Dispute log binds (rule 7; bound facts or a rule 4 read), read
 * once per session (page context; the case page alone reads evidence): one filtered eth_getLogs per attempt, at most
 * 2 attempts per session. Logs come in chain order.
 */
export async function readEvidenceLogs(
  config: CourtConfig,
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  facts: DisputeLogFacts,
): Promise<EvidenceRead> {
  const key = disputeKey(chainId, facts.arbitrator, disputeId, facts.arbitrated);
  const { ledger } = session;
  const known = ledger.evidence.get(key);
  if (known !== undefined) return known;
  const inFlight = ledger.evidenceInFlight.get(key);
  if (inFlight !== undefined) return inFlight;
  const spent = budget(ledger.evidenceBudgets, key);
  if (spent.attempts >= MAX_ATTEMPTS) return { ok: false, reason: "cap-reached", ignoredLogs: 0 };
  const read = evidenceAttempts(logClient(config, chainId), session.clock, spent, facts).then((result) => {
    if (result.ok) ledger.evidence.set(key, result);
    else if (result.reason === "range-error") ledger.rangeLimited.add(key);
    return result;
  });
  ledger.evidenceInFlight.set(key, read);
  try {
    return await read;
  } finally {
    ledger.evidenceInFlight.delete(key);
  }
}

/** The evidence read again: the logs as an EvidenceRead, with the index's rows read after them. */
type EvidenceAgain =
  | (EvidenceRead & { readonly ok: true; readonly rows: readonly EvidenceListItem[] })
  | (EvidenceRead & { readonly ok: false });

/**
 * The Evidence logs of rule 7 and the index's rows asked for again, whatever the session keeps: one request each, under
 * the caps above. The logs replace the kept ones when both answer and no kept submission is missing; a missing one
 * gives `failed`, because a node that lags answers without the newest logs. Rejects when the index read does.
 */
export async function readEvidenceAgain(
  config: CourtConfig,
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  facts: DisputeLogFacts,
): Promise<EvidenceAgain> {
  const key = disputeKey(chainId, facts.arbitrator, disputeId, facts.arbitrated);
  const { ledger } = session;
  const spent = budget(ledger.evidenceBudgets, key);
  if (spent.refused) return { ok: false, reason: "range-error", ignoredLogs: 0 };
  const inFlight = ledger.evidenceAgainInFlight.get(key);
  if (inFlight !== undefined) return inFlight;
  const again = async (): Promise<EvidenceAgain> => {
    let read: EvidenceRead & { readonly ok: true };
    try {
      read = await requestEvidenceLogs(logClient(config, chainId), facts);
    } catch (error) {
      // One slow answer is no refusal, although classifyLogError counts a timeout as a range limit.
      const kind = isTimeout(error) ? "failed" : classifyLogError(error);
      if (kind !== "range") return { ok: false, reason: kind, ignoredLogs: 0 };
      spent.refused = true;
      ledger.rangeLimited.add(key);
      return { ok: false, reason: "range-error", ignoredLogs: 0 };
    }
    const rows = await readEvidenceList(config, chainId, disputeId);
    const kept = ledger.evidence.get(key);
    // By transaction: a reorganisation can move a log to another block and index.
    const found = new Set(read.logs.map((log) => log.transactionHash));
    if (kept?.ok && !kept.logs.every((log) => found.has(log.transactionHash)))
      return { ok: false, reason: "failed", ignoredLogs: 0 };
    ledger.evidence.set(key, read);
    return { ...read, rows };
  };
  const read = again().finally(() => ledger.evidenceAgainInFlight.delete(key));
  ledger.evidenceAgainInFlight.set(key, read);
  return read;
}

async function evidenceAttempts(
  client: PublicClient,
  clock: CaseFileClock,
  spent: Budget,
  facts: DisputeLogFacts,
): Promise<EvidenceRead> {
  let failure: "throttled" | "failed" = "failed";
  for (let attempt = 0; spent.attempts < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) await clock.sleep(RETRY_DELAY_MS);
    spent.attempts++;
    try {
      const read = await requestEvidenceLogs(client, facts);
      spent.refused = false;
      return read;
    } catch (error) {
      const kind = classifyLogError(error);
      if (kind === "range") {
        if (!isTimeout(error)) spent.refused = true;
        return { ok: false, reason: "range-error", ignoredLogs: 0 };
      }
      failure = kind;
    }
  }
  return { ok: false, reason: failure, ignoredLogs: 0 };
}

/** One eth_getLogs of the Evidence logs of rule 7, checked and in chain order. Rejects when the request fails. */
async function requestEvidenceLogs(
  client: PublicClient,
  facts: DisputeLogFacts,
): Promise<EvidenceRead & { readonly ok: true }> {
  const topics = [EVIDENCE_TOPIC, addressTopic(facts.arbitrator), uintTopic(facts.disputeLog.evidenceGroupId)];
  // Full range: evidence can predate the dispute.
  const raw = await getLogs(client, { address: facts.arbitrated, topics, fromBlock: "0x0", toBlock: "latest" });
  const checked = checkLogs(raw, facts.arbitrated, topics, 4, decodeEvidenceData);
  // Rule 7: a requested Evidence log that fails the check is ignored and counted; the list stays bound.
  const logs = checked.logs
    .map(({ blockNumber, logIndex, transactionHash, topics: logTopics, text }) => ({
      blockNumber,
      logIndex,
      transactionHash,
      party: `0x${logTopics[3]?.slice(-40).toLowerCase()}`,
      uri: text,
    }))
    .sort(comparePositions);
  return { ok: true, logs, ignoredLogs: checked.ignored + checked.invalid, unreadableLogs: checked.invalid };
}

/** The binding read kept for this dispute in this session, if any. Sends nothing. */
export function keptBinding(
  session: CaseFileSession,
  chainId: CourtChainId,
  arbitrator: Address,
  disputeId: bigint,
  arbitrated: Address,
): BindingRead | undefined {
  return session.ledger.bindings.get(disputeKey(chainId, arbitrator, disputeId, arbitrated))?.read;
}

/**
 * Whether a binding or evidence read of this dispute ended with `range-error` earlier in this session, so a later
 * unverifiable list (a spent budget, another failure) keeps the "possibly incomplete" mark.
 */
export function rangeLimitSeen(
  session: CaseFileSession,
  chainId: CourtChainId,
  arbitrator: Address,
  disputeId: bigint,
  arbitrated: Address,
): boolean {
  return session.ledger.rangeLimited.has(disputeKey(chainId, arbitrator, disputeId, arbitrated));
}

/** A uint256 topic: 32 bytes, big-endian, 0 written out as 32 zero bytes. */
function uintTopic(value: bigint): Hex {
  return numberToHex(value, { size: 32 });
}

/** An address topic: the address left-padded to 32 bytes, lowercase. */
function addressTopic(address: Address): Hex {
  return pad(address.toLowerCase() as Hex, { size: 32 });
}

/**
 * Log reads use their own client on the chain's read RPC: LOG_REQUEST_TIMEOUT_MS per request and no retries inside the
 * transport, so every request on the wire is one the caps count. A configured transport (tests, lab) is used as given.
 * Throws `Unsupported chain ID` for a chain without a read RPC (core/config.ts).
 */
const logClients = new WeakMap<CourtConfig, Map<number, PublicClient>>();

export function logClient(config: CourtConfig, chainId: number): PublicClient {
  let perChain = logClients.get(config);
  if (perChain === undefined) {
    perChain = new Map();
    logClients.set(config, perChain);
  }
  let client = perChain.get(chainId);
  if (client === undefined) {
    const url = readRpcUrl(config, chainId);
    client = createPublicClient({
      transport: config.transport?.(url, chainId) ?? http(url, { timeout: LOG_REQUEST_TIMEOUT_MS, retryCount: 0 }),
    });
    perChain.set(chainId, client);
  }
  return client;
}

interface LogFilter {
  readonly address: Address;
  readonly topics: Hex[];
  readonly fromBlock: Hex;
  readonly toBlock: Hex | "latest";
}

/** One eth_getLogs request on the wire (no retries at any layer). */
async function getLogs(client: PublicClient, filter: LogFilter): Promise<unknown[]> {
  const result: unknown = await client.request(
    { method: "eth_getLogs", params: [filter] },
    { retryCount: 0, dedupe: false },
  );
  if (!Array.isArray(result)) throw new Error("eth_getLogs answered without a list of logs");
  return result;
}

interface CheckedLog<Data> extends LogPosition {
  readonly topics: readonly string[];
  readonly data: Data;
}

/**
 * Rule 2's local check. `ignored`: logs that are not the requested log (another address, other filtered topics (any
 * letter case), removed, pending, or a repeat of a log already returned: same transaction hash and log index).
 * `invalid`: requested logs whose topic count is not `topicCount` or whose data does not decode. `logs`: the others.
 */
function checkLogs<Data>(
  raw: readonly unknown[],
  address: Address,
  topics: readonly Hex[],
  topicCount: number,
  decode: (data: Hex) => Data | undefined,
): { logs: (CheckedLog<Data> & Data)[]; ignored: number; invalid: number } {
  const logs: (CheckedLog<Data> & Data)[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  let invalid = 0;
  for (const log of raw) {
    const position = requestedPosition(log, address, topics);
    const id = position && `${position.transactionHash.toLowerCase()}:${position.logIndex}`;
    if (position === undefined || id === undefined || seen.has(id)) {
      ignored++;
      continue;
    }
    seen.add(id);
    const checked = checkShape(log as Record<string, unknown>, position, topicCount, decode);
    if (checked === undefined) invalid++;
    else logs.push({ ...checked, ...checked.data });
  }
  return { logs, ignored, invalid };
}

/** The position of a requested log: `address`, the filtered `topics` first, mined and not removed; else undefined. */
function requestedPosition(log: unknown, address: Address, topics: readonly Hex[]): LogPosition | undefined {
  if (!isRecord(log) || log.removed === true) return undefined;
  if (typeof log.address !== "string" || log.address.toLowerCase() !== address.toLowerCase()) return undefined;
  const logTopics = log.topics;
  if (!Array.isArray(logTopics) || logTopics.length < topics.length) return undefined;
  if (topics.some((topic, i) => typeof logTopics[i] !== "string" || logTopics[i].toLowerCase() !== topic.toLowerCase()))
    return undefined;
  return logPosition(log);
}

/** A requested log's topic count and data; undefined when either fails. */
function checkShape<Data>(
  log: Record<string, unknown>,
  position: LogPosition,
  topicCount: number,
  decode: (data: Hex) => Data | undefined,
): CheckedLog<Data> | undefined {
  const logTopics = log.topics as unknown[];
  if (logTopics.length !== topicCount || !logTopics.every((topic) => typeof topic === "string")) return undefined;
  if (!isLogData(log.data)) return undefined;
  const data = decode(log.data);
  return data === undefined ? undefined : { ...position, topics: logTopics as string[], data };
}

/** Rule 2's data check: at most LOG_DATA_MAX_BYTES bytes, then isHexData. */
function isLogData(data: unknown): data is Hex {
  if (typeof data !== "string" || data.length > 2 + 2 * LOG_DATA_MAX_BYTES) return false;
  return isHexData(data);
}

/**
 * `0x` and an even number of hex digits, at any length: the length first, then one loop, never one regular expression
 * over the whole text, so every engine gives the same answer.
 */
export function isHexData(data: unknown): data is Hex {
  if (typeof data !== "string" || data.length % 2 !== 0) return false;
  if (!data.startsWith("0x")) return false;
  for (let i = 2; i < data.length; i++) {
    const code = data.charCodeAt(i);
    const hex = (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
    if (!hex) return false;
  }
  return true;
}

function logPosition(log: Record<string, unknown>): LogPosition | undefined {
  const { blockNumber, logIndex, transactionHash } = log;
  if (typeof blockNumber !== "string" || !/^0x[0-9a-fA-F]+$/.test(blockNumber)) return undefined;
  if (typeof logIndex !== "string" || !/^0x[0-9a-fA-F]+$/.test(logIndex)) return undefined;
  if (typeof transactionHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) return undefined;
  return {
    blockNumber: BigInt(blockNumber),
    logIndex: Number.parseInt(logIndex.slice(2), 16),
    transactionHash: transactionHash as Hex,
  };
}

/** Dispute data: _metaEvidenceID and _evidenceGroupID, two words exactly; undefined (rejected) otherwise. */
function decodeDisputeData(data: Hex): { metaEvidenceId: bigint; evidenceGroupId: bigint } | undefined {
  if (size(data) !== 64) return undefined;
  const [metaEvidenceId, evidenceGroupId] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], data);
  return { metaEvidenceId, evidenceGroupId };
}

/**
 * MetaEvidence and Evidence data: one ABI-encoded string (offset word 0x20, length word, the string's bytes, padding
 * to a whole word or none, nothing after); undefined (rejected) otherwise.
 */
function decodeStringData(data: Hex): { text: string } | undefined {
  if (stringLength(data) === undefined) return undefined;
  const [text] = decodeAbiParameters([{ type: "string" }], data);
  return { text };
}

/** The byte length of the string in string data whose shape passes decodeStringData's check; else undefined. */
function stringLength(data: Hex): bigint | undefined {
  const bytes = size(data);
  if (bytes < 64 || BigInt(`0x${data.slice(2, 66)}`) !== 32n) return undefined;
  const length = BigInt(`0x${data.slice(66, 130)}`);
  if (length > BigInt(bytes - 64) || bytes > 64 + Math.ceil(Number(length) / 32) * 32) return undefined;
  return length;
}

/**
 * Evidence data: decodeStringData, except that a URI longer than EVIDENCE_URI_MAX_LENGTH bytes (the length word, in
 * UTF-8 bytes) is not decoded and its text is undefined, so the read holds at most that much text
 * per log. A URI over that many characters is always over that many bytes; one of fewer characters but more bytes
 * (text outside ASCII) is refused as well.
 */
function decodeEvidenceData(data: Hex): { text: string | undefined } | undefined {
  const length = stringLength(data);
  if (length === undefined) return undefined;
  return length > BigInt(EVIDENCE_URI_MAX_LENGTH) ? { text: undefined } : decodeStringData(data);
}

/** Orders logs by block, then log index. */
export function comparePositions(a: LogPosition, b: LogPosition): number {
  if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
  return a.logIndex - b.logIndex;
}

/** The previous app's patterns for throttling and range limits. */
const RATE_LIMIT_ERROR = /rate[\s-]?limit|too many requests|\b429\b|capacity|throughput|request count|compute units/i;
const RANGE_LIMIT_ERROR =
  /range|limit|exceed|too many|too large|10[,_]?000|response size|size exceeded|more than|\b413\b|timeout|timed out/i;
const RANGE_LIMIT_CODES = [-32005, -32602, -32600, -32614, 413];

/**
 * The previous app's order: a throttling text or code 429 first, then a range code or text (a timeout counts as a
 * range limit there), else any other failure. Reads the codes, HTTP status and texts along the error's cause chain:
 * shortMessage and details when an error has a shortMessage, else message. viem's HttpRequestError, RpcRequestError
 * and TimeoutError put the request URL in message, not in shortMessage.
 */
export function classifyLogError(error: unknown): "throttled" | "range" | "failed" {
  const codes: number[] = [];
  const texts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && isRecord(current); depth++) {
    if (typeof current.code === "number") codes.push(current.code);
    if (typeof current.status === "number") codes.push(current.status);
    if (typeof current.shortMessage === "string") {
      texts.push(current.shortMessage);
      if (typeof current.details === "string") texts.push(current.details);
    } else if (typeof current.message === "string") texts.push(current.message);
    current = current.cause;
  }
  const text = texts.join("\n");
  if (codes.includes(429) || RATE_LIMIT_ERROR.test(text)) return "throttled";
  if (codes.some((code) => RANGE_LIMIT_CODES.includes(code)) || RANGE_LIMIT_ERROR.test(text)) return "range";
  return "failed";
}

/** A request that ran out of time (viem's TimeoutError, or a provider's timeout text), along the cause chain. */
export function isTimeout(error: unknown): boolean {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Case-file cache entries (T10#0, T16#5). Written by core/casefile.ts only for ruled disputes whose binding read and
// whose file passed every check; read only for ruled disputes. Never the previous app's
// `@@kleros/court/metaevidence/v2`.

const CACHE_PREFIX = "@@kleros/court/case-file/v1";

export type BoundStatus = "verified" | "mismatch" | "no-pointer";

/** A cache entry as read back: the facts, the status and pointer it was written with, and the file. */
export interface CachedEntry {
  readonly status: BoundStatus;
  readonly pointer: unknown;
  readonly facts: BindingFacts;
  readonly file: unknown;
  /** Set only by core/casefile.ts's Reality step, on a file whose options it derived from the chain (T15#2). */
  readonly realityDerived?: true;
  /** The SHA-256 of the dynamic script whose result `file` carries; set only for a merged file. */
  readonly scriptSha256?: string;
}

function cacheKey(chainId: CourtChainId, arbitrator: Address, disputeId: bigint): string {
  return `${CACHE_PREFIX}/${chainId}/${arbitrator.toLowerCase()}/${disputeId}`;
}

/**
 * The entry for this dispute, when one exists and its facts name this chain, KlerosLiquid, dispute id and
 * `arbitrated` (the caller's fresh `disputes(id).arbitrated`); otherwise undefined, and an entry that does not parse or
 * does not match is removed. Storage errors count as no entry.
 */
export function cachedEntry(
  session: CaseFileSession,
  chainId: CourtChainId,
  arbitrator: Address,
  disputeId: bigint,
  arbitrated: Address,
): CachedEntry | undefined {
  const { storage } = session;
  if (storage === undefined) return undefined;
  const key = cacheKey(chainId, arbitrator, disputeId);
  let text: string | null;
  try {
    text = storage.getItem(key);
  } catch {
    return undefined;
  }
  if (text === null) return undefined;
  const entry = parseEntry(text, chainId, arbitrator, disputeId, arbitrated);
  if (entry === undefined) removeCachedEntry(session, chainId, arbitrator, disputeId);
  return entry;
}

export function removeCachedEntry(
  session: CaseFileSession,
  chainId: CourtChainId,
  arbitrator: Address,
  disputeId: bigint,
): void {
  try {
    session.storage?.removeItem(cacheKey(chainId, arbitrator, disputeId));
  } catch {
    // Storage unavailable: nothing to remove.
  }
}

export function writeCachedEntry(
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  entry: CachedEntry,
): void {
  const { facts } = entry;
  const stored = {
    v: 1,
    chainId,
    disputeId: disputeId.toString(),
    status: entry.status,
    pointer: entry.pointer,
    arbitrated: facts.arbitrated,
    arbitrator: facts.arbitrator,
    disputeLog: {
      ...positionText(facts.disputeLog),
      metaEvidenceId: facts.disputeLog.metaEvidenceId.toString(),
      evidenceGroupId: facts.disputeLog.evidenceGroupId.toString(),
    },
    metaEvidence: { ...positionText(facts.metaEvidence), uri: facts.metaEvidence.uri },
    metaEvidenceCandidates: facts.metaEvidenceCandidates,
    ...(entry.realityDerived ? { realityDerived: true } : {}),
    scriptSha256: entry.scriptSha256,
    file: entry.file,
  };
  try {
    const text = JSON.stringify(stored);
    // An entry is never longer than the per-file cap of fetchFile (UTF-8 bytes).
    if (utf8Length(text) > MAX_FILE_BYTES) return;
    session.storage?.setItem(cacheKey(chainId, facts.arbitrator, disputeId), text);
  } catch {
    // Caching is best-effort.
  }
}

/** UTF-8 byte length of JSON text in constant extra space (JSON.stringify output has no lone surrogates: a pair
 * counts 2 + 2). */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800 || (code >= 0xd800 && code <= 0xdfff)) bytes += 2;
    else bytes += 3;
  }
  return bytes;
}

function positionText(position: LogPosition) {
  return {
    blockNumber: position.blockNumber.toString(),
    logIndex: position.logIndex,
    transactionHash: position.transactionHash,
  };
}

function parseEntry(
  text: string,
  chainId: CourtChainId,
  arbitrator: Address,
  disputeId: bigint,
  arbitrated: Address,
): CachedEntry | undefined {
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(stored) || stored.v !== 1 || stored.chainId !== chainId || stored.disputeId !== disputeId.toString())
    return undefined;
  if (stored.status !== "verified" && stored.status !== "mismatch" && stored.status !== "no-pointer") return undefined;
  if (!sameAddress(stored.arbitrator, arbitrator) || !sameAddress(stored.arbitrated, arbitrated)) return undefined;
  const disputeLog = isRecord(stored.disputeLog) ? stored.disputeLog : undefined;
  const metaEvidence = isRecord(stored.metaEvidence) ? stored.metaEvidence : undefined;
  const disputePosition = disputeLog && storedPosition(disputeLog);
  const metaPosition = metaEvidence && storedPosition(metaEvidence);
  if (disputePosition === undefined || metaPosition === undefined || metaEvidence === undefined) return undefined;
  const metaEvidenceId = storedUint(disputeLog?.metaEvidenceId);
  const evidenceGroupId = storedUint(disputeLog?.evidenceGroupId);
  if (metaEvidenceId === undefined || evidenceGroupId === undefined || typeof metaEvidence.uri !== "string")
    return undefined;
  if (comparePositions(metaPosition, disputePosition) > 0) return undefined;
  const candidates = stored.metaEvidenceCandidates;
  if (typeof candidates !== "number" || !Number.isSafeInteger(candidates) || candidates < 1) return undefined;
  return {
    status: stored.status,
    pointer: stored.pointer,
    file: stored.file,
    ...(stored.realityDerived === true ? { realityDerived: true as const } : {}),
    ...(typeof stored.scriptSha256 === "string" ? { scriptSha256: stored.scriptSha256 } : {}),
    facts: {
      arbitrated,
      arbitrator,
      disputeLog: { ...disputePosition, metaEvidenceId, evidenceGroupId },
      metaEvidence: { ...metaPosition, uri: metaEvidence.uri },
      metaEvidenceCandidates: candidates,
    },
  };
}

function storedPosition(value: Record<string, unknown>): LogPosition | undefined {
  const blockNumber = storedUint(value.blockNumber);
  const { logIndex, transactionHash } = value;
  if (blockNumber === undefined || typeof logIndex !== "number" || !Number.isSafeInteger(logIndex) || logIndex < 0)
    return undefined;
  if (typeof transactionHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) return undefined;
  return { blockNumber, logIndex, transactionHash: transactionHash as Hex };
}

function storedUint(value: unknown): bigint | undefined {
  return typeof value === "string" && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : undefined;
}

function sameAddress(value: unknown, address: Address): boolean {
  return typeof value === "string" && value.toLowerCase() === address.toLowerCase();
}
