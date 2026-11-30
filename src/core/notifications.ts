import {
  decodeEventLog,
  decodeFunctionData,
  encodeEventTopics,
  getAddress,
  isAddress,
  isAddressEqual,
  isHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { klerosLiquidExecuteAbi, klerosLiquidNotificationEventsAbi } from "./abis.ts";
import { blockAtTime, systemClock } from "./appeal-reads.ts";
import {
  addressTopic,
  createRpc,
  findAllLogs,
  getBlockHeader,
  getTransaction,
  readFailure,
  spend,
  type AppealClock,
  type BlockHeader,
  type Log,
  type LogFilter,
  type Rpc,
  type Transaction,
} from "./appeal-rpc.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { Kept } from "./dashboard.ts";
import { readDisputeRounds, readSlotVotes, type VoteSlot } from "./dispute.ts";
import type { VoteStorage } from "./vote-secrets.ts";

/**
 * The in-app notifications of one account on one chain (D-43, D-45, D-46), from KlerosLiquid's logs: Draw and
 * TokenAndETHShift with the account as topic1, and AppealDecision, all read through the appeal read layer
 * (core/appeal-rpc.ts), plus which of them are read.
 *
 * - Rows (D-43): one per case event. A draw row per dispute and round, with every seat drawn in it (drawing can take
 *   several calls); a payout row per dispute and round, its amounts summed over the transactions in the scanned blocks
 *   that paid it (the event carries no round: it is the `_appeal` of the transaction's call to KlerosLiquid's execute,
 *   which pays one round; any other transaction, such as one sent to another contract, which can pay several rounds,
 *   is a row of its own); an appeal row per AppealDecision of a dispute where the account held a seat in a round
 *   before that appeal. A row's event is its first log in the scanned blocks: id `<block>-<transaction index>-<log
 *   index>`, time = that log's blockTimestamp, else one block header per block (logs of one block that send different
 *   times are `inconsistent`). Newest first. Every row names its chain and dispute (D-45).
 * - Scan: one read context (1500 requests and 30 s, core/appeal-rpc.ts) from the latest of the deploy block, the first
 *   block of the first visit's window and the head "Mark all as read" covered, to the head. The first visit in this
 *   browser is stored per chain and account once the head is read, at the head block's time (never the device clock,
 *   which can be days off), then, once a head has reached it, the first block dated at most FIRST_VISIT_WINDOW_MS
 *   before it: rows older than that count as read, so they are not read at all (D-46). A cancel signal stops the scan
 *   before its next request; a later call for another chain or account stops it too.
 * - Chain facts at the head block, counted in the same read context: per payout transaction its call; per dispute
 *   getDispute, then getVote of the seats needed in Multicall3 bundles (core/dispute.ts): a draw row's round (every
 *   seat of the round, so seats drawn before the scan's first block count too); for appeal rows every round before the
 *   dispute's last: the dispute's round count at the head minus its later appeals in the scan gives the round each
 *   appeal opened. A dispute whose seats needed exceed NOTIFICATION_SEAT_LIMIT gets no getVote and ends no scan: its
 *   draw rows are never done, and its appeal goes to the account when the scanned Draw logs hold a seat of the account
 *   in the appealed round or earlier. A done draw row, an appeal's recipient check read from the chain and a
 *   transaction's call never change, so the session keeps them (at most NOTIFICATION_VERDICTS_KEPT each).
 * - Read (D-46): a draw row is `done` once every seat of the account in its round is voted or committed (an open court
 *   has no commit period and a hidden court's vote needs its commit, so this is voted in open courts and committed in
 *   hidden ones, D-38); a row is `marked` once opened (markRead) or covered by "Mark all as read" (markAllRead: rows at
 *   or below the scanned head, where later scans start; a scan whose range was too large for one read context,
 *   `budget`, `deadline` or `range`, names its head too, so that range can still be cleared). In a scan that starts at
 *   that head, a draw row whose round holds seats of the account drawn before it is `marked` too: the mark covered the
 *   row, and its later seats do not make it new. Marks stay in this browser and are used for nothing else: no count or
 *   tab of another screen reads them.
 * - Storage (the app passes window.localStorage): one key per record under NOTIFICATION_KEY_PREFIX, so two tabs
 *   writing at once never lose a mark: `first-visit/<chain>/<EIP-55 account>` {at, fromBlock?},
 *   `read-all/<chain>/<account>/<head block>` {at} (the highest one counts, lower ones and the marks it covers are
 *   removed), `read/<chain>/<account>/<event id>` {at}; `at` is ms since the epoch. A key or value that does not parse
 *   is removed and ignored. At most NOTIFICATION_RECORDS_KEPT records, the oldest `at` removed first (never the first
 *   visit or "Mark all" record of the account just read or marked). Storage that fails is no storage: every visit
 *   is a first visit and nothing is marked.
 * - Results never throw and keep loading (the promise), empty (`ok` with no rows) and failure apart (D-57): `budget`
 *   and `deadline` (the read context spent), `range` (a log window refused at its smallest), `rpc`, `read-failed` (a
 *   chain fact read failed), `inconsistent` (a log or chain answer that does not fit), `not-configured`; `cancelled`;
 *   `superseded` (a later call named another chain or account: drop it); `invalid-request`. Never "no notifications"
 *   for a read that did not end.
 */

/** D-46: on a browser's first visit, rows older than this count as read. */
export const FIRST_VISIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Storage records kept, over every chain and account (T09#5). */
export const NOTIFICATION_RECORDS_KEPT = 2048;

/** Vote slots one dispute's chain facts read at most; a dispute with more is judged from the scanned Draw logs. */
export const NOTIFICATION_SEAT_LIMIT = 4096;

/** Done draw rows, appeal recipient checks and transaction calls a session keeps, each (T09#5). */
const NOTIFICATION_VERDICTS_KEPT = 4096;

/** getVote reads per request of readSlotVotes (viem multicall's 1024-byte chunk, core/dispute.ts). */
const VOTES_PER_REQUEST = 10;

export const NOTIFICATION_KEY_PREFIX = "@@kleros/court/notifications/v1";

const [DRAW_TOPIC, SHIFT_TOPIC, APPEAL_TOPIC] = (["Draw", "TokenAndETHShift", "AppealDecision"] as const).map(
  (eventName) => (encodeEventTopics({ abi: klerosLiquidNotificationEventsAbi, eventName })[0] as Hex).toLowerCase(),
) as [Hex, Hex, Hex];

const ZERO_COMMIT = `0x${"00".repeat(32)}`;

export type NotificationReadState = "unread" | "done" | "marked";

interface RowFields {
  readonly chainId: CourtChainId;
  /** EIP-55. */
  readonly account: Address;
  readonly disputeId: bigint;
  /** The event: `<block>-<transaction index>-<log index>` of the row's first log. */
  readonly id: string;
  readonly blockNumber: number;
  readonly logIndex: number;
  /** The event's block time, seconds. */
  readonly timestamp: number;
  readonly read: NotificationReadState;
}

export interface DrawNotification extends RowFields {
  readonly kind: "draw";
  readonly round: bigint;
  /** Seats drawn in the round in the scanned blocks. */
  readonly seats: number;
}

export interface PayoutNotification extends RowFields {
  readonly kind: "payout";
  /** The round paid; absent when the transaction is not a call to KlerosLiquid's execute (the row is that
   * transaction's). */
  readonly round?: bigint;
  /** Σ tokenAmount, PNK wei (stPNK on Gnosis); negative = PNK lost. */
  readonly tokenAmount: bigint;
  /** Σ ETHAmount, native-coin wei. */
  readonly ethAmount: bigint;
}

export interface AppealNotification extends RowFields {
  readonly kind: "appeal";
  /** The round that was appealed. */
  readonly round: bigint;
}

export type NotificationRow = DrawNotification | PayoutNotification | AppealNotification;

export type NotificationErrorKind =
  "not-configured" | "budget" | "deadline" | "range" | "rpc" | "read-failed" | "inconsistent";

/** A scan whose range was too large for one read context: its error names the head it read. */
const TOO_LARGE: ReadonlySet<string> = new Set<NotificationErrorKind>(["budget", "deadline", "range"]);

export type NotificationsResult =
  | {
      readonly status: "ok";
      readonly chainId: CourtChainId;
      readonly account: Address;
      /** The scanned head: "Mark all as read" covers every row at or below it. */
      readonly headBlock: number;
      readonly rows: readonly NotificationRow[];
    }
  /** Not a Court chain, no personal address (missing, zero address, not an address), or options that are not an object
   * with an AbortSignal as `signal`. */
  | { readonly status: "error"; readonly kind: "invalid-request" }
  | {
      readonly status: "error";
      readonly kind: NotificationErrorKind;
      readonly chainId: CourtChainId;
      readonly account: Address;
      /** `budget`, `deadline` and `range` only: the head the scan read before the range proved too large for one read
       * context, so "Mark all as read" can still cover every row up to it. */
      readonly headBlock?: number;
    }
  | { readonly status: "cancelled" | "superseded"; readonly chainId: CourtChainId; readonly account: Address };

export type MarkResult =
  | { readonly status: "ok" }
  /** `invalid-request`: not a row or an `ok` result; storage failures leave nothing marked. */
  | { readonly status: "error"; readonly kind: "invalid-request" | "storage-unavailable" | "storage-write-failed" };

export interface NotificationSession {
  readNotifications(
    chainId: unknown,
    account: unknown,
    options?: { readonly signal?: AbortSignal },
  ): Promise<NotificationsResult>;
  /** Marks one row read (D-45: opening it). */
  markRead(row: NotificationRow): MarkResult;
  /** "Mark all as read": every row of the result's chain and account at or below its head; also after a scan whose range
   * was too large for one read context (an error with `headBlock`), so such a range can still be cleared. */
  markAllRead(result: NotificationsResult): MarkResult;
}

// ---------------------------------------------------------------------------------------------------------------
// Storage records

interface StoredRecord {
  readonly key: string;
  readonly kind: "first-visit" | "read-all" | "read";
  /** `<chain>/<EIP-55 account>`. */
  readonly subject: string;
  readonly at: number;
  /** read-all: its head block; read: its event's block. */
  readonly block?: number;
  /** read: the event id. */
  readonly event?: string;
  /** first-visit: the first block of its window, once known. */
  readonly fromBlock?: number;
}

const KEY_PATTERN =
  /^@@kleros\/court\/notifications\/v1\/(first-visit|read-all|read)\/(\d{1,10})\/(0x[0-9a-fA-F]{40})(?:\/(.*))?$/;
const EVENT_ID = /^(\d{1,16})-(\d{1,16})-(\d{1,16})$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A decimal count written without leading zeros, as this module writes it; undefined otherwise. */
function countText(text: string): number | undefined {
  if (!/^(0|[1-9]\d{0,15})$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** An event id in the form this module writes; undefined otherwise. */
function eventBlock(id: string): number | undefined {
  const match = EVENT_ID.exec(id);
  if (match === null || match.slice(1).some((part) => countText(part) === undefined)) return undefined;
  return countText(match[1] as string);
}

const subjectKey = (chainId: number, account: Address) => `${chainId}/${account}`;

/** A stored record, or undefined for anything that is not one in the form this module writes. */
function parseRecord(key: string, text: string | null): StoredRecord | undefined {
  const match = KEY_PATTERN.exec(key);
  if (match === null || text === null) return undefined;
  const [, kind, chainText, accountText, tail] = match as unknown as [
    string,
    StoredRecord["kind"],
    string,
    string,
    string?,
  ];
  const chainId = countText(chainText);
  if (chainId === undefined || !isCourtChainId(chainId) || getAddress(accountText) !== accountText) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !isCount(value.at)) return undefined;
  const subject = subjectKey(chainId, accountText as Address);
  const fields = Object.keys(value);
  if (kind === "first-visit") {
    if (tail !== undefined || fields.some((field) => field !== "at" && field !== "fromBlock")) return undefined;
    if (value.fromBlock !== undefined && !isCount(value.fromBlock)) return undefined;
    return value.fromBlock === undefined
      ? { key, kind, subject, at: value.at }
      : { key, kind, subject, at: value.at, fromBlock: value.fromBlock };
  }
  if (tail === undefined || fields.length !== 1) return undefined;
  if (kind === "read-all") {
    const block = countText(tail);
    return block === undefined ? undefined : { key, kind, subject, at: value.at, block };
  }
  const block = eventBlock(tail);
  return block === undefined ? undefined : { key, kind, subject, at: value.at, block, event: tail };
}

/** Every record under the prefix; keys or values that do not parse are removed. undefined when storage fails. */
function loadRecords(storage: VoteStorage | undefined): StoredRecord[] | undefined {
  if (storage === undefined) return undefined;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (typeof key === "string" && key.startsWith(`${NOTIFICATION_KEY_PREFIX}/`)) keys.push(key);
    }
    const records: StoredRecord[] = [];
    for (const key of keys) {
      const record = parseRecord(key, storage.getItem(key));
      if (record === undefined) remove(storage, key);
      else records.push(record);
    }
    return records;
  } catch {
    return undefined;
  }
}

function remove(storage: VoteStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // A record that cannot be removed is parsed again next time.
  }
}

function write(storage: VoteStorage, key: string, value: object): boolean {
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** What the records say for one chain and account. */
interface SubjectMarks {
  readonly firstVisit?: StoredRecord;
  /** The highest "Mark all" head. */
  readonly readAll?: number;
  readonly marked: ReadonlySet<string>;
}

/** The subject's records; removes its "Mark all" records below the highest and the marks that one covers. */
function subjectMarks(storage: VoteStorage, records: readonly StoredRecord[], subject: string): SubjectMarks {
  const own = records.filter((record) => record.subject === subject);
  const heads = own.filter((record) => record.kind === "read-all").map((record) => record.block as number);
  const readAll = heads.length === 0 ? undefined : Math.max(...heads);
  const marked = new Set<string>();
  for (const record of own) {
    if (record.kind === "read-all" && (record.block as number) < (readAll as number)) remove(storage, record.key);
    if (record.kind !== "read") continue;
    if (readAll !== undefined && (record.block as number) <= readAll) remove(storage, record.key);
    else marked.add(record.event as string);
  }
  const firstVisit = own.find((record) => record.kind === "first-visit");
  return {
    ...(firstVisit === undefined ? {} : { firstVisit }),
    ...(readAll === undefined ? {} : { readAll }),
    marked,
  };
}

/** Removes the records with the oldest `at` past NOTIFICATION_RECORDS_KEPT, never one of `keep`. */
function evict(storage: VoteStorage, keep: ReadonlySet<string>): void {
  const records = loadRecords(storage);
  if (records === undefined || records.length <= NOTIFICATION_RECORDS_KEPT) return;
  const candidates = records
    .filter((record) => !keep.has(record.key))
    .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
  for (const record of candidates.slice(0, records.length - NOTIFICATION_RECORDS_KEPT)) remove(storage, record.key);
}

const firstVisitKey = (subject: string) => `${NOTIFICATION_KEY_PREFIX}/first-visit/${subject}`;

// ---------------------------------------------------------------------------------------------------------------
// Session

interface Subject {
  readonly chainId: CourtChainId;
  readonly account: Address;
  /** `<chain>/<EIP-55 account>`. */
  readonly key: string;
}

/** A step that ends a scan with this outcome. */
class Stop {
  readonly kind: NotificationErrorKind;
  constructor(kind: NotificationErrorKind) {
    this.kind = kind;
  }
}

/** Block headers, or disputes' chain facts, read at once. */
const CONCURRENCY = 8;

/** `items` mapped `concurrency` at a time, in order. */
async function inBatches<T, R>(items: readonly T[], concurrency: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += concurrency)
    results.push(...(await Promise.all(items.slice(start, start + concurrency).map(map))));
  return results;
}

/** The scan's clock: once `signal` aborts, the read context finds its time spent before the next request, and a
 * retry wait ends at once. */
function stoppable(clock: AppealClock, signal: AbortSignal): AppealClock {
  return {
    now: () => (signal.aborted ? Number.POSITIVE_INFINITY : clock.now()),
    sleep: (ms) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
        void clock.sleep(ms).then(() => resolve());
      }),
  };
}

interface Group {
  readonly disputeId: bigint;
  readonly first: Log;
}

interface DrawGroup extends Group {
  readonly round: bigint;
  readonly voteIds: Set<bigint>;
}

interface PayoutGroup extends Group {
  readonly round?: bigint;
  tokenAmount: bigint;
  ethAmount: bigint;
}

/** A transaction's call to KlerosLiquid's execute. */
interface ExecuteCall {
  readonly disputeId: bigint;
  readonly round: bigint;
}

/** The execute call a transaction is; null for any other transaction (one sent to another contract can pay several
 * rounds). */
function executeCall(transaction: Transaction, liquid: Address): ExecuteCall | null {
  if (transaction.to !== liquid) return null;
  try {
    const { args } = decodeFunctionData({ abi: klerosLiquidExecuteAbi, data: transaction.input });
    return { disputeId: args[0], round: args[1] };
  } catch {
    return null;
  }
}

interface AppealLog extends Group {
  /** Filled in from the chain facts: the round it appealed and whether the account held a seat before it. */
  verdict?: AppealVerdict;
}

interface AppealVerdict {
  readonly round: bigint;
  readonly recipient: boolean;
}

const byPosition = (a: Log, b: Log) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;

function eventId(log: Log): string {
  if (log.transactionIndex === undefined) throw new Stop("inconsistent");
  return `${log.blockNumber}-${log.transactionIndex}-${log.logIndex}`;
}

type NotificationEvent = (typeof klerosLiquidNotificationEventsAbi)[number]["name"];

function decode<E extends NotificationEvent>(log: Log, eventName: E) {
  if (typeof log.data !== "string" || !isHex(log.data)) throw new Stop("inconsistent");
  try {
    return decodeEventLog({
      abi: klerosLiquidNotificationEventsAbi,
      eventName,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
      strict: true,
    }).args;
  } catch {
    throw new Stop("inconsistent");
  }
}

/** `options.storage`: the app passes window.localStorage; `options.clock`: tests pass a fake one. */
export function createNotificationSession(
  config: CourtConfig,
  options: { readonly storage?: VoteStorage; readonly clock?: AppealClock } = {},
): NotificationSession {
  const storage = options?.storage;
  const clock = options?.clock ?? systemClock;
  let current: string | null = null;
  const running = new Set<Running>();
  const verdicts = new Kept<true | AppealVerdict>(NOTIFICATION_VERDICTS_KEPT);
  /** Per `<chain>:<transaction hash>`. */
  const calls = new Kept<ExecuteCall | null>(NOTIFICATION_VERDICTS_KEPT);

  interface Running {
    readonly key: string;
    readonly stop: AbortController;
    superseded: boolean;
  }

  /** Names the session's chain and account and stops the scans of any other one; undefined for an invalid pair. */
  function begin(chainId: unknown, account: unknown): Subject | undefined {
    const subject = subjectOf(chainId, account);
    current = subject?.key ?? null;
    for (const entry of running)
      if (entry.key !== current) {
        entry.superseded = true;
        entry.stop.abort();
      }
    return subject;
  }

  async function readNotifications(
    chainId: unknown,
    account: unknown,
    request?: { readonly signal?: AbortSignal },
  ): Promise<NotificationsResult> {
    const subject = begin(chainId, account);
    const signal = requestSignal(request);
    if (subject === undefined || signal === null) return { status: "error", kind: "invalid-request" };
    const named = { chainId: subject.chainId, account: subject.account };
    if (signal?.aborted) return { status: "cancelled", ...named };
    const entry: Running = { key: subject.key, stop: new AbortController(), superseded: false };
    const forward = () => entry.stop.abort();
    signal?.addEventListener("abort", forward, { once: true });
    running.add(entry);
    try {
      const stopped = new Promise<undefined>((resolve) =>
        entry.stop.signal.addEventListener("abort", () => resolve(undefined), { once: true }),
      );
      const outcome = await Promise.race([read(subject, entry.stop.signal), stopped]);
      if (entry.superseded || current !== subject.key) return { status: "superseded", ...named };
      if (outcome === undefined || entry.stop.signal.aborted) return { status: "cancelled", ...named };
      return outcome;
    } finally {
      running.delete(entry);
      signal?.removeEventListener("abort", forward);
    }
  }

  /** The scan; never rejects (undefined once stopped). */
  async function read(subject: Subject, signal: AbortSignal): Promise<NotificationsResult | undefined> {
    const progress: { headBlock?: number } = {};
    try {
      return await scan(subject, signal, progress);
    } catch (error) {
      if (signal.aborted) return undefined;
      const named = { chainId: subject.chainId, account: subject.account };
      if (error instanceof Stop) return { status: "error", kind: error.kind, ...named };
      const failure = readFailure(error);
      if (failure.status !== "error") return { status: "error", kind: "inconsistent", ...named };
      const tooLarge = TOO_LARGE.has(failure.kind) && progress.headBlock !== undefined;
      return { status: "error", kind: failure.kind, ...named, ...(tooLarge ? { headBlock: progress.headBlock } : {}) };
    }
  }

  async function scan(
    subject: Subject,
    signal: AbortSignal,
    progress: { headBlock?: number },
  ): Promise<NotificationsResult> {
    const { chainId, account } = subject;
    let liquid: Address;
    let rpc: Rpc;
    const deployBlock = config.klerosLiquidBlockNumbers?.[chainId] ?? 0;
    try {
      if (!isCount(deployBlock)) throw new Error("deploy block");
      liquid = contractAddress(config, chainId, "klerosLiquid").toLowerCase() as Address;
      readClient(config, chainId);
      rpc = createRpc(config, chainId, stoppable(clock, signal));
    } catch {
      throw new Stop("not-configured");
    }
    const head = await getBlockHeader(rpc, "latest");
    progress.headBlock = head.number;
    // First visit: the head block's time, so a device clock days off neither shrinks nor stretches the 7-day window;
    // stored before its window's first block is searched, so a scan that fails after the head keeps it.
    let marks = subjectState(subject);
    let firstVisit = marks.firstVisit;
    if (firstVisit === undefined) {
      const at = head.timestamp * 1000;
      if (storage !== undefined && write(storage, firstVisitKey(subject.key), { at }))
        evict(storage, new Set([firstVisitKey(subject.key)]));
      marks = subjectState(subject);
      firstVisit = marks.firstVisit ?? {
        key: firstVisitKey(subject.key),
        kind: "first-visit",
        subject: subject.key,
        at,
      };
    }
    let fromBlock = firstVisit.fromBlock;
    if (fromBlock === undefined) {
      fromBlock = await windowStart(rpc, Math.ceil((firstVisit.at - FIRST_VISIT_WINDOW_MS) / 1000), deployBlock, head);
      const latest = subjectState(subject).firstVisit;
      if (
        fromBlock !== undefined &&
        storage !== undefined &&
        latest?.at === firstVisit.at &&
        latest.fromBlock === undefined
      )
        write(storage, firstVisitKey(subject.key), { at: firstVisit.at, fromBlock });
    }
    // A head older than the window's start has no block of the window yet: nothing to read.
    const from = Math.max(deployBlock, fromBlock ?? head.number + 1, marks.readAll ?? 0);
    const fromMark = marks.readAll !== undefined && from === marks.readAll;

    // Logs, one kind after the other, so the window size a provider accepts carries over.
    const filter = (topics: readonly Hex[]): LogFilter => ({ address: liquid, topics });
    const drawLogs = await findAllLogs(rpc, filter([DRAW_TOPIC, addressTopic(account)]), from, head.number);
    const shiftLogs = await findAllLogs(rpc, filter([SHIFT_TOPIC, addressTopic(account)]), from, head.number);
    const appealLogs = await findAllLogs(rpc, filter([APPEAL_TOPIC]), from, head.number);

    // Every log needs its transaction index (eventId), even one that only joins a row.
    const draws = new Map<string, DrawGroup>();
    for (const log of [...drawLogs].sort(byPosition)) {
      const args = decode(log, "Draw");
      eventId(log);
      const key = `${args._disputeID}:${args._appeal}`;
      const group = draws.get(key) ?? {
        disputeId: args._disputeID,
        round: args._appeal,
        first: log,
        voteIds: new Set(),
      };
      group.voteIds.add(args._voteID);
      draws.set(key, group);
    }
    const shifts = [...shiftLogs].sort(byPosition).map((log) => {
      const args = decode(log, "TokenAndETHShift");
      eventId(log);
      return { log, args, transaction: log.transactionHash.toLowerCase() };
    });
    const appeals: AppealLog[] = [...appealLogs].sort(byPosition).map((log) => {
      eventId(log);
      return { disputeId: decode(log, "AppealDecision")._disputeID, first: log };
    });

    const executed = await executeCalls(rpc, liquid, chainId, [...new Set(shifts.map((shift) => shift.transaction))]);
    const payouts = new Map<string, PayoutGroup>();
    for (const { log, args, transaction } of shifts) {
      const call = executed.get(transaction) ?? null;
      // An execute call emits the shifts of its own dispute only.
      if (call !== null && call.disputeId !== args._disputeID) throw new Stop("inconsistent");
      const key = call === null ? `${args._disputeID}:tx:${transaction}` : `${args._disputeID}:round:${call.round}`;
      const group = payouts.get(key) ?? {
        disputeId: args._disputeID,
        first: log,
        ...(call === null ? {} : { round: call.round }),
        tokenAmount: 0n,
        ethAmount: 0n,
      };
      group.tokenAmount += args._tokenAmount;
      group.ethAmount += args._ETHAmount;
      payouts.set(key, group);
    }

    const { done, earlier } = await chainFacts(subject, rpc, [...draws.values()], appeals, head.number);
    const recipients = appeals.filter((appeal) => appeal.verdict?.recipient === true);
    const times = await blockTimes(
      rpc,
      [...draws.values(), ...payouts.values(), ...recipients].map((group) => group.first),
    );
    marks = subjectState(subject);
    const fields = (group: Group): RowFields => {
      const id = eventId(group.first);
      return {
        chainId,
        account,
        disputeId: group.disputeId,
        id,
        blockNumber: group.first.blockNumber,
        logIndex: group.first.logIndex,
        timestamp: times.get(group.first.blockNumber) as number,
        read:
          marks.marked.has(id) || (marks.readAll !== undefined && group.first.blockNumber <= marks.readAll)
            ? "marked"
            : "unread",
      };
    };
    const rows: NotificationRow[] = [
      ...[...draws.values()].map((group): DrawNotification => ({
        ...fields(group),
        kind: "draw",
        round: group.round,
        seats: group.voteIds.size,
        ...(done.has(group)
          ? { read: "done" as const }
          : fromMark && earlier.has(group)
            ? { read: "marked" as const }
            : {}),
      })),
      ...[...payouts.values()].map((group): PayoutNotification => ({
        ...fields(group),
        kind: "payout",
        ...(group.round === undefined ? {} : { round: group.round }),
        tokenAmount: group.tokenAmount,
        ethAmount: group.ethAmount,
      })),
      ...recipients.map((group): AppealNotification => ({
        ...fields(group),
        kind: "appeal",
        round: (group.verdict as AppealVerdict).round,
      })),
    ].sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
    return { status: "ok", chainId, account, headBlock: head.number, rows };
  }

  /** The subject's stored records (none without usable storage). */
  function subjectState(subject: Subject): SubjectMarks {
    const records = storage === undefined ? undefined : loadRecords(storage);
    if (storage === undefined || records === undefined) return { marked: new Set() };
    return subjectMarks(storage, records, subject.key);
  }

  /** Each transaction's execute call (null for any other transaction); calls already known to the session are not
   * read again. */
  async function executeCalls(
    rpc: Rpc,
    liquid: Address,
    chainId: CourtChainId,
    transactions: readonly string[],
  ): Promise<Map<string, ExecuteCall | null>> {
    const known = new Map<string, ExecuteCall | null>();
    const unread: string[] = [];
    for (const hash of transactions) {
      const call = calls.get(`${chainId}:${hash}`);
      if (call === undefined) unread.push(hash);
      else known.set(hash, call);
    }
    const read = await inBatches(unread, CONCURRENCY, (hash) => getTransaction(rpc, hash));
    unread.forEach((hash, index) => {
      const call = executeCall(read[index] as Transaction, liquid);
      calls.set(`${chainId}:${hash}`, call);
      known.set(hash, call);
    });
    return known;
  }

  /**
   * Reads the chain facts at `blockNumber`: returns the draw groups that are done and those whose round holds seats of
   * the account drawn before the scanned blocks; fills each appeal's verdict. Verdicts already known to the session are
   * not read again.
   */
  async function chainFacts(
    subject: Subject,
    rpc: Rpc,
    draws: readonly DrawGroup[],
    appeals: readonly AppealLog[],
    blockNumber: number,
  ): Promise<{ done: Set<DrawGroup>; earlier: Set<DrawGroup> }> {
    const done = new Set<DrawGroup>();
    const earlier = new Set<DrawGroup>();
    const verdictKey = (group: Group) => `${subject.key}:${eventId(group.first)}`;
    const openDraws = new Map<bigint, DrawGroup[]>();
    for (const group of draws) {
      if (verdicts.get(verdictKey(group)) === true) done.add(group);
      else openDraws.set(group.disputeId, [...(openDraws.get(group.disputeId) ?? []), group]);
    }
    const appealsOf = new Map<bigint, AppealLog[]>();
    for (const appeal of appeals) appealsOf.set(appeal.disputeId, [...(appealsOf.get(appeal.disputeId) ?? []), appeal]);
    const unjudged = new Set<bigint>();
    for (const appeal of appeals) {
      const known = verdicts.get(verdictKey(appeal));
      if (known !== undefined && known !== true) appeal.verdict = known;
      else unjudged.add(appeal.disputeId);
    }
    const disputes = [...new Set([...openDraws.keys(), ...unjudged])];
    const at = { blockNumber: BigInt(blockNumber) };
    await inBatches(disputes, CONCURRENCY, async (disputeId) => {
      spend(rpc, 1);
      let votesLengths: readonly bigint[];
      try {
        votesLengths = (await readDisputeRounds(config, subject.chainId, disputeId, at)).votesLengths;
      } catch {
        throw new Stop("read-failed");
      }
      const rounds = new Set<bigint>();
      const groups = openDraws.get(disputeId) ?? [];
      for (const group of groups) {
        const length = group.round < BigInt(votesLengths.length) ? votesLengths[Number(group.round)] : undefined;
        if (length === undefined || [...group.voteIds].some((voteId) => voteId >= length))
          throw new Stop("inconsistent");
        rounds.add(group.round);
      }
      // The last appeal in the scan opened the dispute's last round at the head; each earlier one the round before.
      const logs = appealsOf.get(disputeId) ?? [];
      const opened = logs.map((_, index) => BigInt(votesLengths.length - logs.length + index));
      if (logs.length > 0 && (opened[0] as bigint) < 1n) throw new Stop("inconsistent");
      if (unjudged.has(disputeId)) for (let round = 0n; round < (opened.at(-1) as bigint); round++) rounds.add(round);
      const ordered = [...rounds].sort((a, b) => (a < b ? -1 : 1));
      // The round lengths are the chain's answer: their sum is checked before any slot is listed. A case creator buys
      // the seats, so a dispute over the limit must not cost the scan its other rows: no getVote, its draw rows stay
      // not done, and its appeals are judged by the account's Draw logs in the scan (a verdict the session does not
      // keep).
      const seatCount = ordered.reduce((sum, round) => sum + (votesLengths[Number(round)] as bigint), 0n);
      if (seatCount > BigInt(NOTIFICATION_SEAT_LIMIT)) {
        logs.forEach((appeal, index) => {
          if (appeal.verdict !== undefined) return;
          const round = (opened[index] as bigint) - 1n;
          const recipient = draws.some((group) => group.disputeId === disputeId && group.round <= round);
          appeal.verdict = { round, recipient };
        });
        return;
      }
      const slots = ordered.flatMap((round) =>
        Array.from({ length: Number(votesLengths[Number(round)] as bigint) }, (_, voteId) => ({
          appeal: round,
          voteID: BigInt(voteId),
        })),
      );
      spend(rpc, Math.ceil(slots.length / VOTES_PER_REQUEST));
      let votes: VoteSlot[];
      try {
        votes = await readSlotVotes(config, subject.chainId, disputeId, slots, at);
      } catch {
        throw new Stop("read-failed");
      }
      const mine = votes.filter((vote) => isAddressEqual(vote.account, subject.account));
      for (const group of groups) {
        const seats = mine.filter((vote) => vote.appeal === group.round);
        if ([...group.voteIds].some((voteId) => !seats.some((seat) => seat.voteID === voteId)))
          throw new Stop("inconsistent");
        // The scanned blocks hold every Draw log of the account in them, so a seat without one was drawn before them.
        if (seats.length > group.voteIds.size) earlier.add(group);
        if (seats.every((seat) => seat.voted || seat.commit.toLowerCase() !== ZERO_COMMIT)) {
          done.add(group);
          verdicts.set(verdictKey(group), true);
        }
      }
      logs.forEach((appeal, index) => {
        if (appeal.verdict !== undefined) return;
        const round = (opened[index] as bigint) - 1n;
        appeal.verdict = { round, recipient: mine.some((vote) => vote.appeal <= round) };
        verdicts.set(verdictKey(appeal), appeal.verdict);
      });
    });
    return { done, earlier };
  }

  function markRead(row: NotificationRow): MarkResult {
    let subject: Subject | undefined;
    let id: unknown;
    try {
      subject = subjectOf(row.chainId, row.account);
      id = row.id;
    } catch {
      return { status: "error", kind: "invalid-request" };
    }
    if (subject === undefined || typeof id !== "string" || eventBlock(id) === undefined)
      return { status: "error", kind: "invalid-request" };
    return mark(subject, `${NOTIFICATION_KEY_PREFIX}/read/${subject.key}/${id}`);
  }

  function markAllRead(result: NotificationsResult): MarkResult {
    let subject: Subject | undefined;
    let head: unknown;
    try {
      if (!("headBlock" in result) || (result.status === "error" && !TOO_LARGE.has(result.kind)))
        return { status: "error", kind: "invalid-request" };
      subject = subjectOf(result.chainId, result.account);
      head = result.headBlock;
    } catch {
      return { status: "error", kind: "invalid-request" };
    }
    if (subject === undefined || !isCount(head)) return { status: "error", kind: "invalid-request" };
    return mark(subject, `${NOTIFICATION_KEY_PREFIX}/read-all/${subject.key}/${head}`);
  }

  /** Writes one record, then keeps the records within bounds (never this subject's first visit or "Mark all"). */
  function mark(subject: Subject, key: string): MarkResult {
    if (storage === undefined || loadRecords(storage) === undefined)
      return { status: "error", kind: "storage-unavailable" };
    if (!write(storage, key, { at: clock.now() })) return { status: "error", kind: "storage-write-failed" };
    const state = subjectState(subject);
    const keep = new Set([key, firstVisitKey(subject.key)]);
    if (state.readAll !== undefined) keep.add(`${NOTIFICATION_KEY_PREFIX}/read-all/${subject.key}/${state.readAll}`);
    evict(storage, keep);
    return { status: "ok" };
  }

  return { readNotifications, markRead, markAllRead };
}

/** A Court chain and a personal address (EIP-55), or undefined. */
function subjectOf(chainId: unknown, account: unknown): Subject | undefined {
  if (
    typeof chainId !== "number" ||
    !isCourtChainId(chainId) ||
    typeof account !== "string" ||
    !isAddress(account, { strict: false }) ||
    isAddressEqual(account, zeroAddress)
  )
    return undefined;
  const address = getAddress(account);
  return { chainId, account: address, key: subjectKey(chainId, address) };
}

/** The request's cancel signal; null when `request` is not an options object or its signal is not an AbortSignal. */
function requestSignal(request: unknown): AbortSignal | undefined | null {
  if (request === undefined || request === null) return undefined;
  if (typeof request !== "object") return null;
  const { signal } = request as { readonly signal?: unknown };
  if (signal === undefined) return undefined;
  return signal instanceof AbortSignal ? signal : null;
}

/**
 * The first block dated at or after `timestamp` (seconds), from the deploy block on; undefined while the head is
 * older.
 */
async function windowStart(
  rpc: Rpc,
  timestamp: number,
  deployBlock: number,
  head: BlockHeader,
): Promise<number | undefined> {
  if (head.timestamp < timestamp) return undefined;
  const low = await getBlockHeader(rpc, deployBlock);
  if (low.timestamp >= timestamp) return low.number;
  return (await blockAtTime(rpc, timestamp, low, head)).number;
}

/** Block time (seconds) of each log's block: its blockTimestamp, else one header per block. */
async function blockTimes(rpc: Rpc, logs: readonly Log[]): Promise<Map<number, number>> {
  const times = new Map<number, number>();
  for (const log of logs) {
    if (log.blockTimestamp === undefined) continue;
    const known = times.get(log.blockNumber);
    if (known !== undefined && known !== log.blockTimestamp) throw new Stop("inconsistent");
    times.set(log.blockNumber, log.blockTimestamp);
  }
  const missing = [...new Set(logs.map((log) => log.blockNumber))].filter((block) => !times.has(block));
  for (const header of await inBatches(missing, CONCURRENCY, (block) => getBlockHeader(rpc, block)))
    times.set(header.number, header.timestamp);
  return times;
}
