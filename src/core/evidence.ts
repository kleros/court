import { isAddress, type Address } from "viem";
import {
  EVIDENCE_URI_MAX_LENGTH,
  cachedEntry,
  comparePositions,
  keptBinding,
  rangeLimitSeen,
  readBinding,
  readEvidenceAgain,
  readEvidenceLogs,
  type BindingRead,
  type CaseFileSession,
  type DisputeLogFacts,
  type EvidenceLog,
  type EvidenceRead,
  type LogPosition,
  type UnverifiableReason,
} from "./binding.ts";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, readRpcUrl, type CourtConfig } from "./config.ts";
import type { Dispute } from "./dispute.ts";
import { fetchConfirmedFile, isContentAddressed, isFileTooLarge, parseJsonLikeAxios, toHttpUrl } from "./ipfs.ts";
import { readEvidenceList, type EvidenceListItem } from "./subgraph.ts";

/**
 * A dispute's evidence, by pages (rows T02#2, D-16, spec 02.6, 06.8; the previous app's GET, parsing, PoH `evidence`
 * copy and error texts).
 *
 * The list is read first and held as small facts per entry (EvidenceEntry: URI text, time, sender, log position),
 * newest first: the bound list (C3 rule 7, core/binding.ts) newer blocks first with chain order kept inside a block,
 * except that in the Dispute log's block the entries after it come before the others;
 * the unverifiable list (the subgraph list, at most its first SUBGRAPH_FIRST_PAGE rows) by submittedAt as the previous
 * app's timeline sorts it. Pages hold EVIDENCE_PAGE_SIZE entries; only the shown page's files are fetched, and the core
 * keeps none of them (another page is loadEvidencePage on the same list, no log read).
 *
 * Every entry of a page becomes an item in its place with its state (EvidenceItem), nothing hidden: a URI that is not
 * text is undecodable, one that is not content-addressed (T33#1 included) or longer than EVIDENCE_URI_MAX_LENGTH, or
 * whose gateway URL is, is not-content-addressed and never fetched; a content-addressed file is fetched once per page
 * per gateway URL, for at most EVIDENCE_FILE_TIMEOUT_MS including the body, and is loaded, too-large (a 200-range
 * answer over EVIDENCE_FILE_MAX_BYTES), not-json, invalid (not an evidence object the court's card can show) or failed
 * (the previous app's error text; EVIDENCE_STOPPED_ERROR when its page load stopped first, below). A not-json or
 * invalid body is downloaded once more in the same queue slot and time limit before it counts (D-58, core/ipfs.ts
 * fetchConfirmedFile): a body that passes loads; bytes fetchConfirmedFile confirms as equal take the second download's
 * state (its own charset can change it); a 200-range second download over EVIDENCE_FILE_MAX_BYTES, declared or
 * delivered, is too-large; a failed second download, or bytes fetchConfirmedFile does not confirm (`Network Error`),
 * fail the item with that error's text.
 * Items settle one by one (`onItem`), so no file holds the others. A loaded item keeps only the card's fields
 * (EvidenceCardFields).
 *
 * One page at a time per CourtConfig object: the page loads and reloads of a config share one queue of
 * EVIDENCE_GETS_IN_FLIGHT GETs, and a page load (loadBoundEvidence, loadEvidencePage, loadEvidence) stops the previous
 * one as soon as it is called: its open GETs end, its waiting files never start, it reports no more items, and it
 * resolves at once with every unsettled item failed (EVIDENCE_STOPPED_ERROR). Its reloads stop too (each returns its
 * item as it was). A page load's `signal` stops it, and the reloads started while it is the current one, the same way.
 *
 * loadBoundEvidence: the Evidence logs of the dispute's own arbitrable for the evidence group its Dispute log binds;
 * the subgraph rows only add their time (creationTime) and sender text to the logs they match (same URI, same sender in
 * any letter case; matchRows on repeated ones). Chain entries no row matches are kept and marked (`hasSubgraphRow:
 * false`, no time); rows no log matches are dropped and reported. The group is the binding Dispute log's, also when no
 * MetaEvidence binds the case file (rule 4: the case file stays unverifiable, the evidence list is bound). When the
 * Dispute log or the evidence logs cannot be read, the list is the subgraph list with status unverifiable, marked
 * `possiblyIncomplete` when a binding or evidence read of the dispute hit the provider's range limit in this page
 * session (later loads keep the mark) or the subgraph answered a full first page (SUBGRAPH_FIRST_PAGE rows). A ruled
 * dispute with a case-file cache entry takes its facts from the entry (core/binding.ts). No block is read: times are
 * the subgraph rows'.
 */

/** Entries per page: every real court list (31 logs at most) fits one. */
export const EVIDENCE_PAGE_SIZE = 100;

/**
 * The largest evidence file body accepted (64 KiB). 11x the largest real court evidence file, 5,871 bytes (measured
 * over 240 of the 249 golden evidence files; the other 9 were not captured); real lists hold at most 31 entries. A
 * loaded item keeps only card fields of scalars, whose text comes from distinct bytes of its file, so a held page of
 * 100 loaded items holds at most 100 x 64 KiB characters (12.5 MiB as two-byte strings); a file over the cap is never
 * read beyond the chunk that crosses the cap, nor parsed.
 */
export const EVIDENCE_FILE_MAX_BYTES = 65_536;

/** The longest time one evidence file read may take: its download and its second one (D-58), bodies included. */
export const EVIDENCE_FILE_TIMEOUT_MS = 20_000;

/**
 * The longest evidence URI, and gateway URL, that is fetched (characters); a longer URI is never checked character by
 * character nor held (the Evidence read does not decode a URI over this many bytes, core/binding.ts).
 */
export { EVIDENCE_URI_MAX_LENGTH };

/** Evidence file GETs in flight at once, per CourtConfig object (page loads and reloads together). */
const EVIDENCE_GETS_IN_FLIGHT = 6;

/** The error of an item whose page load was stopped before the item settled. */
export const EVIDENCE_STOPPED_ERROR = "Not fetched: the page load was stopped";

/**
 * Rows of a full first page of the display subgraph's evidence list (graph-node's default page size; the production
 * value is not verified): the unverifiable list keeps at most this many rows and a list of this many is marked
 * possibly incomplete.
 */
const SUBGRAPH_FIRST_PAGE = 100;

/** A card field value the court's evidence card can show as text. */
export type EvidenceCardValue = string | number | boolean | null;

/**
 * The fields of an evidence file the court's evidence card uses (06.8.5): title || name, description, the attachment
 * fileURI (PoH files: `evidence` copied in when fileURI is not truthy) and its fileTypeExtension. Only keys the file
 * has.
 */
export interface EvidenceCardFields {
  readonly title?: EvidenceCardValue;
  readonly name?: EvidenceCardValue;
  readonly description?: EvidenceCardValue;
  readonly fileURI?: EvidenceCardValue;
  readonly fileTypeExtension?: EvidenceCardValue;
}

/** What the list holds per entry: small facts, no file content. */
export interface EvidenceEntry {
  /**
   * The URI text as emitted or listed; undefined when it is over EVIDENCE_URI_MAX_LENGTH (`uriTooLong`), the subgraph
   * row is not an object or its URI is not text.
   */
  readonly uri: string | undefined;
  /** The URI is over EVIDENCE_URI_MAX_LENGTH: its text is not held and its item is not-content-addressed. */
  readonly uriTooLong?: true;
  /** The matching subgraph row's creationTime as given; undefined for a chain entry no row matches. */
  readonly submittedAt: string | undefined;
  /**
   * The matching row's sender as given, else the log's `_party` in lowercase hex (the subgraph's form); undefined
   * only for a subgraph row that is not an object.
   */
  readonly submittedBy: string | undefined;
  /** false: a chain entry no subgraph row matches (kept and marked, rule 7). */
  readonly hasSubgraphRow: boolean;
  /** The Evidence log (bound list only). */
  readonly log?: LogPosition;
}

/**
 * One entry of a loaded page with its state; `error` is the previous app's text for a failed GET, or
 * EVIDENCE_STOPPED_ERROR for an item its stopped page load did not settle.
 */
export type EvidenceItem = EvidenceEntry &
  (
    | { readonly state: "loaded"; readonly evidenceJSON: EvidenceCardFields }
    | { readonly state: "failed"; readonly error: string }
    | { readonly state: "too-large" | "not-json" | "invalid" | "not-content-addressed" | "undecodable" }
  );

/** Called once per item of a page as it settles: its index in the page and the item. */
export type EvidenceItemListener = (index: number, item: EvidenceItem) => void;

export interface EvidencePageOptions {
  /** The page to load, from 1 (clamped to the list's pages); the newest page by default. */
  readonly page?: number;
  readonly onItem?: EvidenceItemListener;
  /** Stops the page load, and the reloads started while it is the current one. */
  readonly signal?: AbortSignal;
}

export interface EvidenceList {
  /** bound: Evidence logs of the bound group; unverifiable: the subgraph list (at most one page). */
  readonly status: "bound" | "unverifiable";
  readonly reason?: UnverifiableReason;
  /** Every entry, newest first; pages are cut from it. */
  readonly entries: readonly EvidenceEntry[];
  /** How many of them, from the newest, came after the dispute's creation (bound list only). */
  readonly sinceDispute?: number;
  readonly pageCount: number;
  /** The evidence group the Dispute log binds. */
  readonly evidenceGroupId?: bigint;
  /** Subgraph rows no Evidence log matches: dropped (bound list only). */
  readonly rowsWithoutLog: readonly unknown[];
  /** Evidence logs no subgraph row matches (bound list only). */
  readonly logsWithoutRow: number;
  /** Logs the provider returned that failed the local check (rule 2), binding and evidence reads. */
  readonly ignoredLogs: number;
  /** The subgraph read's error, when it failed under a bound list (the list does not need it). */
  readonly subgraphError?: string;
  /**
   * The list may lack items. Bound: an Evidence log of the group could not be read. Unverifiable: a chain read of the
   * dispute hit the provider's range limit in this page session or the subgraph answered a full first page. Absent
   * otherwise.
   */
  readonly possiblyIncomplete?: true;
}

/** A list with one loaded page. */
export interface BoundEvidenceLoad extends EvidenceList {
  readonly page: number;
  /** That page's items, in the page's order. */
  readonly items: readonly EvidenceItem[];
}

/**
 * The subgraph list (the unverifiable list), one page: its first SUBGRAPH_FIRST_PAGE rows, newest first, each
 * item as `onItem` gets it. Rejects when the list cannot be read (readEvidenceList throws: no subgraph, no dispute,
 * GraphQL error) or the config has no gateway; one item's failure never rejects the list. A page load: it stops the
 * config's previous one, and `signal` stops it.
 */
export async function loadEvidence(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  onItem?: EvidenceItemListener,
  signal?: AbortSignal,
): Promise<EvidenceItem[]> {
  const load = startPage(config, signal);
  const entries = subgraphEntries(await readEvidenceList(config, chainId, disputeId));
  return loadItems(config, pageOf(entries, 1).entries, onItem, load);
}

/**
 * The items of page `page` of `list` (from 1, clamped to its pages): only that page's files are fetched; the logs are
 * not read again. Rejects only when the config has no gateway. A page load: it stops the config's previous one, and
 * `signal` stops it.
 */
export async function loadEvidencePage(
  config: CourtConfig,
  list: Pick<EvidenceList, "entries">,
  page = 1,
  onItem?: EvidenceItemListener,
  signal?: AbortSignal,
): Promise<EvidenceItem[]> {
  const load = startPage(config, signal);
  return loadItems(config, pageOf(list.entries, page).entries, onItem, load);
}

/**
 * The case page's evidence list bound on chain (C3, rule 7), and the items of one page. One filtered eth_getLogs per
 * attempt, at most 2 attempts per page session (core/binding.ts), plus one subgraph request. Rejects when the
 * configuration cannot load one, or, unverifiable, when the subgraph list cannot be read either (as loadEvidence
 * rejects). A page load: it stops the config's previous one when called, before the list is read; `options.signal`
 * stops it.
 */
export async function loadBoundEvidence(
  config: CourtConfig,
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  dispute: Pick<Dispute, "arbitrated" | "ruled">,
  options: EvidencePageOptions = {},
): Promise<BoundEvidenceLoad> {
  const load = startPage(config, options.signal);
  const list = await readBoundEvidence(config, session, chainId, disputeId, dispute);
  const { page, entries } = pageOf(list.entries, options.page ?? 1);
  return { ...list, page, items: await loadItems(config, entries, options.onItem, load) };
}

/**
 * loadBoundEvidence's list without fetching any file. Rejects as loadBoundEvidence does.
 *
 * `again` reads a list already shown anew: one eth_getLogs, then one subgraph request, no binding read, outside the
 * attempts of the first read (core/binding.ts). When both answer and no submission read before is missing, their list
 * is the one later calls start from. Otherwise it rejects and the logs the session keeps stay: with the subgraph's
 * error, or with an Error whose `cause` is the UnverifiableReason. `throttled` and `failed`: the log read failed or
 * missed a submission, another may work. Any other: another sends nothing, because the provider refused the range
 * (`range-error`) or no evidence group is known (the binding read's reason, `cap-reached` when none is kept).
 */
export async function readBoundEvidence(
  config: CourtConfig,
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  dispute: Pick<Dispute, "arbitrated" | "ruled">,
  { again = false }: { readonly again?: boolean } = {},
): Promise<EvidenceList> {
  if (typeof disputeId !== "bigint" || disputeId < 0n) throw new Error("The dispute id is not a non-negative integer");
  const arbitrator = contractAddress(config, chainId, "klerosLiquid");
  readRpcUrl(config, chainId);
  if (!config.ipfsGateway) throw new Error("No IPFS gateway configured");
  const cached: DisputeLogFacts | undefined = dispute.ruled
    ? cachedEntry(session, chainId, arbitrator, disputeId, dispute.arbitrated)?.facts
    : undefined;
  let binding: BindingRead | undefined;
  if (cached === undefined)
    binding = again
      ? keptBinding(session, chainId, arbitrator, disputeId, dispute.arbitrated)
      : await readBinding(config, session, chainId, disputeId, dispute.arbitrated, "page");
  const facts = cached ?? boundGroup(binding);
  const reason = binding?.ok === false ? binding.reason : undefined;
  const ignoredLogs = binding?.ignoredLogs ?? 0;
  if (again) {
    if (facts === undefined) throw notReadAgain(reason ?? "cap-reached");
    const read = await readEvidenceAgain(config, session, chainId, disputeId, facts);
    if (!read.ok) throw notReadAgain(read.reason);
    return boundList(facts, read, read.rows, ignoredLogs);
  }
  const rangeLimited = () => rangeLimitSeen(session, chainId, arbitrator, disputeId, dispute.arbitrated);
  if (facts === undefined) {
    const list = await readEvidenceList(config, chainId, disputeId);
    return unverifiableList(reason, rangeLimited(), ignoredLogs, list);
  }

  const [read, rows] = await Promise.all([
    readEvidenceLogs(config, session, chainId, disputeId, facts),
    readEvidenceList(config, chainId, disputeId).then(
      (list) => ({ list }),
      (error: unknown) => ({ error }),
    ),
  ]);
  if (!read.ok) {
    if ("error" in rows) throw rows.error;
    return unverifiableList(read.reason, rangeLimited(), ignoredLogs, rows.list, facts);
  }
  return {
    ...boundList(facts, read, "list" in rows ? rows.list : [], ignoredLogs),
    ...("error" in rows ? { subgraphError: (rows.error as Error).message } : {}),
  };
}

const notReadAgain = (cause: UnverifiableReason) => new Error(`The evidence was not read again: ${cause}`, { cause });

/**
 * The Dispute log that binds the evidence group, also when it binds no case file (rule 4); undefined when the binding
 * read found none.
 */
function boundGroup(binding: BindingRead | undefined): DisputeLogFacts | undefined {
  if (binding === undefined) return undefined;
  if (binding.ok) return binding.facts;
  return binding.reason === "no-metaevidence-before" ? binding.disputeLogFacts : undefined;
}

/** `bindingIgnored`: the logs the binding read ignored. */
function boundList(
  facts: DisputeLogFacts,
  read: EvidenceRead & { readonly ok: true },
  rows: readonly EvidenceListItem[],
  bindingIgnored: number,
): EvidenceList {
  const { matches, rowsWithoutLog } = matchRows(read.logs, rows);
  const chainOrder = read.logs.map((log, i) => logEntry(log, matches[i]));
  const sinceDispute = read.logs.filter((log) => comparePositions(log, facts.disputeLog) > 0).length;
  const before = chainOrder.length - sinceDispute;
  const entries = [...newestFirst(chainOrder.slice(before)), ...newestFirst(chainOrder.slice(0, before))];
  return {
    status: "bound",
    entries,
    sinceDispute,
    pageCount: pageCount(entries.length),
    evidenceGroupId: facts.disputeLog.evidenceGroupId,
    rowsWithoutLog,
    logsWithoutRow: matches.filter((row) => row === undefined).length,
    ignoredLogs: bindingIgnored + read.ignoredLogs,
    ...(read.unreadableLogs > 0 ? { possiblyIncomplete: true as const } : {}),
  };
}

/**
 * Whether an entry's sender is an address, in any letter case: the subgraph's sender is only cast, so `submittedBy` can
 * hold anything.
 */
export function isSenderAddress(sender: unknown): sender is Address {
  return typeof sender === "string" && isAddress(sender, { strict: false });
}

/**
 * One entry as an item, its file fetched as a page fetches it, in the config's queue with the page loads: for an entry
 * that joins a shown page without stopping what loads there. It belongs to the current page load: when that one stops,
 * the item is failed (EVIDENCE_STOPPED_ERROR). Never rejects.
 */
export async function loadEvidenceItem(config: CourtConfig, entry: EvidenceEntry): Promise<EvidenceItem> {
  return loadEntry(config, evidenceFiles(config).page, entry);
}

/**
 * The file of a failed item fetched again (loadEvidenceItem); any other item is returned as it is, and so is a failed
 * one whose page load stops first. Never rejects.
 */
export async function reloadEvidenceItem(config: CourtConfig, item: EvidenceItem): Promise<EvidenceItem> {
  if (item.state !== "failed") return item;
  const again = await loadEvidenceItem(config, item);
  return again.state === "failed" && again.error === EVIDENCE_STOPPED_ERROR ? item : again;
}

/** Reload results of one page view, kept for the failed items they replace. */
export interface EvidenceReloads {
  /** Keeps `result` for `item` when it loaded; any other result is not kept. */
  keep(item: EvidenceItem, result: EvidenceItem): void;
  /** For a failed item: the loaded reload result kept for its entry, else the item itself. */
  shown(item: EvidenceItem): EvidenceItem;
}

/**
 * Reload results kept per entry: block, log index and URI, plus submitter and time, so a later page read that fails
 * the same file again still shows what the reload loaded (the same content address gives the same bytes).
 */
export function createEvidenceReloads(): EvidenceReloads {
  const loaded = new Map<string, EvidenceItem>();
  return {
    keep(item, result) {
      if (result.state === "loaded") loaded.set(reloadKey(item), result);
    },
    shown(item) {
      return item.state === "failed" ? (loaded.get(reloadKey(item)) ?? item) : item;
    },
  };
}

function reloadKey(entry: EvidenceEntry): string {
  const { log } = entry;
  return JSON.stringify([
    log === undefined ? null : `${log.blockNumber}:${log.logIndex}`,
    entry.uri ?? null,
    entry.submittedBy ?? null,
    entry.submittedAt ?? null,
  ]);
}

/**
 * `rows`: the subgraph's answer, of which the list keeps the first SUBGRAPH_FIRST_PAGE.
 * `rangeLimited`: a read of the dispute hit the provider's range limit earlier in this page session.
 */
function unverifiableList(
  reason: UnverifiableReason | undefined,
  rangeLimited: boolean,
  ignoredLogs: number,
  rows: readonly unknown[],
  facts?: DisputeLogFacts,
): EvidenceList {
  const entries = subgraphEntries(rows);
  return {
    status: "unverifiable",
    reason,
    entries,
    pageCount: pageCount(entries.length),
    ...(facts === undefined ? {} : { evidenceGroupId: facts.disputeLog.evidenceGroupId }),
    rowsWithoutLog: [],
    logsWithoutRow: 0,
    ignoredLogs,
    ...(reason === "range-error" || rangeLimited || rows.length >= SUBGRAPH_FIRST_PAGE
      ? { possiblyIncomplete: true as const }
      : {}),
  };
}

/**
 * The first SUBGRAPH_FIRST_PAGE rows as entries, newest first by submittedAt compared as the previous app's timeline
 * compares it (a stable sort, so equal times keep the subgraph's order).
 */
function subgraphEntries(rows: readonly unknown[]): EvidenceEntry[] {
  return rows
    .slice(0, SUBGRAPH_FIRST_PAGE)
    .map(rowEntry)
    .sort((a, b) => {
      const [x, y] = [a.submittedAt as string, b.submittedAt as string];
      if (x > y) return -1;
      if (x < y) return 1;
      return 0;
    });
}

function rowEntry(row: unknown): EvidenceEntry {
  if (typeof row !== "object" || row === null)
    return { uri: undefined, submittedAt: undefined, submittedBy: undefined, hasSubgraphRow: true };
  const { URI, creationTime, sender } = row as Record<string, unknown>;
  const tooLong = typeof URI === "string" && URI.length > EVIDENCE_URI_MAX_LENGTH;
  return {
    uri: typeof URI === "string" && !tooLong ? URI : undefined,
    ...(tooLong ? { uriTooLong: true as const } : {}),
    submittedAt: creationTime as string | undefined,
    submittedBy: sender as string | undefined,
    hasSubgraphRow: true,
  };
}

function logEntry(log: EvidenceLog, row: EvidenceListItem | undefined): EvidenceEntry {
  return {
    uri: log.uri,
    ...(log.uri === undefined ? { uriTooLong: true as const } : {}),
    submittedAt: row?.creationTime,
    submittedBy: row === undefined ? log.party : row.sender,
    hasSubgraphRow: row !== undefined,
    log: { blockNumber: log.blockNumber, logIndex: log.logIndex, transactionHash: log.transactionHash },
  };
}

/** Chain-ordered bound entries newest first: newer blocks first, chain order kept inside a block. */
function newestFirst(chainOrder: readonly EvidenceEntry[]): EvidenceEntry[] {
  const ordered: EvidenceEntry[] = [];
  let end = chainOrder.length;
  while (end > 0) {
    const block = (chainOrder[end - 1] as EvidenceEntry).log?.blockNumber;
    let start = end - 1;
    while (start > 0 && (chainOrder[start - 1] as EvidenceEntry).log?.blockNumber === block) start--;
    for (let i = start; i < end; i++) ordered.push(chainOrder[i] as EvidenceEntry);
    end = start;
  }
  return ordered;
}

function pageCount(entries: number): number {
  return Math.max(1, Math.ceil(entries / EVIDENCE_PAGE_SIZE));
}

/** Page `page` (from 1, clamped to the list's pages) and its entries. */
function pageOf(entries: readonly EvidenceEntry[], page: number): { page: number; entries: readonly EvidenceEntry[] } {
  const last = pageCount(entries.length);
  const shown = Number.isFinite(page) ? Math.min(last, Math.max(1, Math.floor(page))) : 1;
  return { page: shown, entries: entries.slice((shown - 1) * EVIDENCE_PAGE_SIZE, shown * EVIDENCE_PAGE_SIZE) };
}

/**
 * Pairs each log with the row of the same URI and sender (any letter case); the rest of the rows are left. The logs of
 * one sender with one URI take their rows by time, because the subgraph gives its rows in no order of time. Unless each
 * of them has a row, none takes one: nothing tells which log the missing row or the one too many is of.
 */
function matchRows(
  logs: readonly EvidenceLog[],
  rows: readonly EvidenceListItem[],
): { matches: (EvidenceListItem | undefined)[]; rowsWithoutLog: unknown[] } {
  const rowsOf = byKey(rows, rowKey);
  const matched = new Map<EvidenceLog, EvidenceListItem>();
  for (const [key, same] of byKey(logs, logKey)) {
    const own = rowsOf.get(key);
    if (own?.length !== same.length) continue;
    own.sort((a, b) => Number(a.creationTime) - Number(b.creationTime));
    own.forEach((row, i) => matched.set(same[i] as EvidenceLog, row));
  }
  const used = new Set(matched.values());
  return { matches: logs.map((log) => matched.get(log)), rowsWithoutLog: rows.filter((row) => !used.has(row)) };
}

/** `items` by their key, each group in their order; one without a key is in none. */
function byKey<T>(items: readonly T[], keyOf: (item: T) => string | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined) continue;
    const same = groups.get(key);
    if (same === undefined) groups.set(key, [item]);
    else same.push(item);
  }
  return groups;
}

/** A URI that was not decoded (over EVIDENCE_URI_MAX_LENGTH bytes) matches no row. */
const logKey = ({ uri, party }: EvidenceLog) => (uri === undefined ? undefined : `${uri}\n${party.toLowerCase()}`);

function rowKey(row: unknown): string | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const { URI, sender } = row as Record<string, unknown>;
  return typeof URI === "string" && typeof sender === "string" ? `${URI}\n${sender.toLowerCase()}` : undefined;
}

/** What an item gets when its page load stopped before its file settled. */
const STOPPED = { state: "failed", error: EVIDENCE_STOPPED_ERROR } as const;

type FileOutcome =
  | { readonly state: "loaded"; readonly evidenceJSON: EvidenceCardFields }
  | { readonly state: "failed"; readonly error: string }
  | { readonly state: "too-large" | "not-json" | "invalid" };

/** `run` in the queue, or undefined without running it when `stop` aborts first. */
type Slot = <R>(stop: AbortSignal, run: () => Promise<R>) => Promise<R | undefined>;

/** A page load: its stop, and its GETs that have not settled, by gateway URL. */
interface PageLoad {
  readonly stop: AbortController;
  readonly gets: Map<string, Promise<FileOutcome | undefined>>;
}

const newPage = (): PageLoad => ({ stop: new AbortController(), gets: new Map() });

/** One CourtConfig object's evidence GETs: their queue and the current page load. */
interface EvidenceFiles {
  readonly slot: Slot;
  page: PageLoad;
}

const evidenceFilesOf = new WeakMap<CourtConfig, EvidenceFiles>();

function evidenceFiles(config: CourtConfig): EvidenceFiles {
  let files = evidenceFilesOf.get(config);
  if (files === undefined) {
    files = { slot: slots(EVIDENCE_GETS_IN_FLIGHT), page: newPage() };
    evidenceFilesOf.set(config, files);
  }
  return files;
}

/**
 * Makes a new page load the config's current one, stopping the previous one (its GETs and reloads); returns it. Its
 * stop also aborts with `signal`. Called before the page load's first await, so a later call always wins.
 */
function startPage(config: CourtConfig, signal: AbortSignal | undefined): PageLoad {
  const files = evidenceFiles(config);
  files.page.stop.abort();
  const page = newPage();
  files.page = page;
  const { stop } = page;
  if (signal?.aborted) stop.abort();
  // The listener goes when the page stops.
  else signal?.addEventListener("abort", () => stop.abort(), { once: true, signal: stop.signal });
  return page;
}

/**
 * The items of one page's entries, in their order. Each gateway URL is fetched once (entries with the same URL share
 * the outcome), in the config's queue, started in page order; each item goes to `onItem` as it settles, at once for an
 * item that needs no GET, until `load` stops: then no more items are reported and every unsettled item is failed
 * with EVIDENCE_STOPPED_ERROR.
 */
async function loadItems(
  config: CourtConfig,
  entries: readonly EvidenceEntry[],
  onItem: EvidenceItemListener | undefined,
  load: PageLoad,
): Promise<EvidenceItem[]> {
  if (!config.ipfsGateway) throw new Error("No IPFS gateway configured");
  const items: EvidenceItem[] = [];
  await Promise.all(
    entries.map(async (entry, index) => {
      const item = await loadEntry(config, load, entry);
      items[index] = item;
      if (!load.stop.signal.aborted) onItem?.(index, item);
    }),
  );
  return items;
}

/** One entry as an item, in `load`: it waits for the GET of its file there when one has not settled. */
async function loadEntry(config: CourtConfig, load: PageLoad, entry: EvidenceEntry): Promise<EvidenceItem> {
  const target = fetchTarget(config, entry);
  if ("state" in target) return { ...entryOf(entry), state: target.state };
  const { url } = target;
  let outcome = load.gets.get(url);
  if (outcome === undefined) {
    const stop = load.stop.signal;
    outcome = evidenceFiles(config)
      .slot(stop, () => fetchEvidenceFile(url, stop))
      .finally(() => load.gets.delete(url));
    load.gets.set(url, outcome);
  }
  return { ...entryOf(entry), ...((await outcome) ?? STOPPED) };
}

/** The URL to fetch for an entry, or the state of an entry that is never fetched. */
function fetchTarget(
  config: CourtConfig,
  entry: EvidenceEntry,
): { readonly url: string } | { readonly state: "not-content-addressed" | "undecodable" } {
  const { uri } = entry;
  if (entry.uriTooLong) return { state: "not-content-addressed" };
  if (uri === undefined) return { state: "undecodable" };
  // The length first: a longer URI gets no per-character check.
  if (uri.length > EVIDENCE_URI_MAX_LENGTH || !isContentAddressed(uri)) return { state: "not-content-addressed" };
  const url = toHttpUrl(config, uri) as string;
  return url.length > EVIDENCE_URI_MAX_LENGTH ? { state: "not-content-addressed" } : { url };
}

/** The entry's own fields of an entry or item. */
function entryOf(entry: EvidenceEntry): EvidenceEntry {
  const { uri, uriTooLong, submittedAt, submittedBy, hasSubgraphRow, log } = entry;
  return {
    uri,
    ...(uriTooLong ? { uriTooLong } : {}),
    submittedAt,
    submittedBy,
    hasSubgraphRow,
    ...(log === undefined ? {} : { log }),
  };
}

/**
 * `run` with at most `limit` calls pending; waiting calls start in the order they came. A call whose `stop` aborts
 * before it runs leaves the queue at once and gives undefined.
 */
function slots(limit: number): Slot {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (stop, run) => {
    if (stop.aborted) return undefined;
    if (active < limit) active++;
    else {
      const turn = await new Promise<boolean>((resolve) => {
        const start = () => {
          stop.removeEventListener("abort", leave);
          resolve(true);
        };
        const leave = () => {
          waiting.splice(waiting.indexOf(start), 1);
          resolve(false);
        };
        waiting.push(start);
        stop.addEventListener("abort", leave, { once: true });
      });
      // Left the queue: it never held a slot.
      if (!turn) return undefined;
    }
    try {
      return stop.aborted ? undefined : await run();
    } finally {
      // The slot goes to the next waiting call, else it is freed.
      const next = waiting.shift();
      if (next === undefined) active--;
      else next();
    }
  };
}

/**
 * The GET of one evidence file, capped at EVIDENCE_FILE_MAX_BYTES (a 200-range answer over it is too-large, a refused
 * answer keeps fetchFile's general cap and fails), with its second download for a not-json or invalid body (D-58), both
 * ended after EVIDENCE_FILE_TIMEOUT_MS from the first. When `stop` aborts first, the request ends at once and the
 * outcome is undefined. Never rejects.
 */
async function fetchEvidenceFile(url: string, stop: AbortSignal): Promise<FileOutcome | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      // axios's text for a timeout (lib/adapters/xhr.js).
      reject(new Error(`timeout of ${EVIDENCE_FILE_TIMEOUT_MS}ms exceeded`));
    }, EVIDENCE_FILE_TIMEOUT_MS);
  });
  let onStop: () => void = () => undefined;
  const stopped = new Promise<undefined>((resolve) => {
    onStop = () => {
      controller.abort();
      resolve(undefined);
    };
    stop.addEventListener("abort", onStop, { once: true });
  });
  try {
    const download = fetchConfirmedFile(
      url,
      { maxBytes: EVIDENCE_FILE_MAX_BYTES, signal: controller.signal },
      ({ status, text }) => {
        if (status !== 200)
          throw new Error(`HTTP Error: Unable to fetch file at ${url}. Returned status code ${status}`);
        const outcome = bodyOutcome(text);
        return { value: outcome, invalid: outcome.state === "not-json" || outcome.state === "invalid" };
      },
    );
    return await Promise.race([download, timeout, stopped]);
  } catch (error) {
    if (stop.aborted) return undefined;
    if (isFileTooLarge(error)) return { state: "too-large" };
    // The URI is correct, but the request failed.
    return { state: "failed", error: `${(error as Error).message}. Requested URI: ${url}` };
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", onStop);
  }
}

/** The parsing of the body: not JSON (an empty body included), JSON the card cannot show, or the card's fields. */
function bodyOutcome(text: string): FileOutcome {
  const parsed = parseJsonLikeAxios(text);
  if (parsed === undefined) return { state: "not-json" };
  const fields = cardFields(parsed.json);
  return fields === undefined ? { state: "invalid" } : { state: "loaded", evidenceJSON: fields };
}

const CARD_KEYS = ["title", "name", "description", "fileURI", "fileTypeExtension"] as const;

/**
 * The card's fields of an evidence object, or undefined (invalid): not an object, an array, a field the card shows
 * (title when truthy, else name; description; fileURI; fileTypeExtension) that is an object or array, or a truthy
 * fileURI that is not text. Otherwise every card key (CARD_KEYS) with a scalar value is kept, a hidden one too (such as
 * name beside a truthy title); a hidden object or array is dropped, as is every other key. Before the field checks, a
 * truthy `evidence` (where PoH files put the attachment's URI) is copied into fileURI when fileURI is not truthy.
 */
function cardFields(json: unknown): EvidenceCardFields | undefined {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
  const source = json as Record<string, unknown>;
  const values = new Map<string, unknown>();
  for (const key of CARD_KEYS) if (Object.hasOwn(source, key)) values.set(key, source[key]);
  if (!values.get("fileURI") && source.evidence) values.set("fileURI", source.evidence);
  const shown = new Set([values.get("title") ? "title" : "name", "description", "fileURI", "fileTypeExtension"]);
  const kept: Record<string, EvidenceCardValue> = {};
  for (const [key, value] of values) {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")
      kept[key] = value;
    else if (shown.has(key)) return undefined;
  }
  if (kept.fileURI && typeof kept.fileURI !== "string") return undefined;
  return kept;
}
