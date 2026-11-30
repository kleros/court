// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { answerOptions, decodeRuling, NONE_OF_THE_OPTIONS_LABEL, REFUSE_LABEL } from "./answer-format.ts";
import {
  classifyLookAlikes,
  LOOK_ALIKE_LIMITS,
  lookAlikes,
  needsNumber,
  parseConfusables,
  type ConfusablesTable,
  type LookAlikeResult,
} from "./look-alike.ts";
import * as data from "./unicode-confusables.ts";

const table = parseConfusables(data) as ConfusablesTable;
const MAX = (1n << 256n) - 1n;

const optionsOf = (rulingOptions: unknown, reality = false) => answerOptions(rulingOptions, { reality });
const single = (...titles: string[]) => optionsOf({ type: "single-select", titles });
const multiple = (...titles: string[]) => optionsOf({ type: "multiple-select", titles });
const flagged = (result: LookAlikeResult) => (result.every ? "every" : result.rulings);

describe("the generated table (scripts/generate-confusables.js)", () => {
  it("is Unicode 18.0.0 confusables.txt with the pinned SHA-256, every mapping parsed", () => {
    expect(data.CONFUSABLES_SOURCE).toEqual({
      version: "18.0.0",
      sha256: "6ed3ee967c9dfdf6677d563c9985182fbc50a2efb7d6059cd57b2e2ce18f5b92",
      url: "https://www.unicode.org/Public/18.0.0/security/confusables.txt",
      entries: 6712,
    });
    expect(table.size).toBe(6712);
    // The Unicode License v3 goes with the data (also in a minified build, where comments are dropped).
    expect(data.CONFUSABLES_NOTICE).toContain("Permission is hereby granted, free of charge");
    // The classic mappings the keys must not lose.
    expect(["I", "1", "|", "0", "m", "\u0435", "\u039F"].map((c) => table.get(c.codePointAt(0) as number))).toEqual([
      "l",
      "l",
      "l",
      "O",
      "rn",
      "e",
      "O",
    ]);
  });

  it("refuses data of another version or hash, a malformed entry, or a count that differs from the source's", () => {
    const source = data.CONFUSABLES_SOURCE;
    expect(parseConfusables({ ...data, CONFUSABLES_SOURCE: { ...source, version: "17.0.0" } })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES_SOURCE: { ...source, sha256: "00" } })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES_SOURCE: { ...source, entries: 6711 } })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES: [...data.CONFUSABLES, "zz:0041"] })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES: [...data.CONFUSABLES, "0049:006C"] })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES: data.CONFUSABLES.slice(1) })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES_NOTICE: undefined })).toBeUndefined();
    expect(parseConfusables({ ...data, CONFUSABLES_NOTICE: "# Version: 18.0.0" })).toBeUndefined();
    expect(parseConfusables(null)).toBeUndefined();
    expect(parseConfusables("data")).toBeUndefined();
  });
});

describe("look-alikes: numbers shown on read-only displays (D-11, C15, M-B3)", () => {
  const golden: [string, string, string][] = [
    ["capital I for l", "Valid", "VaIid"],
    ["digit 1 for l", "Valid", "Va1id"],
    ["| for l", "Valid", "Va|id"],
    ["digit 0 for O", "NO", "N0"],
    ["digit 0 for o (only after folding the skeleton)", "No", "N0"],
    ["rn for m", "modern", "rnodern"],
    ["Cyrillic letters", "Accept", "\u0410\u0441\u0441\u0435\u0440t"],
    ["Cyrillic e", "Yes", "Y\u0435s"],
    ["Greek letters", "ON", "\u039F\u039D"],
    ["Greek capital upsilon", "Yes", "\u03A5es"],
    ["fullwidth forms", "Yes", "\uFF39\uFF45\uFF53"],
    ["zero-width space", "Yes", "Y\u200Bes"],
    ["zero-width joiner and word joiner", "Yes", "Y\u200De\u2060s"],
    ["right-to-left override", "Yes", "\u202EYes\u202C"],
    ["right-to-left mark and isolates", "Yes", "\u200FYe\u2067s\u2069"],
    ["case only", "Yes", "YES"],
    ["case only, lower", "Yes", "yes"],
    ["spaces", "Yes please", "  Yes \u00A0 please "],
    ["upper case with digits for letters (capital I and digit 1)", "Invalid answer", "INVAL1D ANSWER"],
  ];
  for (const [name, a, b] of golden)
    it(`flags both titles: ${name} (${JSON.stringify(a)} / ${JSON.stringify(b)})`, () => {
      expect(flagged(lookAlikes(single("Other", a, b), table))).toEqual([2n, 3n]);
    });

  const builtIns: [string, string, bigint[]][] = [
    ["Refuse's label", REFUSE_LABEL, [0n, 2n]],
    ["Refuse to Arbitrate", "Refuse to Arbitrate", [0n, 2n]],
    ["Refuse with digit 0", "Refuse t0 Arbitrate", [0n, 2n]],
    ["Refuse in capitals with digit 0", "REFUSE T0 ARBITRATE", [0n, 2n]],
    ["Refuse with capital I for l", "Refuse to ArbItrate", [0n, 2n]],
    ["Refuse's Invalid", "InvaIid", [0n, 2n]],
    ["None of the options (control text in a single-select)", "None of the options", [2n]],
    ["None of the options with digit 0", "N0ne of the options", [2n]],
    ["Answered Too Soon", "Answered Too Soon", [2n, MAX]],
    ["Answered too soon, with capital I and digit 0", "Answered t0o soon", [2n, MAX]],
    ["Submit", "Submit", [2n]],
    ["SUBM1T", "SUBM1T", [2n]],
    ["Subrnit", "Subrnit", [2n]],
    ["Reveal", "Reveal", [2n]],
    ["ReveaI", "ReveaI", [2n]],
  ];
  for (const [name, title, rulings] of builtIns)
    it(`flags a title that looks like a built-in answer or control: ${name}`, () => {
      expect(flagged(lookAlikes(single("Yes", title), table))).toEqual(rulings);
    });

  it("flags a title that looks like None of the options in a multiple-select, and ruling 1 with it", () => {
    const result = lookAlikes(multiple("Red", "N0ne of the options"), table);
    expect(result).toEqual({ every: false, rulings: [1n, 3n], positions: [1] });
    expect(needsNumber(result, 1n)).toBe(true);
    expect(needsNumber(result, 2n)).toBe(false);
    expect(needsNumber(result, 3n)).toBe(true);
    // Any set with the flagged option ticked.
    expect(needsNumber(result, 4n)).toBe(true);
  });

  it("flags a reserved label that looks like a title, and the title", () => {
    const options = optionsOf({ type: "single-select", titles: ["Yes", "No"], reserved: { "7": "N0" } });
    expect(flagged(lookAlikes(options, table))).toEqual([2n, 7n]);
  });

  it("keeps the court's own Answered Too Soon answer unflagged (a reserved 2^256 - 1 of that name)", () => {
    const ats = `0x${"f".repeat(64)}`;
    const options = optionsOf({
      type: "single-select",
      titles: ["Yes", "No"],
      reserved: { [ats]: "Answered Too Soon" },
    });
    expect(lookAlikes(options, table)).toEqual({ every: false, rulings: [], positions: [] });
    const reality = optionsOf(
      { type: "single-select", titles: ["Yes", "No"], reserved: { [ats]: "Answered Too Soon" } },
      true,
    );
    expect(lookAlikes(reality, table)).toEqual({ every: false, rulings: [], positions: [] });
    const other = optionsOf({ type: "single-select", titles: ["Yes"], reserved: { "5": "Answered too soon" } });
    expect(flagged(lookAlikes(other, table))).toEqual([5n, MAX]);
  });

  it("flags multiple-select options whose combination reads as Refuse's label, and every set with them ticked", () => {
    const result = lookAlikes(multiple("Refuse to Arbitrate", "Invalid", "Other"), table);
    expect(result).toMatchObject({ every: false, positions: [0, 1] });
    // Both ticked: ruling 0b11 + 1 decodes to "Refuse to Arbitrate / Invalid".
    expect(needsNumber(result, 4n)).toBe(true);
    expect(needsNumber(result, 0n)).toBe(true);
    expect(needsNumber(result, 5n)).toBe(false);
    expect(needsNumber(result, 1n)).toBe(false);
  });

  it("flags a multiple-select reserved label that reads like a combination of titles, and those titles", () => {
    const options = optionsOf({
      type: "multiple-select",
      titles: ["Yes", "No", "Other"],
      reserved: { "77": "Yes / No" },
    });
    const result = lookAlikes(options, table);
    expect(result).toEqual({ every: false, rulings: [2n, 3n, 77n], positions: [0, 1] });
    // Both ticked: ruling 0b11 + 1 decodes to "Yes / No".
    expect(decodeRuling(options, 4n)).toMatchObject({ label: "Yes / No" });
    expect(needsNumber(result, 4n)).toBe(true);
    expect(needsNumber(result, 5n)).toBe(false);
  });

  it('shows every number in a multiple-select with "/" in a title: two sets of options can read the same', () => {
    const options = multiple("A / B", "C", "A", "B / C");
    // Options 1 + 2 and options 3 + 4 both read "A / B / C".
    expect(decodeRuling(options, 4n)).toMatchObject({ label: "A / B / C" });
    expect(decodeRuling(options, 13n)).toMatchObject({ label: "A / B / C" });
    const result = lookAlikes(options, table);
    expect(result).toEqual({ every: true, reason: "slash-in-title" });
    expect(needsNumber(result, 4n)).toBe(true);
    expect(needsNumber(result, 13n)).toBe(true);
    expect(needsNumber(result, 1n)).toBe(true);
    // A title that combines others, and characters the table maps to "/" alone.
    expect(lookAlikes(multiple("Yes", "No", "Yes / No"), table)).toEqual({ every: true, reason: "slash-in-title" });
    for (const slash of ["\u2215", "\u2044", "\uFF0F"])
      expect(lookAlikes(multiple(`A ${slash} B`, "C", "A", `B ${slash} C`), table)).toEqual({
        every: true,
        reason: "slash-in-title",
      });
    // "/" in a single-select title, or only in the court's own Refuse label, changes nothing; nor do characters whose
    // prototype holds "/" among other characters (percent and per mille signs).
    expect(lookAlikes(single("A / B", "C"), table)).toEqual({ every: false, rulings: [], positions: [] });
    expect(lookAlikes(multiple("A", "B", "C"), table)).toEqual({ every: false, rulings: [], positions: [] });
    expect(lookAlikes(multiple("10%", "20%", "30%", "5\u2030"), table)).toEqual({
      every: false,
      rulings: [],
      positions: [],
    });
  });

  const ordinary: [string, unknown][] = [
    ["Yes / No", { type: "single-select", titles: ["Yes", "No"] }],
    ["Yes / No / Maybe", { type: "single-select", titles: ["Yes", "No", "Maybe"] }],
    ["Accept / Reject", { type: "single-select", titles: ["Accept", "Reject"] }],
    ["a registry's answers", { type: "single-select", titles: ["Yes, Add It", "No, Don't Add It"] }],
    ["two names", { type: "single-select", titles: ["Harris", "Trump"] }],
    ["two names with diacritics", { type: "single-select", titles: ["C\u0103lin Georgescu", "Elena Lasconi"] }],
    ["No / S\u00ED", { type: "single-select", titles: ["No", "S\u00ED"] }],
    ["a trailing space", { type: "single-select", titles: ["Yes", "No "] }],
    ["colours and a number", { type: "multiple-select", titles: ["Red", "Blue", "1234", "Yellow"] }],
    ["one and two", { type: "single-select", titles: ["1", "2"] }],
    ["uint", { type: "uint", precision: 0 }],
    ["no options", undefined],
  ];
  for (const [name, rulingOptions] of ordinary)
    it(`flags nothing in ordinary distinct answers: ${name}`, () => {
      const result = lookAlikes(optionsOf(rulingOptions), table);
      expect(result).toEqual({ every: false, rulings: [], positions: [] });
      expect(needsNumber(result, 1n)).toBe(false);
      expect(needsNumber(result, 0n)).toBe(false);
    });

  it("never renames: the classification only returns rulings; the options are untouched", () => {
    const options = single("Yes", "YES");
    const before = JSON.stringify(options, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    lookAlikes(options, table);
    expect(JSON.stringify(options, (_, v) => (typeof v === "bigint" ? v.toString() : v))).toBe(before);
    expect(options.options.map((option) => option.label)).toEqual(["Yes", "YES"]);
  });
});

describe("invisible and blank characters: a text with them reads as the text without them (D-11)", () => {
  const hex = (character: string) =>
    `U+${(character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`;
  // [a text, the options that hold it as the variant, their classification]: another answer, built-in answers, controls.
  const targets: [string, (variant: string) => ReturnType<typeof single>, (bigint | string)[]][] = [
    ["Yes please", (variant) => single("Other", "Yes please", variant), [2n, 3n]],
    ["Refuse to Arbitrate", (variant) => single("Yes", variant), [0n, 2n]],
    ["None of the options", (variant) => single("Yes", variant), [2n]],
    ["Answered Too Soon", (variant) => single("Yes", variant), [2n, MAX]],
    ["Submit", (variant) => single("Yes", variant), [2n]],
    ["Reveal", (variant) => single("Yes", variant), [2n]],
  ];
  // Start, end, inside a word (when asked), next to a space (texts with one).
  const placements = (text: string, character: string, inWord: boolean): [string, string][] => {
    const space = text.indexOf(" ");
    return [
      ["start", `${character}${text}`],
      ["end", `${text}${character}`],
      ...(inWord ? [["inside a word", `${text.slice(0, 2)}${character}${text.slice(2)}`] as [string, string]] : []),
      ...(space < 0
        ? []
        : [["next to a space", `${text.slice(0, space + 1)}${character}${text.slice(space + 1)}`] as [string, string]]),
    ];
  };
  const flagsEveryPlacement = (character: string, inWord: boolean) => {
    for (const [text, options, rulings] of targets)
      for (const [where, variant] of placements(text, character, inWord))
        expect([text, where, flagged(lookAlikes(options(variant), table))]).toEqual([text, where, rulings]);
  };

  // Control and format characters, and the object replacement character, read as no text: removed (U+0600 has a
  // visible glyph: removing it only adds look-alikes). U+0085 (next line) is White_Space too, and it is removed, not
  // read as a space: CSS does not treat it as document white space, so it is not shown as a gap between words.
  for (const character of ["\u0000", "\u001F", "\u007F", "\u0085", "\u009F", "\u0600", "\uFFF9", "\uFFFC"])
    it(`flags a text that equals another answer or a control text plus ${hex(character)}, at every place`, () => {
      flagsEveryPlacement(character, true);
    });

  // Blank characters (U+2800 and the others the table maps to a space) read as a space.
  for (const character of ["\u2800", "\u3000", "\u2028", "\u00A0"])
    it(`flags a text that equals another answer or a control text plus ${hex(character)} at its ends or by a space`, () => {
      flagsEveryPlacement(character, false);
    });

  it("reads tab, line feed, vertical tab, form feed and carriage return as a space", () => {
    for (const character of ["\t", "\n", "\v", "\f", "\r"]) {
      expect(flagged(lookAlikes(single("Yes", `Refuse${character}to Arbitrate`), table))).toEqual([0n, 2n]);
      expect(flagged(lookAlikes(single("Other", "Yes please", `Yes${character}please`), table))).toEqual([2n, 3n]);
    }
  });

  it("flags nothing in ordinary distinct answers that hold such characters", () => {
    expect(lookAlikes(single("Yes\u2800please", "No"), table)).toEqual({ every: false, rulings: [], positions: [] });
    expect(lookAlikes(single("Yes\u0000", "No\uFFFC"), table)).toEqual({ every: false, rulings: [], positions: [] });
    expect(lookAlikes(multiple("Red\u0085", "Blue", "\u2800Green"), table)).toEqual({
      every: false,
      rulings: [],
      positions: [],
    });
  });
});

describe("keys: a superset of skeleton(t), skeleton(fold(t)) and fold(skeleton(t))", () => {
  // The three keys of the brief, computed here from the same table, to show every pair they join is joined.
  const normalise = (text: string) =>
    text
      .normalize("NFKC")
      .replace(/[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
  const skeleton = (text: string) =>
    [...text.normalize("NFD")]
      .map((c) => table.get(c.codePointAt(0) as number) ?? c)
      .join("")
      .normalize("NFD");
  const fold = (text: string) => text.toUpperCase().toLowerCase();
  const briefKeys = (text: string) => {
    const n = normalise(text);
    return [skeleton(n), skeleton(fold(n)), fold(skeleton(n))];
  };
  const pairs: [string, string][] = [
    ["Invalid", "InvaIid"],
    ["No", "N0"],
    ["modern", "rnodern"],
    ["Yes", "YES"],
    ["Yes", "Y\u0435s"],
    ["Refuse to Arbitrate", "Refuse t0 Arbitrate"],
    ["Valid", "Va|id"],
    ["Stra\u00DFe", "STRASSE"],
  ];
  it("flags every pair the brief's keys join", () => {
    for (const [a, b] of pairs) {
      const [ka, kb] = [briefKeys(a), briefKeys(b)];
      expect(ka.some((key, index) => key === kb[index])).toBe(true);
      // Both titles (and Refuse too where they also read as Refuse's words).
      expect(flagged(lookAlikes(single("Other", a, b), table))).toEqual(expect.arrayContaining([2n, 3n]));
    }
  });

  it("also flags upper-case look-alikes that none of the brief's keys join", () => {
    for (const [a, b] of [
      ["Refuse to Arbitrate", "REFUSE T0 ARBITRATE"],
      ["Submit", "SUBM1T"],
      ["Invalid", "INVAL1D"],
    ] as const) {
      const [ka, kb] = [briefKeys(a), briefKeys(b)];
      expect(ka.some((key, index) => key === kb[index])).toBe(false);
      expect(flagged(lookAlikes(single("Other", a, b), table))).toContain(3n);
    }
  });
});

describe("bounds and failures: never fewer numbers than needed", () => {
  it(`shows every number when a title is longer than ${LOOK_ALIKE_LIMITS.textLength} code units (not compared)`, () => {
    // The long title reads "Yes" once its invisible characters are removed: the short "Yes" needs its number too.
    const long = `Yes${"\u200B".repeat(LOOK_ALIKE_LIMITS.textLength)}`;
    const both = lookAlikes(single("Yes", long), table);
    expect(both).toEqual({ every: true, reason: "too-much-text" });
    expect(needsNumber(both, 1n)).toBe(true);
    expect(needsNumber(both, 2n)).toBe(true);
    expect(flagged(lookAlikes(single("No", long), table))).toBe("every");
    expect(flagged(lookAlikes(single("No", `${"\u200B".repeat(LOOK_ALIKE_LIMITS.textLength)}Submit`), table))).toBe(
      "every",
    );
    const set = lookAlikes(multiple("Yes", long, "No"), table);
    expect(set).toEqual({ every: true, reason: "too-much-text" });
    expect(needsNumber(set, 2n)).toBe(true);
  });

  it("shows every number when a title's normalised or mapped form grows past the bound", () => {
    // U+FDFA is one code unit and 18 after NFKC.
    const grows = "\uFDFA".repeat(1_000);
    expect(grows.length).toBeLessThanOrEqual(LOOK_ALIKE_LIMITS.textLength);
    const result = lookAlikes(single("No", grows), table);
    expect(result).toEqual({ every: true, reason: "too-much-text" });
    expect(needsNumber(result, 1n)).toBe(true);
  });

  it("shows every number when the options hold too many texts or too much text in all", () => {
    const many = Array.from({ length: LOOK_ALIKE_LIMITS.texts }, (_, index) => `Option ${index}`);
    const tooMany = lookAlikes(single(...many), table);
    expect(tooMany).toEqual({ every: true, reason: "too-much-text" });
    expect(needsNumber(tooMany, 1n)).toBe(true);
    const big = Array.from({ length: 20 }, (_, index) => `${index}${"a".repeat(4_000)}`);
    expect(lookAlikes(single(...big), table)).toEqual({ every: true, reason: "too-much-text" });
  });

  it("stays fast on titles that grow under normalisation, just inside the per-text bounds", () => {
    const unit = "\uFDFA\u200B\u202E m1I|0";
    const growing = Array.from({ length: 4 }, (_, index) => `${index}${unit.repeat(370)}`);
    expect(growing.every((title) => title.length <= LOOK_ALIKE_LIMITS.textLength)).toBe(true);
    const started = performance.now();
    const result = lookAlikes(single(...growing), table);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(result).toEqual({ every: false, rulings: [], positions: [] });
  });

  it(`shows every number once ${LOOK_ALIKE_LIMITS.work} code units of forms are produced, and stays fast`, () => {
    // Each title is 901 code units and about 16,200 after NFKC, under every per-text bound.
    const growing = Array.from({ length: 24 }, (_, index) => `${"\uFDFA".repeat(900)}${index % 10}`);
    expect(growing.reduce((sum, title) => sum + title.length, 0)).toBeLessThan(LOOK_ALIKE_LIMITS.totalLength);
    expect((growing[0] as string).normalize("NFKC").length).toBeLessThan(LOOK_ALIKE_LIMITS.formLength);
    const started = performance.now();
    expect(lookAlikes(single(...growing), table)).toEqual({ every: true, reason: "too-much-text" });
    expect(performance.now() - started).toBeLessThan(2_000);
    // A few of them stay under the work bound and are compared.
    expect(lookAlikes(single(...growing.slice(0, 2)), table)).toMatchObject({ every: false });
  });

  it("stays fast on a multiple-select whose reserved labels are made of slashes, at the text limits", () => {
    const titles = Array.from({ length: 255 }, (_, index) => (index % 2 === 0 ? `b${index}` : "a"));
    const reserved = Object.fromEntries(
      Array.from({ length: 125 }, (_, index) => [String(1_000 + index), `${"a/".repeat(250)}${index}`]),
    );
    const options = optionsOf({ type: "multiple-select", titles, reserved });
    const total = [...titles, ...Object.values(reserved)].reduce((sum, text) => sum + text.length, 0);
    expect(total).toBeLessThan(LOOK_ALIKE_LIMITS.totalLength - 200);
    const started = performance.now();
    const result = lookAlikes(options, table);
    expect(performance.now() - started).toBeLessThan(2_000);
    // The "a" titles look alike; each slash label is checked part by part and ends at its last part, no option's.
    if (result.every) throw new Error("every");
    expect(result.positions).toEqual(titles.flatMap((_, index) => (index % 2 === 1 ? [index] : [])));
    // The same labels as titles: every number, as fast.
    const slashTitles = titles.map((title, index) => (index % 2 === 0 ? `${"a/".repeat(250)}${index}` : title));
    const again = performance.now();
    expect(lookAlikes(multiple(...slashTitles), table)).toEqual({ every: true, reason: "slash-in-title" });
    expect(performance.now() - again).toBeLessThan(2_000);
  });

  it("shows every number for options that are not answerOptions' output (never throws)", () => {
    expect(lookAlikes(null as never, table)).toEqual({ every: true, reason: "failed" });
    expect(lookAlikes({ options: 5 } as never, table)).toEqual({ every: true, reason: "failed" });
  });

  it("needsNumber: every ruling when every; a value that is not a ruling shows its number", () => {
    expect(needsNumber({ every: true, reason: "data-unavailable" }, 1n)).toBe(true);
    expect(needsNumber({ every: false, rulings: [], positions: [] }, "abc")).toBe(true);
    expect(needsNumber({ every: false, rulings: [2n], positions: [] }, "2")).toBe(true);
    expect(needsNumber({ every: false, rulings: [2n], positions: [] }, 3n)).toBe(false);
    expect(needsNumber(null as never, 3n)).toBe(true);
  });
});

describe("classifyLookAlikes: the table loads where it is used, and a load that fails shows every number", () => {
  const options = single("Yes", "No");

  it("loads the generated module and classifies", async () => {
    expect(await classifyLookAlikes(single("Yes", "YES"))).toEqual({ every: false, rulings: [1n, 2n], positions: [] });
    expect(await classifyLookAlikes(options)).toEqual({ every: false, rulings: [], positions: [] });
  });

  it("shows every number when the load rejects, never none", async () => {
    const result = await classifyLookAlikes(options, { load: () => Promise.reject(new Error("chunk failed")) });
    expect(result).toEqual({ every: true, reason: "data-unavailable" });
    expect(needsNumber(result, 1n)).toBe(true);
  });

  it("shows every number when the data is malformed", async () => {
    expect(await classifyLookAlikes(options, { load: async () => ({ CONFUSABLES: ["bad"] }) })).toEqual({
      every: true,
      reason: "data-unavailable",
    });
  });

  it("shows every number when the load hangs past the timeout", async () => {
    let fire: (() => void) | undefined;
    const pending = classifyLookAlikes(options, {
      load: () => new Promise(() => {}),
      timeoutMs: 50,
      sleep: (ms, signal) =>
        new Promise((resolve) => {
          expect(ms).toBe(50);
          fire = resolve;
          signal.addEventListener("abort", () => resolve());
        }),
    });
    await Promise.resolve();
    fire?.();
    expect(await pending).toEqual({ every: true, reason: "data-unavailable" });
  });

  it("does not keep a failed load: the next call loads again", async () => {
    let calls = 0;
    const load = async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return data;
    };
    expect(await classifyLookAlikes(single("Yes", "YES"), { load })).toEqual({
      every: true,
      reason: "data-unavailable",
    });
    expect(await classifyLookAlikes(single("Yes", "YES"), { load })).toMatchObject({ every: false, rulings: [1n, 2n] });
  });

  it("falls back to every number when the default dynamic import fails", async () => {
    vi.resetModules();
    vi.doMock("./unicode-confusables.ts", () => {
      throw new Error("chunk load error");
    });
    try {
      const fresh = await import("./look-alike.ts");
      expect(await fresh.classifyLookAlikes(single("Yes", "No"))).toEqual({ every: true, reason: "data-unavailable" });
    } finally {
      vi.doUnmock("./unicode-confusables.ts");
      vi.resetModules();
    }
  });

  it(`labels: ${NONE_OF_THE_OPTIONS_LABEL} and ${REFUSE_LABEL} are the court's own`, () => {
    expect(REFUSE_LABEL.split(" / ")).toEqual(["Refuse to Arbitrate", "Invalid"]);
  });
});
