/** The Kleros origins a link that leaves the court is judged by, which the page gives (routing's lists). */
export interface KlerosOrigins {
  /** Kleros sites (https origins): open with no warning. */
  readonly sites: readonly string[];
  /** Kleros file servers (https origins): open with no warning only when the file is not a page. */
  readonly fileServers: readonly string[];
}

/** Why a link warns first: another site, an email address, a phone number, or a file-server file that may be a page. */
export type LeavingWarning = "site" | "mail" | "phone" | "file-page" | "file-unchecked";

/**
 * How a link that leaves the court opens (its address as linkTarget parsed it):
 * - `open`: a Kleros site, in a new tab with no warning;
 * - `check`: a file on a Kleros file server: in a new tab with no warning when the server's answer for that exact address
 *   says it is no page, else after the warning;
 * - `warn`: after the warning, for every other address: http on any host, mailto, tel and every other https origin.
 * An address matches a site or file server only when it has no user part and its https origin (host and port) equals a
 * listed origin exactly: a look-alike host, another port or a trailing dot makes another origin.
 */
export type LeavingRoute =
  | { readonly kind: "open" }
  | { readonly kind: "check" }
  | { readonly kind: "warn"; readonly warning: "site" | "mail" | "phone" };

const originOf = (origin: string) => new URL(origin).origin;

export function leavingRoute(href: string, origins: KlerosOrigins): LeavingRoute {
  const url = new URL(href);
  if (url.protocol === "mailto:") return { kind: "warn", warning: "mail" };
  if (url.protocol === "tel:") return { kind: "warn", warning: "phone" };
  if (url.protocol === "https:" && url.username === "" && url.password === "") {
    if (origins.sites.some((site) => originOf(site) === url.origin)) return { kind: "open" };
    if (origins.fileServers.some((server) => originOf(server) === url.origin)) return { kind: "check" };
  }
  return { kind: "warn", warning: "site" };
}

/**
 * An address as the warning shows it, in three parts whose text together is the address exactly: where it goes (the
 * host and port of a web address, the address or number after mailto: or tel:) between what comes before and after.
 */
export function addressParts(href: string): {
  readonly before: string;
  readonly where: string;
  readonly after: string;
} {
  const url = new URL(href);
  if (url.protocol === "mailto:" || url.protocol === "tel:") {
    const end = href.indexOf("?");
    const stop = end === -1 ? href.length : end;
    return { before: url.protocol, where: href.slice(url.protocol.length, stop), after: href.slice(stop) };
  }
  // A web address serializes as scheme://[user[:password]@]host[:port]path...: the host starts after the user part.
  const password = url.password === "" ? "" : `:${url.password}`;
  const userInfo = `${url.username}${password}`;
  const user = userInfo === "" ? "" : `${userInfo}@`;
  const start = url.protocol.length + 2 + user.length;
  const stop = start + url.host.length;
  return { before: href.slice(0, start), where: href.slice(start, stop), after: href.slice(stop) };
}
