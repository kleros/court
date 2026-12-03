/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://court.invalid/1/courts/join?court=3"}
 */
import { describe, expect, it } from "vitest";
import { LISTED_HOSTS_OVER_HTTP, PAGE_URL, TEST_KLEROS_ORIGINS } from "../test/creatorLinks.ts";
import { addressParts, leavingRoute, type KlerosOrigins } from "./linkPolicy.ts";
import { linkTarget } from "./linkTarget.ts";

const ORIGINS: KlerosOrigins = TEST_KLEROS_ORIGINS;

/** What a link written in creator text does: text, in the app, or how it leaves (open, check, or which warning). */
function routeOf(written: string): string {
  const target = linkTarget(written, PAGE_URL);
  if (target.kind !== "leave") return target.kind;
  const route = leavingRoute(target.href, ORIGINS);
  return route.kind === "warn" ? `warn ${route.warning}` : route.kind;
}

describe("the link policy for a link that leaves the court", () => {
  it.each([
    ["https://app.kleros.invalid/cases/1", "open"],
    ["https://APP.Kleros.invalid/cases/1", "open"],
    ["https://app.kleros.invalid:443/cases/1", "open"],
    ["https://other.kleros.invalid", "open"],
    // Written without a scheme, it is the page's https, so the parser reads a listed site.
    ["//app.kleros.invalid/x", "open"],
    ["https://files.kleros.invalid/ipfs/Qm/terms.pdf", "check"],
    ["https://files.kleros.invalid/ipfs/Qm/terms.pdf?filename=terms.html", "check"],
    ["https://old-files.kleros.invalid/ipfs/Qm/policy.pdf", "check"],
  ])("%s -> %s", (written, route) => {
    expect(routeOf(written)).toBe(route);
  });

  it.each([
    // Look-alike hosts: a suffix, a prefix, a hyphen, another label, punycode.
    "https://app.kleros.invalid.site.invalid/x",
    "https://evilapp.kleros.invalid/x",
    "https://app-kleros.invalid/x",
    "https://app.kleros.invalid.invalid/x",
    // A Cyrillic a (\u0430): the parser turns the host into punycode, which matches no listed origin.
    "https://\u0430pp.kleros.invalid/x",
    // The right host with something added: a user part, a port, a trailing dot.
    "https://app.kleros.invalid@site.invalid/x",
    "https://user@app.kleros.invalid/x",
    "https://app.kleros.invalid:8443/x",
    "https://app.kleros.invalid./x",
    "https://files.kleros.invalid:8443/ipfs/Qm/terms.pdf",
    "https://user:pass@files.kleros.invalid/ipfs/Qm/terms.pdf",
    // Address literals.
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://site.invalid/x",
    "//site.invalid/x",
    ...LISTED_HOSTS_OVER_HTTP,
  ])("warns before %s as another site", (written) => {
    expect(routeOf(written)).toBe("warn site");
  });

  it("warns before mailto and tel as the mail and phone apps", () => {
    expect(routeOf("mailto:someone@site.invalid")).toBe("warn mail");
    expect(routeOf("tel:+10000000000")).toBe("warn phone");
  });

  it("never lets an encoded slash or dot segments make a look-alike host one of the list", () => {
    expect(routeOf("https://app.kleros.invalid%2f@site.invalid/x")).toBe("warn site");
    expect(routeOf("https://site.invalid/../app.kleros.invalid/x")).toBe("warn site");
    expect(routeOf("https://app.kleros.invalid/../../x")).toBe("open");
  });
});

describe("the address as the warning splits it", () => {
  it.each([
    ["https://site.invalid/a?b=1#c", ["https://", "site.invalid", "/a?b=1#c"]],
    ["https://site.invalid:8443/a", ["https://", "site.invalid:8443", "/a"]],
    ["https://app.kleros.invalid@site.invalid/x", ["https://app.kleros.invalid@", "site.invalid", "/x"]],
    ["https://u:p@site.invalid/x", ["https://u:p@", "site.invalid", "/x"]],
    ["mailto:someone@site.invalid?subject=x", ["mailto:", "someone@site.invalid", "?subject=x"]],
    ["tel:+10000000000", ["tel:", "+10000000000", ""]],
  ])("%s", (href, parts) => {
    const { before, where, after } = addressParts(href);
    expect([before, where, after]).toEqual(parts);
    expect(`${before}${where}${after}`).toBe(href);
  });
});
