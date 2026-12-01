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
 * - fetchFile, GatewayFile, MAX_FILE_BYTES: the case file service GET (core/casefile.ts, 02.3.3); later the dynamic
 *   script GET (02.3.4).
 * - fetchConfirmedFile: the gateway file GETs of core/policy.ts's loadPolicy, the case file
 *   (core/casefile.ts, 02.3.3) and the evidence files (core/evidence.ts, with their own cap and timeout); D-58.
 * - parseJsonLikeAxios: the evidence file parse (core/evidence.ts).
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

/** Options of one gateway GET (fetchConfirmedFile). */
interface FetchFileOptions {
  /**
   * The largest 2xx body accepted, instead of MAX_FILE_BYTES: a 2xx answer declaring a longer Content-Length is
   * refused before its body is read, and the reader cancels after the first chunk that crosses this. A body of any
   * other status keeps MAX_FILE_BYTES.
   */
  readonly maxBytes?: number;
  /** Passed to fetch, so aborting it ends the request and the body download (a `Network Error`). */
  readonly signal?: AbortSignal;
  /**
   * fetch's cache mode 'reload' (D-58): the browser downloads the file again instead of using a stored copy, and
   * stores the new answer in its place. Absent: the init has no `cache` key, so the browser's default mode applies.
   */
  readonly cache?: "reload";
}

/**
 * A GET as the previous app's axios.get does it (axios 1.5.1, browser XHR adapter, default config), with fetch: same
 * Accept header; resolves for any 2xx (a caller can refuse anything but 200); rejects with axios's texts, `Request
 * failed with status code <n>` for any other status (lib/core/settle.js:19-20) and `Network Error` when the request or
 * the body download fails (lib/adapters/xhr.js:163); no timeout (axios's default 0). The body is decoded as XHR's
 * responseText decodes it (see decodeLikeXhr) and parsed as JSON whatever its content type; a body that is not JSON
 * comes back as the string itself, an empty body as "" (lib/defaults/index.js:102-121, transitional silentJSONParsing
 * and forcedJSONParsing). T22#2: a body longer than MAX_FILE_BYTES rejects with `File larger than <cap> bytes`; the
 * download is cancelled no later than the first chunk that crosses the cap, and the body is discarded. A 2xx size
 * error is marked for isFileTooLarge.
 */
export async function fetchFile(url: string): Promise<GatewayFile> {
  const { status, data } = downloaded(await readFile(url, {}));
  return { status, data };
}

/** One answer as fetchFile reads it, before decoding: the raw body bytes and the headers the steps after it need. */
interface RawFile {
  readonly status: number;
  readonly bytes: Uint8Array;
  readonly contentType: string | null;
  /** The declared Content-Length (declaredLength's rule; 0 when none). */
  readonly declared: number;
}

/** The GET described at fetchFile, with `options`, and its rejections, without the decoding. */
async function readFile(url: string, options: FetchFileOptions): Promise<RawFile> {
  let status: number;
  let contentType: string | null;
  let declared: number;
  let limit = MAX_FILE_BYTES;
  let bytes: Uint8Array | undefined;
  try {
    const response = await fetch(url, {
      headers: { Accept: AXIOS_ACCEPT },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.cache === undefined ? {} : { cache: options.cache }),
    });
    status = response.status;
    contentType = response.headers.get("Content-Type");
    declared = declaredLength(response);
    const capped = status >= 200 && status < 300 && options.maxBytes !== undefined;
    if (capped) limit = options.maxBytes as number;
    bytes = capped && declared > limit ? await refuse(response) : await readCapped(response, limit);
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
  return { status, bytes, contentType, declared };
}

/** One downloaded body as a loader judges it: its status, its text (decodeLikeXhr) and fetchFile's parse of it. */
interface DownloadedFile {
  readonly status: number;
  readonly text: string;
  readonly data: unknown;
}

/** A loader's verdict on one body: its result, and whether that result is an invalid verdict drawn from the bytes. */
interface FileVerdict<T> {
  readonly value: T;
  readonly invalid: boolean;
}

/** fetchConfirmedFile's options: download 1's, which download 2 shares except for its cache mode and signal. */
interface ConfirmOptions extends FetchFileOptions {
  /**
   * Download 2's own signal, made as it starts (a bound that starts with it); a throw skips download 2 and rejects
   * the call. Absent: download 2 takes `signal`.
   */
  readonly confirmSignal?: () => AbortSignal;
}

/**
 * D-58: a gateway file whose bytes the loader judges invalid is downloaded once more before that verdict stands. A
 * browser can hand over a cut body as complete and keep it in its cache; 'reload' downloads the file again and
 * replaces that copy.
 *
 * Download 1 is the GET described at fetchFile, with `options`, and `judge` gives the loader's verdict on its body
 * (its status rule included: a judge throws for a status it refuses). A body judged valid is the result. Otherwise
 * download 2 runs at once: the same URL, Accept header and byte cap, cache mode 'reload', `options.confirmSignal`'s signal or else
 * `options.signal`. Its rejections and its judge's throws are the call's, as a first download's would be (a 2xx over
 * the cap included: isFileTooLarge, no third download). Its body is judged as a first one, under its own Content-Type:
 * judged valid, it is the result. Judged invalid, its verdict is the result only when both bodies are byte-for-byte
 * equal and neither answer declares a Content-Length larger than the bytes it delivered: a cut that delivered fewer
 * bytes than declared, or a body that changed, is a failed download, `Network Error`. Equality is on the raw bytes, as
 * decoding turns distinct invalid byte runs into the same U+FFFD. Known limit: a body cut at the same byte twice with
 * no declared length, or a short one, reads as equal bytes. At most two downloads per call.
 */
export async function fetchConfirmedFile<T>(
  url: string,
  options: ConfirmOptions,
  judge: (file: DownloadedFile) => FileVerdict<T> | Promise<FileVerdict<T>>,
): Promise<T> {
  const { confirmSignal, ...download } = options;
  const first = await readFile(url, download);
  const verdict = await judge(downloaded(first));
  if (!verdict.invalid) return verdict.value;
  const signal = confirmSignal === undefined ? download.signal : confirmSignal();
  const second = await readFile(url, { ...download, cache: "reload", ...(signal === undefined ? {} : { signal }) });
  const again = await judge(downloaded(second));
  if (!again.invalid) return again.value;
  if (sameBytes(first.bytes, second.bytes) && [first, second].every((file) => file.declared <= file.bytes.length))
    return again.value;
  throw new Error("Network Error");
}

function downloaded({ status, bytes, contentType }: RawFile): DownloadedFile {
  const text = decodeLikeXhr(bytes, contentType);
  return { status, text, data: parseLikeAxios(text) };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);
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
