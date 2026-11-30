import { describe, expect, it } from "vitest";
import {
  answerOptions,
  checkRuling,
  decodeRuling,
  encodeAnswer,
  parseRuling,
  NONE_OF_THE_OPTIONS_LABEL,
  REFUSE_LABEL,
  type AnswerInput,
  type AnswerOptions,
} from "./answer-format.ts";

// Encoding vectors are master's src/helpers/reality-answer-format.test.js (recorded from reality-eth-lib 3.4.6) and
// src/temp/answer-string.test.js (origin/master 6df637a), read as rulings (answer + 1, the value a vote sends), plus
// the vote form's own steps (src/components/case-details-card.jsx) and the rules A1, A2, A6, M-A1..M-A4, M-R2, T04#1.

const MAX = (1n << 256n) - 1n;
const ATS_KEY = `0x${"F".repeat(64)}`;
const HASH = "0x9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

const caseFile = (rulingOptions: unknown) => answerOptions(rulingOptions, { reality: false });
const reality = (rulingOptions: unknown) => answerOptions(rulingOptions, { reality: true });
const send = (options: AnswerOptions, input: AnswerInput, numberOfChoices: unknown = MAX) => {
  const result = encodeAnswer(options, input, numberOfChoices);
  return result.ok ? result.ruling : result.error;
};
const label = (options: AnswerOptions, ruling: unknown, display?: "dec" | "sci" | "hex") =>
  decodeRuling(options, ruling, display).label;

const UINT18 = caseFile({ type: "uint", precision: 18 });
const UINT0 = caseFile({ type: "uint", precision: 0 });
const DATETIME = reality({ type: "datetime" });
const HASHES = caseFile({ type: "hash" });
const YES_NO = reality({ type: "single-select", titles: ["Yes", "No"], reserved: { [ATS_KEY]: "Answered Too Soon" } });
const ABC = caseFile({ type: "multiple-select", titles: ["A", "B", "C"] });

describe("parseRuling", () => {
  it("reads '0x03', '03', '3', 3 and 3n as the same value", () => {
    for (const value of ["0x03", "03", "3", 3, 3n]) expect(parseRuling(value)).toEqual({ ok: true, ruling: 3n });
    expect(parseRuling(ATS_KEY)).toEqual({ ok: true, ruling: MAX });
    expect(parseRuling("9".repeat(78))).toEqual({ ok: false, error: "not-canonical" });
    expect(parseRuling(MAX.toString())).toEqual({ ok: true, ruling: MAX });
  });

  it("refuses text that is not a canonical uint256 value", () => {
    const refused = [
      "",
      " 2",
      "2 ",
      "2.5",
      "-1",
      "abc",
      "0x",
      "0X3",
      "+1",
      "+3",
      "1e3",
      "00 2",
      "\u0663",
      `0x${"0".repeat(65)}`,
    ];
    for (const value of [...refused, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, -1n, MAX + 1n, null, undefined, {}, []])
      expect(parseRuling(value)).toEqual({ ok: false, error: "not-canonical" });
  });

  it("reads decimal text with any number of leading zeros as the value of the digits after them", () => {
    expect(parseRuling(`${"0".repeat(78)}5`)).toEqual({ ok: true, ruling: 5n });
    expect(parseRuling(`0${MAX}`)).toEqual({ ok: true, ruling: MAX });
    expect(parseRuling(`${"0".repeat(200)}${MAX}`)).toEqual({ ok: true, ruling: MAX });
    expect(parseRuling("0".repeat(79))).toEqual({ ok: true, ruling: 0n });
    expect(parseRuling("000")).toEqual({ ok: true, ruling: 0n });
    expect(parseRuling("0")).toEqual({ ok: true, ruling: 0n });
  });

  it("refuses more than 78 digits after the leading zeros, and a value of 2^256 or more", () => {
    for (const value of ["1".repeat(79), `00${1n << 256n}`, `${"0".repeat(5)}${"9".repeat(78)}`, `0${"1".repeat(79)}`])
      expect(parseRuling(value)).toEqual({ ok: false, error: "not-canonical" });
  });

  it("reads 100,000 leading zeros in one pass over the text", () => {
    const zeros = "0".repeat(100_000);
    const started = performance.now();
    expect(parseRuling(`${zeros}1`)).toEqual({ ok: true, ruling: 1n });
    expect(parseRuling(zeros)).toEqual({ ok: true, ruling: 0n });
    expect(parseRuling(`${zeros}${"1".repeat(79)}`)).toEqual({ ok: false, error: "not-canonical" });
    expect(parseRuling(`${zeros}1x`)).toEqual({ ok: false, error: "not-canonical" });
    expect(parseRuling(`${zeros}x`)).toEqual({ ok: false, error: "not-canonical" });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("answerOptions", () => {
  it("gives option p the ruling p + 1 (single-select) or 2^p + 1 (multiple-select), duplicates kept by position", () => {
    expect(caseFile({ type: "single-select", titles: ["A", "A", 3] }).options).toEqual([
      { position: 0, label: "A", ruling: 1n },
      { position: 1, label: "A", ruling: 2n },
      { position: 2, label: "3", ruling: 3n },
    ]);
    expect(ABC.options.map((option) => option.ruling)).toEqual([2n, 3n, 5n]);
    expect(ABC.input).toBe("multiple-select");
  });

  it("keeps reserved keys as canonical values in key order, the first of a value only (M-R2)", () => {
    const options = caseFile({
      type: "single-select",
      titles: ["No", "Yes"],
      reserved: { "0x03": "Other", "03": "Again" },
    });
    expect(options.reserved).toEqual([{ key: "0x03", label: "Other", ruling: 3n }]);
    expect(options.dropped).toEqual([{ key: "03", reason: "same-ruling" }]);
    expect(YES_NO.reserved).toEqual([{ key: ATS_KEY, label: "Answered Too Soon", ruling: MAX }]);
  });

  it("drops reserved keys that are not canonical values or are 0 (M-R2, T04#1)", () => {
    const keys = ["", " 2", "2.5", "-1", "abc", "0X3", `0x${"1".repeat(65)}`, "0", "00", "0x0"];
    const options = caseFile({
      type: "single-select",
      titles: ["No"],
      reserved: Object.fromEntries(keys.map((k) => [k, "x"])),
    });
    expect(options.reserved).toEqual([]);
    expect(Object.fromEntries(options.dropped.map(({ key, reason }) => [key, reason]))).toEqual({
      "": "not-canonical",
      " 2": "not-canonical",
      "2.5": "not-canonical",
      "-1": "not-canonical",
      abc: "not-canonical",
      "0X3": "not-canonical",
      [`0x${"1".repeat(65)}`]: "not-canonical",
      "0": "refuse-value",
      "00": "refuse-value",
      "0x0": "refuse-value",
    });
  });

  it("keeps a reserved key written with leading zeros past 78 characters as the value it denotes (M-R2)", () => {
    const long5 = `${"0".repeat(78)}5`;
    const longMax = `0${MAX}`;
    const options = caseFile({
      type: "single-select",
      titles: ["No", "Yes"],
      reserved: {
        [long5]: "Five",
        "0x5": "Again",
        [longMax]: "Too soon",
        ["0".repeat(79)]: "Zero",
        ["1".repeat(79)]: "x",
      },
    });
    expect(options.reserved).toEqual([
      { key: long5, label: "Five", ruling: 5n },
      { key: longMax, label: "Too soon", ruling: MAX },
    ]);
    expect(options.dropped).toEqual([
      { key: "0x5", reason: "same-ruling" },
      { key: "0".repeat(79), reason: "refuse-value" },
      { key: "1".repeat(79), reason: "not-canonical" },
    ]);
    const later = caseFile({ type: "single-select", titles: ["No"], reserved: { "05": "First", [long5]: "Second" } });
    expect(later.reserved).toEqual([{ key: "05", label: "First", ruling: 5n }]);
    expect(later.dropped).toEqual([{ key: long5, reason: "same-ruling" }]);
    expect(encodeAnswer(options, { kind: "reserved", ruling: 5n }, 5n)).toMatchObject({ ok: true, ruling: 5n });
  });

  it("keeps creator titles and reserved labels exactly as written (A3)", () => {
    const options = caseFile({
      type: "single-select",
      titles: [REFUSE_LABEL, " Yes"],
      reserved: { "7": REFUSE_LABEL },
    });
    expect(options.options.map((option) => option.label)).toEqual([REFUSE_LABEL, " Yes"]);
    expect(options.reserved[0]?.label).toBe(REFUSE_LABEL);
  });

  it("offers only Refuse for a case file's multiple-select with more than 255 titles; 255 is a list (A1)", () => {
    const titles = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    expect(caseFile({ type: "multiple-select", titles: titles(255) }).options).toHaveLength(255);
    expect(caseFile({ type: "multiple-select", titles: titles(256), reserved: { "9": "x" } })).toMatchObject({
      input: null,
      problem: "too-many-options",
      options: [],
      reserved: [],
    });
  });

  it("offers only Refuse for a case file's single-select with more than 255 titles; 255 is a list (A1, D5, C7)", () => {
    const titles = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    expect(caseFile({ type: "single-select", titles: titles(255) }).options).toHaveLength(255);
    for (const n of [256, 300])
      expect(caseFile({ type: "single-select", titles: titles(n), reserved: { "9": "x" } })).toMatchObject({
        input: null,
        problem: "too-many-options",
        options: [],
        reserved: [],
      });
  });

  it("reads 80,000 canonical reserved keys in one pass, the first key of a ruling kept", () => {
    const reserved: Record<string, string> = {};
    for (let key = 1; key <= 80_000; key++) reserved[String(key)] = "x";
    reserved["0x1"] = "same as 1";
    const started = performance.now();
    const options = caseFile({ type: "single-select", titles: ["Yes", "No"], reserved });
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(options.reserved).toHaveLength(80_000);
    expect(options.reserved[0]).toEqual({ key: "1", label: "x", ruling: 1n });
    expect(options.reserved[79_999]).toEqual({ key: "80000", label: "x", ruling: 80_000n });
    expect(options.dropped).toEqual([{ key: "0x1", reason: "same-ruling" }]);
  }, 60_000);

  it("looks a reserved answer up by its ruling: checking every reserved answer reads the list once", () => {
    const count = 2_000;
    const reserved: Record<string, string> = {};
    for (let key = 1; key <= count; key++) reserved[String(key)] = `x${key}`;
    const options = caseFile({ type: "single-select", titles: ["Yes", "No"], reserved });
    let reads = 0;
    const list = new Proxy([...options.reserved], {
      get(target, property, receiver) {
        if (typeof property === "string" && /^[0-9]+$/.test(property)) reads++;
        return Reflect.get(target, property, receiver);
      },
    });
    const watched: AnswerOptions = { ...options, reserved: list };
    const wrong: string[] = [];
    for (const answer of options.reserved) {
      const checked = checkRuling(watched, answer.ruling, BigInt(count));
      const sent = encodeAnswer(watched, { kind: "reserved", ruling: answer.ruling }, BigInt(count));
      const decoded = checked.ok ? checked.decoded : undefined;
      const label =
        decoded?.kind === "reserved"
          ? decoded.label
          : decoded && "reservedLabel" in decoded
            ? decoded.reservedLabel
            : "";
      if (label !== answer.label || !sent.ok || sent.ruling !== answer.ruling) wrong.push(answer.key);
    }
    expect(wrong).toEqual([]);
    expect(reads).toBeLessThanOrEqual(2 * count);
    // The first answer of a ruling, and a ruling only as a bigint.
    const twice: AnswerOptions = {
      ...options,
      reserved: [
        { key: "5", label: "First", ruling: 5n },
        { key: "05", label: "Second", ruling: 5n },
      ],
    };
    expect(decodeRuling(twice, 5n)).toMatchObject({ kind: "reserved", label: "First" });
    expect(encodeAnswer(twice, { kind: "reserved", ruling: 5n }, 9n)).toMatchObject({ ok: true, ruling: 5n });
    for (const ruling of [5, "5", "0x05"])
      expect(encodeAnswer(twice, { kind: "reserved", ruling } as unknown as AnswerInput, 9n)).toEqual({
        ok: false,
        error: "unknown-reserved",
      });
  }, 60_000);

  it("checks every one of 80,000 reserved answers within seconds", () => {
    const reserved: Record<string, string> = {};
    for (let key = 1; key <= 80_000; key++) reserved[String(key)] = `x${key}`;
    const options = caseFile({ type: "single-select", titles: ["Yes", "No"], reserved });
    const started = performance.now();
    let offered = 0;
    for (const answer of options.reserved) if (checkRuling(options, answer.ruling, 80_000n).ok) offered++;
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(offered).toBe(80_000);
  }, 60_000);

  it("offers only Refuse for a Reality-derived select with more than 128 options; 128 is a list (A1)", () => {
    const titles = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
    for (const type of ["single-select", "multiple-select"]) {
      expect(reality({ type, titles: titles(128) }).options).toHaveLength(128);
      expect(reality({ type, titles: titles(129) })).toMatchObject({ input: null, problem: "too-many-options" });
    }
  });

  it("gives a case file's uint without a precision 18 decimals (A2), a Reality-derived uint and an int 0", () => {
    expect(caseFile({ type: "uint" })).toMatchObject({ input: "uint", precision: 18 });
    expect(caseFile({ type: "uint", precision: null })).toMatchObject({ input: "uint", precision: 18 });
    expect(reality({ type: "uint" })).toMatchObject({ input: "uint", precision: 0 });
    expect(caseFile({ type: "int" })).toMatchObject({ input: null, problem: "unsupported-type", precision: 0 });
  });

  it("takes a precision only as an integer 0..77, as a number or digits; anything else offers only Refuse (M-A3)", () => {
    for (const [precision, expected] of [
      [0, 0],
      [77, 77],
      ["18", 18],
      [18.0, 18],
    ] as const)
      expect(caseFile({ type: "uint", precision }).precision).toBe(expected);
    for (const precision of [78, 1000, 2.5, -1, true, "x", "", " 18", "1e1", NaN, Infinity])
      expect(caseFile({ type: "uint", precision, reserved: { "5": "x" } })).toMatchObject({
        input: null,
        problem: "invalid-precision",
        reserved: [],
      });
  });

  it("offers no typed input for int, bool, string, address and other types, keeping the reserved answers", () => {
    for (const type of ["int", "bool", "string", "address", "something"])
      expect(caseFile({ type, titles: ["a"], reserved: { "5": "Five" } })).toMatchObject({
        input: null,
        problem: "unsupported-type",
        options: [],
        reserved: [{ key: "5", label: "Five", ruling: 5n }],
      });
  });

  it("reads options that are not an object, or a type that is not text, as a single-select with no titles", () => {
    for (const value of [undefined, null, 3, "x", [1], { type: 5, titles: ["a"] }])
      expect(caseFile(value)).toMatchObject({ type: "single-select", input: "single-select" });
    expect(caseFile(null).options).toEqual([]);
  });
});

describe("encodeAnswer: master's vectors as rulings", () => {
  it("scales a uint by 10^precision", () => {
    expect(send(UINT18, { kind: "number", text: "0" })).toBe(1n);
    expect(send(UINT18, { kind: "number", text: "1" })).toBe(0xde0b6b3a7640001n);
    expect(send(UINT18, { kind: "number", text: "1.5" })).toBe(0x14d1120d7b160001n);
    expect(send(UINT18, { kind: "number", text: "0.000000000000000001" })).toBe(2n);
    expect(send(UINT18, { kind: "number", text: "123456789.123456789012345678" })).toBe(0x661efdf2e3b19f7564f34fn);
    expect(send(UINT18, { kind: "number", text: "10" })).toBe(0x8ac7230489e80001n);
  });

  it("sends '10' of a case file's uint with no precision at 18 decimals (A2)", () => {
    expect(send(caseFile({ type: "uint" }), { kind: "number", text: "10" })).toBe(10000000000000000001n);
  });

  it("reads a 0-decimal number as decimal: '10' sends ten + 1 = 11 (M-A3)", () => {
    expect(send(UINT0, { kind: "number", text: "10" })).toBe(11n);
    expect(send(reality({ type: "uint" }), { kind: "number", text: "10" })).toBe(11n);
  });

  it("sends a datetime as the UTC midnight of the picked day + 1 (M-A4)", () => {
    expect(send(DATETIME, { kind: "date", year: 2024, month: 1, day: 1 })).toBe(0x65920081n);
    expect(send(DATETIME, { kind: "date", year: 2026, month: 11, day: 19 })).toBe(1795046401n);
    expect(send(DATETIME, { kind: "date", year: 1970, month: 1, day: 1 })).toBe(1n);
  });

  it("sends a hash + 1, short hashes read as numbers", () => {
    expect(send(HASHES, { kind: "hash", text: HASH })).toBe(BigInt(HASH) + 1n);
    expect(send(HASHES, { kind: "hash", text: HASH.toUpperCase().replace("0X", "0x") })).toBe(BigInt(HASH) + 1n);
    expect(send(HASHES, { kind: "hash", text: "0x1" })).toBe(2n);
  });

  it("sends a multiple-select as a bitmask by position, bit p = option p, + 1 (M-A2)", () => {
    const vectors: [number[], bigint][] = [
      [[], 1n],
      [[0], 2n],
      [[1], 3n],
      [[0, 1], 4n],
      [[2], 5n],
      [[0, 2], 6n],
      [[1, 2], 7n],
      [[0, 1, 2], 8n],
    ];
    for (const [positions, ruling] of vectors) expect(send(ABC, { kind: "options", positions })).toBe(ruling);
    const five = caseFile({ type: "multiple-select", titles: ["A", "B", "C", "D", "E"] });
    expect(send(five, { kind: "options", positions: [4, 0] })).toBe(0x12n);
  });

  it("ignores a precision on datetime, hash and multiple-select options", () => {
    expect(send(caseFile({ type: "datetime", precision: 2 }), { kind: "date", year: 2024, month: 1, day: 1 })).toBe(
      0x65920081n,
    );
    expect(send(caseFile({ type: "hash", precision: 18 }), { kind: "hash", text: "0x1" })).toBe(2n);
    expect(
      send(caseFile({ type: "multiple-select", titles: ["A", "B", "C"], precision: 2 }), {
        kind: "options",
        positions: [0, 2],
      }),
    ).toBe(6n);
  });
});

describe("encodeAnswer: the vote form's answers", () => {
  it("sends option p of a single-select as p + 1, Refuse as 0, a reserved answer as its value", () => {
    expect(send(YES_NO, { kind: "option", position: 0 })).toBe(1n);
    expect(send(YES_NO, { kind: "option", position: 1 })).toBe(2n);
    expect(send(YES_NO, { kind: "refuse" })).toBe(0n);
    expect(send(YES_NO, { kind: "reserved", ruling: MAX })).toBe(MAX);
    const other = caseFile({ type: "uint", reserved: { "0x03": "Other" } });
    expect(send(other, { kind: "reserved", ruling: 3n })).toBe(3n);
    expect(send(other, { kind: "reserved", ruling: 4n })).toBe("unknown-reserved");
  });

  it("returns what the check dialog shows with the ruling", () => {
    expect(encodeAnswer(YES_NO, { kind: "option", position: 1 }, MAX)).toEqual({
      ok: true,
      ruling: 2n,
      decoded: { kind: "option", ruling: 2n, position: 1, label: "No" },
    });
    expect(encodeAnswer(UINT18, { kind: "number", text: "007.50" }, MAX)).toMatchObject({
      ok: true,
      decoded: { kind: "number", value: "7.5", label: "7.5" },
    });
  });

  it("sends ruling 1 for a multiple-select with nothing ticked, read as None of the options (A6)", () => {
    expect(encodeAnswer(ABC, { kind: "options", positions: [] }, 3n)).toEqual({
      ok: true,
      ruling: 1n,
      decoded: { kind: "none-of-the-options", ruling: 1n, label: NONE_OF_THE_OPTIONS_LABEL },
    });
    expect(send(ABC, { kind: "options", positions: [] }, 0n)).toBe("above-number-of-choices");
    expect(send(caseFile({ type: "multiple-select", titles: [] }), { kind: "options", positions: [] })).toBe(1n);
  });

  it("sends 255 options all ticked as 2^255, with no bit 255 or above (M-A2)", () => {
    const options = caseFile({ type: "multiple-select", titles: Array.from({ length: 255 }, () => "same") });
    expect(send(options, { kind: "options", positions: Array.from({ length: 255 }, (_, i) => i) })).toBe(1n << 255n);
    expect(send(options, { kind: "options", positions: [255] })).toBe("unknown-option");
  });

  it("refuses unknown, duplicate or non-integer positions", () => {
    expect(send(ABC, { kind: "options", positions: [0, 0] })).toBe("duplicate-option");
    expect(send(ABC, { kind: "options", positions: [3] })).toBe("unknown-option");
    expect(send(ABC, { kind: "options", positions: [-1] })).toBe("unknown-option");
    expect(send(ABC, { kind: "options", positions: [0.5] })).toBe("unknown-option");
    expect(send(ABC, { kind: "options", positions: ["0"] } as unknown as AnswerInput)).toBe("unknown-option");
    expect(send(YES_NO, { kind: "option", position: 2 })).toBe("unknown-option");
    expect(send(YES_NO, { kind: "option", position: -1 })).toBe("unknown-option");
    expect(send(YES_NO, { kind: "option", position: 1.5 })).toBe("unknown-option");
  });

  it("refuses an answer above numberOfChoices on the final value; 0 is always sendable (M-A1)", () => {
    const three = caseFile({ type: "single-select", titles: ["A", "B", "C"], reserved: { "9": "Nine" } });
    expect(send(three, { kind: "option", position: 2 }, 2n)).toBe("above-number-of-choices");
    expect(send(three, { kind: "option", position: 1 }, 2n)).toBe(2n);
    expect(send(three, { kind: "reserved", ruling: 9n }, 8n)).toBe("above-number-of-choices");
    expect(send(three, { kind: "refuse" }, 0n)).toBe(0n);
    expect(send(three, { kind: "option", position: 0 }, 0n)).toBe("above-number-of-choices");
    expect(send(UINT18, { kind: "number", text: "1" }, 10n ** 18n)).toBe("above-number-of-choices");
    expect(send(UINT18, { kind: "number", text: "1" }, 10n ** 18n + 1n)).toBe(10n ** 18n + 1n);
    expect(send(DATETIME, { kind: "date", year: 2026, month: 11, day: 19 }, 1795046400n)).toBe(
      "above-number-of-choices",
    );
    expect(send(three, { kind: "refuse" }, -1n)).toBe("invalid-number-of-choices");
    expect(send(three, { kind: "refuse" }, "two")).toBe("invalid-number-of-choices");
  });

  it("keeps Answered Too Soon where numberOfChoices is 2^256 - 1 and refuses it under 2^128 - 1 (M-A1)", () => {
    expect(send(YES_NO, { kind: "reserved", ruling: MAX }, MAX)).toBe(MAX);
    expect(send(YES_NO, { kind: "reserved", ruling: MAX }, (1n << 128n) - 1n)).toBe("above-number-of-choices");
  });

  it("allows a uint up to (2^256 - 3) / 10^precision and refuses one base unit more, with the maximum (M-A3)", () => {
    const top = MAX - 2n;
    for (const precision of [0, 1, 18, 77]) {
      const options = caseFile({ type: "uint", precision });
      const text = (value: bigint) => {
        const digits = value.toString().padStart(precision + 1, "0");
        return precision ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}` : digits;
      };
      expect(send(options, { kind: "number", text: text(top) })).toBe(MAX - 1n);
      expect(encodeAnswer(options, { kind: "number", text: text(top + 1n) }, MAX)).toEqual({
        ok: false,
        error: "above-max",
        max: text(top).replace(/\.?0+$/, ""),
      });
    }
    expect(send(caseFile({ type: "uint", precision: 77 }), { kind: "number", text: "10" })).toBe("above-max");
    expect(send(caseFile({ type: "uint", precision: 77 }), { kind: "number", text: "1" })).toBe(10n ** 77n + 1n);
    expect(send(UINT0, { kind: "number", text: "9".repeat(200) })).toBe("above-max");
  });

  it("refuses more decimals than the precision instead of rounding; trailing zeros are not decimals (M-A3)", () => {
    expect(send(UINT0, { kind: "number", text: "3.5" })).toBe("too-many-decimals");
    expect(send(UINT0, { kind: "number", text: "10.000" })).toBe(11n);
    expect(send(UINT18, { kind: "number", text: "0.0000000000000000015" })).toBe("too-many-decimals");
    expect(send(caseFile({ type: "uint", precision: 1 }), { kind: "number", text: "1.50" })).toBe(16n);
  });

  it("takes uint text only as digits with an optional '.' and digits", () => {
    for (const text of ["", " 1", "1 ", "1e3", "-1", "+1", "1,5", ".5", "1.", "0x10", "١", "1_000"])
      expect(send(UINT18, { kind: "number", text })).toBe("not-a-number");
    expect(send(UINT18, { kind: "number", text: 10 } as unknown as AnswerInput)).toBe("not-a-number");
  });

  it("refuses a day that does not exist or a date outside 1970-01-01..275760-09-13 (M-A4)", () => {
    for (const [year, month, day] of [
      [2026, 2, 29],
      [2026, 2, 30],
      [2026, 13, 1],
      [2026, 0, 1],
      [2026, 4, 31],
      [2026, 1, 0],
      [2026, 1, 1.5],
      [NaN, 1, 1],
    ])
      expect(send(DATETIME, { kind: "date", year, month, day } as AnswerInput)).toBe("invalid-date");
    expect(send(DATETIME, { kind: "date", year: 2024, month: 2, day: 29 })).toBe(1709164801n);
    expect(send(DATETIME, { kind: "date", year: 1969, month: 12, day: 31 })).toBe("date-out-of-range");
    expect(send(DATETIME, { kind: "date", year: 99, month: 1, day: 1 })).toBe("date-out-of-range");
    expect(send(DATETIME, { kind: "date", year: 275760, month: 9, day: 13 })).toBe(8640000000001n);
    expect(send(DATETIME, { kind: "date", year: 275760, month: 9, day: 14 })).toBe("date-out-of-range");
  });

  it("refuses a hash that is not 0x + 1..64 hex digits of one case, or 0xff..fe and above", () => {
    const mixed = `0x${"aB".repeat(32)}`;
    for (const text of [mixed, "0xAbCd", HASH.slice(2), HASH.replace("0x", "0X"), `${HASH}0`, "0x", "0xg", ` ${HASH}`])
      expect(send(HASHES, { kind: "hash", text })).toBe("invalid-hash");
    expect(send(HASHES, { kind: "hash", text: `0x${"f".repeat(63)}d` })).toBe(MAX - 1n);
    expect(send(HASHES, { kind: "hash", text: `0x${"f".repeat(63)}e` })).toBe("above-max");
    expect(send(HASHES, { kind: "hash", text: `0x${"f".repeat(64)}` })).toBe("above-max");
  });

  it("refuses an answer the options do not offer", () => {
    expect(send(YES_NO, { kind: "number", text: "1" })).toBe("not-offered");
    expect(send(UINT18, { kind: "option", position: 0 })).toBe("not-offered");
    expect(send(ABC, { kind: "date", year: 2026, month: 1, day: 1 })).toBe("not-offered");
    expect(send(DATETIME, { kind: "hash", text: HASH })).toBe("not-offered");
    expect(send(HASHES, { kind: "options", positions: [] })).toBe("not-offered");
    const int = caseFile({ type: "int" });
    expect(send(int, { kind: "number", text: "1" })).toBe("not-offered");
    expect(send(int, { kind: "refuse" })).toBe(0n);
    const tooMany = caseFile({ type: "multiple-select", titles: Array.from({ length: 256 }, () => "t") });
    expect(send(tooMany, { kind: "options", positions: [0] })).toBe("not-offered");
    expect(send(tooMany, { kind: "refuse" })).toBe(0n);
  });

  it("returns invalid-input for input that is not an answer, never throwing", () => {
    for (const input of [null, undefined, 3, "refuse", [], {}, { kind: 1 }, { kind: "vote" }, { kind: "options" }])
      expect(send(ABC, input as unknown as AnswerInput)).toBe("invalid-input");
  });
});

describe("checkRuling", () => {
  it("accepts a canonical ruling within numberOfChoices that the options give", () => {
    expect(checkRuling(YES_NO, "2", 2n)).toMatchObject({ ok: true, ruling: 2n, decoded: { label: "No" } });
    expect(checkRuling(YES_NO, ATS_KEY, MAX)).toMatchObject({ ok: true, ruling: MAX });
    expect(checkRuling(YES_NO, 0, 0n)).toMatchObject({ ok: true, ruling: 0n, decoded: { kind: "refuse" } });
    expect(checkRuling(ABC, "0x0000000000000000000000000000000000000000000000000000000000000006", MAX)).toMatchObject({
      ok: true,
      ruling: 6n,
      decoded: { label: "A / C" },
    });
  });

  it("refuses values that are not canonical, above numberOfChoices, or not an answer of the options", () => {
    expect(checkRuling(YES_NO, "", MAX)).toEqual({ ok: false, error: "not-canonical" });
    expect(checkRuling(YES_NO, "0x03", 2n)).toEqual({ ok: false, error: "above-number-of-choices" });
    expect(checkRuling(YES_NO, "3", MAX)).toEqual({ ok: false, error: "not-an-answer" });
    expect(checkRuling(ABC, 9n, MAX)).toEqual({ ok: false, error: "not-an-answer" });
    expect(checkRuling(UINT18, MAX, MAX)).toEqual({ ok: false, error: "not-an-answer" });
    expect(checkRuling(caseFile({ type: "bool" }), 2n, MAX)).toEqual({ ok: false, error: "not-offered" });
    expect(checkRuling(DATETIME, 1700000001n, MAX)).toEqual({ ok: false, error: "not-whole-day" });
    expect(checkRuling(DATETIME, 1699920001n, MAX)).toMatchObject({ ok: true, decoded: { date: "2023-11-14" } });
  });
});

describe("decodeRuling: master's vectors", () => {
  it("reads ruling 0 as Refuse whether given as '0', 0 or 0n", () => {
    for (const ruling of ["0", 0, 0n, "0x0"])
      expect(decodeRuling(UINT18, ruling)).toEqual({ kind: "refuse", ruling: 0n, label: REFUSE_LABEL });
  });

  it("names ruling 2^256 - 1 'Answered too soon' for any type, with the reserved label beside it", () => {
    expect(decodeRuling(YES_NO, MAX)).toEqual({
      kind: "answered-too-soon",
      ruling: MAX,
      label: "Answered too soon",
      reservedLabel: "Answered Too Soon",
    });
    expect(label(UINT18, MAX)).toBe("Answered too soon");
    expect(
      label(
        reality({ type: "single-select", titles: ["No", "Sí"], reserved: { [ATS_KEY]: "Respondió demasiado pronto" } }),
        MAX.toString(),
      ),
    ).toBe("Answered too soon");
    expect(decodeRuling(caseFile({ type: "single-select", titles: ["No"] }), MAX)).toEqual({
      kind: "answered-too-soon",
      ruling: MAX,
      label: "Answered too soon",
    });
  });

  it("single-select: ruling n is option n - 1; past the list is not in the list", () => {
    expect(label(YES_NO, "1")).toBe("Yes");
    expect(label(YES_NO, "2")).toBe("No");
    expect(decodeRuling(YES_NO, "3")).toEqual({ kind: "unknown", ruling: 3n, reason: "not-in-list" });
  });

  it("bool: ruling 1 is No, 2 is Yes", () => {
    const bool = caseFile({ type: "bool" });
    expect(label(bool, "1")).toBe("No");
    expect(label(bool, "2")).toBe("Yes");
    expect(decodeRuling(bool, "3")).toMatchObject({ kind: "unknown", reason: "not-in-list" });
  });

  it("multiple-select: the options set, joined by ' / '", () => {
    const vectors = ["A", "B", "A / B", "C", "A / C", "B / C", "A / B / C"];
    for (const [index, text] of vectors.entries()) expect(label(ABC, String(index + 2))).toBe(text);
    expect(label(caseFile({ type: "multiple-select", titles: ["A", "B", "C", "D", "E"] }), "18")).toBe("A / E");
  });

  it("uint with 18 decimals in each display mode", () => {
    expect(label(UINT18, "1")).toBe("0");
    expect(label(UINT18, "2")).toBe("0.000000000000000001");
    expect(label(UINT18, "2", "sci")).toBe("1e-18");
    expect(label(UINT18, "2", "hex")).toBe(`0x${"0".repeat(63)}1`);
    expect(label(UINT18, "101", "sci")).toBe("1e-16");
    expect(label(UINT18, "1000000000000000001")).toBe("1");
    expect(label(UINT18, "1500000000000000001")).toBe("1.5");
    expect(label(UINT18, "1500000000000000001", "sci")).toBe("1.5");
    expect(label(UINT18, "1000000000000000000000000000000000000001")).toBe("1000000000000000000000");
    expect(label(UINT18, "1000000000000000000000000000000000000001", "sci")).toBe("1000000000000000000000");
    expect(label(UINT18, "1000000000000001", "sci")).toBe("1e-3");
    expect(label(UINT18, "10000000000000001", "sci")).toBe("0.01");
  });

  it("uint with 0 decimals", () => {
    expect(label(UINT0, "2")).toBe("1");
    expect(label(UINT0, "17")).toBe("16");
    expect(label(UINT0, "1000000000000000000001")).toBe("1000000000000000000000");
  });

  it("int, two's complement; a negative value keeps the same text in every mode", () => {
    const int = caseFile({ type: "int" });
    expect(label(int, "2")).toBe("1");
    const minusFive = "115792089237316195423570985008687907853269984665640564039457584007913129639932";
    for (const display of ["dec", "sci", "hex"] as const) expect(label(int, minusFive, display)).toBe("-5");
    expect(label(int, (1n << 255n).toString())).toBe(((1n << 255n) - 1n).toString());
    expect(label(caseFile({ type: "int", precision: 18 }), minusFive)).toBe("-5e-18");
  });

  it("hash: the answer as 0x + 64 lowercase hex", () => {
    expect(label(HASHES, (BigInt(HASH) + 1n).toString())).toBe(HASH);
  });

  it("datetime at day precision: a UTC date, flagged with the time of day when not a whole day", () => {
    expect(decodeRuling(DATETIME, "1704067201")).toEqual({
      kind: "date",
      ruling: 1704067201n,
      timestamp: 1704067200n,
      wholeDay: true,
      date: "2024-01-01",
      label: "2024-01-01",
    });
    expect(label(DATETIME, "1704070801")).toBe("[Invalid datetime]: 2024-01-01 01hr");
    expect(label(DATETIME, "1704067262")).toBe("[Invalid datetime]: 2024-01-01 00:01:01");
    expect(label(DATETIME, "1735689600")).toBe("[Invalid datetime]: 2024-12-31 23:59:59");
    expect(decodeRuling(DATETIME, "1704070801")).toEqual({
      kind: "date",
      ruling: 1704070801n,
      timestamp: 1704070800n,
      wholeDay: false,
      label: "[Invalid datetime]: 2024-01-01 01hr",
    });
    expect(label(DATETIME, "1795046401")).toBe("2026-11-19");
  });
});

describe("decodeRuling: exact values", () => {
  it("decodes a uint exactly above 20 decimals", () => {
    const p40 = caseFile({ type: "uint", precision: 40 });
    expect(label(p40, "2")).toBe(`0.${"0".repeat(39)}1`);
    expect(label(p40, "2", "sci")).toBe("1e-40");
    expect(label(caseFile({ type: "uint", precision: 77 }), (MAX - 1n).toString())).toBe(
      "1.15792089237316195423570985008687907853269984665640564039457584007913129639933",
    );
  });

  it("names bits past the list by option number", () => {
    expect(decodeRuling(ABC, 10n)).toEqual({
      kind: "options",
      ruling: 10n,
      positions: [0],
      notInList: [3],
      label: "A / option 4, not in list",
    });
    expect(label(caseFile({ type: "multiple-select", titles: [] }), 3n)).toBe("option 2, not in list");
  });

  it("reads a reserved ruling outside the type's answers as its label, and marks a type answer that is also reserved", () => {
    const options = caseFile({
      type: "single-select",
      titles: ["No", "Yes"],
      reserved: { "0x03": "Other", "2": "Again" },
    });
    expect(decodeRuling(options, 3n)).toEqual({ kind: "reserved", ruling: 3n, label: "Other" });
    expect(decodeRuling(options, 2n)).toEqual({
      kind: "option",
      ruling: 2n,
      position: 1,
      label: "Yes",
      reservedLabel: "Again",
    });
    expect(decodeRuling(caseFile({ type: "string", reserved: { "5": "Five" } }), 5n)).toMatchObject({
      kind: "reserved",
      label: "Five",
    });
  });

  it("says why a ruling reads as nothing", () => {
    for (const value of [null, undefined, "", "0x", -1, -1n, MAX + 1n, "abc", 1.5])
      expect(decodeRuling(YES_NO, value)).toEqual({ kind: "unknown", reason: "not-a-ruling" });
    expect(decodeRuling(caseFile({ type: "address" }), 2n)).toEqual({
      kind: "unknown",
      ruling: 2n,
      reason: "unsupported-type",
    });
    expect(decodeRuling(caseFile({ type: "uint", precision: 78 }), 2n)).toEqual({
      kind: "unknown",
      ruling: 2n,
      reason: "no-options",
    });
    expect(decodeRuling(DATETIME, 8640000000002n)).toEqual({
      kind: "unknown",
      ruling: 8640000000002n,
      reason: "date-out-of-range",
    });
  });
});

describe("answer formats return values for any input", () => {
  it("never throws on junk options, inputs, rulings or bounds", () => {
    const junk: unknown[] = [
      null,
      undefined,
      0,
      -1,
      1.5,
      NaN,
      "",
      "x",
      "0x",
      [],
      [null],
      {},
      { kind: "number" },
      MAX,
      -MAX,
      Symbol("s"),
    ];
    const optionValues: unknown[] = [
      ...junk,
      { type: "multiple-select", titles: junk, reserved: { "": 1, "1": null, x: {} } },
      { type: "uint", precision: junk },
      { type: "datetime", titles: "x", reserved: [] },
      { type: "hash", reserved: null },
      { type: "int", precision: "77" },
    ];
    const inputs: unknown[] = [
      ...junk,
      { kind: "option", position: junk },
      { kind: "options", positions: junk },
      { kind: "options", positions: [Symbol("p")] },
      { kind: "number", text: junk },
      { kind: "date", year: "2026", month: 1, day: 1 },
      { kind: "hash", text: 5 },
      { kind: "reserved", ruling: "3" },
    ];
    for (const value of optionValues)
      for (const flag of [true, false]) {
        const options = answerOptions(value, { reality: flag });
        for (const input of inputs)
          for (const bound of [MAX, 0n, "x"])
            expect(() => encodeAnswer(options, input as AnswerInput, bound)).not.toThrow();
        for (const ruling of [...junk, 1n, 2n, 3n, MAX - 1n, 1n << 200n])
          for (const display of ["dec", "sci", "hex"] as const) {
            expect(() => decodeRuling(options, ruling, display)).not.toThrow();
            expect(() => checkRuling(options, ruling, MAX)).not.toThrow();
          }
      }
  });

  it("reads options it cannot read as a single-select with no titles, and an input it cannot read as invalid-input", () => {
    const fail = (): never => {
      throw new Error("unreadable");
    };
    const unreadable = <T extends object>(target: T, key: PropertyKey): T =>
      Object.defineProperty(target, key, { enumerable: true, get: fail });
    const revoked = () => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      return proxy;
    };
    const optionValues: unknown[] = [
      unreadable({}, "type"),
      unreadable({ type: "multiple-select" }, "titles"),
      { type: "single-select", titles: unreadable(["a", "b"], 1) },
      { type: "single-select", titles: ["a"], reserved: unreadable({ "2": "Other" }, "3") },
      unreadable({ type: "uint" }, "precision"),
      new Proxy({ type: "hash" }, { get: fail }),
      revoked(),
    ];
    for (const value of optionValues) {
      expect(caseFile(value)).toEqual(caseFile(undefined));
      expect(reality(value)).toEqual(reality(undefined));
    }
    const inputs: [AnswerOptions, unknown][] = [
      [ABC, unreadable({}, "kind")],
      [ABC, unreadable({ kind: "options" }, "positions")],
      [ABC, { kind: "options", positions: unreadable([0, 1], 1) }],
      [ABC, revoked()],
      [YES_NO, unreadable({ kind: "option" }, "position")],
      [YES_NO, unreadable({ kind: "reserved" }, "ruling")],
      [UINT18, unreadable({ kind: "number" }, "text")],
      [DATETIME, unreadable({ kind: "date", year: 2026, month: 1 }, "day")],
      [HASHES, unreadable({ kind: "hash" }, "text")],
    ];
    for (const [options, input] of inputs)
      expect(encodeAnswer(options, input as AnswerInput, MAX)).toEqual({ ok: false, error: "invalid-input" });
  });
});

describe("decimal trim: linear, same results", () => {
  it("refuses 2,000,000 fraction zeros then a 1 at precision 18, within the test timeout", () => {
    const options = answerOptions({ type: "uint", precision: 18 }, { reality: false });
    expect(encodeAnswer(options, { kind: "number", text: `0.${"0".repeat(2_000_000)}1` }, MAX)).toEqual({
      ok: false,
      error: "too-many-decimals",
    });
  });

  it("keeps trailing-zero handling: 1.500 at precision 3 is 1.5, 2.000 is 2", () => {
    const options = answerOptions({ type: "uint", precision: 3 }, { reality: false });
    expect(encodeAnswer(options, { kind: "number", text: "1.500" }, MAX)).toMatchObject({
      ok: true,
      ruling: 1501n,
      decoded: { value: "1.5" },
    });
    expect(encodeAnswer(options, { kind: "number", text: "2.000" }, MAX)).toMatchObject({ ok: true, ruling: 2001n });
    expect(decodeRuling(options, 1_000_001n, "sci")).toMatchObject({ label: "1000" });
    expect(decodeRuling(options, 1_200_001n, "sci")).toMatchObject({ label: "1200" });
  });
});
