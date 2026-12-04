// Test support only: addresses creator text (court policies, case descriptions) may hold, by what the court does with
// them. Hosts are on the reserved .invalid domain; the page itself is at PAGE_ORIGIN.

/** The page's origin in tests that pass it: https, as the court is served. */
export const PAGE_ORIGIN = "https://court.invalid";

/** A page address on PAGE_ORIGIN. */
export const PAGE_URL = `${PAGE_ORIGIN}/1/courts/join?court=3`;

/** Link addresses that are never links: their words show as text and nothing opens. */
export const REFUSED_LINKS: readonly string[] = [
  "javascript:alert(1)",
  "JavaScript:alert(1)",
  " javascript:alert(1)",
  "java\tscript:alert(1)",
  "data:text/html,<p>x</p>",
  "vbscript:msgbox(1)",
  "blob:https://court.invalid/0f3a",
  "file:///etc/hosts",
  "ftp://files.invalid/x", // NOSONAR: an ftp address the test proves is never a link
  "chrome://settings",
  "https://",
  // Paths of the court's origin that start with two slashes: as an address they would name another host.
  "https://court.invalid//site.invalid/x",
  "/.//site.invalid/x",
];

/** Link addresses that leave the court: the page's link policy opens them (directly, or after its warning). */
export const LEAVING_LINKS: readonly string[] = [
  "https://site.invalid/page",
  "http://site.invalid/page", // NOSONAR: an http address the test proves is handed to the leaving warning
  "http://court.invalid/1/courts", // NOSONAR: the court's host over http is another origin, so it warns too
  "//site.invalid/page",
  "mailto:someone@site.invalid",
  "tel:+10000000000",
];

/** Link addresses on the court's own origin: shown in the app, in the same tab. */
export const APP_LINKS: readonly { readonly href: string; readonly to: string }[] = [
  { href: "/1/courts", to: "/1/courts" },
  { href: "courts?court=5", to: "/1/courts/courts?court=5" },
  { href: "#rules", to: "/1/courts/join?court=3#rules" },
  { href: `${PAGE_ORIGIN}/100/cases/7`, to: "/100/cases/7" },
];

/** Picture addresses that never load: anything but an absolute https address. */
export const REFUSED_PICTURES: readonly string[] = [
  "http://site.invalid/a.png", // NOSONAR: an http picture the test proves is never requested
  "//site.invalid/a.png",
  "/a.png",
  "a.png",
  "data:image/png;base64,AAAA",
  "blob:https://court.invalid/0f3a",
  "javascript:alert(1)",
];

/**
 * Creator text with an address of each kind as written: an https one in a Markdown link, an http one, a mailto one and
 * a javascript: one.
 */
export const MIXED_ADDRESS_TEXT =
  "Read [the rules](https://site.invalid/rules), http://site.invalid/old, mailto:someone@site.invalid and javascript:alert(1)."; // NOSONAR: an http address the test proves stays a link under the leaving policy

/** The addresses of MIXED_ADDRESS_TEXT that are links that leave the court, in order (the javascript: one is text). */
export const MIXED_ADDRESS_LINKS: readonly string[] = [
  "https://site.invalid/rules",
  "http://site.invalid/old", // NOSONAR: the http address of MIXED_ADDRESS_TEXT, a link under the leaving policy
  "mailto:someone@site.invalid",
];

/** Kleros sites and file servers as the link policy's tests name them. */
export const TEST_KLEROS_ORIGINS = {
  sites: ["https://app.kleros.invalid", "https://other.kleros.invalid"],
  fileServers: ["https://files.kleros.invalid", "https://old-files.kleros.invalid"],
} as const;

/** TEST_KLEROS_ORIGINS' hosts over http: they warn as any other site. */
export const LISTED_HOSTS_OVER_HTTP: readonly string[] = [
  "http://app.kleros.invalid/x", // NOSONAR: an http address the test proves warns, though its host is a listed site
  "http://files.kleros.invalid/ipfs/Qm/terms.pdf", // NOSONAR: an http file-server address the test proves warns
];
