import type { CourtConfig } from "./config.ts";

/**
 * IPFS URIs and link safety (spec 02.2), as the previous app has them, plus the gateway GET as the previous app's
 * axios.get does it. Rule T33#1, binding: a URI whose path after the CID holds a dot-segment (literal, `%2e`-encoded,
 * or formed by `%2f`) is not content-addressed (see isContentAddressed). The gateway is CourtConfig ipfsGateway (the
 * app's value, set in src/env.ts); core never falls back to it, so a config without one (a lab run) cannot reach the
 * production gateway by accident.
 *
 * Exports and the screens that use them:
 * - DEFAULT_IPFS_GATEWAY: src/env.ts courtConfig (the app's gateway).
 * - toHttpUrl: the evidence card attachment href and its "flagged as unsafe" tooltip (06.7, 06.8), the case file
 *   attachment (06.5), the evidence display URL and "Go to the Arbitrable Application" link (06.6, 02.2);
 *   core/policy.ts loadPolicy, core/evidence.ts loadEvidence, the case file GET (core/casefile.ts, 02.3.3) and the
 *   reward snapshot files (core/claims.ts, core/apy.ts); later the dynamic script GET (02.3.4).
 * - isContentAddressed: the attachment enable rule (06.7, with isSafeNavigationUrl); loadPolicy (05.6), loadEvidence
 *   (06.8), the case file and dynamic script URI checks (core/casefile.ts, 02.3.3, 02.3.4) and the Courts card's policy
 *   check (core/dashboard.ts).
 * - isSafeNavigationUrl: the attachment enable rule (06.7); the evidence display iframe and arbitrable link (06.6,
 *   02.2).
 * - fetchFile, GatewayFile, MAX_FILE_BYTES: core/policy.ts's loadPolicy; the case file service and gateway GETs
 *   (core/casefile.ts, 02.3.3); later the dynamic script GET (02.3.4).
 * - fetchFileText, FetchFileOptions, parseJsonLikeAxios: the evidence file GETs (core/evidence.ts), with their own cap
 *   and timeout.
 * - AXIOS_ACCEPT, readCapped, and parseJsonLikeAxios again: core/atlas.ts's request header, its bounded read of a
 *   reply and the reply's parse.
 * - isFileTooLarge: the case file GET's stop on a file above the cap (core/casefile.ts); the evidence too-large item
 *   (core/evidence.ts).
 * - toIpfsPath: the pointer comparison of core/casefile.ts (S-B-bind, 02.3.3).
 */

/** The app's CourtConfig ipfsGateway. */
export const DEFAULT_IPFS_GATEWAY = "https://cdn.kleros.link";

/** The CID shape check: CIDv0, or CIDv1 in base32, then the end or one of / ? #. */
const CID_REGEX = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})([/?#]|$)/;

/** Strips the common IPFS URI prefixes, leaving the CID or CID/path. */
export function toIpfsPath(uri: string): string {
  return uri
    .trim()
    .replace(/^(?:ipfs:|fs:)\/*/, "")
    .replace(/^\/?(?:ipfs\/)?/, "");
}

function ipfsGateway(config: CourtConfig): string {
  if (!config.ipfsGateway) throw new Error("No IPFS gateway configured");
  return config.ipfsGateway;
}

/**
 * Undefined for a non-string or blank URI; a trimmed absolute http(s) URL unchanged (only lowercase `http://` /
 * `https://` count, as in the previous app); anything else becomes `<gateway>/ipfs/<path>`, content-addressed or not.
 * Throws only when it needs the gateway and the config has none.
 */
export function toHttpUrl(config: CourtConfig, uri: unknown): string | undefined {
  if (typeof uri !== "string" || uri.trim() === "") return undefined;
  if (/^https?:\/\//.test(uri.trim())) return uri.trim();
  return `${ipfsGateway(config)}/ipfs/${toIpfsPath(uri)}`;
}

/**
 * The IPFS path starts with a CID (02.2), as in the previous app; and, by T33#1, no segment of the path after the CID
 * is a dot-segment, literal, `%2e`-encoded (any case) or formed by `%2f` (any case); see hasDotSegment.
 */
export function isContentAddressed(uri: unknown): boolean {
  if (typeof uri !== "string") return false;
  const path = toIpfsPath(uri);
  return CID_REGEX.test(path) && !hasDotSegment(path);
}

/**
 * T33#1: whether a segment of this IPFS path is a dot-segment, `.` or `..`, where `%2e` in any case stands for a dot.
 * Segments are separated by `/`, by `\` (the WHATWG URL parser reads it as `/` in https URLs), and by `%2f` in any case
 * (T33#1). Like the WHATWG URL parser, it drops every tab, LF and CR and the trailing C0
 * controls and spaces, and ends the path at the first `?` or `#`. Deliberately not refused: `%5c` (any case), `%252e`
 * and `..;`, which are neither a separator nor a dot-segment under this rule.
 * The CID segment itself never matches.
 */
function hasDotSegment(ipfsPath: string): boolean {
  let path = ipfsPath.replace(/[\t\n\r]/g, "");
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) <= 0x20) end--;
  path = path.slice(0, end).split(/[?#]/, 1)[0] ?? "";
  return path.split(/[/\\]|%2f/i).some((segment) => {
    const dots = segment.replace(/%2e/gi, ".");
    return dots === "." || dots === "..";
  });
}

/**
 * True only for a string that parses (trimmed) as a URL with protocol `https:`; javascript:, data:, http:, file: and
 * unparsable values are refused.
 */
export function isSafeNavigationUrl(url: unknown): boolean {
  if (!url || typeof url !== "string") return false;
  try {
    return new URL(url.trim()).protocol === "https:";
  } catch {
    return false;
  }
}

/** What fetchFile returns: axios's `res.status` and `res.data`. */
export interface GatewayFile {
  readonly status: number;
  readonly data: unknown;
}

/**
 * T22#2: the largest body fetchFile accepts (24 MiB). At least 10x the largest real file a case-file load
 * fetched (2,097,849 bytes as a CAR, a dynamic script bundle; the case files, policies and evidence files were
 * smaller); the largest real IPFS object of any kind seen is 12,049,342 bytes.
 */
export const MAX_FILE_BYTES = 24 * 1024 * 1024;

/** axios's default Accept header (axios 1.5.1 lib/defaults/index.js:149), which the previous app's axios.get sends. */
export const AXIOS_ACCEPT = "application/json, text/plain, */*";

/** Opt-in limits of one fetchFile call (core/evidence.ts); without them a call is as described at fetchFile. */
export interface FetchFileOptions {
  /**
   * The largest 2xx body accepted, instead of MAX_FILE_BYTES: a 2xx answer declaring a longer Content-Length is
   * refused before its body is read, and the reader cancels after the first chunk that crosses this. A body of any
   * other status keeps MAX_FILE_BYTES.
   */
  readonly maxBytes?: number;
  /** Passed to fetch, so aborting it ends the request and the body download (a `Network Error`). */
  readonly signal?: AbortSignal;
}

/**
 * A GET as the previous app's axios.get does it (axios 1.5.1, browser XHR adapter, default config), with fetch: same
 * Accept header; resolves for any 2xx (a caller can refuse anything but 200); rejects with axios's texts, `Request
 * failed with status code <n>` for any other status (lib/core/settle.js:19-20) and `Network Error` when the request or
 * the body download fails (lib/adapters/xhr.js:163); no timeout (axios's default 0). The body is decoded as XHR's
 * responseText decodes it (see decodeLikeXhr) and parsed as JSON whatever its content type; a body that is not JSON
 * comes back as the string itself, an empty body as "" (lib/defaults/index.js:102-121, transitional silentJSONParsing
 * and forcedJSONParsing). T22#2: a body longer than MAX_FILE_BYTES (or options.maxBytes for a 2xx body) rejects with
 * `File larger than <cap> bytes`; the download is cancelled no later than the first chunk that crosses the cap, and
 * the body is discarded. A 2xx size error is marked for isFileTooLarge.
 */
export async function fetchFile(url: string, options: FetchFileOptions = {}): Promise<GatewayFile> {
  const { status, text } = await fetchFileText(url, options);
  return { status, data: parseLikeAxios(text) };
}

/** fetchFile without the JSON step: the status and the body decoded as XHR's responseText (decodeLikeXhr). */
export async function fetchFileText(
  url: string,
  options: FetchFileOptions = {},
): Promise<{ readonly status: number; readonly text: string }> {
  let status: number;
  let contentType: string | null;
  let limit = MAX_FILE_BYTES;
  let bytes: Uint8Array | undefined;
  try {
    const init = { headers: { Accept: AXIOS_ACCEPT } };
    const response = await fetch(url, options.signal === undefined ? init : { ...init, signal: options.signal });
    status = response.status;
    contentType = response.headers.get("Content-Type");
    const capped = status >= 200 && status < 300 && options.maxBytes !== undefined;
    if (capped) limit = options.maxBytes as number;
    bytes = capped && declaredLength(response) > limit ? await refuse(response) : await readCapped(response, limit);
  } catch {
    throw new Error("Network Error");
  }
  const ok = status >= 200 && status < 300;
  if (bytes === undefined) {
    const error = new Error(`File larger than ${limit} bytes`);
    if (ok) tooLarge.add(error);
    throw error;
  }
  if (!ok) throw new Error(`Request failed with status code ${status}`);
  return { status, text: decodeLikeXhr(bytes, contentType) };
}

/** The Content-Length header as a number of bytes; 0 when absent or not 1 to 16 decimal digits. */
function declaredLength(response: Response): number {
  const value = response.headers.get("Content-Length")?.trim() ?? "";
  return /^\d{1,16}$/.test(value) ? Number(value) : 0;
}

/** Cancels the body unread: undefined, the size outcome. */
async function refuse(response: Response): Promise<undefined> {
  await response.body?.cancel().catch(() => undefined);
  return undefined;
}

/** The size errors of 2xx bodies (a plain Error, same message as the others; the set only marks it). */
const tooLarge = new WeakSet<Error>();

/**
 * Whether fetchFile rejected with the size error of a 2xx body. The content-addressed file GETs (core/casefile.ts,
 * core/evidence.ts) take it as final, since the same address gives the same bytes again. A size error with another
 * status is a failed request like any other (false).
 */
export function isFileTooLarge(error: unknown): boolean {
  return error instanceof Error && tooLarge.has(error);
}

/** The body's bytes, or undefined (download cancelled) once it holds more than `limit` bytes. */
export async function readCapped(response: Response, limit: number): Promise<Uint8Array | undefined> {
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * The previous app passes no responseType, so axios leaves XHR's empty and reads responseText (lib/adapters/xhr.js:52,
 * 101-102, 215-217), which the XMLHttpRequest standard decodes ("text response", then the Encoding standard's decode):
 * a byte-order mark (UTF-8, UTF-16LE, UTF-16BE) wins, else the Content-Type charset when it names an encoding, else
 * UTF-8; invalid bytes become U+FFFD. fetch's text() is UTF-8 only, so a UTF-16 file the previous app parses would come
 * back as a broken string. Left out: XHR's XML rule (an XML Content-Type, or none, without a charset reads the XML
 * declaration's encoding), which only changes the text of a body that starts with such a declaration and is not JSON
 * either way; and the charset labels of the replacement encoding (iso-2022-kr and the like, only a gateway header can
 * carry them), read here as UTF-8.
 */
function decodeLikeXhr(bytes: Uint8Array, contentType: string | null): string {
  return new TextDecoder(bomEncoding(bytes) ?? declaredEncoding(contentType)).decode(bytes);
}

function bomEncoding(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  return undefined;
}

/** The first `charset` parameter of the Content-Type, quoted or not, if TextDecoder knows the label; else UTF-8. */
function declaredEncoding(contentType: string | null): string {
  const match = /;[\t\n\r ]*charset=(?:"([^"]*)"?|([^;]*))/i.exec(contentType ?? "");
  try {
    return new TextDecoder(match?.[1] ?? match?.[2]).encoding;
  } catch {
    return "utf-8";
  }
}

function parseLikeAxios(text: string): unknown {
  const parsed = parseJsonLikeAxios(text);
  return parsed === undefined ? text : parsed.json;
}

/**
 * axios's parsing (parseLikeAxios) with its outcome: the JSON value, or undefined when axios keeps the text (an empty
 * body, which it never parses, or a body that is not JSON).
 */
export function parseJsonLikeAxios(text: string): { readonly json: unknown } | undefined {
  if (!text) return undefined;
  try {
    return { json: JSON.parse(text) };
  } catch {
    return undefined;
  }
}
