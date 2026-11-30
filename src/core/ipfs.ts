import type { CourtConfig } from "./config.ts";

/**
 * IPFS URIs and link safety, as master's src/utils/ipfs.js and src/utils/urlValidation.js (spec 02.2), plus the
 * gateway GET master does with axios.get. Rule T33#1, binding: a URI whose path after the CID holds a dot-segment
 * (literal, `%2e`-encoded, or formed by `%2f`) is not content-addressed (see isContentAddressed). The gateway is
 * CourtConfig ipfsGateway (master's constant IPFS_GATEWAY is the app's value, set in src/env.ts); core never falls back
 * to it, so a config without one (a lab run) cannot reach the production gateway by accident.
 *
 * Exports and the screens that use them (spec):
 * - DEFAULT_IPFS_GATEWAY: src/env.ts courtConfig (the app's gateway, master's value).
 * - toHttpUrl: the evidence card attachment href and its "flagged as unsafe" tooltip (06.7, 06.8), the case file
 *   attachment (06.5), the evidence display URL and "Go to the Arbitrable Application" link (06.6, 02.2); loadPolicy
 *   and loadEvidence here; later the case file and dynamic script GETs (02.3.3, 02.3.4).
 * - isContentAddressed: the attachment enable rule (06.7, with isSafeNavigationUrl); loadPolicy (05.6) and
 *   loadEvidence (06.8) here; later the case file and dynamic script URI checks (02.3.3, 02.3.4).
 * - isSafeNavigationUrl: the attachment enable rule (06.7); the evidence display iframe and arbitrable link (06.6, 02.2).
 * - fetchFile, GatewayFile: loadPolicy and loadEvidence here; the case file service and gateway GETs (core/casefile.ts,
 *   02.3.3); later the dynamic script GET (02.3.4).
 * - toIpfsPath: the pointer comparison of core/casefile.ts (S-B-bind, 02.3.3).
 */

/** Master's IPFS_GATEWAY (src/utils/ipfs.js:1): the app's CourtConfig ipfsGateway. */
export const DEFAULT_IPFS_GATEWAY = "https://cdn.kleros.link";

/** Master's CID shape check (src/utils/ipfs.js:4): CIDv0, or CIDv1 in base32, then the end or one of / ? #. */
const CID_REGEX = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})([/?#]|$)/;

/** Master's toIpfsPath (src/utils/ipfs.js:7-11): strips the common IPFS URI prefixes, leaving the CID or CID/path. */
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
 * Master's toHttpUrl (src/utils/ipfs.js:15-19): undefined for a non-string or blank URI; a trimmed absolute http(s)
 * URL unchanged (only lowercase `http://` / `https://` count, as on master); anything else becomes
 * `<gateway>/ipfs/<path>`, content-addressed or not. Throws only when it needs the gateway and the config has none.
 */
export function toHttpUrl(config: CourtConfig, uri: unknown): string | undefined {
  if (typeof uri !== "string" || uri.trim() === "") return undefined;
  if (/^https?:\/\//.test(uri.trim())) return uri.trim();
  return `${ipfsGateway(config)}/ipfs/${toIpfsPath(uri)}`;
}

/**
 * Master's isContentAddressed (src/utils/ipfs.js:22): the IPFS path starts with a CID (02.2); and, by T33#1, no
 * segment of the path after the CID is a dot-segment, literal, `%2e`-encoded (any case) or formed by `%2f` (any
 * case); see hasDotSegment.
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
 * Master's isSafeNavigationUrl (src/utils/urlValidation.js:1-13): true only for a string that parses (trimmed) as a
 * URL with protocol `https:`; javascript:, data:, http:, file: and unparsable values are refused.
 */
export function isSafeNavigationUrl(url: unknown): boolean {
  if (!url || typeof url !== "string") return false;
  try {
    return new URL(url.trim()).protocol === "https:";
  } catch {
    return false;
  }
}

/** What fetchFile returns: master's `res.status` and `res.data`. */
export interface GatewayFile {
  readonly status: number;
  readonly data: unknown;
}

/** axios's default Accept header (axios 1.5.1 lib/defaults/index.js:149), which master's axios.get sends. */
const AXIOS_ACCEPT = "application/json, text/plain, */*";

/**
 * A GET as master's axios.get does it (axios 1.5.1, master's lockfile; browser XHR adapter, default config), with
 * fetch: same Accept header; resolves for any 2xx (master's callers then refuse anything but 200); rejects with axios's
 * texts, `Request failed with status code <n>` for any other status (lib/core/settle.js:19-20) and `Network Error`
 * when the request or the body download fails (lib/adapters/xhr.js:163); no timeout (axios's default 0). The body is
 * decoded as XHR's responseText decodes it (see decodeLikeXhr) and parsed as JSON whatever its content type; a body
 * that is not JSON comes back as the string itself, an empty body as "" (lib/defaults/index.js:102-121, transitional
 * silentJSONParsing and forcedJSONParsing).
 */
export async function fetchFile(url: string): Promise<GatewayFile> {
  let status: number;
  let contentType: string | null;
  let bytes: Uint8Array;
  try {
    const response = await fetch(url, { headers: { Accept: AXIOS_ACCEPT } });
    status = response.status;
    contentType = response.headers.get("Content-Type");
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new Error("Network Error");
  }
  if (status < 200 || status >= 300) throw new Error(`Request failed with status code ${status}`);
  return { status, data: parseLikeAxios(decodeLikeXhr(bytes, contentType)) };
}

/**
 * Master passes no responseType, so axios leaves XHR's empty and reads responseText (lib/adapters/xhr.js:52, 101-102,
 * 215-217), which the XMLHttpRequest standard decodes ("text response", then the Encoding standard's decode): a
 * byte-order mark (UTF-8, UTF-16LE, UTF-16BE) wins, else the Content-Type charset when it names an encoding, else
 * UTF-8; invalid bytes become U+FFFD. fetch's text() is UTF-8 only, so a UTF-16 file master parses would come back
 * as a broken string. Not ported: XHR's XML rule (an XML Content-Type, or none, without a charset reads the XML
 * declaration's encoding), which only changes the text of a body that starts with such a declaration and is not JSON
 * either way; and the charset labels of the replacement encoding (iso-2022-kr and the like, only a gateway header can
 * carry them), which turn any body into U+FFFD on master and are read here as UTF-8.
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
  if (!text) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
