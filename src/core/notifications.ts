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
  APPEAL_READ_LIMITS,
  addressTopic,
  createRpc,
  getBlockHeader,
  getLogs,
  getTransaction,
  isRangeLimitError,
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
import { readCourtParams } from "./courts.ts";
import { Kept } from "./dashboard.ts";
import { Period, readDispute, readDisputeRounds, readSlotVotes, type VoteSlot } from "./dispute.ts";
import type { VoteStorage } from "./vote-secrets.ts";

/**
 * The in-app notifications of one account on one chain (D-43, D-45, D-46), from KlerosLiquid's logs, read in pages
 * newest first and kept in this browser between visits: Draw and TokenAndETHShift with the account as topic1, and
 * AppealDecision, all through the appeal read layer (core/appeal-rpc.ts).
 *
 * - Rows (D-43): one per case event, unread ones only. A draw row per dispute and round, with every seat drawn in it
 *   (drawing can take several calls); a payout row per dispute and round, its amounts summed over the transactions that
 *   paid it (the event carries no round: it is the `_appeal` of the transaction's call to KlerosLiquid's execute, which
 *   pays one round; any other transaction, such as one sent to another contract, which can pay several rounds, is a
 *   row of its own); an appeal row per AppealDecision of a dispute where the account was drawn before it. Drawn before
 *   = a Draw log of the account before the AppealDecision log: a round's seats are drawn in its evidence period, before
 *   it can be appealed, and the round an appeal opens is drawn after it (KlerosLiquid.sol:479, :496, :724, :735;
 *   xKlerosLiquid.sol:1481, :1499, :1728, :1739). A row's event is its first log in the scanned blocks: id
 *   `<block>-<transaction index>-<log index>`, time = that log's blockTimestamp, else one block header per block over
 *   every kind of the load (logs of one block that send different times are `inconsistent`); "Load older" can find an
 *   earlier log of a row and move it. Newest first. Every row names its chain and dispute (D-45).
 * - Pages: a load reads its own budget (1500 requests and 30 s, core/appeal-rpc.ts) from the head back, newest blocks
 *   first, until it holds `pages` × NOTIFICATION_PAGE_SIZE unread rows of its filter, or down to the lowest block it
 *   reads: the latest of the deploy block, the first block of the first visit's window and, but for "still to vote on",
 *   the block after those "Mark all as read" covers (`markedTo`). An appeal not judged yet (its seats below are not
 *   read) is no row, so it never stops a page:
 *   until the account's seats are read, every other account's appeal waits too. A load of one page reads only blocks
 *   newer than those each kind has scanned; older ones are read on "Load older" (more pages), or while the last load
 *   of the filter has not ended (an error or a cancel), so the next load goes on with that page. The first visit is
 *   stored per chain and account once the head is read, at the head block's time (never the device clock, which can
 *   be days off), then the first block
 *   dated at most FIRST_VISIT_WINDOW_MS before it: rows older than that count as read, so they are not read at all
 *   (D-46). A provider that answers the whole range gets one request per kind, and of a kind read on the chain per
 *   log (draws, payouts) the load takes in at most a page of the answer's logs, newest blocks first and whole blocks;
 *   once a range is refused, the blocks are read in windows newest first (the window the provider accepts carries
 *   over). A filter reads only its own kinds' logs: draws and "still to vote on" the Draw logs, payouts the
 *   TokenAndETHShift logs, appeals the AppealDecision and Draw logs.
 * - Cache (this browser, per chain and EIP-55 account): the blocks scanned per kind and the logs of the rows found in
 *   them that are not read yet (and of draw rows read but not done or final, for "still to vote on"), so a later load
 *   reads only blocks it has not scanned and re-checks only the draw rows of its view on the chain. A block is recorded
 *   as scanned only after every row found in it is stored, and the newest
 *   NOTIFICATION_HEAD_MARGIN blocks never are: every load reads them again, rows are merged log by log.
 * - Seats: the account's Draw logs, per dispute. Below the blocks a load scans for its page, they are read back to
 *   the deploy block a slice of each load at a time (at most SEAT_READ_REQUESTS requests and SEAT_READ_MS, and only
 *   while as much is left of the load's budget), for appeals and for draw rows of the view whose dispute is too large
 *   to read whole, and stored; until they reach the deploy block `appealsComplete` is false. An AppealDecision of a
 *   dispute the account has no Draw log in costs no chain read and gives no row; one whose seats are not read yet
 *   waits in the cache, with the time its log sends.
 * - Chain facts, counted in the same budget, only for disputes with a draw row of the view, newest rows first: per
 *   payout transaction its call, per dispute its draw rows' verdicts (readFacts, checkDraws), read at the head block
 *   for what the load shows and, for a verdict that would leave the cache, again NOTIFICATION_HEAD_MARGIN blocks below
 *   it. In a dispute too large to read whole, until the account's Draw logs are read from the deploy block to the
 *   head, a verdict its known seats alone cannot settle is
 *   `unchecked` and nothing leaves the cache: a seat not found yet can only make a round less done. A draw row whose
 *   round can no longer be voted or committed (see `voting`) keeps that verdict in the cache and is not read again,
 *   unless it rests on a read that failed. A dispute whose facts cannot be read, or whose rounds to read hold more
 *   seats than NOTIFICATION_SEAT_LIMIT, fails no load: its draw rows stay listed with `unchecked` (a case creator
 *   buys the seats); its payout and appeal rows read no chain facts.
 * - Read (D-46): a draw row is done, and read, once every seat of the account in its round is voted or committed (an
 *   open court has no commit period and a hidden court's vote needs its commit, so this is voted in open courts and
 *   committed in hidden ones, D-38); a row is read once opened (markRead) or covered by "Mark all as read"
 *   (markAllRead: every row of an `ok` load at or below its head; in its head margin, which later loads read again,
 *   the rows it showed). A draw round opened, or shown or cached when "Mark all" ran, keeps a read record, so it
 *   stays read when a later seat of it is drawn (a round no load had shown or cached then has none: its later seat is
 *   a new row); an opened payout row covers the blocks of the logs it showed, so a part of its round paid in any
 *   other block is a new row; a round with seats before the first visit's window shows its part in the window.
 *   Read rows leave the list, and the cache but for draw rounds not done or final, which "still to vote on" lists
 *   from the chain, opened, covered by "Mark all" or not, until no seat of the account can be committed, voted or
 *   revealed any more; marks stay in this browser and are used for nothing else: no count or tab of another screen
 *   reads them.
 * - Storage (the app passes window.localStorage): one key per record under NOTIFICATION_KEY_PREFIX, so two tabs writing
 *   at once lose nothing: `first-visit/<chain>/<EIP-55 account>` {at, fromBlock?}, `read-all/<c>/<a>/<head>` {at} (the
 *   highest one counts), `read/<c>/<a>/<row>/<block>` or `.../<from>-<to>` {at} (the row's blocks read),
 *   `final/<c>/<a>/<row>` {at, voting}, `scanned/<c>/<a>/<kind>/<from>-<to>` {at} (ranges that touch are merged into
 *   one; a gap is never covered), `seat/<c>/<a>/<dispute>/<from>-<to>` {at, logs} (the account's Draw logs of the
 *   dispute found in those blocks),
 *   `part/<c>/<a>/<row>/<from>-<to>` {at, logs} (the row's logs found in those blocks), `filling/<c>/<a>/<filter>`
 *   {at} (a load of that filter has not ended) and `trimmed/<c>/<a>` {at}; `at` is ms since the epoch. A key or value
 *   that does not parse is removed and ignored. Past NOTIFICATION_RECORDS_KEPT records (`filling` and `trimmed` not
 *   counted), read records (but those of a row whose part is kept) and final records go first (oldest `at`), then
 *   scanned ranges and seats (a seat record with the scanned ranges it was found in), then the rows with the oldest
 *   block times, each first making the scanned blocks it came
 *   from unscanned again (so a later load finds it) and leaving `trimmed` set until a load of every kind scans every
 *   block. First visits and "Mark all" heads are never removed. Storage that fails is no storage: every visit is a
 *   first visit and nothing is marked.
 * - Results never throw and keep loading (the promise), empty (`ok` with no rows) and failure apart (D-57): `budget`
 *   and `deadline` (the load's budget spent), `range` (a log window refused at its smallest), `rpc` (a log, header or
 *   transaction read failed), `inconsistent` (a log or transaction that does not fit), `not-configured`, each with the
 *   rows found so far; `cancelled`; `superseded` (a later call named another chain or account: drop it);
 *   `invalid-request`. Never "no notifications" for a load that did not end.
 */

/** D-46: on a browser's first visit, rows older than this count as read. */
export const FIRST_VISIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Unread rows per page; "Load older" asks for one page more. */
export const NOTIFICATION_PAGE_SIZE = 20;

/** Storage records kept, over every chain and account, when rows and marks can be removed to stay within it. */
export const NOTIFICATION_RECORDS_KEPT = 2048;

/** A dispute whose rounds to check hold more seats than this, of every account, is not checked: its draw rows stay
 * listed, never done. */
export const NOTIFICATION_SEAT_LIMIT = 4096;

/** A dispute whose rounds to check hold at most this many seats, of every account, has every seat read, so the
 * account's seats are those the chain gives it, whether a Draw log read so far names them or not; above it only the
 * seats its Draw logs name are. Eight disputes of this size, read at the head and below the head margin, take about
 * 870 of a load's 1500 requests. */
const WHOLE_READ_SEATS = 512;

/** getVote requests of one dispute in flight at once. */
const VOTE_REQUESTS_AT_ONCE = 4;

/** The newest blocks, read on every load, never recorded as scanned and never the block a kept verdict is read at,
 * because a reorg can still replace them: about 13 minutes of Ethereum blocks and 5 of Gnosis blocks, for one log
 * request per kind on a load with no new blocks. */
export const NOTIFICATION_HEAD_MARGIN = 64;

/** The blocks "Mark all" at `head` covers: up to it but for its head margin, which its load may not have had every
 * log of yet; there only the rows that load showed are read, and later loads read the margin again. */
const markedTo = (head: number) => head - NOTIFICATION_HEAD_MARGIN;

/** The backfill of the account's Draw logs takes at most this much of a load, and starts a window only while as much
 * is left, so it never ends a load whose page is read. */
const SEAT_READ_REQUESTS = 300;
const SEAT_READ_MS = 10_000;

/** Transaction calls a session keeps. */
const NOTIFICATION_CALLS_KEPT = 4096;

/** getVote reads per request of readSlotVotes (viem multicall's 1024-byte chunk, core/dispute.ts). */
const VOTES_PER_REQUEST = 10;

/** Block headers, transactions or disputes' chain facts read at once. */
const CONCURRENCY = 8;

export const NOTIFICATION_KEY_PREFIX = "@@kleros/court/notifications/v2";

const [DRAW_TOPIC, SHIFT_TOPIC, APPEAL_TOPIC] = (["Draw", "TokenAndETHShift", "AppealDecision"] as const).map(
  (eventName) => (encodeEventTopics({ abi: klerosLiquidNotificationEventsAbi, eventName })[0] as Hex).toLowerCase(),
) as [Hex, Hex, Hex];

const ZERO_COMMIT = `0x${"00".repeat(32)}`;

/** `all`, one kind, or `to-vote`: the account's draws from the first visit's window on whose round it can still
 * commit, vote or reveal, read from the chain whether or not their rows were opened or covered by "Mark all". */
export type NotificationFilter = "all" | "draw" | "payout" | "appeal" | "to-vote";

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
}

export interface DrawNotification extends RowFields {
  readonly kind: "draw";
  readonly round: bigint;
  /** Seats drawn in the round in the scanned blocks. */
  readonly seats: number;
  /**
   * `open`: a seat of the round can still be voted, committed or revealed, or the dispute could not be read
   * (`unchecked`). `missed`: no seat can be voted or committed any more and not every one was. `closed`: no seat can
   * be voted or committed any more; whether each was could not be checked (`unchecked`). A seat can be committed only
   * in the commit period and voted only in the vote period, both in the dispute's last round; the period only moves
   * forward, an appeal adds a round, and the execution period is the last (KlerosLiquid.sol:411-437, :511-517,
   * :530-544, :721-735; xKlerosLiquid.sol:1411-1438, :1514-1520, :1533-1547, :1725-1739); in a court with hidden votes
   * a vote needs the seat's commit, which it reveals, and a court's hiddenVotes never changes once it is created. So a
   * round is closed once it is not the last, once the dispute is in its appeal or execution period, or, in a court
   * with hidden votes, once its vote period starts with a seat of the account not committed and no seat of it
   * committed and not revealed yet.
   */
  readonly voting: "open" | "missed" | "closed";
  /** The dispute's chain facts could not be read, its rounds hold more than NOTIFICATION_SEAT_LIMIT seats, or they
   * hold more than can be read whole, the account's Draw logs are not all read yet and its known seats alone do not
   * settle the row: it is never done. */
  readonly unchecked: boolean;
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
  /** The block of its last log. */
  readonly lastBlockNumber: number;
  /** The blocks of its logs, oldest first: opening the row reads these only, so a part paid in any other block is a
   * new row. */
  readonly blocks: readonly number[];
}

export interface AppealNotification extends RowFields {
  readonly kind: "appeal";
}

export type NotificationRow = DrawNotification | PayoutNotification | AppealNotification;

export type NotificationErrorKind = "not-configured" | "budget" | "deadline" | "range" | "rpc" | "inconsistent";

interface Named {
  readonly chainId: CourtChainId;
  readonly account: Address;
}

export type NotificationsResult =
  | (Named & {
      readonly status: "ok";
      readonly filter: NotificationFilter;
      readonly pages: number;
      /** The head of this load: "Mark all as read" covers every row at or below it. */
      readonly headBlock: number;
      /** Newest first, at most `pages` × NOTIFICATION_PAGE_SIZE. */
      readonly rows: readonly NotificationRow[];
      /** Older rows may exist: unread ones beyond `rows`, or blocks not scanned yet ("Load older": one page more). */
      readonly more: boolean;
      /** Unread rows of the filter in the scanned blocks. */
      readonly unread: number;
      /** false: blocks of the filter's kinds are not scanned yet, or an appeal in them waits for the account's
       * seats, so `unread` is a floor ("N+"). */
      readonly unreadExact: boolean;
      /** false: the account's Draw logs are not all read back to the deploy block yet, so appeal rows may be missing.
       * Always true for a filter without appeals. */
      readonly appealsComplete: boolean;
      /** Some unread draw row of the filter could not be checked on the chain (row.unchecked). */
      readonly unchecked: boolean;
      /** Storage ran out of room and dropped unread rows of this chain and account; they come back as their blocks are
       * scanned again. */
      readonly trimmed: boolean;
    })
  /** Not a Court chain, no personal address (missing, zero address, not an address), or options that are not an object
   * with an AbortSignal as `signal`, a NotificationFilter as `filter` and a positive whole `pages`. */
  | { readonly status: "error"; readonly kind: "invalid-request" }
  | (Named & {
      readonly status: "error";
      readonly kind: NotificationErrorKind;
      readonly filter: NotificationFilter;
      readonly pages: number;
      /** The rows the load had found before it ended, newest first (draw rows not checked in it are `unchecked`). */
      readonly rows: readonly NotificationRow[];
    })
  | (Named & { readonly status: "cancelled" | "superseded" });

export type MarkResult =
  | { readonly status: "ok" }
  /** `invalid-request`: not a row, or not an `ok` result of the `all` filter; storage failures leave nothing marked. */
  | { readonly status: "error"; readonly kind: "invalid-request" | "storage-unavailable" | "storage-write-failed" };

export interface NotificationSession {
  /** `pages` (default 1): how many pages to show, so "Load older" asks for one more; `filter` (default `all`). */
  readNotifications(
    chainId: unknown,
    account: unknown,
    options?: { readonly signal?: AbortSignal; readonly filter?: NotificationFilter; readonly pages?: number },
  ): Promise<NotificationsResult>;
  /** Marks one row read (D-45: opening it). */
  markRead(row: NotificationRow): MarkResult;
  /** "Mark all as read": every row of the result's chain and account at or below its head. Only an `ok` result of the
   * `all` filter: the mark covers every kind. */
  markAllRead(result: NotificationsResult): MarkResult;
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks, positions and rows

/** Blocks from..to, both included. */
type Range = readonly [number, number];

/** `ranges` with `range` added: sorted, and ranges that overlap or touch merged. */
function withRange(ranges: readonly Range[], range: Range): Range[] {
  const merged: [number, number][] = [];
  for (const [from, to] of [...ranges, range].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** The blocks of from..to outside the sorted, merged `ranges`, newest first. */
function gapsOf(ranges: readonly Range[], from: number, to: number): Range[] {
  const gaps: Range[] = [];
  let top = to;
  for (let index = ranges.length - 1; index >= 0 && top >= from; index--) {
    const [low, high] = ranges[index] as Range;
    if (low > top) continue;
    if (high < top) gaps.push([Math.max(from, high + 1), top]);
    top = low - 1;
  }
  if (top >= from) gaps.push([from, top]);
  return gaps;
}

const covered = (ranges: readonly Range[], from: number, to: number) => gapsOf(ranges, from, to).length === 0;

interface Position {
  readonly block: number;
  readonly txIndex: number;
  readonly logIndex: number;
}

const eventText = (position: Position) => `${position.block}-${position.txIndex}-${position.logIndex}`;

/** Log index counts within a block, over its transactions. */
const isBefore = (a: Position, b: Position) => a.block < b.block || (a.block === b.block && a.logIndex < b.logIndex);

const drawKey = (disputeId: bigint, round: bigint) => `draw-${disputeId}-${round}`;
const roundPayoutKey = (disputeId: bigint, round: bigint) => `payout-${disputeId}-${round}`;
/** A transaction is its block and its index in it. */
const transactionPayoutKey = (disputeId: bigint, position: Position) =>
  `payout-${disputeId}-tx-${position.block}-${position.txIndex}`;
const appealKey = (disputeId: bigint, position: Position) => `appeal-${disputeId}-${eventText(position)}`;

type Kind = "draw" | "payout" | "appeal" | "seat";

/** The coverage each kind of log gives: `seat` = the account's Draw logs read for appeals only. */
const KINDS: readonly Kind[] = ["draw", "payout", "appeal", "seat"];

/** Kinds a filter's page reads, Draw logs before AppealDecision so an appeal of the same blocks finds its seat. */
const PAGE_KINDS: Readonly<Record<NotificationFilter, readonly Kind[]>> = {
  all: ["draw", "payout", "appeal"],
  draw: ["draw"],
  "to-vote": ["draw"],
  payout: ["payout"],
  appeal: ["draw", "appeal"],
};

const FILTERS: readonly string[] = Object.keys(PAGE_KINDS);

const showsDraws = (filter: NotificationFilter) => filter === "all" || filter === "draw" || filter === "to-vote";
const showsAppeals = (filter: NotificationFilter) => filter === "all" || filter === "appeal";

const byNewest = (a: NotificationRow, b: NotificationRow) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex;

// ---------------------------------------------------------------------------------------------------------------
// Storage records

interface DrawLogEntry {
  readonly position: Position;
  readonly voteId: bigint;
  readonly time: number;
}

interface PayoutLogEntry {
  readonly position: Position;
  readonly tokenAmount: bigint;
  readonly ethAmount: bigint;
  readonly time: number;
}

/** One of the account's Draw logs in a seat record. */
interface SeatLogEntry {
  readonly position: Position;
  readonly round: bigint;
  readonly voteId: bigint;
}

/** A row key parsed: the row's kind and dispute, and its round, transaction or event. */
type RowKey =
  | { readonly kind: "draw"; readonly disputeId: bigint; readonly round: bigint }
  | { readonly kind: "payout"; readonly disputeId: bigint; readonly round?: bigint }
  | { readonly kind: "appeal"; readonly disputeId: bigint; readonly position: Position };

type Final = "missed" | "closed";

type StoredRecord = { readonly key: string; readonly subject: string; readonly at: number } & (
  | { readonly kind: "first-visit"; readonly fromBlock?: number }
  | { readonly kind: "read-all"; readonly block: number }
  | { readonly kind: "read"; readonly row: string; readonly from: number; readonly to: number }
  | { readonly kind: "final"; readonly row: string; readonly voting: Final }
  | { readonly kind: "scanned"; readonly of: Kind; readonly from: number; readonly to: number }
  | {
      readonly kind: "seat";
      readonly disputeId: bigint;
      readonly from: number;
      readonly to: number;
      readonly logs: readonly SeatLogEntry[];
    }
  | {
      readonly kind: "part";
      readonly row: string;
      readonly rowKey: RowKey;
      readonly from: number;
      readonly to: number;
      readonly draws?: readonly DrawLogEntry[];
      readonly payouts?: readonly PayoutLogEntry[];
      readonly appeal?: { readonly time?: number };
    }
  | { readonly kind: "filling"; readonly filter: NotificationFilter }
  | { readonly kind: "trimmed" }
);

type PartRecord = Extract<StoredRecord, { kind: "part" }>;

const RECORD_KINDS = "first-visit|read-all|read|final|scanned|seat|part|filling|trimmed";
const KEY_PATTERN = new RegExp(
  `^@@kleros/court/notifications/v2/(${RECORD_KINDS})/(\\d{1,10})/(0x[0-9a-fA-F]{40})(?:/(.*))?$`,
);
const COUNT = "(0|[1-9]\\d{0,15})";
const UINT = "(0|[1-9]\\d{0,77})";
const EVENT = `${COUNT}-${COUNT}-${COUNT}`;
const ROW_PATTERN = new RegExp(
  `^(?:draw-${UINT}-${UINT}|payout-${UINT}-${UINT}|payout-${UINT}-tx-${COUNT}-${COUNT}|appeal-${UINT}-${EVENT})$`,
);
const EVENT_PATTERN = new RegExp(`^${EVENT}$`);
const RANGE_PATTERN = new RegExp(`^${COUNT}-${COUNT}$`);
const MAX_UINT256 = (1n << 256n) - 1n;
const MIN_INT256 = -(1n << 255n);
const MAX_INT256 = (1n << 255n) - 1n;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A uint256 written in decimal without leading zeros, as this module writes it; undefined otherwise. */
function uintText(text: string | undefined): bigint | undefined {
  if (text === undefined || !new RegExp(`^${UINT}$`).test(text)) return undefined;
  const value = BigInt(text);
  return value <= MAX_UINT256 ? value : undefined;
}

/** An int256 written in decimal, as this module writes it; undefined otherwise. */
function intText(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^(0|-?[1-9]\d{0,77})$/.test(value)) return undefined;
  const number = BigInt(value);
  return number >= MIN_INT256 && number <= MAX_INT256 ? number : undefined;
}

/** A decimal count written without leading zeros, as this module writes it; undefined otherwise. */
function countText(text: string | undefined): number | undefined {
  if (text === undefined || !new RegExp(`^${COUNT}$`).test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

function eventOf(text: unknown): Position | undefined {
  if (typeof text !== "string") return undefined;
  const match = EVENT_PATTERN.exec(text);
  if (match === null) return undefined;
  const [block, txIndex, logIndex] = match.slice(1).map(countText);
  if (block === undefined || txIndex === undefined || logIndex === undefined) return undefined;
  return { block, txIndex, logIndex };
}

function rowKeyOf(text: string): RowKey | undefined {
  const match = ROW_PATTERN.exec(text);
  if (match === null) return undefined;
  const part = (index: number) => match[index];
  if (part(1) !== undefined) {
    const [disputeId, round] = [uintText(part(1)), uintText(part(2))];
    return disputeId === undefined || round === undefined ? undefined : { kind: "draw", disputeId, round };
  }
  if (part(3) !== undefined) {
    const [disputeId, round] = [uintText(part(3)), uintText(part(4))];
    return disputeId === undefined || round === undefined ? undefined : { kind: "payout", disputeId, round };
  }
  if (part(5) !== undefined) {
    const disputeId = uintText(part(5));
    return disputeId === undefined || countText(part(6)) === undefined || countText(part(7)) === undefined
      ? undefined
      : { kind: "payout", disputeId };
  }
  const disputeId = uintText(part(8));
  const position = eventOf(`${part(9)}-${part(10)}-${part(11)}`);
  return disputeId === undefined || position === undefined ? undefined : { kind: "appeal", disputeId, position };
}

function rangeOf(text: string | undefined): Range | undefined {
  const match = text === undefined ? null : RANGE_PATTERN.exec(text);
  if (match === null) return undefined;
  const [from, to] = [countText(match[1]), countText(match[2])];
  return from === undefined || to === undefined || from > to ? undefined : [from, to];
}

const subjectKey = (chainId: number, account: Address) => `${chainId}/${account}`;
const recordKey = (kind: StoredRecord["kind"], subject: string, tail?: string) =>
  `${NOTIFICATION_KEY_PREFIX}/${kind}/${subject}${tail === undefined ? "" : `/${tail}`}`;

const onlyFields = (value: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(value).every((field) => fields.includes(field));

/** A part's logs, each inside its blocks and of its row; undefined for anything else. */
function partLogs(
  rowKey: RowKey,
  [from, to]: Range,
  logs: unknown,
): Pick<PartRecord, "draws" | "payouts" | "appeal"> | undefined {
  if (!Array.isArray(logs) || logs.length === 0) return undefined;
  const inside = (position: Position | undefined): position is Position =>
    position !== undefined && position.block >= from && position.block <= to;
  if (rowKey.kind === "appeal") {
    const [entry] = logs;
    if (logs.length !== 1 || !Array.isArray(entry) || entry.length < 1 || entry.length > 2) return undefined;
    const position = eventOf(entry[0]);
    if (!inside(position) || eventText(position) !== eventText(rowKey.position)) return undefined;
    if (entry.length === 2 && !isCount(entry[1])) return undefined;
    return { appeal: entry.length === 2 ? { time: entry[1] as number } : {} };
  }
  if (rowKey.kind === "draw") {
    const draws: DrawLogEntry[] = [];
    for (const entry of logs) {
      if (!Array.isArray(entry) || entry.length !== 3) return undefined;
      const position = eventOf(entry[0]);
      const voteId = typeof entry[1] === "string" ? uintText(entry[1]) : undefined;
      if (!inside(position) || voteId === undefined || !isCount(entry[2])) return undefined;
      draws.push({ position, voteId, time: entry[2] });
    }
    return { draws };
  }
  const payouts: PayoutLogEntry[] = [];
  for (const entry of logs) {
    if (!Array.isArray(entry) || entry.length !== 4) return undefined;
    const position = eventOf(entry[0]);
    const [tokenAmount, ethAmount] = [intText(entry[1]), intText(entry[2])];
    if (!inside(position) || tokenAmount === undefined || ethAmount === undefined || !isCount(entry[3]))
      return undefined;
    payouts.push({ position, tokenAmount, ethAmount, time: entry[3] });
  }
  return { payouts };
}

/** A seat record's logs, each inside its blocks; undefined for anything else. */
function seatLogs([from, to]: Range, logs: unknown): SeatLogEntry[] | undefined {
  if (!Array.isArray(logs) || logs.length === 0) return undefined;
  const entries: SeatLogEntry[] = [];
  for (const entry of logs) {
    if (!Array.isArray(entry) || entry.length !== 3) return undefined;
    const position = eventOf(entry[0]);
    const [round, voteId] = [entry[1], entry[2]].map((text) => (typeof text === "string" ? uintText(text) : undefined));
    if (position === undefined || position.block < from || position.block > to) return undefined;
    if (round === undefined || voteId === undefined) return undefined;
    entries.push({ position, round, voteId });
  }
  return entries;
}

/** A read record's blocks: one block, or `<from>-<to>`. */
const blocksText = (from: number, to: number) => (from === to ? `${from}` : `${from}-${to}`);

const within = (ranges: readonly Range[] | undefined, block: number) =>
  ranges?.some(([from, to]) => block >= from && block <= to) === true;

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
  const base = { key, subject: subjectKey(chainId, accountText as Address), at: value.at };
  const segments = tail === undefined ? [] : tail.split("/");
  if (kind === "first-visit") {
    if (segments.length !== 0 || !onlyFields(value, ["at", "fromBlock"])) return undefined;
    if (value.fromBlock === undefined) return { ...base, kind };
    return isCount(value.fromBlock) ? { ...base, kind, fromBlock: value.fromBlock } : undefined;
  }
  if (kind === "part") {
    const [row, window] = segments;
    const rowKey = row === undefined ? undefined : rowKeyOf(row);
    const range = rangeOf(window);
    if (segments.length !== 2 || rowKey === undefined || range === undefined || !onlyFields(value, ["at", "logs"]))
      return undefined;
    const logs = partLogs(rowKey, range, value.logs);
    return logs === undefined
      ? undefined
      : { ...base, kind, row: row as string, rowKey, from: range[0], to: range[1], ...logs };
  }
  if (kind === "final") {
    const [row] = segments;
    if (segments.length !== 1 || rowKeyOf(row as string)?.kind !== "draw" || !onlyFields(value, ["at", "voting"]))
      return undefined;
    return value.voting === "missed" || value.voting === "closed"
      ? { ...base, kind, row: row as string, voting: value.voting }
      : undefined;
  }
  if (kind === "seat") {
    const [disputeText, window] = segments;
    const disputeId = uintText(disputeText);
    const range = rangeOf(window);
    if (segments.length !== 2 || disputeId === undefined || range === undefined || !onlyFields(value, ["at", "logs"]))
      return undefined;
    const logs = seatLogs(range, value.logs);
    return logs === undefined ? undefined : { ...base, kind, disputeId, from: range[0], to: range[1], logs };
  }
  if (!onlyFields(value, ["at"])) return undefined;
  if (kind === "trimmed") return segments.length === 0 ? { ...base, kind } : undefined;
  if (kind === "filling") {
    const [filter] = segments;
    return segments.length === 1 && FILTERS.includes(filter as string)
      ? { ...base, kind, filter: filter as NotificationFilter }
      : undefined;
  }
  if (kind === "read-all") {
    const block = segments.length === 1 ? countText(segments[0]) : undefined;
    return block === undefined ? undefined : { ...base, kind, block };
  }
  if (kind === "read") {
    const [row, blocks] = segments;
    const block = countText(blocks);
    const range: Range | undefined = block === undefined ? rangeOf(blocks) : [block, block];
    return segments.length !== 2 || rowKeyOf(row as string) === undefined || range === undefined
      ? undefined
      : { ...base, kind, row: row as string, from: range[0], to: range[1] };
  }
  const [of, window] = segments;
  const range = rangeOf(window);
  return segments.length !== 2 || !KINDS.includes(of as Kind) || range === undefined
    ? undefined
    : { ...base, kind: "scanned", of: of as Kind, from: range[0], to: range[1] };
}

/** The keys under the prefix that start with `within` after it. */
function keysWithin(storage: VoteStorage, within = ""): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (typeof key === "string" && key.startsWith(`${NOTIFICATION_KEY_PREFIX}/${within}`)) keys.push(key);
  }
  return keys;
}

/** Every record under the prefix (or under `within` after it); keys or values that do not parse are removed.
 * undefined when storage fails. */
function loadRecords(storage: VoteStorage | undefined, within = ""): StoredRecord[] | undefined {
  if (storage === undefined) return undefined;
  try {
    const keys = keysWithin(storage, within);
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

function write(storage: VoteStorage | undefined, key: string, value: object): boolean {
  if (storage === undefined) return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** What the records say for one chain and account, once its superseded records are removed. */
interface SubjectState {
  readonly firstVisit?: { readonly at: number; readonly fromBlock?: number };
  /** The highest "Mark all" head. */
  readonly readAll?: number;
  /** Per row key: the blocks it was read in. */
  readonly read: ReadonlyMap<string, readonly Range[]>;
  readonly final: ReadonlyMap<string, Final>;
  /** Per kind, merged. */
  readonly scanned: ReadonlyMap<Kind, readonly Range[]>;
  /** Per dispute: the account's first Draw log found. */
  readonly seats: ReadonlyMap<bigint, Position>;
  /** Per draw row key: the vote ids of the account's Draw logs found in the round. */
  readonly seatVotes: ReadonlyMap<string, ReadonlySet<bigint>>;
  readonly parts: readonly PartRecord[];
  /** The filters whose last load has not ended. */
  readonly filling: ReadonlySet<NotificationFilter>;
  readonly trimmed: boolean;
}

const EMPTY_STATE: SubjectState = {
  read: new Map(),
  final: new Map(),
  scanned: new Map(),
  seats: new Map(),
  seatVotes: new Map(),
  parts: [],
  filling: new Set(),
  trimmed: false,
};

const partBlocks = (part: PartRecord): number[] =>
  part.draws?.map((log) => log.position.block) ??
  part.payouts?.map((log) => log.position.block) ??
  (part.rowKey.kind === "appeal" ? [part.rowKey.position.block] : []);

const highest = (values: readonly number[]) => values.reduce((top, value) => Math.max(top, value), -1);

/**
 * The subject's records. Removes its "Mark all" records below the highest, read records inside another of their row,
 * parts of rows read (a payout's logs in its read blocks; every log at or below the blocks "Mark all" covers, see
 * `markedTo`) but a draw round's that has no final verdict, which "still to vote on" lists until it is done or final,
 * and final verdicts of rows with no part left.
 */
function subjectState(storage: VoteStorage | undefined, subject: string): SubjectState {
  const records = loadRecords(storage)?.filter((record) => record.subject === subject);
  if (storage === undefined || records === undefined) return EMPTY_STATE;
  const of = <K extends StoredRecord["kind"]>(kind: K) =>
    records.filter((record): record is Extract<StoredRecord, { kind: K }> => record.kind === kind);
  const marks = of("read-all");
  const readAll = marks.length === 0 ? undefined : highest(marks.map((record) => record.block));
  for (const record of marks) if (record.block !== readAll) remove(storage, record.key);
  const readRecords = new Map<string, (StoredRecord & { kind: "read" })[]>();
  for (const record of of("read")) readRecords.set(record.row, [...(readRecords.get(record.row) ?? []), record]);
  const read = new Map<string, Range[]>();
  for (const [row, list] of readRecords) {
    const kept = list.filter(
      (record) =>
        !list.some(
          (other) =>
            other !== record &&
            other.from <= record.from &&
            other.to >= record.to &&
            (other.from < record.from || other.to > record.to || other.key < record.key),
        ),
    );
    for (const record of list) if (!kept.includes(record)) remove(storage, record.key);
    read.set(
      row,
      kept.map((record) => [record.from, record.to]),
    );
  }
  const seats = new Map<bigint, Position>();
  const seatVotes = new Map<string, Set<bigint>>();
  for (const record of of("seat"))
    for (const log of record.logs) {
      const known = seats.get(record.disputeId);
      if (known === undefined || isBefore(log.position, known)) seats.set(record.disputeId, log.position);
      const key = drawKey(record.disputeId, log.round);
      seatVotes.set(key, (seatVotes.get(key) ?? new Set()).add(log.voteId));
    }
  const coveredTo = readAll === undefined ? undefined : markedTo(readAll);
  const finals = new Set(of("final").map((record) => record.row));
  const parts = of("part").filter((part) => {
    const blocks = partBlocks(part);
    const ranges = read.get(part.row);
    const opened =
      ranges !== undefined && (part.rowKey.kind !== "payout" || blocks.every((block) => within(ranges, block)));
    const covered = coveredTo !== undefined && blocks.every((block) => block <= coveredTo);
    if ((!opened && !covered) || (part.rowKey.kind === "draw" && !finals.has(part.row))) return true;
    remove(storage, part.key);
    return false;
  });
  const final = new Map<string, Final>();
  for (const record of of("final")) {
    if (parts.some((part) => part.row === record.row)) final.set(record.row, record.voting);
    else remove(storage, record.key);
  }
  let scanned = new Map<Kind, Range[]>();
  for (const record of of("scanned"))
    scanned = scanned.set(record.of, withRange(scanned.get(record.of) ?? [], [record.from, record.to]));
  const firstVisit = of("first-visit")[0];
  return {
    ...(firstVisit === undefined
      ? {}
      : {
          firstVisit:
            firstVisit.fromBlock === undefined
              ? { at: firstVisit.at }
              : { at: firstVisit.at, fromBlock: firstVisit.fromBlock },
        }),
    ...(readAll === undefined ? {} : { readAll }),
    read,
    final,
    scanned,
    seats,
    seatVotes,
    parts,
    filling: new Set(of("filling").map((record) => record.filter)),
    trimmed: of("trimmed").length > 0,
  };
}

/**
 * Records `from..to` as scanned for `kind`, then merges it with the subject's ranges of that kind that overlap or
 * touch it: the merged range is written before those it replaces are removed, so a block is never left unrecorded,
 * and only touching ranges are merged, so a block no tab read is never recorded.
 */
function recordScanned(
  storage: VoteStorage | undefined,
  subject: string,
  kind: Kind,
  from: number,
  to: number,
  at: number,
): void {
  const key = (low: number, high: number) => recordKey("scanned", subject, `${kind}/${low}-${high}`);
  if (storage === undefined || !write(storage, key(from, to), { at })) return;
  const ranges = (loadRecords(storage, `scanned/${subject}/${kind}/`) ?? []).filter(
    (record): record is StoredRecord & { kind: "scanned" } => record.kind === "scanned",
  );
  let hull: [number, number] = [from, to];
  const merged = new Set<StoredRecord>();
  for (let grew = true; grew;) {
    grew = false;
    for (const range of ranges)
      if (!merged.has(range) && range.from <= hull[1] + 1 && range.to >= hull[0] - 1) {
        merged.add(range);
        hull = [Math.min(hull[0], range.from), Math.max(hull[1], range.to)];
        grew = true;
      }
  }
  const hullKey = key(...hull);
  if (merged.size > 1 && write(storage, hullKey, { at }))
    for (const range of merged) if (range.key !== hullKey) remove(storage, range.key);
}

/**
 * Keeps the records within NOTIFICATION_RECORDS_KEPT, oldest `at` first within each class and never one of `keep`:
 * read records (but those of a row whose part is kept), then final ones; then scanned ranges and seats (a seat record
 * first makes the draw and seat ranges holding its blocks unscanned, so no appeal or draw is judged on blocks whose
 * seats are gone); then rows, oldest block times first, each
 * first making its kind's ranges holding its blocks unscanned (so a later load finds it) and setting its subject's
 * `trimmed`. First visits and "Mark all" heads stay. Returns the subjects that lost rows.
 */
function evict(storage: VoteStorage | undefined, at: number, keep: ReadonlySet<string> = new Set()): Set<string> {
  const trimmedSubjects = new Set<string>();
  // The `trimmed` and `filling` markers, one per chain and account (and filter) at most, are not counted, so writing
  // one never undoes the eviction that set it.
  const marker = (kind: StoredRecord["kind"]) => kind === "trimmed" || kind === "filling";
  const counted = (key: string) =>
    !key.startsWith(`${NOTIFICATION_KEY_PREFIX}/trimmed/`) && !key.startsWith(`${NOTIFICATION_KEY_PREFIX}/filling/`);
  try {
    if (storage === undefined || keysWithin(storage).filter(counted).length <= NOTIFICATION_RECORDS_KEPT)
      return trimmedSubjects;
  } catch {
    return trimmedSubjects;
  }
  const records = loadRecords(storage)?.filter((record) => !marker(record.kind));
  if (records === undefined || records.length <= NOTIFICATION_RECORDS_KEPT) return trimmedSubjects;
  let excess = records.length - NOTIFICATION_RECORDS_KEPT;
  const gone = new Set<string>();
  const drop = (key: string) => {
    if (gone.has(key)) return;
    gone.add(key);
    remove(storage, key);
    excess--;
  };
  const oldest = (a: StoredRecord, b: StoredRecord) => a.at - b.at || (a.key < b.key ? -1 : 1);
  const unscan = (subject: string, kinds: readonly Kind[], blocks: readonly number[]) => {
    for (const range of records)
      if (
        range.kind === "scanned" &&
        range.subject === subject &&
        kinds.includes(range.of) &&
        blocks.some((block) => block >= range.from && block <= range.to)
      )
        drop(range.key);
  };
  // A read record of a row whose part is kept stays with the part: without it the row would come back unread.
  const kept = new Set(
    records
      .filter((record): record is PartRecord => record.kind === "part")
      .map((part) => `${part.subject}/${part.row}`),
  );
  const classes: readonly (readonly StoredRecord["kind"][])[] = [["read"], ["final"], ["scanned", "seat"]];
  for (const kinds of classes)
    for (const record of records.filter((r) => kinds.includes(r.kind) && !keep.has(r.key)).sort(oldest)) {
      if (excess <= 0) return trimmedSubjects;
      if (gone.has(record.key) || (record.kind === "read" && kept.has(`${record.subject}/${record.row}`))) continue;
      if (record.kind === "seat")
        unscan(
          record.subject,
          ["draw", "seat"],
          record.logs.map((log) => log.position.block),
        );
      drop(record.key);
    }
  // By the rows' block times, which compare across chains; an appeal waiting for its seats has none and goes first.
  const earliestTime = (part: PartRecord) => {
    const times = (part.draws ?? part.payouts ?? []).map((log) => log.time);
    if (part.appeal?.time !== undefined) times.push(part.appeal.time);
    return times.length === 0 ? 0 : times.reduce((low, time) => Math.min(low, time));
  };
  const parts = records
    .filter((record): record is PartRecord => record.kind === "part")
    .sort((a, b) => earliestTime(a) - earliestTime(b) || oldest(a, b));
  for (const part of parts) {
    if (excess <= 0) break;
    unscan(part.subject, [part.rowKey.kind], partBlocks(part));
    if (!trimmedSubjects.has(part.subject)) write(storage, recordKey("trimmed", part.subject), { at });
    trimmedSubjects.add(part.subject);
    drop(part.key);
  }
  return trimmedSubjects;
}

// ---------------------------------------------------------------------------------------------------------------
// Session

interface Subject {
  readonly chainId: CourtChainId;
  readonly account: Address;
  /** `<chain>/<EIP-55 account>`. */
  readonly key: string;
}

/** A step that ends a load with this outcome. */
class Stop {
  readonly kind: "inconsistent" | "not-configured";
  constructor(kind: "inconsistent" | "not-configured") {
    this.kind = kind;
  }
}

/** The load's signal aborted: nothing more is read or written. */
class Stopped {}

/** `items` mapped `concurrency` at a time, in order. */
async function inBatches<T, R>(items: readonly T[], concurrency: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += concurrency)
    results.push(...(await Promise.all(items.slice(start, start + concurrency).map(map))));
  return results;
}

/** The load's clock: once `signal` aborts, the read context finds its time spent before the next request, and a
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

const byPosition = (a: Log, b: Log) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;

function positionOf(log: Log): Position {
  if (log.transactionIndex === undefined) throw new Stop("inconsistent");
  return { block: log.blockNumber, txIndex: log.transactionIndex, logIndex: log.logIndex };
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

interface DrawGroup {
  readonly key: string;
  readonly disputeId: bigint;
  readonly round: bigint;
  /** Per event id. */
  readonly logs: Map<string, DrawLogEntry>;
  /** Its parts in storage. */
  readonly parts: Set<string>;
}

interface PayoutGroup {
  readonly key: string;
  readonly disputeId: bigint;
  readonly round?: bigint;
  readonly logs: Map<string, PayoutLogEntry>;
  readonly parts: Set<string>;
}

interface AppealEntry {
  readonly key: string;
  readonly disputeId: bigint;
  readonly position: Position;
  time?: number;
  readonly parts: Set<string>;
}

/** A draw row's chain facts at one block, for the account's seats of the round known when they were read. */
interface DrawFacts {
  /** D-46: every seat voted or committed. */
  readonly done: boolean;
  /** Every seat voted. */
  readonly voted: boolean;
  /** No seat of the round can be voted or committed any more (see DrawNotification.voting); undefined when not
   * known. */
  readonly closed?: boolean;
  /** The round is not the last, or the dispute is in its appeal or execution period: closed whatever its seats. */
  readonly ended: boolean;
  /** A seat can still be committed, voted or revealed, now or in a later period. */
  readonly acts: boolean;
  readonly unchecked: boolean;
  /** Read, or never readable (more seats than NOTIFICATION_SEAT_LIMIT, a seat the chain does not have): only a
   * settled verdict is kept, so a read that failed is read again on the next load. */
  readonly settled: boolean;
  /** Every seat of the round was read: the account's seats are all known. */
  readonly whole: boolean;
  /** The vote ids of the account's seats read. */
  readonly votes: ReadonlySet<bigint>;
}

type DrawState = "read" | Pick<DrawNotification, "voting" | "unchecked">;

interface SessionContext {
  readonly config: CourtConfig;
  readonly storage: VoteStorage | undefined;
  readonly clock: AppealClock;
  /** Per `<chain>:<transaction hash>`. */
  readonly calls: Kept<ExecuteCall | null>;
}

/** What a load's error result shows: its rows so far. */
interface Progress {
  rows?: () => NotificationRow[];
}

/**
 * One load: the head, the first visit's window, then pages newest first (the newest window first; before each later
 * one the account's earlier seats and the view's draw rows checked on the chain), then the seats backfill and the
 * last checks, then marks written meanwhile by another tab.
 */
async function loadPage(
  context: SessionContext,
  subject: Subject,
  signal: AbortSignal,
  filter: NotificationFilter,
  pages: number,
  progress: Progress,
): Promise<NotificationsResult> {
  const { config, storage, clock, calls } = context;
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
  const live = () => {
    if (signal.aborted) throw new Stopped();
  };
  const head = await getBlockHeader(rpc, "latest");
  live();
  const at = clock.now();

  // First visit: the head block's time, so a device clock days off neither shrinks nor stretches the 7-day window;
  // stored before its window's first block is searched, so a load that fails after the head keeps it.
  const firstVisitKey = recordKey("first-visit", subject.key);
  let stored = subjectState(storage, subject.key);
  let firstVisit = stored.firstVisit;
  if (firstVisit === undefined) {
    const visit = { at: head.timestamp * 1000 };
    if (write(storage, firstVisitKey, visit)) evict(storage, at);
    firstVisit = subjectState(storage, subject.key).firstVisit ?? visit;
  }
  let windowFrom = firstVisit.fromBlock;
  if (windowFrom === undefined) {
    windowFrom = await windowStart(rpc, Math.ceil((firstVisit.at - FIRST_VISIT_WINDOW_MS) / 1000), deployBlock, head);
    live();
    const latest = subjectState(storage, subject.key).firstVisit;
    if (windowFrom !== undefined && latest?.at === firstVisit.at && latest.fromBlock === undefined)
      write(storage, firstVisitKey, { at: firstVisit.at, fromBlock: windowFrom });
  }
  stored = subjectState(storage, subject.key);
  const need = pages * NOTIFICATION_PAGE_SIZE;
  const named = { chainId, account, filter, pages, headBlock: head.number };
  // A head older than the window's start has no block of the window yet: nothing to read.
  if (windowFrom === undefined)
    return {
      status: "ok",
      ...named,
      rows: [],
      more: false,
      unread: 0,
      unreadExact: true,
      appealsComplete: true,
      unchecked: false,
      trimmed: stored.trimmed,
    };
  const windowStartBlock = windowFrom;
  let readAll = stored.readAll;
  const voteFloor = Math.max(deployBlock, windowStartBlock);
  const readFloor = () => Math.max(voteFloor, readAll === undefined ? 0 : markedTo(readAll) + 1);
  /** The lowest block of the filter's rows: "still to vote on" follows the chain from the window's first block, the
   * other views start above the blocks "Mark all" covers. */
  const floor = () => (filter === "to-vote" ? voteFloor : readFloor());
  const safe = head.number - NOTIFICATION_HEAD_MARGIN;
  // A load of one page reads only blocks newer than those each kind has scanned: older ones on "Load older" (more
  // pages), or while the last load of this filter has not ended (an error or a cancel), so the next load goes on with
  // that page. Marked here, cleared when the load ends.
  const older = pages > 1 || stored.filling.has(filter);
  const fillingKey = recordKey("filling", subject.key, filter);
  write(storage, fillingKey, { at });
  const newest = new Map(KINDS.map((kind) => [kind, (stored.scanned.get(kind) ?? []).at(-1)?.[1] ?? -1]));
  const lowest = (kind: Kind) => (older ? floor() : Math.max(floor(), (newest.get(kind) ?? -1) + 1));

  // The load's view: the cache, and what this load reads (the head margin included, which is never stored).
  const coverage = new Map<Kind, Range[]>(KINDS.map((kind) => [kind, [...(stored.scanned.get(kind) ?? [])]]));
  const draws = new Map<string, DrawGroup>();
  const payouts = new Map<string, PayoutGroup>();
  const appeals = new Map<string, AppealEntry>();
  const seats = new Map(stored.seats);
  const seatVotes = new Map([...stored.seatVotes].map(([key, votes]) => [key, new Set(votes)]));
  const read = new Map([...stored.read].map(([row, ranges]) => [row, [...ranges]]));
  const final = new Map(stored.final);
  const facts = new Map<string, DrawFacts>();
  /** Block times (seconds) this load knows, over every kind: one header per block at most. */
  const times = new Map<number, number>();
  /** This load made storage drop rows of this subject. */
  let trimmedNow = false;
  const keepWithinBounds = () => {
    if (evict(storage, at).has(subject.key)) trimmedNow = true;
  };

  const drawGroup = (disputeId: bigint, round: bigint) => {
    const key = drawKey(disputeId, round);
    const group = draws.get(key) ?? { key, disputeId, round, logs: new Map(), parts: new Set() };
    draws.set(key, group);
    return group;
  };
  const payoutGroup = (key: string, disputeId: bigint, round: bigint | undefined) => {
    const group = payouts.get(key) ?? {
      key,
      disputeId,
      ...(round === undefined ? {} : { round }),
      logs: new Map(),
      parts: new Set(),
    };
    payouts.set(key, group);
    return group;
  };
  const appealEntry = (key: string, disputeId: bigint, position: Position) => {
    const entry = appeals.get(key) ?? { key, disputeId, position, parts: new Set() };
    appeals.set(key, entry);
    return entry;
  };
  const noteSeat = (disputeId: bigint, position: Position) => {
    const known = seats.get(disputeId);
    if (known === undefined || isBefore(position, known)) seats.set(disputeId, position);
  };
  for (const part of stored.parts) {
    const { rowKey } = part;
    if (rowKey.kind === "draw") {
      const group = drawGroup(rowKey.disputeId, rowKey.round);
      group.parts.add(part.key);
      for (const log of part.draws ?? []) group.logs.set(eventText(log.position), log);
    } else if (rowKey.kind === "payout") {
      const group = payoutGroup(part.row, rowKey.disputeId, rowKey.round);
      group.parts.add(part.key);
      for (const log of part.payouts ?? []) group.logs.set(eventText(log.position), log);
    } else {
      const entry = appealEntry(part.row, rowKey.disputeId, rowKey.position);
      entry.parts.add(part.key);
      if (part.appeal?.time !== undefined) entry.time = part.appeal.time;
    }
  }

  const seatCoverage = () =>
    (coverage.get("seat") ?? []).reduce((ranges, range) => withRange(ranges, range), coverage.get("draw") ?? []);
  /** An appeal goes to the account when it was drawn in the dispute before it; `pending` while its seats before the
   * appeal are not all read. */
  const judge = (disputeId: bigint, position: Position): "recipient" | "none" | "pending" => {
    const seat = seats.get(disputeId);
    if (seat !== undefined && isBefore(seat, position)) return "recipient";
    return covered(seatCoverage(), deployBlock, position.block) ? "none" : "pending";
  };
  /** An appeal of the filter that may still be a row: its seats before it are not all read, or its block's time is
   * not known yet. */
  const waiting = (entry: AppealEntry) => {
    if (!showsAppeals(filter) || read.has(entry.key) || entry.position.block < floor()) return false;
    const verdict = judge(entry.disputeId, entry.position);
    return verdict === "pending" || (verdict === "recipient" && entry.time === undefined);
  };
  const dropParts = (parts: Set<string>) => {
    if (storage !== undefined) for (const key of parts) remove(storage, key);
    parts.clear();
  };

  const logsOf = (group: DrawGroup) => [...group.logs.values()];
  /** Read in the views that keep marks: opened or with a read record of "Mark all" (so a later seat of the round
   * stays read too), or with no log above the blocks "Mark all" covers. */
  const isRead = (group: DrawGroup) =>
    read.has(group.key) || !logsOf(group).some((log) => log.position.block >= readFloor());
  /** The vote ids of the account's seats in the round that its Draw logs in the view name. */
  const ownSeats = (group: DrawGroup) => {
    const ids = new Set(seatVotes.get(group.key));
    for (const log of group.logs.values()) ids.add(log.voteId);
    return ids;
  };
  /** Every block from the deploy block to the head is read for the account's Draw logs: no seat of it is missing. */
  const seatsKnown = () => covered(seatCoverage(), deployBlock, head.number);
  /** The facts cover every seat of the account in the round. */
  const complete = (fact: DrawFacts) => fact.whole || seatsKnown();
  /** The facts read for the round's seats now known; undefined once a seat was found after them. */
  const factOf = (group: DrawGroup) => {
    const fact = facts.get(group.key);
    return fact !== undefined && [...ownSeats(group)].every((id) => fact.votes.has(id)) ? fact : undefined;
  };
  const OPEN_UNCHECKED = { voting: "open", unchecked: true } as const;

  const drawState = (group: DrawGroup): DrawState => {
    const verdict = final.get(group.key);
    const fact = factOf(group);
    if (filter === "to-vote") {
      if (verdict !== undefined || !logsOf(group).some((log) => log.position.block >= voteFloor)) return "read";
      if (fact === undefined) return OPEN_UNCHECKED;
      if (fact.ended || (fact.unchecked && fact.closed === true)) return "read";
      if (fact.unchecked || (!fact.acts && !complete(fact))) return OPEN_UNCHECKED;
      return fact.acts ? { voting: "open", unchecked: false } : "read";
    }
    if (isRead(group)) return "read";
    if (verdict !== undefined) return { voting: verdict, unchecked: verdict === "closed" };
    if (fact === undefined) return OPEN_UNCHECKED;
    if (fact.unchecked) return { voting: fact.closed === true ? "closed" : "open", unchecked: true };
    // A seat not found yet can only leave a round less done: what the known seats alone settle is unchecked.
    if (!complete(fact))
      return fact.done
        ? { voting: fact.ended ? "closed" : "open", unchecked: true }
        : { voting: fact.ended ? "missed" : "open", unchecked: !fact.ended && !fact.acts };
    if (fact.done) return "read";
    return { voting: fact.closed === true ? "missed" : "open", unchecked: false };
  };

  const earliest = <T extends { readonly position: Position }>(logs: readonly T[]) =>
    logs.reduce((first, log) => (isBefore(log.position, first.position) ? log : first));
  const fields = (disputeId: bigint, first: { readonly position: Position; readonly time: number }): RowFields => ({
    chainId,
    account,
    disputeId,
    id: eventText(first.position),
    blockNumber: first.position.block,
    logIndex: first.position.logIndex,
    timestamp: first.time,
  });

  /** The unread rows of the filter, newest first. */
  const listRows = (): NotificationRow[] => {
    const rows: NotificationRow[] = [];
    if (showsDraws(filter))
      for (const group of draws.values()) {
        const state = drawState(group);
        if (state === "read") continue;
        const region = logsOf(group).filter((log) => log.position.block >= floor());
        rows.push({
          ...fields(group.disputeId, earliest(region)),
          kind: "draw",
          round: group.round,
          seats: new Set(region.map((log) => log.voteId)).size,
          ...state,
        });
      }
    if (filter === "all" || filter === "payout")
      for (const group of payouts.values()) {
        const opened = read.get(group.key);
        const region = [...group.logs.values()].filter(
          (log) => log.position.block >= floor() && !within(opened, log.position.block),
        );
        if (region.length === 0) continue;
        rows.push({
          ...fields(group.disputeId, earliest(region)),
          kind: "payout",
          ...(group.round === undefined ? {} : { round: group.round }),
          tokenAmount: region.reduce((sum, log) => sum + log.tokenAmount, 0n),
          ethAmount: region.reduce((sum, log) => sum + log.ethAmount, 0n),
          lastBlockNumber: highest(region.map((log) => log.position.block)),
          blocks: [...new Set(region.map((log) => log.position.block))].sort((a, b) => a - b),
        });
      }
    if (showsAppeals(filter))
      for (const entry of appeals.values())
        if (
          !read.has(entry.key) &&
          entry.position.block >= floor() &&
          entry.time !== undefined &&
          judge(entry.disputeId, entry.position) === "recipient"
        )
          rows.push({ ...fields(entry.disputeId, { position: entry.position, time: entry.time }), kind: "appeal" });
    return rows.sort(byNewest);
  };
  const kinds = PAGE_KINDS[filter];
  /** The newest run of blocks, from `from(kind)` to the head, that some kind of the filter has not scanned. */
  const topGap = (from: (kind: Kind) => number): Range | undefined =>
    kinds
      .flatMap((kind) => gapsOf(coverage.get(kind) ?? [], from(kind), head.number))
      .reduce<Range[]>((runs, range) => withRange(runs, range), [])
      .at(-1);
  progress.rows = () => listRows().slice(0, need);

  /** Each transaction's execute call (null for any other transaction); the session keeps them. */
  const executeCalls = async (transactions: readonly string[]): Promise<Map<string, ExecuteCall | null>> => {
    const known = new Map<string, ExecuteCall | null>();
    const unread: string[] = [];
    for (const hash of transactions) {
      const call = calls.get(`${chainId}:${hash}`);
      if (call === undefined) unread.push(hash);
      else known.set(hash, call);
    }
    const answers = await inBatches(unread, CONCURRENCY, (hash) => getTransaction(rpc, hash));
    unread.forEach((hash, index) => {
      const call = executeCall(answers[index] as Transaction, liquid);
      calls.set(`${chainId}:${hash}`, call);
      known.set(hash, call);
    });
    return known;
  };

  /** The times of `blocks` this load does not know yet, one header per block. */
  const readTimes = async (blocks: readonly number[]) => {
    const missing = [...new Set(blocks)].filter((block) => !times.has(block));
    for (const header of await inBatches(missing, CONCURRENCY, (block) => getBlockHeader(rpc, block)))
      times.set(header.number, header.timestamp);
  };

  /**
   * Takes in the logs of one kind in from..to: adds them to the view, stores the rows' logs and the seats found at or
   * below the head margin, then records the blocks as scanned for that kind, only when every one of those writes
   * succeeded.
   */
  const absorb = async (kind: Kind, from: number, to: number, logs: readonly Log[]): Promise<void> => {
    const sorted = [...logs].sort(byPosition);
    const positions = sorted.map(positionOf);
    const writes: [string, object][] = [];
    const storeTo = Math.min(to, safe);
    const partKey = (row: string) => recordKey("part", subject.key, `${row}/${from}-${storeTo}`);
    const parts = new Map<string, unknown[]>();
    const addPart = (row: string, position: Position, entry: unknown[]) => {
      if (position.block <= safe) parts.set(row, [...(parts.get(row) ?? []), entry]);
    };
    if (kind === "draw" || kind === "seat") {
      const decoded = sorted.map((log) => decode(log, "Draw"));
      if (kind === "draw") {
        stampTimes(sorted, times);
        await readTimes(sorted.map((log) => log.blockNumber));
        live();
      }
      const found = new Map<bigint, unknown[][]>();
      decoded.forEach((args, index) => {
        const position = positions[index] as Position;
        noteSeat(args._disputeID, position);
        const key = drawKey(args._disputeID, args._appeal);
        seatVotes.set(key, (seatVotes.get(key) ?? new Set()).add(args._voteID));
        if (position.block <= safe)
          found.set(args._disputeID, [
            ...(found.get(args._disputeID) ?? []),
            [eventText(position), String(args._appeal), String(args._voteID)],
          ]);
        if (kind === "seat") return;
        const group = drawGroup(args._disputeID, args._appeal);
        const time = times.get(position.block) as number;
        group.logs.set(eventText(position), { position, voteId: args._voteID, time });
        addPart(group.key, position, [eventText(position), String(args._voteID), time]);
      });
      for (const [disputeId, entries] of found)
        writes.push([recordKey("seat", subject.key, `${disputeId}/${from}-${storeTo}`), { at, logs: entries }]);
    } else if (kind === "payout") {
      const decoded = sorted.map((log) => decode(log, "TokenAndETHShift"));
      const executed = await executeCalls([...new Set(sorted.map((log) => log.transactionHash.toLowerCase()))]);
      stampTimes(sorted, times);
      await readTimes(sorted.map((log) => log.blockNumber));
      live();
      decoded.forEach((args, index) => {
        const position = positions[index] as Position;
        const call = executed.get((sorted[index] as Log).transactionHash.toLowerCase()) ?? null;
        // An execute call emits the payouts of its own dispute only.
        if (call !== null && call.disputeId !== args._disputeID) throw new Stop("inconsistent");
        const key =
          call === null ? transactionPayoutKey(args._disputeID, position) : roundPayoutKey(args._disputeID, call.round);
        const group = payoutGroup(key, args._disputeID, call?.round);
        const time = times.get(position.block) as number;
        group.logs.set(eventText(position), {
          position,
          tokenAmount: args._tokenAmount,
          ethAmount: args._ETHAmount,
          time,
        });
        addPart(key, position, [eventText(position), String(args._tokenAmount), String(args._ETHAmount), time]);
      });
    } else {
      const decoded = sorted.map((log) => decode(log, "AppealDecision"));
      const stamped: Log[] = [];
      const recipients: number[] = [];
      const found: AppealEntry[] = [];
      decoded.forEach((args, index) => {
        const position = positions[index] as Position;
        const key = appealKey(args._disputeID, position);
        const verdict = judge(args._disputeID, position);
        if (read.has(key) || verdict === "none") return;
        found.push(appealEntry(key, args._disputeID, position));
        stamped.push(sorted[index] as Log);
        if (verdict === "recipient") recipients.push(position.block);
      });
      // An appeal waiting for its seats keeps the time its log sends; only a recipient's block header is read.
      stampTimes(stamped, times);
      await readTimes(recipients);
      live();
      for (const entry of found) {
        entry.time ??= times.get(entry.position.block);
        addPart(entry.key, entry.position, [
          eventText(entry.position),
          ...(entry.time === undefined ? [] : [entry.time]),
        ]);
      }
    }
    live();
    let kept = storage !== undefined;
    for (const [key, value] of writes) kept = write(storage, key, value) && kept;
    for (const [row, entries] of parts) {
      const key = partKey(row);
      kept = write(storage, key, { at, logs: entries }) && kept;
      (draws.get(row) ?? payouts.get(row) ?? appeals.get(row))?.parts.add(key);
    }
    if (kept && from <= storeTo) recordScanned(storage, subject.key, kind, from, storeTo, at);
    coverage.set(kind, withRange(coverage.get(kind) ?? [], [from, to]));
    keepWithinBounds();
  };

  /**
   * One dispute's chain facts for its draw rows at `block`: disputes(id) and getDispute, then getVote in Multicall3
   * bundles (core/dispute.ts), VOTE_REQUESTS_AT_ONCE requests at a time, of every seat of the rows' rounds when they
   * hold at most WHOLE_READ_SEATS seats (the account's seats are those the chain gives it), else only of the seats its
   * Draw logs name (`ownSeats`), never the rounds' other seats; and courts(subcourtID) when a seat of the last round in
   * its vote period is neither voted nor committed and no seat of it is committed and not revealed: castVote checks a
   * hidden court's commit and hiddenVotes is set only when a court is created (KlerosLiquid.sol:235-238, :322-325,
   * :538-541; xKlerosLiquid.sol:1234-1237, :1320-1323, :1541-1544), so such a seat can no longer be voted there, while
   * a committed one can still be revealed. A read that fails leaves the rows unchecked; only the budget and the
   * deadline
   * end the load.
   */
  const readFacts = async (disputeId: bigint, groups: readonly DrawGroup[], block: number) => {
    const result = new Map<string, DrawFacts>();
    const blockNumber = { blockNumber: BigInt(block) };
    const ids = new Map(groups.map((group) => [group.key, [...ownSeats(group)].sort((a, b) => (a < b ? -1 : 1))]));
    const unknown = (group: DrawGroup, settled: boolean, closed?: boolean) =>
      result.set(group.key, {
        done: false,
        voted: false,
        ended: closed === true,
        acts: false,
        unchecked: true,
        settled,
        whole: false,
        ...(closed === undefined ? {} : { closed }),
        votes: new Set(ids.get(group.key)),
      });
    const failed = (group: DrawGroup, closed?: boolean) => unknown(group, false, closed);
    const unreadable = (group: DrawGroup, closed?: boolean) => unknown(group, true, closed);
    spend(rpc, 2);
    let dispute: Awaited<ReturnType<typeof readDispute>>;
    let votesLengths: readonly bigint[];
    try {
      const [answer, rounds] = await Promise.all([
        readDispute(config, chainId, disputeId, blockNumber),
        readDisputeRounds(config, chainId, disputeId, blockNumber),
      ]);
      dispute = answer;
      votesLengths = rounds.votesLengths;
    } catch {
      groups.forEach((group) => failed(group));
      return result;
    }
    const last = BigInt(votesLengths.length - 1);
    const ended = (round: bigint) => round < last || dispute.period >= Period.appeal;
    // A row whose round or seats the chain does not have cannot be checked.
    const fits = (group: DrawGroup) =>
      group.round <= last &&
      (ids.get(group.key) ?? []).every((voteId) => voteId < (votesLengths[Number(group.round)] as bigint));
    for (const group of groups)
      if (!fits(group)) unreadable(group, group.round <= last ? ended(group.round) : undefined);
    const readable = groups.filter(fits);
    const rounds = new Set(readable.map((group) => group.round));
    const seatCount = [...rounds].reduce((sum, round) => sum + (votesLengths[Number(round)] as bigint), 0n);
    if (seatCount > BigInt(NOTIFICATION_SEAT_LIMIT)) {
      readable.forEach((group) => unreadable(group, ended(group.round)));
      return result;
    }
    const whole = seatCount <= BigInt(WHOLE_READ_SEATS);
    const slots = whole
      ? [...rounds].flatMap((round) =>
          Array.from({ length: Number(votesLengths[Number(round)]) }, (_, voteID) => ({
            appeal: round,
            voteID: BigInt(voteID),
          })),
        )
      : readable.flatMap((group) => (ids.get(group.key) ?? []).map((voteID) => ({ appeal: group.round, voteID })));
    spend(rpc, Math.ceil(slots.length / VOTES_PER_REQUEST));
    const votes: VoteSlot[] = [];
    try {
      const slice = VOTES_PER_REQUEST * VOTE_REQUESTS_AT_ONCE;
      for (let start = 0; start < slots.length; start += slice) {
        live();
        votes.push(
          ...(await readSlotVotes(config, chainId, disputeId, slots.slice(start, start + slice), blockNumber)),
        );
      }
    } catch (error) {
      if (error instanceof Stopped) throw error;
      readable.forEach((group) => failed(group, ended(group.round)));
      return result;
    }
    /** The round's seats its Draw logs name. */
    const loggedOf = (group: DrawGroup) =>
      votes.filter((vote) => vote.appeal === group.round && (ids.get(group.key) ?? []).includes(vote.voteID));
    /** The account's seats of the round. */
    const seatsOf = (group: DrawGroup) =>
      whole
        ? votes.filter((vote) => vote.appeal === group.round && isAddressEqual(vote.account, account))
        : loggedOf(group);
    const uncommitted = (seat: VoteSlot) => !seat.voted && seat.commit.toLowerCase() === ZERO_COMMIT;
    const revealable = (seat: VoteSlot) => !seat.voted && seat.commit.toLowerCase() !== ZERO_COMMIT;
    // Its seats can still be voted in the vote period only if the court has no hidden votes.
    const lapsing = (group: DrawGroup) => {
      const own = seatsOf(group);
      return group.round === last && dispute.period === Period.vote && own.some(uncommitted) && !own.some(revealable);
    };
    let hidden: boolean | undefined;
    if (readable.some(lapsing)) {
      spend(rpc, 1);
      try {
        hidden = (await readCourtParams(config, chainId, dispute.subcourtID, blockNumber)).hiddenVotes;
      } catch {
        hidden = undefined;
      }
    }
    for (const group of readable) {
      if (loggedOf(group).some((vote) => !isAddressEqual(vote.account, account))) {
        unreadable(group, ended(group.round));
        continue;
      }
      const own = seatsOf(group);
      if (lapsing(group) && hidden === undefined) {
        failed(group, false);
        continue;
      }
      const closed = ended(group.round) || (lapsing(group) && hidden === true);
      result.set(group.key, {
        done: !own.some(uncommitted),
        voted: own.every((seat) => seat.voted),
        closed,
        ended: ended(group.round),
        acts: !closed && own.some((seat) => !seat.voted),
        unchecked: false,
        settled: true,
        whole,
        votes: new Set([...(ids.get(group.key) ?? []), ...own.map((seat) => seat.voteID)]),
      });
    }
    return result;
  };

  /** A draw row of the view whose verdict can still change: not final, and not read in a view that keeps marks. */
  const checkable = (group: DrawGroup) =>
    !final.has(group.key) &&
    (filter === "to-vote" ? logsOf(group).some((log) => log.position.block >= voteFloor) : !isRead(group));
  /** Rows whose verdict this load read again below the head margin. */
  const settledNow = new Set<string>();
  /** A head verdict that would leave the cache: every seat voted, or a round no seat of which can be voted any more;
   * a checked one only once every seat of the account is known. */
  const leaves = (group: DrawGroup) => {
    const fact = factOf(group);
    if (fact === undefined || !fact.settled || group.parts.size === 0 || settledNow.has(group.key)) return false;
    return fact.unchecked ? fact.closed === true : complete(fact) && (fact.voted || fact.closed === true);
  };

  /**
   * Reads the chain facts of the view's draw rows not read in this load for their seats now known, newest first, per
   * dispute at the head block. What would leave the cache (a row every seat of which is voted, a final verdict) is read
   * again NOTIFICATION_HEAD_MARGIN blocks below the head, where a reorg can no longer undo it, once per load, and kept
   * dispute by dispute, so a load the budget ends keeps what it checked.
   */
  const checkDraws = async () => {
    const top = (group: DrawGroup) => highest(logsOf(group).map((log) => log.position.block));
    const byDispute = new Map<bigint, DrawGroup[]>();
    for (const group of [...draws.values()].sort((a, b) => top(b) - top(a)))
      if (checkable(group) && (factOf(group) === undefined || leaves(group)))
        byDispute.set(group.disputeId, [...(byDispute.get(group.disputeId) ?? []), group]);
    // spend() refuses once the signal aborted (the load's clock), so no dispute starts after a cancel.
    await inBatches([...byDispute], CONCURRENCY, async ([disputeId, groups]) => {
      const stale = groups.filter((group) => factOf(group) === undefined);
      if (stale.length > 0)
        for (const [key, fact] of await readFacts(disputeId, stale, head.number)) facts.set(key, fact);
      const lasting = groups.filter(leaves);
      if (lasting.length === 0) return;
      const below = await readFacts(disputeId, lasting, Math.max(0, safe));
      live();
      for (const group of lasting) {
        settledNow.add(group.key);
        const fact = below.get(group.key);
        // Every seat voted, or committed in a round that can no longer be voted: no view lists it any more.
        if (fact?.unchecked === false && (fact.voted || (fact.done && fact.closed === true))) dropParts(group.parts);
        else if (fact?.closed === true && fact.settled && !final.has(group.key)) {
          const voting: Final = fact.unchecked ? "closed" : "missed";
          final.set(group.key, voting);
          write(storage, recordKey("final", subject.key, group.key), { at, voting });
        }
      }
      // With its writes, so the bound holds when the budget, an error or a cancel ends the load in another dispute,
      // while this batch's other disputes still run.
      keepWithinBounds();
    });
    live();
  };

  /** The log window once a range is refused: APPEAL_READ_LIMITS.windowSize, made smaller while the provider refuses
   * it. */
  let windowSize: number = APPEAL_READ_LIMITS.windowSize;
  /** Reads `from..to` of one kind in one request (`whole`: the whole unscanned run); false when the provider refuses
   * that range, after making the window smaller than it. A refusal of a range no larger than the smallest window
   * throws (a `range` error). */
  const readRange = async (kind: Kind, from: number, to: number, whole: boolean): Promise<boolean> => {
    const logFilter: LogFilter = {
      address: liquid,
      topics:
        kind === "payout"
          ? [SHIFT_TOPIC, addressTopic(account)]
          : kind === "appeal"
            ? [APPEAL_TOPIC]
            : [DRAW_TOPIC, addressTopic(account)],
    };
    let logs: Log[];
    try {
      logs = await getLogs(rpc, logFilter, from, to);
    } catch (error) {
      const size = to - from + 1;
      if (!isRangeLimitError(error) || size <= APPEAL_READ_LIMITS.minWindowSize) throw error;
      // Smaller than the range refused, so no refused range is asked again.
      while (windowSize >= size)
        windowSize = Math.max(
          APPEAL_READ_LIMITS.minWindowSize,
          Math.floor(windowSize / APPEAL_READ_LIMITS.windowShrinkFactor),
        );
      return false;
    }
    live();
    // A whole-range answer can hold the window's whole history: a kind read on the chain per log (a payout's
    // transaction, a draw's dispute) takes in at most a page of its logs, newest blocks first and whole blocks; only
    // their blocks count as scanned, and the blocks below are asked again when the page needs them, so a load's work
    // follows its page. A provider's window bounds the other answers.
    if (whole && (kind === "draw" || kind === "payout") && logs.length > need) {
      const sorted = [...logs].sort(byPosition);
      const low = (sorted[sorted.length - need] as Log).blockNumber;
      await absorb(
        kind,
        low,
        to,
        sorted.filter((log) => log.blockNumber >= low),
      );
    } else await absorb(kind, from, to, logs);
    return true;
  };
  let refused = false;
  /** The next window of the unscanned run low..top, from its top: the whole run until a range is refused, then the
   * window the provider answers, so the blocks are read newest first and a full page stops the reads. */
  const windowBelow = ([low, top]: Range) => {
    const whole = !refused;
    return { from: whole ? low : Math.max(low, top - windowSize + 1), whole };
  };

  /** What the seats backfill took of this load. */
  const seatReads = { requests: 0, ms: 0 };
  const room = () =>
    seatReads.requests < SEAT_READ_REQUESTS &&
    seatReads.ms < SEAT_READ_MS &&
    rpc.context.limit - rpc.context.requests > SEAT_READ_REQUESTS &&
    rpc.context.deadline - clock.now() > SEAT_READ_MS;
  /** The seats backfill: the account's Draw logs in the blocks no kind of it has read, newest first, back to the
   * deploy block. A log read that fails ends the load like any other. */
  const readSeats = async () => {
    for (let run = gapsOf(seatCoverage(), deployBlock, head.number)[0]; run !== undefined && room();) {
      const started = { requests: rpc.context.requests, time: clock.now() };
      const { from, whole } = windowBelow(run);
      if (!(await readRange("seat", from, run[1], whole))) refused = true;
      seatReads.requests += rpc.context.requests - started.requests;
      seatReads.ms += clock.now() - started.time;
      run = gapsOf(seatCoverage(), deployBlock, head.number)[0];
    }
  };
  /** The view's draw rows checked on the chain; the account's Draw logs below are read only for a row whose round is
   * too large to read whole, then those rows are checked again. */
  const needsSeats = (group: DrawGroup) => {
    const fact = factOf(group);
    return checkable(group) && fact !== undefined && !fact.whole && !fact.unchecked;
  };
  const checkView = async () => {
    await checkDraws();
    if (seatsKnown() || ![...draws.values()].some(needsSeats)) return;
    await readSeats();
    await checkDraws();
  };

  // Pages: newest blocks first, until the page is full. The newest window is read before any chain fact, so a load
  // always reads new blocks first.
  for (let first = true; ; first = false) {
    if (showsDraws(filter) && !first) await checkView();
    const run = topGap(lowest);
    if (run === undefined) break;
    const gap = run[1];
    if (listRows().filter((row) => row.blockNumber > gap).length >= need) break;
    const { from, whole } = windowBelow(run);
    window: for (const kind of kinds)
      for (const [low, high] of gapsOf(coverage.get(kind) ?? [], Math.max(from, lowest(kind)), gap))
        if (!(await readRange(kind, low, high, whole))) {
          refused = true;
          break window;
        }
  }

  if (showsAppeals(filter)) await readSeats();
  if (showsDraws(filter)) await checkView();
  if (showsAppeals(filter)) {
    // Appeals waiting for their seats: a row once one is found before them, gone once none can be.
    for (const entry of [...appeals.values()])
      if (judge(entry.disputeId, entry.position) === "none") {
        dropParts(entry.parts);
        appeals.delete(entry.key);
      }
    const timeless = [...appeals.values()].filter(
      (entry) => entry.time === undefined && judge(entry.disputeId, entry.position) === "recipient",
    );
    await readTimes(timeless.map((entry) => entry.position.block));
    live();
    for (const entry of timeless) {
      entry.time = times.get(entry.position.block);
      const key = [...entry.parts][0];
      if (entry.time !== undefined && key !== undefined)
        write(storage, key, { at, logs: [[eventText(entry.position), entry.time]] });
    }
    // The bound may have removed a row this load dates: writing it again counts.
    keepWithinBounds();
  }

  // Marks another tab wrote meanwhile count now.
  live();
  const latest = subjectState(storage, subject.key);
  readAll = latest.readAll;
  for (const [row, ranges] of latest.read) read.set(row, [...(read.get(row) ?? []), ...ranges]);
  const rows = listRows();
  const gap = topGap(floor)?.[1];
  const appealsComplete = !showsAppeals(filter) || covered(seatCoverage(), deployBlock, head.number);
  const unreadExact = gap === undefined && ![...appeals.values()].some(waiting);
  if (storage !== undefined) remove(storage, fillingKey);
  // Every block is scanned again: the rows storage dropped are back.
  if (filter === "all" && unreadExact && !trimmedNow && latest.trimmed && storage !== undefined)
    remove(storage, recordKey("trimmed", subject.key));
  const trimmed = trimmedNow || (latest.trimmed && !(filter === "all" && unreadExact));
  return {
    status: "ok",
    ...named,
    rows: rows.slice(0, need),
    more: rows.length > need || gap !== undefined,
    unread: rows.length,
    unreadExact,
    appealsComplete,
    unchecked: rows.some((row) => row.kind === "draw" && row.unchecked),
    trimmed,
  };
}

/** `options.storage`: the app passes window.localStorage; `options.clock`: tests pass a fake one. */
export function createNotificationSession(
  config: CourtConfig,
  options: { readonly storage?: VoteStorage; readonly clock?: AppealClock } = {},
): NotificationSession {
  const context: SessionContext = {
    config,
    storage: options?.storage,
    clock: options?.clock ?? systemClock,
    calls: new Kept<ExecuteCall | null>(NOTIFICATION_CALLS_KEPT),
  };
  const { storage } = context;
  let current: string | null = null;
  const running = new Set<Running>();

  interface Running {
    readonly key: string;
    readonly stop: AbortController;
    superseded: boolean;
  }

  /** Names the session's chain and account and stops the loads of any other one; undefined for an invalid pair. */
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
    request?: unknown,
  ): Promise<NotificationsResult> {
    const subject = begin(chainId, account);
    const options = requestOptions(request);
    if (subject === undefined || options === null) return { status: "error", kind: "invalid-request" };
    const named = { chainId: subject.chainId, account: subject.account };
    const { signal, filter, pages } = options;
    if (signal?.aborted) return { status: "cancelled", ...named };
    const entry: Running = { key: subject.key, stop: new AbortController(), superseded: false };
    const forward = () => entry.stop.abort();
    signal?.addEventListener("abort", forward, { once: true });
    running.add(entry);
    try {
      const stopped = new Promise<undefined>((resolve) =>
        entry.stop.signal.addEventListener("abort", () => resolve(undefined), { once: true }),
      );
      const outcome = await Promise.race([load(subject, entry.stop.signal, filter, pages), stopped]);
      if (entry.superseded || current !== subject.key) return { status: "superseded", ...named };
      if (outcome === undefined || entry.stop.signal.aborted) return { status: "cancelled", ...named };
      return outcome;
    } finally {
      running.delete(entry);
      signal?.removeEventListener("abort", forward);
    }
  }

  /** The load; never rejects (undefined once stopped). */
  async function load(
    subject: Subject,
    signal: AbortSignal,
    filter: NotificationFilter,
    pages: number,
  ): Promise<NotificationsResult | undefined> {
    const progress: Progress = {};
    try {
      return await loadPage(context, subject, signal, filter, pages, progress);
    } catch (error) {
      if (signal.aborted || error instanceof Stopped) return undefined;
      const named = {
        chainId: subject.chainId,
        account: subject.account,
        filter,
        pages,
        rows: progress.rows?.() ?? [],
      };
      if (error instanceof Stop) return { status: "error", kind: error.kind, ...named };
      const failure = readFailure(error);
      return { status: "error", kind: failure.status === "error" ? failure.kind : "inconsistent", ...named };
    }
  }

  function markRead(row: NotificationRow): MarkResult {
    let subject: Subject | undefined;
    let target: ReadTarget | undefined;
    try {
      subject = subjectOf(row.chainId, row.account);
      target = readTarget(row);
    } catch {
      return { status: "error", kind: "invalid-request" };
    }
    if (subject === undefined || target === undefined) return { status: "error", kind: "invalid-request" };
    return mark(subject, readKeys(subject, target));
  }

  function markAllRead(result: NotificationsResult): MarkResult {
    let subject: Subject | undefined;
    let head: unknown;
    const rounds: string[] = [];
    try {
      if (result.status !== "ok" || result.filter !== "all") return { status: "error", kind: "invalid-request" };
      subject = subjectOf(result.chainId, result.account);
      head = result.headBlock;
      // A draw round shown, or cached with a log the mark covers, keeps a read record, so a later seat of it stays
      // read (a round no load had shown or cached has none); so does a row shown in the head margin, whose blocks
      // later loads read again (markedTo).
      if (subject !== undefined && isCount(head)) {
        for (const row of result.rows) {
          const last = row.kind === "payout" ? row.lastBlockNumber : row.blockNumber;
          const shown = row.blockNumber <= head && (row.kind === "draw" || last > markedTo(head));
          const target = shown ? readTarget(row) : undefined;
          if (target !== undefined) rounds.push(...readKeys(subject, target));
        }
        for (const part of subjectState(storage, subject.key).parts) {
          const blocks = part.rowKey.kind === "draw" ? partBlocks(part) : [];
          const block = blocks.reduce((low, value) => Math.min(low, value), Number.POSITIVE_INFINITY);
          if (block <= markedTo(head)) rounds.push(recordKey("read", subject.key, `${part.row}/${block}`));
        }
      }
    } catch {
      return { status: "error", kind: "invalid-request" };
    }
    if (subject === undefined || !isCount(head)) return { status: "error", kind: "invalid-request" };
    return mark(subject, [recordKey("read-all", subject.key, String(head)), ...rounds]);
  }

  /** Writes every record of one mark, or none: when storage refuses one, those this mark added are removed (a record
   * that was there stays, another tab may have written it). Then removes what they read and keeps the records within
   * bounds (never these). */
  function mark(subject: Subject, keys: readonly string[]): MarkResult {
    if (storage === undefined || loadRecords(storage) === undefined)
      return { status: "error", kind: "storage-unavailable" };
    const at = context.clock.now();
    const added: string[] = [];
    for (const key of keys) {
      let present: boolean;
      try {
        present = storage.getItem(key) !== null;
      } catch {
        present = true;
      }
      if (!write(storage, key, { at })) {
        for (const written of added) remove(storage, written);
        return { status: "error", kind: "storage-write-failed" };
      }
      if (!present) added.push(key);
    }
    subjectState(storage, subject.key);
    evict(storage, at, new Set(keys));
    return { status: "ok" };
  }

  return { readNotifications, markRead, markAllRead };
}

interface ReadTarget {
  readonly key: string;
  /** Sorted runs of blocks the row showed logs in, each block of a run one of them. */
  readonly blocks: readonly Range[];
}

const readKeys = (subject: Subject, target: ReadTarget) =>
  target.blocks.map(([from, to]) => recordKey("read", subject.key, `${target.key}/${blocksText(from, to)}`));

/** A payout row's blocks, oldest first, from its first log's block to its last, as runs of consecutive blocks;
 * undefined when they are not that. */
function payoutBlocks(row: PayoutNotification, first: number): Range[] | undefined {
  const { blocks, lastBlockNumber } = row;
  if (!Array.isArray(blocks) || blocks[0] !== first || blocks.at(-1) !== lastBlockNumber) return undefined;
  const runs: [number, number][] = [];
  for (const block of blocks as unknown[]) {
    const run = runs.at(-1);
    if (!isCount(block) || (run !== undefined && block <= run[1])) return undefined;
    if (run !== undefined && block === run[1] + 1) run[1] = block;
    else runs.push([block, block]);
  }
  return runs;
}

/** The read records a row's opening writes: its row key and blocks (a payout's blocks of the logs it showed: a part
 * paid in any other block is a new row); undefined for a value that is not a row, or whose key would not parse back,
 * so a mark reported ok is one later loads read. */
function readTarget(row: NotificationRow): ReadTarget | undefined {
  const position = eventOf(row.id);
  if (position === undefined || typeof row.disputeId !== "bigint") return undefined;
  const at = position.block;
  let target: ReadTarget | undefined;
  if (row.kind === "draw") {
    if (typeof row.round === "bigint") target = { key: drawKey(row.disputeId, row.round), blocks: [[at, at]] };
  } else if (row.kind === "payout") {
    const blocks = payoutBlocks(row, at);
    if (blocks === undefined) return undefined;
    if (row.round === undefined) target = { key: transactionPayoutKey(row.disputeId, position), blocks };
    else if (typeof row.round === "bigint") target = { key: roundPayoutKey(row.disputeId, row.round), blocks };
  } else if (row.kind === "appeal") target = { key: appealKey(row.disputeId, position), blocks: [[at, at]] };
  return target !== undefined && rowKeyOf(target.key) !== undefined ? target : undefined;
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

/** The request's cancel signal, filter and pages; null when `request` is not an options object of those (an accessor
 * that throws included). */
function requestOptions(
  request: unknown,
): { readonly signal?: AbortSignal; readonly filter: NotificationFilter; readonly pages: number } | null {
  if (request === undefined || request === null) return { filter: "all", pages: 1 };
  if (typeof request !== "object") return null;
  try {
    const { signal, filter = "all", pages = 1 } = request as { signal?: unknown; filter?: unknown; pages?: unknown };
    if (signal !== undefined && !(signal instanceof AbortSignal)) return null;
    if (typeof filter !== "string" || !FILTERS.includes(filter)) return null;
    if (!isCount(pages) || pages < 1) return null;
    return { ...(signal === undefined ? {} : { signal }), filter: filter as NotificationFilter, pages };
  } catch {
    return null;
  }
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

/** The blockTimestamp each log sends into `times` (seconds per block): a log of a block whose time differs from one
 * already known in the load does not fit. */
function stampTimes(logs: readonly Log[], times: Map<number, number>): void {
  for (const log of logs) {
    if (log.blockTimestamp === undefined) continue;
    const known = times.get(log.blockNumber);
    if (known !== undefined && known !== log.blockTimestamp) throw new Stop("inconsistent");
    times.set(log.blockNumber, log.blockTimestamp);
  }
}
