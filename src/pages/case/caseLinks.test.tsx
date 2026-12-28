import { describe, expect, it } from "vitest";
import { KLEROS_SITES } from "../../routing/index.ts";
import { withCaseChain } from "./caseLinks.tsx";

const RESOLVER = "https://resolve.kleros.io";

describe("a Dispute Resolver link of the case", () => {
  it("is one of a site the court knows as a Kleros site", () => {
    expect(KLEROS_SITES).toContain(RESOLVER);
  });

  it.each([
    ["/interact/454", "/100/cases/454"],
    ["/cases/454", "/100/cases/454"],
    ["/interact/454/", "/100/cases/454"],
    ["/cases/454/", "/100/cases/454"],
    ["/interact/454/evidence", "/100/cases/454"],
    ["/cases/454/appeal/1/", "/100/cases/454"],
    ["/cases/454?tab=appeal", "/100/cases/454?tab=appeal"],
    ["/interact/454#evidence", "/100/cases/454#evidence"],
    ["/interact/454/votes?round=1#top", "/100/cases/454?round=1#top"],
  ])("without a chain gets the case's: %s", (from, to) => {
    expect(withCaseChain(RESOLVER + from, 100)).toBe(RESOLVER + to);
  });

  it.each([
    `${RESOLVER}/1/cases/454`,
    `${RESOLVER}/1/interact/454`,
    `${RESOLVER}/cases/abc`,
    `${RESOLVER}/cases/454abc`,
    `${RESOLVER}/cases/`,
    `${RESOLVER}/cases`,
    `${RESOLVER}/create`,
    `${RESOLVER}/`,
    `${RESOLVER}/a/cases/454`,
    "https://resolve.kleros.io.example.org/cases/454",
    "https://example.org/cases/454",
    "https://example.org/?to=https://resolve.kleros.io/cases/454",
    "http://resolve.kleros.io/cases/454",
    "https://resolve.kleros.io:8443/cases/454",
    "https://user@resolve.kleros.io/cases/454",
    "mailto:someone@example.org",
    "not an address",
  ])("and any other address stay as they are: %s", (href) => {
    expect(withCaseChain(href, 100)).toBe(href);
  });
});
