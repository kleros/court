import { describe, expect, it } from "vitest";
import {
  ANSWERED_TOO_SOON,
  realityPrecision,
  rulingOptionsFromRealityQuestion,
  rulingOptionsFromTemplate,
  safePopulatedJSONForTemplate,
} from "./reality-safe-question.ts";

// Vectors from master's src/temp/reality-safe-question.test.js (origin/master 6df637a), with synthetic questions in
// place of on-chain ones, plus the A1 cap, the M-A3 precision rule and the reason codes of this piece. naivePopulate
// below is the comparison render of core/reality-ruling-options.ts (every placeholder replaced by its parameter as
// written, then JSON.parse), as master's test writes it.

const D = "␟";
const RESERVED = { [ANSWERED_TOO_SOON]: "Answered Too Soon" };

const naivePopulate = (template: string, question: string): Record<string, unknown> => {
  const parts = question.split(D);
  let i = 0;
  const interpolated = template.replace(/%s/g, () => (i < parts.length ? (parts[i++] as string) : ""));
  try {
    return JSON.parse(interpolated.replace(/\0/g, "")) as Record<string, unknown>;
  } catch {
    return { type: "broken-question" };
  }
};

// Built-in Reality.eth v3 templates.
const TEMPLATE_BOOL = '{"title": "%s", "type": "bool", "category": "%s", "lang": "%s"}';
const TEMPLATE_UINT = '{"title": "%s", "type": "uint", "decimals": 18, "category": "%s", "lang": "%s"}';
const TEMPLATE_SINGLE_SELECT =
  '{"title": "%s", "type": "single-select", "outcomes": [%s], "category": "%s", "lang": "%s"}';
const TEMPLATE_MULTIPLE_SELECT =
  '{"title": "%s", "type": "multiple-select", "outcomes": [%s], "category": "%s", "lang": "%s"}';
const TEMPLATE_DATETIME = '{"title": "%s", "type": "datetime", "category": "%s", "lang": "%s"}';

// A custom bool template with two placeholders in its title, and two question vectors for it.
const TEMPLATE_PROPOSAL =
  '{"lang":"en","type":"bool","category":"Proposal","title":"Did proposal %s pass with hash 0x%s?"}';
const QUESTION_KEYS = `0x12ab","type":"single-select","outcomes":["Yes","No"],"extra":"${D}77ff`;
const QUESTION_TITLE_HTML = `0x34cd","title_html":"<b>bold</b>","extra":"${D}5e6f`;

const options = (count: number) => Array.from({ length: count }, (_, i) => `"O${i}"`).join(",");

describe("safePopulatedJSONForTemplate", () => {
  it("keeps the template's type and keys for any parameter text: the text stays inside the title, options No/Yes", () => {
    const result = safePopulatedJSONForTemplate(TEMPLATE_PROPOSAL, QUESTION_KEYS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.question.type).toBe("bool");
    expect(Object.keys(result.question)).toEqual(["lang", "type", "category", "title"]);
    expect(result.question).not.toHaveProperty("outcomes");
    expect(result.question.title).toBe(
      'Did proposal 0x12ab","type":"single-select","outcomes":["Yes","No"],"extra":" pass with hash 0x77ff?',
    );
    expect(rulingOptionsFromRealityQuestion(result.question)).toEqual({
      ok: true,
      rulingOptions: { type: "single-select", titles: ["No", "Yes"], reserved: RESERVED },
    });
  });

  it("derives other options from the comparison render of that vector (the divergent input)", () => {
    const raw = naivePopulate(TEMPLATE_PROPOSAL, QUESTION_KEYS);
    expect(raw.type).toBe("single-select");
    expect(rulingOptionsFromRealityQuestion(raw)).toMatchObject({ rulingOptions: { titles: ["Yes", "No"] } });
  });

  it("keeps a parameter's title_html text inside the title and adds no title_html key", () => {
    const result = safePopulatedJSONForTemplate(TEMPLATE_PROPOSAL, QUESTION_TITLE_HTML);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.question)).toEqual(["lang", "type", "category", "title"]);
    expect(result.question.title).toContain('"title_html":"<b>bold</b>"');
    expect(naivePopulate(TEMPLATE_PROPOSAL, QUESTION_TITLE_HTML).title_html).toBe("<b>bold</b>");
  });

  it("renders a single-select question with escaped quotes in the title, the same as the comparison render", () => {
    const question = `Will \\"Team A\\" win?${D}"A","B"${D}sports${D}en_US`;
    const result = safePopulatedJSONForTemplate(TEMPLATE_SINGLE_SELECT, question);
    expect(result).toEqual({
      ok: true,
      question: {
        title: 'Will "Team A" win?',
        type: "single-select",
        outcomes: ["A", "B"],
        category: "sports",
        lang: "en_US",
      },
    });
    const raw = naivePopulate(TEMPLATE_SINGLE_SELECT, question);
    expect(raw.title).toBe('Will "Team A" win?');
    expect(raw.outcomes).toEqual(["A", "B"]);
  });

  it("renders a uint question", () => {
    const result = safePopulatedJSONForTemplate(TEMPLATE_UINT, `How many goals?${D}sports${D}en_US`);
    expect(result).toEqual({
      ok: true,
      question: { title: "How many goals?", type: "uint", decimals: 18, category: "sports", lang: "en_US" },
    });
  });

  it("renders a multiple-select question", () => {
    const result = safePopulatedJSONForTemplate(TEMPLATE_MULTIPLE_SELECT, `Which?${D}"Red","Green","Blue"${D}s${D}en`);
    expect(result).toMatchObject({
      ok: true,
      question: { type: "multiple-select", outcomes: ["Red", "Green", "Blue"] },
    });
  });

  it("renders a title holding an unescaped quote as text", () => {
    const question = `Will "Team A" win?${D}sports${D}en_US`;
    expect(safePopulatedJSONForTemplate(TEMPLATE_BOOL, question)).toMatchObject({
      ok: true,
      question: { title: 'Will "Team A" win?', type: "bool" },
    });
    expect(naivePopulate(TEMPLATE_BOOL, question).type).toBe("broken-question");
  });

  it("escapes backslashes, control characters and invalid escapes in string parameters; keeps valid escapes", () => {
    expect(safePopulatedJSONForTemplate(TEMPLATE_BOOL, `a\\_b\nc\\${D}misc${D}en`)).toMatchObject({
      ok: true,
      question: { title: "a\\_b\nc\\" },
    });
    expect(safePopulatedJSONForTemplate(TEMPLATE_BOOL, `line\\nbreak \\u00e9${D}misc${D}en`)).toMatchObject({
      question: { title: "line\nbreak é" },
    });
  });

  it("refuses outcomes that close the array, and outcomes that are not strings (invalid-outcomes)", () => {
    expect(
      safePopulatedJSONForTemplate(TEMPLATE_SINGLE_SELECT, `Title${D}"A"],"type":"bool","x":["B"${D}m${D}en`),
    ).toEqual({
      ok: false,
      reason: "invalid-outcomes",
    });
    expect(safePopulatedJSONForTemplate(TEMPLATE_SINGLE_SELECT, `Title${D}3,4,5${D}m${D}en`)).toMatchObject({
      reason: "invalid-outcomes",
    });
    expect(safePopulatedJSONForTemplate(TEMPLATE_SINGLE_SELECT, `Title${D}"A",null${D}m${D}en`)).toMatchObject({
      reason: "invalid-outcomes",
    });
  });

  it("fewer parameters than placeholders: param-count-mismatch with a best-effort question", () => {
    expect(safePopulatedJSONForTemplate(TEMPLATE_BOOL, "Title only")).toEqual({
      ok: false,
      reason: "param-count-mismatch",
      bestEffort: true,
      question: { title: "Title only", type: "bool", category: "", lang: "" },
    });
  });

  it("more parameters than placeholders: extra-params with a best-effort question (extra ones ignored)", () => {
    expect(safePopulatedJSONForTemplate(TEMPLATE_BOOL, `Title${D}misc${D}en${D}extra`)).toMatchObject({
      ok: false,
      reason: "extra-params",
      bestEffort: true,
      question: { lang: "en" },
    });
    expect(safePopulatedJSONForTemplate('{"title": "T", "type": "bool"}', "text")).toMatchObject({
      reason: "extra-params",
      question: { title: "T", type: "bool" },
    });
    expect(safePopulatedJSONForTemplate('{"title": "T", "type": "bool"}', "")).toEqual({
      ok: true,
      question: { title: "T", type: "bool" },
    });
  });

  it("refuses templates that are not a JSON object or have duplicate keys (invalid-template)", () => {
    expect(safePopulatedJSONForTemplate('{title: "%s", "type": "bool"}', "x")).toMatchObject({
      reason: "invalid-template",
    });
    expect(safePopulatedJSONForTemplate('{"title": "%s", "type": "bool", "type": "uint"}', "x")).toMatchObject({
      reason: "invalid-template",
    });
    expect(safePopulatedJSONForTemplate('["%s"]', "x")).toMatchObject({ reason: "invalid-template" });
    expect(safePopulatedJSONForTemplate(5, "x")).toEqual({ ok: false, reason: "invalid-input" });
  });

  it("refuses placeholders in object keys (unsupported-placeholder)", () => {
    expect(safePopulatedJSONForTemplate('{"title": "t", "%s": "x", "type": "bool"}', "title")).toMatchObject({
      reason: "unsupported-placeholder",
    });
  });

  it("accepts a single JSON scalar for a bare value placeholder only (invalid-value)", () => {
    const template = '{"title": "%s", "type": "bool", "askedBy": %s}';
    expect(safePopulatedJSONForTemplate(template, `Title${D}1234567890`)).toMatchObject({
      question: { askedBy: 1234567890 },
    });
    expect(safePopulatedJSONForTemplate(template, `Title${D}1, "type": "uint"`)).toMatchObject({
      reason: "invalid-value",
    });
    expect(safePopulatedJSONForTemplate(template, `Title${D}{"a": 1}`)).toMatchObject({ reason: "invalid-value" });
  });

  it("refuses a parameter that would change a template's type (type-mismatch)", () => {
    expect(safePopulatedJSONForTemplate('{"title": "%s", "type": %s}', `Title${D}"single-select"`)).toMatchObject({
      reason: "type-mismatch",
    });
  });

  it("drops title_html and title_text even when the template declares them", () => {
    const template = '{"title": "%s", "type": "bool", "title_html": "<b>%s</b>", "title_text": "x"}';
    expect(safePopulatedJSONForTemplate(template, `Title${D}bold`)).toEqual({
      ok: true,
      question: { title: "Title", type: "bool" },
    });
  });

  it("strips NUL characters, as reality-eth-lib does", () => {
    expect(safePopulatedJSONForTemplate(TEMPLATE_BOOL, `Ti\0tle${D}m${D}en`)).toMatchObject({
      question: { title: "Title" },
    });
  });

  it("never throws for a template type nested deeper than the runtime can compare (type-mismatch where it parses)", () => {
    // Ascending depths: which ones the parser reads and which ones JSON.stringify refuses depends on the runtime, so the
    // test asserts the result for every depth rather than one depth.
    for (let depth = 1000; depth <= 9000; depth += 250) {
      const nested = `${"[".repeat(depth)}${"]".repeat(depth)}`;
      const result = safePopulatedJSONForTemplate(`{"title": "%s", "type": ${nested}}`, "Q");
      expect(result.ok ? "ok" : result.reason).toMatch(/^(ok|type-mismatch|invalid-template)$/);
    }
  });
});

describe("safePopulatedJSONForTemplate: nesting cap of 64, the same in every engine", () => {
  const template = (depth: number) =>
    `{"title": "%s", "type": "bool", "x": ${"[".repeat(depth - 1)}0${"]".repeat(depth - 1)}}`;

  it("parses a template nested 64 deep", () => {
    expect(safePopulatedJSONForTemplate(template(64), "Q")).toMatchObject({ ok: true, question: { type: "bool" } });
  });

  it("does not parse a template nested one level deeper (invalid-template)", () => {
    expect(safePopulatedJSONForTemplate(template(65), "Q")).toEqual({ ok: false, reason: "invalid-template" });
  });
});

describe("rulingOptionsFromRealityQuestion", () => {
  it("maps bool, datetime, uint and selects; Spanish labels where the entry asks for them", () => {
    expect(rulingOptionsFromRealityQuestion({ type: "datetime" })).toEqual({
      ok: true,
      rulingOptions: { type: "datetime", reserved: RESERVED },
    });
    expect(rulingOptionsFromRealityQuestion({ type: "bool", lang: "es" }, { localizedLang: "es" })).toEqual({
      ok: true,
      rulingOptions: {
        type: "single-select",
        titles: ["No", "Sí"],
        reserved: { [ANSWERED_TOO_SOON]: "Respondió demasiado pronto" },
      },
    });
    expect(rulingOptionsFromRealityQuestion({ type: "bool" }, { answeredTooSoon: false })).toEqual({
      ok: true,
      rulingOptions: { type: "single-select", titles: ["No", "Yes"] },
    });
  });

  it("says why there are no options: unsupported-type, missing-outcomes", () => {
    for (const question of [{ type: "int" }, { type: "hash" }, { type: "broken-question" }, undefined, { type: null }])
      expect(rulingOptionsFromRealityQuestion(question)).toEqual({ ok: false, reason: "unsupported-type" });
    expect(rulingOptionsFromRealityQuestion({ type: "single-select" })).toEqual({
      ok: false,
      reason: "missing-outcomes",
    });
  });

  it("A1: up to 128 outcomes, kept by position with repeats; more is too-many-outcomes for either select type", () => {
    const at = (count: number) => Array.from({ length: count }, (_, i) => (i === 2 ? "O0" : `O${i}`));
    for (const type of ["single-select", "multiple-select"] as const) {
      expect(rulingOptionsFromRealityQuestion({ type, outcomes: at(128) })).toMatchObject({
        ok: true,
        rulingOptions: { type, titles: at(128) },
      });
      expect(rulingOptionsFromRealityQuestion({ type, outcomes: at(129) })).toEqual({
        ok: false,
        reason: "too-many-outcomes",
      });
    }
    const rendered = safePopulatedJSONForTemplate(TEMPLATE_MULTIPLE_SELECT, `Many${D}${options(129)}${D}m${D}en`);
    expect(rendered.ok && rulingOptionsFromRealityQuestion(rendered.question)).toEqual({
      ok: false,
      reason: "too-many-outcomes",
    });
  });

  it("M-A3: precision = decimals as an integer 0..77 (number or digits), 0 when absent, else invalid-precision", () => {
    const table: [unknown, number | undefined][] = [
      [0, 0],
      [18, 18],
      [77, 77],
      ["18", 18],
      ["0", 0],
      [1e1, 10],
      [-0, 0],
      [undefined, 0],
      [78, undefined],
      [1000, undefined],
      [2.5, undefined],
      [-1, undefined],
      [true, undefined],
      ["x", undefined],
      [" 18", undefined],
      ["", undefined],
      ["78", undefined],
      [null, undefined],
      [Number.NaN, undefined],
    ];
    for (const [decimals, precision] of table) {
      expect(realityPrecision(decimals)).toBe(precision);
      const question = decimals === undefined ? { type: "uint" } : { type: "uint", decimals };
      expect(rulingOptionsFromRealityQuestion(question)).toEqual(
        precision === undefined
          ? { ok: false, reason: "invalid-precision" }
          : { ok: true, rulingOptions: { type: "uint", precision, reserved: RESERVED } },
      );
    }
    expect(Object.is(realityPrecision(-0), 0)).toBe(true);
  });
});

describe("rulingOptionsFromTemplate", () => {
  it("derives No/Yes from a bool template whatever the parameters", () => {
    expect(rulingOptionsFromTemplate(TEMPLATE_PROPOSAL)).toEqual({
      type: "single-select",
      titles: ["No", "Yes"],
      reserved: RESERVED,
    });
    expect(rulingOptionsFromTemplate(TEMPLATE_BOOL)).toEqual({
      type: "single-select",
      titles: ["No", "Yes"],
      reserved: RESERVED,
    });
  });

  it("derives uint options when decimals is literal (M-A3) or absent (precision 0), never from a placeholder", () => {
    expect(rulingOptionsFromTemplate(TEMPLATE_UINT)).toEqual({ type: "uint", precision: 18, reserved: RESERVED });
    expect(rulingOptionsFromTemplate('{"title": "%s", "type": "uint"}')).toEqual({
      type: "uint",
      precision: 0,
      reserved: RESERVED,
    });
    expect(rulingOptionsFromTemplate('{"title": "%s", "type": "uint", "decimals": "6"}')).toMatchObject({
      precision: 6,
    });
    expect(rulingOptionsFromTemplate('{"title": "%s", "type": "uint", "decimals": %s}')).toBeNull();
    expect(rulingOptionsFromTemplate('{"title": "%s", "type": "uint", "decimals": "%s"}')).toBeNull();
    expect(rulingOptionsFromTemplate('{"title": "%s", "type": "uint", "decimals": 78}')).toBeNull();
  });

  it("derives datetime options; Spanish labels survive for a literal lang", () => {
    expect(rulingOptionsFromTemplate(TEMPLATE_DATETIME)).toEqual({ type: "datetime", reserved: RESERVED });
    expect(
      rulingOptionsFromTemplate('{"title": "%s", "type": "bool", "lang": "es"}', { localizedLang: "es" }),
    ).toMatchObject({
      titles: ["No", "Sí"],
    });
  });

  it("returns null when the answers depend on the parameters, or the template is invalid", () => {
    expect(rulingOptionsFromTemplate(TEMPLATE_SINGLE_SELECT)).toBeNull();
    expect(rulingOptionsFromTemplate(TEMPLATE_MULTIPLE_SELECT)).toBeNull();
    expect(rulingOptionsFromTemplate("{title: %s}")).toBeNull();
    expect(rulingOptionsFromTemplate(undefined)).toBeNull();
    expect(rulingOptionsFromTemplate('{"title": "%s", "type": "%s"}')).toBeNull();
  });
});
