import {
  cachedEntry,
  rangeLimitSeen,
  readBinding,
  readEvidenceLogs,
  type CaseFileSession,
  type DisputeLogFacts,
  type EvidenceLog,
  type LogPosition,
  type UnverifiableReason,
} from "./binding.ts";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, readRpcUrl, type CourtConfig } from "./config.ts";
import type { Dispute } from "./dispute.ts";
import { fetchFile, isContentAddressed, toHttpUrl } from "./ipfs.ts";
import { readEvidenceList, type EvidenceListItem } from "./subgraph.ts";

/**
 * A dispute's evidence files: master's evidenceFetcher (src/bootstrap/dataloader.js:412-483, spec 02.6, 06.8) over the
 * display subgraph's list (readEvidenceList, core/subgraph.ts). Same per-item results as master: a URI that is not
 * content-addressed (core/ipfs.ts, T33#1 included) is dropped with a console error, not listed and not counted
 * [quirk:DATA-Q16]; a failed GET is an error item; otherwise the file's JSON, PoH-normalised. Files are fetched at
 * most FILE_GETS_IN_FLIGHT at a time (master fetches its whole list at once, the subgraph's first page of
 * SUBGRAPH_FIRST_PAGE rows; so does this for any list of up to 100) and the list keeps the subgraph's order; no sort
 * (the timeline sorts, 06.8.3), no timeout, retry or cache: SWR's retries and focus refetch on master are the page
 * hook's. The evidence JSON is not schema-checked (outside C3).
 *
 * loadBoundEvidence (C3 evidence binding, same binding as S-B-bind, core/binding.ts rule 7): the Evidence logs of
 * the dispute's own arbitrable for the evidence group its Dispute log binds, each file loaded as loadEvidence loads a
 * row; the subgraph rows only add their time (creationTime) and sender text to the logs they match (same URI, same
 * sender in any letter case). Chain items no row matches are kept and marked (`hasSubgraphRow: false`, no time; the
 * page decides how to show them); rows no log matches are dropped and reported. Items come in chain order (block, log
 * index), fetched FILE_GETS_IN_FLIGHT at a time as well. The group is the binding Dispute log's, also when no
 * MetaEvidence binds the case file (rule 4: the case file stays unverifiable, the evidence list is bound). When the
 * Dispute log or the evidence logs cannot be read, the list is loadEvidence's (master's) with status unverifiable,
 * marked `possiblyIncomplete` when a binding or evidence read
 * of the dispute hit the provider's range limit in this page session (later loads keep the mark) or the subgraph
 * answered a full first page (SUBGRAPH_FIRST_PAGE rows). A ruled dispute with a case-file cache entry takes its
 * facts from the entry (core/binding.ts).
 *
 * Exports and the screens that use them (spec):
 * - loadEvidence: the case page Evidence card: its count, the evidence timeline, evidence cards and `Error Loading
 *   Evidence` cards (06.8); and loadBoundEvidence's unverifiable list.
 * - EvidenceFile: its items.
 * - loadBoundEvidence, BoundEvidenceLoad, EvidenceItem: the same Evidence card from the bound list (06.8).
 */

/**
 * One item, with master's field names: `evidenceJSON` on success, `error` when the GET failed; `submittedAt` and
 * `submittedBy` are the subgraph row's creationTime (seconds, decimal string) and sender, as the subgraph gives them.
 */
export type EvidenceFile =
  | { readonly evidenceJSON: unknown; readonly submittedAt: string; readonly submittedBy: string }
  | { readonly error: string; readonly submittedAt: string; readonly submittedBy: string };

/**
 * Master's evidenceFetcher. Rejects when the list cannot be read (readEvidenceList throws: no subgraph, no dispute,
 * GraphQL error) or the gateway is needed and not configured; one item's failure never rejects the list.
 */
export async function loadEvidence(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
): Promise<EvidenceFile[]> {
  return loadListedFiles(config, await readEvidenceList(config, chainId, disputeId));
}

async function loadListedFiles(config: CourtConfig, list: readonly EvidenceListItem[]): Promise<EvidenceFile[]> {
  const files = await mapInFlight(list, (item) => loadEvidenceFile(config, item));
  return files.filter((file) => file !== null);
}

/**
 * The most evidence file GETs in flight at once: master's list (the subgraph's first page, no `first`) holds at most
 * SUBGRAPH_FIRST_PAGE rows (graph-node's default; the production value is not verified), all fetched together; a bound
 * list of Evidence logs has no such limit.
 */
const FILE_GETS_IN_FLIGHT = 100;

/**
 * `load` over `items` with at most FILE_GETS_IN_FLIGHT calls pending, started in list order (the first ones together);
 * results in list order. Rejects as Promise.all does, when a call rejects.
 */
async function mapInFlight<T, R>(items: readonly T[], load: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await load(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(FILE_GETS_IN_FLIGHT, items.length) }, worker));
  return results;
}

async function loadEvidenceFile(config: CourtConfig, item: EvidenceListItem): Promise<EvidenceFile | null> {
  // Master reads the row's URI unchecked inside its catch, so a row that is not an object is dropped as well.
  const uri: unknown = typeof item === "object" && item !== null ? item.URI : undefined;
  if (!isContentAddressed(uri)) {
    console.error(droppedUriLine(uri));
    return null;
  }
  return {
    ...(await loadEvidenceContent(config, uri as string)),
    submittedAt: item.creationTime,
    submittedBy: item.sender,
  };
}

/** Master's GET of one content-addressed evidence file: its PoH-normalised JSON, or the error text. */
async function loadEvidenceContent(
  config: CourtConfig,
  uri: string,
): Promise<{ evidenceJSON: unknown } | { error: string }> {
  // Outside master's catch: a config without a gateway rejects the list instead of turning every item into an error.
  const url = toHttpUrl(config, uri) as string;
  try {
    const { status, data } = await fetchFile(url);
    if (status !== 200) throw new Error(`HTTP Error: Unable to fetch file at ${url}. Returned status code ${status}`);
    return { evidenceJSON: normalizeEvidenceJSON(data) };
  } catch (error) {
    // The URI is correct, but the request failed.
    return { error: `${(error as Error).message}. Requested URI: ${url}` };
  }
}

/** One item of loadBoundEvidence, with master's item fields (evidenceJSON or error, submittedAt, submittedBy). */
export type EvidenceItem = ({ readonly evidenceJSON: unknown } | { readonly error: string }) & {
  /** The matching subgraph row's creationTime as given; undefined for a chain item no row matches. */
  readonly submittedAt: string | undefined;
  /** The matching row's sender as given, else the log's `_party` in lowercase hex (the subgraph's form). */
  readonly submittedBy: string;
  /** false: a chain item no subgraph row matches (kept and marked, rule 7). */
  readonly hasSubgraphRow: boolean;
  /** The Evidence log (bound list only). */
  readonly log?: LogPosition;
};

/**
 * Rows of a full first page of the display subgraph's evidence list (graph-node's default page size; the production
 * value is not verified): an unverifiable list of this many rows is marked possibly incomplete.
 */
const SUBGRAPH_FIRST_PAGE = 100;

export interface BoundEvidenceLoad {
  /** bound: Evidence logs of the bound group; unverifiable: master's subgraph list (loadEvidence). */
  readonly status: "bound" | "unverifiable";
  readonly reason?: UnverifiableReason;
  readonly items: readonly EvidenceItem[];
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
   * Unverifiable only: the list may lack items, because a chain read of the dispute hit the provider's range limit in
   * this page session or the subgraph answered a full first page. Absent otherwise.
   */
  readonly possiblyIncomplete?: true;
}

/**
 * The case page's evidence list bound on chain (C3, rule 7). One filtered eth_getLogs per attempt, at most 2 attempts
 * per page session (core/binding.ts), plus master's one subgraph request. Rejects when the configuration cannot load
 * one, or, unverifiable, when master's list cannot be read either (as loadEvidence rejects).
 */
export async function loadBoundEvidence(
  config: CourtConfig,
  session: CaseFileSession,
  chainId: CourtChainId,
  disputeId: bigint,
  dispute: Pick<Dispute, "arbitrated" | "ruled">,
): Promise<BoundEvidenceLoad> {
  if (typeof disputeId !== "bigint" || disputeId < 0n) throw new Error("The dispute id is not a non-negative integer");
  const arbitrator = contractAddress(config, chainId, "klerosLiquid");
  readRpcUrl(config, chainId);
  if (!config.ipfsGateway) throw new Error("No IPFS gateway configured");
  let facts: DisputeLogFacts | undefined = dispute.ruled
    ? cachedEntry(session, chainId, arbitrator, disputeId, dispute.arbitrated)?.facts
    : undefined;
  let ignoredLogs = 0;
  let reason: UnverifiableReason | undefined;
  if (facts === undefined) {
    const binding = await readBinding(config, session, chainId, disputeId, dispute.arbitrated, "page");
    ignoredLogs = binding.ignoredLogs;
    if (binding.ok) facts = binding.facts;
    // Rule 4: the Dispute log binds the evidence group; the case file is not bound.
    else if (binding.reason === "no-metaevidence-before") facts = binding.disputeLogFacts;
    else reason = binding.reason;
  }
  const rangeLimited = () => rangeLimitSeen(session, chainId, arbitrator, disputeId, dispute.arbitrated);
  if (facts === undefined) {
    const list = await readEvidenceList(config, chainId, disputeId);
    return unverifiableList(reason, rangeLimited(), ignoredLogs, list.length, await loadListedFiles(config, list));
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
    return unverifiableList(
      read.reason,
      rangeLimited(),
      ignoredLogs,
      rows.list.length,
      await loadListedFiles(config, rows.list),
      facts,
    );
  }
  const list = "list" in rows ? rows.list : [];
  const { matches, rowsWithoutLog } = matchRows(read.logs, list);
  const items = await mapInFlight(read.logs, (log, i) => loadLoggedFile(config, log, matches[i]));
  return {
    status: "bound",
    items: items.filter((item) => item !== null),
    evidenceGroupId: facts.disputeLog.evidenceGroupId,
    rowsWithoutLog,
    logsWithoutRow: matches.filter((row) => row === undefined).length,
    ignoredLogs: ignoredLogs + read.ignoredLogs,
    ...("error" in rows ? { subgraphError: (rows.error as Error).message } : {}),
  };
}

/**
 * `rows`: the subgraph rows the list came from, counted before URIs that are not content-addressed are dropped.
 * `rangeLimited`: a read of the dispute hit the provider's range limit earlier in this page session.
 */
function unverifiableList(
  reason: UnverifiableReason | undefined,
  rangeLimited: boolean,
  ignoredLogs: number,
  rows: number,
  files: readonly EvidenceFile[],
  facts?: DisputeLogFacts,
): BoundEvidenceLoad {
  return {
    status: "unverifiable",
    reason,
    items: files.map((file) => ({ ...file, hasSubgraphRow: true })),
    ...(facts === undefined ? {} : { evidenceGroupId: facts.disputeLog.evidenceGroupId }),
    rowsWithoutLog: [],
    logsWithoutRow: 0,
    ignoredLogs,
    ...(reason === "range-error" || rangeLimited || rows >= SUBGRAPH_FIRST_PAGE
      ? { possiblyIncomplete: true as const }
      : {}),
  };
}

/** Pairs each log with an unused row of the same URI and sender (any letter case); the rest of the rows are left. */
function matchRows(
  logs: readonly EvidenceLog[],
  rows: readonly EvidenceListItem[],
): { matches: (EvidenceListItem | undefined)[]; rowsWithoutLog: unknown[] } {
  const pool = new Map<string, EvidenceListItem[]>();
  rows.forEach((row) => {
    const key = rowKey(row);
    if (key === undefined) return;
    const same = pool.get(key);
    if (same === undefined) pool.set(key, [row]);
    else same.push(row);
  });
  const used = new Set<EvidenceListItem>();
  const matches = logs.map((log) => {
    const row = pool.get(`${log.uri}\n${log.party.toLowerCase()}`)?.shift();
    if (row !== undefined) used.add(row);
    return row;
  });
  return { matches, rowsWithoutLog: rows.filter((row) => !used.has(row)) };
}

function rowKey(row: unknown): string | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const { URI, sender } = row as Record<string, unknown>;
  return typeof URI === "string" && typeof sender === "string" ? `${URI}\n${sender.toLowerCase()}` : undefined;
}

async function loadLoggedFile(
  config: CourtConfig,
  log: EvidenceLog,
  row: EvidenceListItem | undefined,
): Promise<EvidenceItem | null> {
  if (!isContentAddressed(log.uri)) {
    console.error(droppedUriLine(log.uri));
    return null;
  }
  return {
    ...(await loadEvidenceContent(config, log.uri)),
    submittedAt: row?.creationTime,
    submittedBy: row === undefined ? log.party : row.sender,
    hasSubgraphRow: row !== undefined,
    log: { blockNumber: log.blockNumber, logIndex: log.logIndex, transactionHash: log.transactionHash },
  };
}

/**
 * Master's console line for a dropped URI. Master builds it inside its catch, so a URI that cannot be turned into text
 * (an object whose toString is not a function) logs the TypeError's message instead and the row is still dropped; the
 * other rows load.
 */
function droppedUriLine(uri: unknown): string {
  try {
    return `Evidence URI is not content-addressed: ${uri}`;
  } catch (error) {
    return (error as Error).message;
  }
}

/**
 * Master's normalizeEvidenceJSON (dataloader.js:412-422): many PoH cases put the attached file's URI in `evidence`
 * instead of `fileURI`, so an object with no truthy `fileURI` and a truthy `evidence` gets `evidence` copied into
 * `fileURI` (on a copy). Arrays and non-objects pass through unchanged.
 */
function normalizeEvidenceJSON(json: unknown): unknown {
  if (!json || typeof json !== "object" || Array.isArray(json)) return json;
  const normalized: Record<string, unknown> = { ...json };
  if (!normalized.fileURI && normalized.evidence) normalized.fileURI = normalized.evidence;
  return normalized;
}
