import { describe, expect, it } from "vitest";
import type { CourtChainId } from "../core/index.ts";
import { courtChainOfSegment, legacyChainParam, parseCaseId, paths, withoutLegacyChainParam } from "./paths.ts";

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
