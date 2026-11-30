import type { CourtChainId } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import { fetchFile, isContentAddressed, toHttpUrl } from "./ipfs.ts";
import { readEvidenceList, type EvidenceListItem } from "./subgraph.ts";

/**
 * A dispute's evidence files: master's evidenceFetcher (src/bootstrap/dataloader.js:412-483, spec 02.6, 06.8) over the
 * display subgraph's list (readEvidenceList, core/subgraph.ts). Same per-item results as master: a URI that is not
 * content-addressed (core/ipfs.ts, T33#1 included) is dropped with a console error, not listed and not counted
 * [quirk:DATA-Q16]; a failed GET is an error item; otherwise the file's JSON, PoH-normalised. Files are fetched all at
 * once and the list keeps the subgraph's order; no sort (the timeline sorts, 06.8.3), no timeout, retry or cache: SWR's
 * retries and focus refetch on master are the page hook's. The evidence JSON is not schema-checked (outside C3).
 *
 * Exports and the screens that use them (spec):
 * - loadEvidence: the case page Evidence card: its count, the evidence timeline, evidence cards and `Error Loading
 *   Evidence` cards (06.8).
 * - EvidenceFile: its items.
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
  const list = await readEvidenceList(config, chainId, disputeId);
  const files = await Promise.all(list.map((item) => loadEvidenceFile(config, item)));
  return files.filter((file) => file !== null);
}

async function loadEvidenceFile(config: CourtConfig, item: EvidenceListItem): Promise<EvidenceFile | null> {
  // Master reads the row's URI unchecked inside its catch, so a row that is not an object is dropped as well.
  const uri: unknown = typeof item === "object" && item !== null ? item.URI : undefined;
  if (!isContentAddressed(uri)) {
    console.error(droppedUriLine(uri));
    return null;
  }
  // Outside master's catch: a config without a gateway rejects the list instead of turning every item into an error.
  const url = toHttpUrl(config, uri) as string;
  const submitted = { submittedAt: item.creationTime, submittedBy: item.sender };
  try {
    const { status, data } = await fetchFile(url);
    if (status !== 200) throw new Error(`HTTP Error: Unable to fetch file at ${url}. Returned status code ${status}`);
    return { evidenceJSON: normalizeEvidenceJSON(data), ...submitted };
  } catch (error) {
    // The URI is correct, but the request failed.
    return { error: `${(error as Error).message}. Requested URI: ${url}`, ...submitted };
  }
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
