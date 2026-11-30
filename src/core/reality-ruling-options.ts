import {
  QUESTION_PARAMS_DELIMITER,
  rulingOptionsFromRealityQuestion,
  rulingOptionsFromTemplate,
  safePopulatedJSONForTemplate,
  sameJson,
  type OptionsProblem,
  type OptionsSettings,
  type RealityRulingOptions,
  type RenderProblem,
} from "./reality-safe-question.ts";

/**
 * The ruling options, notice inputs and question line of a registry Reality dispute, derived from its on-chain
 * template and question: master's deriveRealityRulingOptions (src/temp/reality-ruling-options.js:34-102, origin/master
 * 6df637a) with the rules of core/reality-safe-question.ts, the S-B2 flag for question or template bytes that were not
 * valid UTF-8 (decoded with U+FFFD replacements by core/reality-question.ts), and the source of the options.
 *
 * Status: `verified` = safe render and options from it; `malformed` = options from the best-effort render (wrong
 * parameter count) or from the template alone, or text that was not valid UTF-8 (options intact, S-B2);
 * `unresolvable` = no trustworthy options: a single-select with no titles and no reserved answer, so only Refuse.
 * `reason` = the first cause: the safe render's, else why the rendered question gave no options, else
 * `invalid-text-encoding`; `derivation-error` = an error was thrown inside the derivation (any class, an engine's own
 * included): unresolvable, so the derivation never throws. `divergent` = the comparison render (unsafePopulate below)
 * gives other options than ours, or options too deeply nested to compare; never for unresolvable.
 *
 * Exports and the screens that use them (spec 03.3, 03.7):
 * - deriveRealityRulingOptions, RealityDerivation, RealityQuestionInfo, RealityQuestionSource: core/casefile.ts (the
 *   case page's options 06.5, its question line 06.5 and the notice 03.7; round history option labels 06.10).
 */

export type RealityQuestionSource = "question" | "best-effort" | "template";

/** The derivation's notice inputs, stored in the case file as `realityQuestion`. */
export interface RealityQuestionInfo {
  readonly status: "verified" | "malformed" | "unresolvable";
  readonly reason?: RenderProblem | OptionsProblem | "invalid-text-encoding" | "derivation-error";
  readonly divergent: boolean;
  readonly questionId?: string;
  readonly templateId?: string;
  /** The rendered (safe or best-effort) title, when it is text. */
  readonly title?: string;
  /** Where the options came from; absent when unresolvable. */
  readonly source?: RealityQuestionSource;
  /** S-B2: the question or template text was not valid UTF-8 and was decoded with replacement characters. */
  readonly invalidText?: true;
}

export interface RealityDerivation {
  readonly rulingOptions: RealityRulingOptions;
  readonly realityQuestion: RealityQuestionInfo;
  /** The case file's question line when the registry entry overrides it (and the result is not empty). */
  readonly question?: string;
}

export interface DerivationInput {
  readonly templateText: string;
  readonly questionText: string;
  readonly questionId?: string;
  readonly templateId?: string;
  readonly invalidText?: boolean;
}

export interface DerivationEntry extends OptionsSettings {
  readonly questionOverride?: "title" | "title-description" | null;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// The comparison render for `divergent`: every placeholder replaced by its parameter as written, then JSON.parse
// (reality-eth-lib 3.4.6's populatedJSONForTemplate does the same).
function unsafePopulate(templateText: string, questionText: string): unknown {
  const params = questionText.split(QUESTION_PARAMS_DELIMITER);
  let index = 0;
  const interpolated = templateText.replace(/%s/g, () => (index < params.length ? (params[index++] as string) : ""));
  try {
    return JSON.parse(interpolated.replace(/\0/g, ""));
  } catch {
    return null;
  }
}

function sameRulingOptions(a: RealityRulingOptions | null, b: RealityRulingOptions): boolean {
  return (
    isPlainObject(a) &&
    isPlainObject(b) &&
    a.type === b.type &&
    sameJson(a.titles ?? null, b.titles ?? null) &&
    String(a.precision ?? "") === String(b.precision ?? "")
  );
}

function questionOverride(question: unknown, override: "title" | "title-description"): string | undefined {
  if (!isPlainObject(question) || typeof question.title !== "string") return undefined;
  if (override === "title-description" && typeof question.description === "string" && question.description)
    return question.title ? `${question.title}. ${question.description}` : question.description;
  return question.title;
}

/** Derive the ruling options of a Reality.eth dispute from its on-chain template and question. Never throws. */
export function deriveRealityRulingOptions(input: DerivationInput, entry: DerivationEntry = {}): RealityDerivation {
  try {
    return derive(input, entry);
  } catch {
    return {
      rulingOptions: { type: "single-select", titles: [] },
      realityQuestion: {
        status: "unresolvable",
        reason: "derivation-error",
        divergent: false,
        ...(input.questionId === undefined ? {} : { questionId: input.questionId }),
        ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
      },
    };
  }
}

function derive(input: DerivationInput, entry: DerivationEntry): RealityDerivation {
  const { templateText, questionText, questionId, templateId } = input;
  const options = { answeredTooSoon: entry.answeredTooSoon ?? true, localizedLang: entry.localizedLang ?? null };
  const safe = safePopulatedJSONForTemplate(templateText, questionText);
  const rendered = safe.ok || safe.bestEffort ? safe.question : undefined;
  let reason: RealityQuestionInfo["reason"] = safe.ok ? undefined : safe.reason;

  const fromQuestion = rendered ? rulingOptionsFromRealityQuestion(rendered, options) : undefined;
  let rulingOptions: RealityRulingOptions | null = null;
  let source: RealityQuestionSource | undefined;
  if (fromQuestion?.ok) {
    rulingOptions = fromQuestion.rulingOptions;
    source = safe.ok ? "question" : "best-effort";
  } else {
    if (fromQuestion !== undefined) reason ??= fromQuestion.reason;
    rulingOptions = rulingOptionsFromTemplate(templateText, options);
    if (rulingOptions) source = "template";
  }
  let status: RealityQuestionInfo["status"] = safe.ok && fromQuestion?.ok ? "verified" : "malformed";
  if (!rulingOptions) {
    status = "unresolvable";
    rulingOptions = { type: "single-select", titles: [] };
  }
  if (input.invalidText && status === "verified") {
    status = "malformed";
    reason = "invalid-text-encoding";
  }

  const unsafe = unsafePopulate(templateText, questionText);
  const unsafeOptions = unsafe ? rulingOptionsFromRealityQuestion(unsafe, options) : undefined;
  const title = rendered && typeof rendered.title === "string" ? rendered.title : undefined;
  const question = entry.questionOverride ? questionOverride(rendered, entry.questionOverride) : undefined;

  return {
    rulingOptions,
    realityQuestion: {
      status,
      ...(reason === undefined ? {} : { reason }),
      divergent:
        status !== "unresolvable" &&
        !sameRulingOptions(unsafeOptions?.ok ? unsafeOptions.rulingOptions : null, rulingOptions),
      ...(questionId === undefined ? {} : { questionId }),
      ...(templateId === undefined ? {} : { templateId }),
      ...(title === undefined ? {} : { title }),
      ...(source === undefined ? {} : { source }),
      ...(input.invalidText ? { invalidText: true as const } : {}),
    },
    ...(question ? { question } : {}),
  };
}
