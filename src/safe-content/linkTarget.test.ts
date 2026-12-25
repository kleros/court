// @vitest-environment node
import { describe, expect, it } from "vitest";
import { APP_LINKS, LEAVING_LINKS, PAGE_URL, REFUSED_LINKS, REFUSED_PICTURES } from "../test/creatorLinks.ts";
import { linkTarget, pictureSource } from "./linkTarget.ts";

describe("linkTarget", () => {
  for (const href of REFUSED_LINKS)
    it(`keeps ${JSON.stringify(href)} as text`, () => {
      expect(linkTarget(href, PAGE_URL)).toEqual({ kind: "text" });
    });

  for (const href of LEAVING_LINKS)
    it(`hands ${JSON.stringify(href)} to the link policy, parsed`, () => {
      expect(linkTarget(href, PAGE_URL)).toEqual({ kind: "leave", href: new URL(href, PAGE_URL).href });
    });

  for (const { href, to } of APP_LINKS)
    it(`shows ${JSON.stringify(href)} in the app at ${to}`, () => {
      expect(linkTarget(href, PAGE_URL)).toEqual({ kind: "app", to });
    });

  it("judges the scheme as the URL parser reads it, not as written", () => {
    // A blob: address names an origin, the page's own here: still never a link.
    expect(linkTarget("blob:https://court.invalid/x", PAGE_URL)).toEqual({ kind: "text" });
    expect(linkTarget("HTTPS://SITE.INVALID/X", PAGE_URL)).toEqual({ kind: "leave", href: "https://site.invalid/X" });
    expect(linkTarget("https://xn--80ak6aa92e.invalid/", PAGE_URL).kind).toBe("leave");
    expect(linkTarget("https://user:secret@court.invalid/1/courts", PAGE_URL)).toEqual({
      kind: "app",
      to: "/1/courts",
    });
  });

  it("keeps an empty, blank or non-text address, and any address on an unreadable page, as text", () => {
    for (const href of ["", "   ", undefined, null, 7]) expect(linkTarget(href, PAGE_URL)).toEqual({ kind: "text" });
    expect(linkTarget("/1/courts", "not a page address")).toEqual({ kind: "text" });
  });
});

describe("pictureSource", () => {
  it("lets an absolute https picture load", () => {
    expect(pictureSource("https://files.invalid/a.png")).toBe("https://files.invalid/a.png");
  });

  for (const src of REFUSED_PICTURES)
    it(`never loads ${JSON.stringify(src)}`, () => {
      expect(pictureSource(src)).toBeUndefined();
    });
});
