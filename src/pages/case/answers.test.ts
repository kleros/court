import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { answerOptions, type LookAlikeResult, type NumberDisplay } from "../../core/index.ts";
import { loaded } from "../../test/case/caseWorld.ts";
import { roundChoices, rulingLabel, rulingNumber, useAnswers, type Answers } from "./answers.ts";

const TOO_SOON = 2n ** 256n - 1n;
const RESERVED = { [`0x${TOO_SOON.toString(16)}`]: "Respondido demasiado pronto" };
const NONE: LookAlikeResult = { every: false, rulings: [], positions: [] };

function answers(rulingOptions: object, numbers: NumberDisplay = "dec", lookAlikes = NONE): Answers {
  return { options: answerOptions(rulingOptions, { reality: false }), lookAlikes, numbers };
}
const SINGLE = answers({ type: "single-select", titles: ["Yes", "No"], reserved: RESERVED });
const MULTIPLE = answers({ type: "multiple-select", titles: ["Red", "Blue", "1234", "Yellow"] });
const NUMBER = { type: "uint", precision: 18 };

describe("what a ruling is called", () => {
  it.each<[what: string, answers: Answers, ruling: bigint, label: string | undefined]>([
    ["Refuse in a list", SINGLE, 0n, "Refuse to Arbitrate / Invalid"],
    ["an answer of a list", SINGLE, 2n, "No"],
    ["an answer the list does not have", SINGLE, 3n, undefined],
    ["the reserved answer by the case's own words", SINGLE, TOO_SOON, "Respondido demasiado pronto"],
    ["the reserved answer of a case without words for it", MULTIPLE, TOO_SOON, "Answered too soon"],
    ["several answers at once", MULTIPLE, 12n, "Red / Blue / Yellow"],
    ["none of several answers", MULTIPLE, 1n, "None of the options"],
    ["a number", answers(NUMBER), 1_500_000_000_000_000_001n, "1.5"],
    ["a small number in the scientific form", answers(NUMBER, "sci"), 101n, "1e-16"],
    ["a number as hex", answers(NUMBER, "hex"), 256n, `0x${"0".repeat(62)}ff`],
    ["a day", answers({ type: "datetime" }), 1_700_006_401n, "2023-11-15"],
    ["a hash", answers({ type: "hash" }), 17n, `0x${"0".repeat(62)}10`],
    ["any answer but 0 without the case's options", answers({}), 1n, undefined],
    ["the reserved answer without the case's options", answers({}), TOO_SOON, undefined],
  ])("%s", (_what, given, ruling, label) => {
    expect(rulingLabel(given, ruling)).toBe(label);
  });

  it("has its number beside it only where another answer looks like it", () => {
    const alike = answers({ type: "single-select", titles: ["Pay", "Do not pay", "\u03A1ay"] }, "dec", {
      every: false,
      rulings: [1n, 3n],
      positions: [],
    });
    expect([0n, 1n, 2n, 3n].map((ruling) => rulingNumber(alike, ruling))).toEqual([
      "",
      " (ruling 1)",
      "",
      " (ruling 3)",
    ]);
  });
});

describe("a ruling's number", () => {
  it("also stands beside a title of which nothing is drawn, and beside no other", () => {
    const titles = ["", " \n", "\u200B", "\u3164\uFFF9", "\u2800 \uFFFC", "\u{1D159}\0", "Yes\u200B"];
    const blank = answers({ type: "single-select", titles });
    expect([0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n].map((ruling) => rulingNumber(blank, ruling))).toEqual([
      "",
      ...[1, 2, 3, 4, 5, 6].map((ruling) => ` (ruling ${ruling})`),
      "",
      "",
    ]);
    expect(rulingLabel(blank, 3n)).toBe("\u200B");
  });
});

describe("the answers a round's votes are listed under", () => {
  const votes = new Map([
    [2n, 1n],
    [0n, 2n],
    [9n, 3n],
    [4n, 0n],
    [5n, 3n],
  ]);

  it("are all of a list's, the reserved one last, whatever they got, then what got a vote outside the list", () => {
    expect(roundChoices(SINGLE.options, new Map([[2n, 1n]]), 1n)).toEqual([0n, 1n, 2n, TOO_SOON]);
    expect(roundChoices(SINGLE.options, votes, 1n)).toEqual([0n, 1n, 2n, TOO_SOON, 5n, 9n]);
  });

  it("are Refuse and the ones that got a vote, most votes first, where the case has no list", () => {
    for (const { options } of [MULTIPLE, answers(NUMBER), answers({ type: "datetime" }), answers({ type: "hash" })]) {
      expect(roundChoices(options, votes, 7n)).toEqual([0n, 5n, 9n, 2n]);
      expect(roundChoices(options, undefined, undefined)).toEqual([0n]);
    }
  });

  it("have the chosen one among them also while the votes are not known", () => {
    expect(roundChoices(answers(NUMBER).options, undefined, 7n)).toEqual([0n, 7n]);
    expect(roundChoices(SINGLE.options, undefined, 7n)).toEqual([0n, 1n, 2n, TOO_SOON, 7n]);
    expect(roundChoices(SINGLE.options, undefined, 2n)).toEqual([0n, 1n, 2n, TOO_SOON]);
  });

  it("name an answer once when the case reserves one of its list", () => {
    const doubled = answers({ type: "single-select", titles: ["Yes", "No"], reserved: { "2": "Again" } });
    expect(roundChoices(doubled.options, undefined, undefined)).toEqual([0n, 1n, 2n]);
  });
});

describe("the answers of the case file on the page", () => {
  const file = (...titles: string[]) => loaded({ caseFile: { rulingOptions: { type: "single-select", titles } } });

  it("are there once they are compared with each other, never by what those of the last file gave", async () => {
    const first = file("Pay", "\u03A1ay");
    const { result, rerender } = renderHook(({ shown }) => useAnswers(shown, "dec"), {
      initialProps: { shown: first },
    });
    expect(result.current).toBeUndefined();
    await waitFor(() => {
      expect(result.current?.lookAlikes).toMatchObject({ rulings: [1n, 2n] });
    });
    rerender({ shown: file("Yes", "No") });
    expect(result.current).toBeUndefined();
    await waitFor(() => {
      expect(result.current?.lookAlikes).toMatchObject(NONE);
    });
  });

  it("are none without a file", () => {
    const { result } = renderHook(() => useAnswers(undefined, "dec"));
    const { current } = result as { current: Answers };
    expect(roundChoices(current.options, undefined, undefined)).toEqual([0n]);
    expect(rulingLabel(current, 1n)).toBeUndefined();
  });
});
