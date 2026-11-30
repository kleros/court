import { describe, expect, it, vi } from "vitest";
import { deriveRealityRulingOptions } from "./reality-ruling-options.ts";
import { ANSWERED_TOO_SOON } from "./reality-safe-question.ts";

// Vectors from master's src/temp/reality-ruling-options.test.js and dataloader.test.js Reality block (origin/master
// 6df637a), with synthetic questions, plus the A1 cap, M-A3, the reason codes, the options source and S-B2.

const D = "␟";
const RESERVED = { [ANSWERED_TOO_SOON]: "Answered Too Soon" };
const TEMPLATE_BOOL = '{"title": "%s", "type": "bool", "category": "%s", "lang": "%s"}';
const TEMPLATE_SINGLE_SELECT =
  '{"title": "%s", "type": "single-select", "outcomes": [%s], "category": "%s", "lang": "%s"}';
const TEMPLATE_MULTIPLE_SELECT =
  '{"title": "%s", "type": "multiple-select", "outcomes": [%s], "category": "%s", "lang": "%s"}';
const TEMPLATE_PROPOSAL =
  '{"lang":"en","type":"bool","category":"Proposal","title":"Did proposal %s pass with hash 0x%s?"}';
const QUESTION_KEYS = `0x12ab","type":"single-select","outcomes":["Yes","No"],"extra":"${D}77ff`;
const NONE = { type: "single-select", titles: [] };

describe("deriveRealityRulingOptions", () => {
  it("derives No/Yes for the custom bool vector and flags it divergent", () => {
    const { rulingOptions, realityQuestion, question } = deriveRealityRulingOptions(
      { templateText: TEMPLATE_PROPOSAL, questionText: QUESTION_KEYS, templateId: "7" },
      { answeredTooSoon: true, localizedLang: null, questionOverride: null },
    );
    expect(rulingOptions).toEqual({ type: "single-select", titles: ["No", "Yes"], reserved: RESERVED });
    expect(realityQuestion).toMatchObject({
      status: "verified",
      divergent: true,
      templateId: "7",
      source: "question",
    });
    expect(realityQuestion.reason).toBeUndefined();
    expect(realityQuestion.title).toContain('0x12ab","type":');
    expect(question).toBeUndefined();
  });

  it("reports no divergence for a clean question and overrides the question line with its title when asked to", () => {
    const { rulingOptions, realityQuestion, question } = deriveRealityRulingOptions(
      { templateText: TEMPLATE_SINGLE_SELECT, questionText: ["Who?", '"A","B"', "misc", "en_US"].join(D) },
      { questionOverride: "title" },
    );
    expect(rulingOptions).toEqual({ type: "single-select", titles: ["A", "B"], reserved: RESERVED });
    expect(realityQuestion).toEqual({ status: "verified", divergent: false, title: "Who?", source: "question" });
    expect(question).toBe("Who?");
  });

  it("title-description override: '<title>. <description>', the description alone, the title alone; nothing when empty", () => {
    const template = '{"title": "%s", "type": "bool", "description": "%s"}';
    const line = (title: string, description: string) =>
      deriveRealityRulingOptions(
        { templateText: template, questionText: [title, description].join(D) },
        { questionOverride: "title-description" },
      ).question;
    expect(line("T", "Desc")).toBe("T. Desc");
    expect(line("", "Desc")).toBe("Desc");
    expect(line("T", "")).toBe("T");
    expect(line("", "")).toBeUndefined();
  });

  it("omits the reserved answer for Reality.eth v2 arbitrables", () => {
    const input = { templateText: TEMPLATE_BOOL, questionText: ["Yes?", "misc", "en_US"].join(D) };
    expect(deriveRealityRulingOptions(input, { answeredTooSoon: false }).rulingOptions).toEqual({
      type: "single-select",
      titles: ["No", "Yes"],
    });
  });

  it("localizes the labels like the Kleros Moderate script", () => {
    const input = { templateText: TEMPLATE_BOOL, questionText: ["¿Sí?", "misc", "es"].join(D) };
    const derived = deriveRealityRulingOptions(input, { localizedLang: "es" });
    expect(derived.rulingOptions).toEqual({
      type: "single-select",
      titles: ["No", "Sí"],
      reserved: { [ANSWERED_TOO_SOON]: "Respondió demasiado pronto" },
    });
    expect(derived.realityQuestion.divergent).toBe(false);
  });

  it("fewer parameters than placeholders: malformed, param-count-mismatch, options from the best-effort question", () => {
    const { rulingOptions, realityQuestion } = deriveRealityRulingOptions({
      templateText: TEMPLATE_SINGLE_SELECT,
      questionText: ["Who?", '"A","B"', "misc"].join(D),
    });
    expect(rulingOptions.titles).toEqual(["A", "B"]);
    expect(realityQuestion).toMatchObject({
      status: "malformed",
      reason: "param-count-mismatch",
      source: "best-effort",
    });
  });

  it("more parameters than placeholders: malformed, extra-params; a template without placeholders too", () => {
    expect(
      deriveRealityRulingOptions({ templateText: TEMPLATE_BOOL, questionText: ["Q", "m", "en", "x"].join(D) })
        .realityQuestion,
    ).toMatchObject({ status: "malformed", reason: "extra-params", source: "best-effort" });
    expect(
      deriveRealityRulingOptions({ templateText: '{"title": "T", "type": "bool"}', questionText: "text" })
        .realityQuestion,
    ).toMatchObject({ status: "malformed", reason: "extra-params", source: "best-effort", title: "T" });
  });

  it("falls back to the template for malformed parameters of a bool question", () => {
    const { rulingOptions, realityQuestion } = deriveRealityRulingOptions({
      templateText: '{"title": "%s", "type": "bool", "askedBy": %s}',
      questionText: ["T", "not a value"].join(D),
    });
    expect(rulingOptions).toEqual({ type: "single-select", titles: ["No", "Yes"], reserved: RESERVED });
    expect(realityQuestion).toMatchObject({ status: "malformed", reason: "invalid-value", source: "template" });
    expect(realityQuestion.title).toBeUndefined();
  });

  it("offers no options when a select question's outcomes cannot be trusted", () => {
    const { rulingOptions, realityQuestion } = deriveRealityRulingOptions({
      templateText: TEMPLATE_SINGLE_SELECT,
      questionText: ["Who?", '"A"],"type":"bool","z":["', "misc", "en_US"].join(D),
    });
    expect(rulingOptions).toEqual(NONE);
    expect(realityQuestion).toEqual({ status: "unresolvable", reason: "invalid-outcomes", divergent: false });
  });

  it("A1: a select question with more than 128 outcomes is unresolvable (too-many-outcomes), only Refuse", () => {
    const outcomes = Array.from({ length: 129 }, (_, i) => `"O${i}"`).join(",");
    for (const templateText of [TEMPLATE_MULTIPLE_SELECT, TEMPLATE_SINGLE_SELECT]) {
      const derived = deriveRealityRulingOptions({ templateText, questionText: ["Many", outcomes, "m", "en"].join(D) });
      expect(derived.rulingOptions).toEqual(NONE);
      expect(derived.realityQuestion).toMatchObject({
        status: "unresolvable",
        reason: "too-many-outcomes",
        divergent: false,
      });
    }
    const exactly = Array.from({ length: 128 }, (_, i) => `"O${i}"`).join(",");
    expect(
      deriveRealityRulingOptions({
        templateText: TEMPLATE_MULTIPLE_SELECT,
        questionText: ["Many", exactly, "m", "en"].join(D),
      }).realityQuestion.status,
    ).toBe("verified");
  });

  it("M-A3: a uint question whose decimals is not an integer 0..77 is unresolvable (invalid-precision)", () => {
    const template = '{"title": "%s", "type": "uint", "decimals": %s}';
    for (const decimals of ["78", "1000", "2.5", "-1", "true", '"x"'])
      expect(
        deriveRealityRulingOptions({ templateText: template, questionText: ["N", decimals].join(D) }),
      ).toMatchObject({
        rulingOptions: NONE,
        realityQuestion: { status: "unresolvable", reason: "invalid-precision" },
      });
    expect(deriveRealityRulingOptions({ templateText: template, questionText: ["N", "18"].join(D) })).toMatchObject({
      rulingOptions: { type: "uint", precision: 18 },
      realityQuestion: { status: "verified" },
    });
    expect(
      deriveRealityRulingOptions({ templateText: '{"title": "%s", "type": "uint"}', questionText: "N" }).rulingOptions,
    ).toEqual({ type: "uint", precision: 0, reserved: RESERVED });
  });

  it("an unsupported type (int, hash, a parameterized type, P14) is unresolvable", () => {
    for (const [templateText, questionText] of [
      ['{"title": "%s", "type": "int"}', "N"],
      ['{"title": "%s", "type": "hash"}', "N"],
      ['{"title": "%s", "type": %s}', ["N", "null"].join(D)],
    ])
      expect(
        deriveRealityRulingOptions({ templateText: templateText as string, questionText: questionText as string }),
      ).toMatchObject({
        rulingOptions: NONE,
        realityQuestion: { status: "unresolvable", reason: "unsupported-type" },
      });
  });

  it("S-B2: text decoded with replacement characters is flagged malformed with its options intact", () => {
    const flagged = deriveRealityRulingOptions({
      templateText: TEMPLATE_SINGLE_SELECT,
      questionText: ["Will it happen? �", '"Yes","No"', "m", "en"].join(D),
      invalidText: true,
    });
    expect(flagged.rulingOptions).toEqual({ type: "single-select", titles: ["Yes", "No"], reserved: RESERVED });
    expect(flagged.realityQuestion).toMatchObject({
      status: "malformed",
      reason: "invalid-text-encoding",
      invalidText: true,
      source: "question",
      title: "Will it happen? �",
    });
    const both = deriveRealityRulingOptions({ templateText: TEMPLATE_BOOL, questionText: "Q�", invalidText: true });
    expect(both.realityQuestion).toMatchObject({
      status: "malformed",
      reason: "param-count-mismatch",
      invalidText: true,
    });
  });

  it("M-R2 / T04#1: derived reserved answers are the Answered Too Soon key only, 2^256 - 1, never 0 or empty", () => {
    const derived = deriveRealityRulingOptions({ templateText: TEMPLATE_BOOL, questionText: ["Q", "m", "en"].join(D) });
    const keys = Object.keys(derived.rulingOptions.reserved ?? {});
    expect(keys).toEqual([ANSWERED_TOO_SOON]);
    expect(BigInt(keys[0] as string)).toBe(2n ** 256n - 1n);
  });

  it("a template nested too deep to parse is unresolvable (invalid-template), never a throw", () => {
    const deep = `{"title": "%s", "type": "bool", "x": ${"[".repeat(200000)}${"]".repeat(200000)}}`;
    expect(deriveRealityRulingOptions({ templateText: deep, questionText: "Q" })).toMatchObject({
      rulingOptions: NONE,
      realityQuestion: { status: "unresolvable", reason: "invalid-template" },
    });
  });

  it("keeps the options and flags divergent when the comparison render nests deeper than the runtime can compare", () => {
    const deep = `${"[".repeat(100000)}${"]".repeat(100000)}`;
    expect(() => JSON.stringify(JSON.parse(deep))).toThrow(RangeError);
    const questionText = ["Q", `m","type":"single-select","outcomes":["a",${deep}],"z":"`, "en"].join(D);
    const derived = deriveRealityRulingOptions({ templateText: TEMPLATE_BOOL, questionText });
    expect(derived.rulingOptions).toEqual({ type: "single-select", titles: ["No", "Yes"], reserved: RESERVED });
    expect(derived.realityQuestion).toEqual({ status: "verified", divergent: true, title: "Q", source: "question" });
  });

  it("a template nested one level past the cap of 64 is unresolvable (invalid-template); 64 deep is verified", () => {
    const template = (depth: number) =>
      `{"title": "%s", "type": "bool", "category": "%s", "lang": "%s", "x": ${"[".repeat(depth - 1)}0${"]".repeat(depth - 1)}}`;
    const questionText = ["Q", "m", "en"].join(D);
    expect(deriveRealityRulingOptions({ templateText: template(64), questionText }).realityQuestion).toMatchObject({
      status: "verified",
    });
    expect(deriveRealityRulingOptions({ templateText: template(65), questionText })).toMatchObject({
      rulingOptions: NONE,
      realityQuestion: { status: "unresolvable", reason: "invalid-template" },
    });
  });

  /** An engine whose JSON.stringify gives up on deep values with its own error class (as SpiderMonkey's
   * InternalError). */
  class InternalError extends Error {}
  const depthOf = (value: unknown) => {
    let deepest = 0;
    const stack: [unknown, number][] = [[value, 1]];
    while (stack.length > 0) {
      const [current, depth] = stack.pop() as [unknown, number];
      if (current === null || typeof current !== "object") continue;
      deepest = Math.max(deepest, depth);
      for (const child of Object.values(current)) stack.push([child, depth + 1]);
    }
    return deepest;
  };

  it("compares a comparison render nested past the cap without serialising it: divergent, never a throw", () => {
    const deep = `${"[".repeat(5000)}${"]".repeat(5000)}`;
    const questionText = ["Q", `m","type":"single-select","outcomes":["a",${deep}],"z":"`, "en"].join(D);
    const stringify = JSON.stringify;
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((...args: Parameters<typeof JSON.stringify>) => {
      if (depthOf(args[0]) > 1000) throw new InternalError("too much recursion");
      return stringify(...args);
    });
    let derived: ReturnType<typeof deriveRealityRulingOptions> | Error;
    try {
      derived = deriveRealityRulingOptions({ templateText: TEMPLATE_BOOL, questionText });
    } catch (error) {
      derived = error as Error;
    } finally {
      spy.mockRestore();
    }
    expect(derived).not.toBeInstanceOf(Error);
    expect((derived as ReturnType<typeof deriveRealityRulingOptions>).realityQuestion).toEqual({
      status: "verified",
      divergent: true,
      title: "Q",
      source: "question",
    });
  });

  it("an error of any class inside the derivation gives an unresolvable result (derivation-error), never a throw", () => {
    const spy = vi.spyOn(JSON, "stringify").mockImplementation(() => {
      throw new InternalError("too much recursion");
    });
    let derived: ReturnType<typeof deriveRealityRulingOptions> | Error;
    try {
      derived = deriveRealityRulingOptions({ templateText: TEMPLATE_BOOL, questionText: ["Q", "m", "en"].join(D) });
    } catch (error) {
      derived = error as Error;
    } finally {
      spy.mockRestore();
    }
    expect(derived).toEqual({
      rulingOptions: NONE,
      realityQuestion: { status: "unresolvable", reason: "derivation-error", divergent: false },
    });
  });

  it("carries the question and template ids it was given", () => {
    const derived = deriveRealityRulingOptions({
      templateText: TEMPLATE_BOOL,
      questionText: ["Q", "m", "en"].join(D),
      questionId: `0x${"ab".repeat(32)}`,
      templateId: "0",
    });
    expect(derived.realityQuestion).toMatchObject({ questionId: `0x${"ab".repeat(32)}`, templateId: "0" });
  });
});
