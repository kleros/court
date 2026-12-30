import { describe, expect, it } from "vitest";
import type { CourtChainId } from "../core/index.ts";
import {
  casesTab,
  courtChainOfSegment,
  courtParam,
  legacyChainParam,
  parseCaseId,
  paths,
  withoutCourtParam,
  withoutLegacyChainParam,
} from "./paths.ts";

const MAX = 2n ** 256n - 1n;

describe("parseCaseId", () => {
  for (const [segment, id] of [
    ["0", 0n],
    ["1", 1n],
    ["156", 156n],
    [MAX.toString(), MAX],
  ] as const) {
    it(`reads ${segment.length > 10 ? "2^256 - 1" : segment}`, () => {
      expect(parseCaseId(segment)).toBe(id);
    });
  }

  for (const segment of [
    "",
    "0156",
    "00",
    "0X1",
    "0x1",
    "1e3",
    " 1",
    "1 ",
    "+1",
    "-1",
    "1.0",
    "１２",
    decodeURIComponent("1%00"),
    "9".repeat(79),
    (MAX + 1n).toString(),
  ]) {
    it(`names no case for ${JSON.stringify(segment.length > 20 ? `${segment.length.toString()} digits` : segment)}`, () => {
      expect(parseCaseId(segment)).toBeUndefined();
    });
  }
});

describe("courtChainOfSegment", () => {
  it("names the court chains written as their ids", () => {
    expect(["1", "100", "10200", "11155111"].map(courtChainOfSegment)).toEqual([1, 100, 10200, 11155111]);
  });

  it("names no chain for other text", () => {
    for (const segment of ["01", "1.0", " 1", "137", "0x1", "", undefined])
      expect(courtChainOfSegment(segment)).toBeUndefined();
  });
});

describe("paths", () => {
  it("builds each page's path", () => {
    expect([
      paths.home(1),
      paths.courts(100),
      paths.cases(10200),
      paths.case(11155111, 5n),
      paths.tokens(1),
      paths.convertPnk(100),
    ]).toEqual(["/1/", "/100/courts", "/10200/cases", "/11155111/cases/5", "/1/tokens", "/100/convert-pnk"]);
    expect(paths.case(1, MAX)).toBe(`/1/cases/${MAX.toString()}`);
  });

  it("names the tab of My Cases in the query", () => {
    expect([paths.cases(1, "vote-pending"), paths.cases(100, "active"), paths.cases(100, "closed")]).toEqual([
      "/1/cases?tab=vote-pending",
      "/100/cases?tab=active",
      "/100/cases?tab=closed",
    ]);
  });

  it.each([
    ["?tab=vote-pending", "vote-pending"],
    ["?tab=active", "active"],
    ["?tab=closed", "closed"],
    ["?x=1&tab=closed", "closed"],
    ["", "vote-pending"],
    ["?tab=all", "vote-pending"],
    ["?tab=Active", "vote-pending"],
    ["?tab=active%20", "vote-pending"],
    ["?tab=toString", "vote-pending"],
    ["?tab=junk&tab=active", "vote-pending"],
    ["?tab=closed&tab=active", "closed"],
  ])("reads the tab of My Cases in %j as %s", (search, tab) => {
    expect(casesTab(search)).toBe(tab);
  });

  it("throws for a chain that is not a court chain", () => {
    for (const chainId of [0, 137, -1, Number.NaN]) {
      expect(() => paths.courts(chainId as CourtChainId)).toThrow(RangeError);
      expect(() => paths.case(chainId as CourtChainId, 1n)).toThrow(RangeError);
    }
  });

  it("throws for a case number outside 0 to 2^256 - 1", () => {
    for (const caseId of [-1n, MAX + 1n]) expect(() => paths.case(1, caseId)).toThrow(RangeError);
    expect(() => paths.case(1, 5 as unknown as bigint)).toThrow(RangeError);
  });
});

describe("Join a Court's court", () => {
  const MAX_COURT = 2n ** 96n - 1n;

  it("builds the page's path with and without a court", () => {
    expect(paths.joinCourt(1)).toBe("/1/courts/join");
    expect(paths.joinCourt(100, 3n)).toBe("/100/courts/join?court=3");
    expect(paths.joinCourt(1, MAX_COURT)).toBe(`/1/courts/join?court=${MAX_COURT.toString()}`);
  });

  it("throws for a court id outside 0 to 2^96 - 1", () => {
    for (const courtId of [-1n, MAX_COURT + 1n]) expect(() => paths.joinCourt(1, courtId)).toThrow(RangeError);
    expect(() => paths.joinCourt(1, 3 as unknown as bigint)).toThrow(RangeError);
  });

  it("reads plain decimal digits without a leading zero, up to 2^96 - 1", () => {
    expect(courtParam("?court=0")).toBe(0n);
    expect(courtParam("?x=1&court=24")).toBe(24n);
    expect(courtParam(`?court=${MAX_COURT.toString()}`)).toBe(MAX_COURT);
    for (const value of [
      "023",
      "-1",
      "1e3",
      "abc",
      "",
      "0x1",
      "+1",
      "1.0",
      " 1",
      (MAX_COURT + 1n).toString(),
      "1".repeat(30),
    ])
      expect(courtParam(`?court=${encodeURIComponent(value)}`), value).toBeUndefined();
    expect(courtParam("")).toBeUndefined();
  });

  it("is dropped from a search, which is kept byte for byte without one", () => {
    expect(withoutCourtParam("?court=3&x=1")).toBe("?x=1");
    expect(withoutCourtParam("?court=3")).toBe("");
    expect(withoutCourtParam("?x=%20a")).toBe("?x=%20a");
  });
});

describe("the legacy chain parameter", () => {
  it("is read with parseInt, court chains only", () => {
    expect(legacyChainParam("?requiredChainId=100")).toBe(100);
    expect(legacyChainParam("?requiredChainId=100abc")).toBe(100);
    expect(legacyChainParam("?requiredChainId=137")).toBeUndefined();
    expect(legacyChainParam("?requiredChainId=")).toBeUndefined();
    expect(legacyChainParam("?x=1")).toBeUndefined();
  });

  it("is dropped from a search, which is kept byte for byte when it has none", () => {
    expect(withoutLegacyChainParam("?x=%41")).toBe("?x=%41");
    expect(withoutLegacyChainParam("")).toBe("");
    expect(withoutLegacyChainParam("?requiredChainId=100")).toBe("");
    expect(withoutLegacyChainParam("?a=1&requiredChainId=100&b=%41")).toBe("?a=1&b=A");
  });
});
