/**
 * Where a link written in creator text (a court policy, later a case description) goes, by the URL parser's reading of
 * it against the page's address:
 * - `app`: the court's own origin (a path, a relative path, a `#fragment`, or an http(s) address on the page's origin):
 *   shown in the app, in the same tab, through the router (`to` is the path, search and fragment);
 * - `leave`: an http or https address on another origin, a protocol-relative `//host`, mailto or tel: it leaves the
 *   court, so the page's link policy decides how it opens (`href` is the parsed address);
 * - `text`: every other scheme (javascript:, data:, vbscript:, blob:, file:, ...), a path of the court's origin that
 *   starts with two slashes, and anything the parser refuses: the link's words show as text and nothing opens.
 * The scheme is the parser's, never read from the text, so entity-encoded, mixed-case or space-padded schemes are judged
 * as the browser would open them.
 */
export type LinkTarget =
  | { readonly kind: "app"; readonly to: string }
  | { readonly kind: "leave"; readonly href: string }
  | { readonly kind: "text" };

/** The URL parser's reading of `text`, or undefined where it refuses it (new URL, so browsers without URL.parse work). */
function parseUrl(text: string, base?: URL): URL | undefined {
  try {
    return new URL(text, base);
  } catch {
    return undefined;
  }
}

const LEAVING_SCHEMES: ReadonlySet<string> = new Set(["mailto:", "tel:"]);
const WEB_SCHEMES: ReadonlySet<string> = new Set(["https:", "http:"]);

export function linkTarget(href: unknown, pageUrl: string): LinkTarget {
  if (typeof href !== "string" || href.trim() === "") return { kind: "text" };
  const page = parseUrl(pageUrl);
  const url = page === undefined ? undefined : parseUrl(href, page);
  if (page === undefined || url === undefined) return { kind: "text" };
  if (WEB_SCHEMES.has(url.protocol)) {
    if (url.origin !== page.origin) return { kind: "leave", href: url.href };
    // A path that starts with two slashes would read as another host where it is used as an address: it is no page.
    return url.pathname.startsWith("//")
      ? { kind: "text" }
      : { kind: "app", to: `${url.pathname}${url.search}${url.hash}` };
  }
  if (LEAVING_SCHEMES.has(url.protocol)) return { kind: "leave", href: url.href };
  return { kind: "text" };
}

/**
 * A picture's address when it may load: an absolute https address as written (the app's policy would also let the
 * page's own origin, data: and blob: pictures load, so the formatter refuses them itself). Undefined otherwise: the
 * picture shows its alt text and nothing is requested.
 */
export function pictureSource(src: unknown): string | undefined {
  if (typeof src !== "string") return undefined;
  const url = parseUrl(src);
  return url?.protocol === "https:" && /^\s*https:\/\//i.test(src) ? url.href : undefined;
}
