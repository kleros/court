/**
 * A Reality.eth question rendered from its template and parameters without letting a parameter change the structure of
 * the question JSON: the previous app's renderer, with these rules on top:
 * - A1 / M-A2: a select question with more than 128 outcomes has no options (reason `too-many-outcomes`);
 *   reality-eth-lib 3.4.6 marks any question with more than 128 outcomes as an error (formatters/question.js:7,
 *   :199-202), single-select included.
 * - M-A3: a uint question's `decimals` is its precision only as an integer 0..77 (a number, or a string of digits read
 *   as a number); a question without `decimals` has precision 0; anything else gives no options (reason
 *   `invalid-precision`).
 * - Reason codes: fewer parameters than placeholders is `param-count-mismatch` (the previous app's code), more is
 *   `extra-params`; a question with no options says why (`unsupported-type`, `missing-outcomes`, `too-many-outcomes`,
 *   `invalid-precision`).
 *
 * How placeholders are filled: every placeholder's JSON context is learned from the template first, and each parameter
 * is encoded so that it can only ever be the content of that context:
 * - inside a JSON string: the parameter becomes string content (kept as-is if it is already a valid escaped JSON
 *   string fragment, JSON-escaped otherwise);
 * - as the whole body of an array (`[%s]`): the parameter must be a list of JSON strings, which is re-serialized;
 * - as a bare value (e.g. `"askedBy": %s` in the Kleros Moderate templates): the parameter must be a single JSON
 *   scalar (number, string, true, false or null);
 * - anywhere else (i.e. inside an object key): rejected.
 * The result is then parsed with a strict parser that rejects duplicate keys and checked against the template's keys
 * and type.
 *
 * Exports and the screens that use them (spec 03.3): every export here is used by
 * core/reality-ruling-options.ts (the case page's options, question line and notice, 06.5, 03.7) and its tests.
 */

export const QUESTION_PARAMS_DELIMITER = "␟";

const PLACEHOLDER = /%s/g;

// Derived/rendered fields that must never be trusted from question data. The template may be user-supplied as well, so
// they are dropped even when the template itself declares them.
const DERIVED_KEYS = ["title_html", "title_text"];

/** The reserved "Answered Too Soon" ruling (2^256 - 1), written as the previous app writes it. */
export const ANSWERED_TOO_SOON = "0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF";

/** A1: reality-eth-lib 3.4.6 QUESTION_MAX_OUTCOMES. */
const MAX_REALITY_OUTCOMES = 128;

/** M-A3: 10^77 < 2^256 < 10^78. */
const MAX_PRECISION = 77;

/**
 * Deepest nesting of objects and arrays the safe parser reads and sameJson compares, the same in every engine: a
 * deeper text does not parse, a deeper value is never the same as another. No outcome depends on where an engine's
 * stack runs out. The deepest real template seen is 2 (12 distinct template texts of 44 registry Reality disputes on
 * chains 1 and 100).
 */
const MAX_JSON_NESTING = 64;

class JsonSyntaxError extends Error {}

/** A syntax error, nesting past MAX_JSON_NESTING included: the text does not parse. */
const isParseFailure = (error: unknown) => error instanceof JsonSyntaxError;

type JsonValue = unknown;

interface Placeholder {
  readonly index: number;
  readonly context: "key" | "string" | "value" | "array";
}

/**
 * Minimal strict JSON parser (RFC 8259 grammar, same as JSON.parse) that also:
 * - records duplicate object keys;
 * - optionally recognizes placeholder sentinels (`sentinel` regexp source) and records their context.
 */
function parseJson(
  text: string,
  sentinel?: string,
): { value: JsonValue; duplicateKeys: string[]; placeholders: Placeholder[] } {
  let pos = 0;
  let depth = 0;
  const duplicateKeys: string[] = [];
  const placeholders: Placeholder[] = [];
  const sentinelAt = sentinel ? new RegExp(sentinel, "y") : null;
  const sentinelAnywhere = sentinel ? new RegExp(sentinel, "g") : null;

  const fail = (message: string): never => {
    throw new JsonSyntaxError(`${message} at position ${pos}`);
  };

  const skipWhitespace = () => {
    while (pos < text.length && " \t\n\r".includes(text[pos] as string)) pos++;
  };

  const matchSentinel = (): number | null => {
    if (!sentinelAt) return null;
    sentinelAt.lastIndex = pos;
    const match = sentinelAt.exec(text);
    if (!match) return null;
    pos += match[0].length;
    return Number(match[1]);
  };

  const parseString = (isKey: boolean): string => {
    const start = pos;
    pos++; // opening quote
    while (pos < text.length && text[pos] !== '"') {
      const code = text.charCodeAt(pos);
      if (code < 0x20) fail("Control character in string");
      pos += text[pos] === "\\" ? 2 : 1;
    }
    if (pos >= text.length) fail("Unterminated string");
    pos++; // closing quote
    const raw = text.slice(start, pos);
    let value: unknown;
    try {
      value = JSON.parse(raw); // validates escapes
    } catch {
      fail("Invalid string");
    }
    if (sentinelAnywhere) {
      sentinelAnywhere.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = sentinelAnywhere.exec(raw)) !== null)
        placeholders.push({ index: Number(match[1]), context: isKey ? "key" : "string" });
    }
    return value as string;
  };

  const parseNumber = (): number => {
    const match = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    match.lastIndex = pos;
    const result = match.exec(text);
    if (!result) return fail("Unexpected token");
    pos += result[0].length;
    return Number(result[0]);
  };

  const parseLiteral = <T>(literal: string, value: T): T => {
    if (text.startsWith(literal, pos)) {
      pos += literal.length;
      return value;
    }
    return fail("Unexpected token");
  };

  const nested = <T>(parse: () => T): T => {
    if (++depth > MAX_JSON_NESTING) fail("Nesting too deep");
    const value = parse();
    depth--;
    return value;
  };

  const parseValue = (): JsonValue => {
    skipWhitespace();
    const char = text[pos];
    if (char === "{") return nested(parseObject);
    if (char === "[") return nested(parseArray);
    if (char === '"') return parseString(false);
    if (char === "t") return parseLiteral("true", true);
    if (char === "f") return parseLiteral("false", false);
    if (char === "n") return parseLiteral("null", null);
    const index = matchSentinel();
    if (index !== null) {
      placeholders.push({ index, context: "value" });
      return null;
    }
    return parseNumber();
  };

  const parseArray = (): JsonValue[] => {
    pos++; // [
    skipWhitespace();
    const bodyStart = pos;
    const index = matchSentinel();
    if (index !== null) {
      skipWhitespace();
      if (text[pos] === "]") {
        pos++;
        placeholders.push({ index, context: "array" });
        return [];
      }
      pos = bodyStart; // not the whole array body: let parseValue record it as a "value"
    }
    const array: JsonValue[] = [];
    if (text[pos] === "]") {
      pos++;
      return array;
    }
    for (;;) {
      array.push(parseValue());
      skipWhitespace();
      if (text[pos] === ",") {
        pos++;
        continue;
      }
      if (text[pos] === "]") {
        pos++;
        return array;
      }
      fail("Expected ',' or ']'");
    }
  };

  const parseObject = (): Record<string, JsonValue> => {
    pos++; // {
    const object: Record<string, JsonValue> = {};
    const seen = new Set<string>();
    skipWhitespace();
    if (text[pos] === "}") {
      pos++;
      return object;
    }
    for (;;) {
      skipWhitespace();
      if (text[pos] !== '"') fail("Expected string key");
      const key = parseString(true);
      if (seen.has(key)) duplicateKeys.push(key);
      seen.add(key);
      skipWhitespace();
      if (text[pos] !== ":") fail("Expected ':'");
      pos++;
      const value = parseValue();
      // defineProperty so that e.g. "__proto__" behaves like with JSON.parse (own property, no prototype change).
      Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
      skipWhitespace();
      if (text[pos] === ",") {
        pos++;
        continue;
      }
      if (text[pos] === "}") {
        pos++;
        return object;
      }
      fail("Expected ',' or '}'");
    }
  };

  const value = parseValue();
  skipWhitespace();
  if (pos !== text.length) fail("Unexpected trailing data");
  return { value, duplicateKeys, placeholders };
}

function makeSentinel(templateText: string) {
  let nonce = "";
  // The nonce needs no secrecy, only absence from the template, which the loop checks.
  do {
    nonce += Math.random().toString(36).slice(2); // NOSONAR
  } while (templateText.includes(nonce));
  return { token: (index: number) => `@@${nonce}#${index}@@`, pattern: String.raw`@@${nonce}#(\d+)@@` };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Whether two parsed JSON values are the same (same JSON.stringify text). A value nested deeper than
 * MAX_JSON_NESTING is never the same as anything and is never serialised, so no engine's stack limit decides it.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (nestedTooDeep(a) || nestedTooDeep(b)) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether objects and arrays inside `value` nest deeper than MAX_JSON_NESTING (walked without recursion). */
function nestedTooDeep(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop() as [unknown, number];
    if (current === null || typeof current !== "object") continue;
    if (depth > MAX_JSON_NESTING) return true;
    for (const child of Object.values(current)) stack.push([child, depth + 1]);
  }
  return false;
}

type Analysis =
  | {
      readonly ok: true;
      readonly contexts: Placeholder["context"][];
      readonly keys: string[];
      readonly type: unknown;
      readonly value: Record<string, unknown>;
    }
  | { readonly ok: false; readonly reason: "invalid-template" };

/** Learn each `%s` placeholder's JSON context from the template. */
function analyzeTemplate(templateText: string): Analysis {
  const count = (templateText.match(PLACEHOLDER) || []).length;
  const sentinel = makeSentinel(templateText);
  let index = 0;
  const withSentinels = templateText.replaceAll(PLACEHOLDER, () => sentinel.token(index++));

  let parsed: ReturnType<typeof parseJson>;
  try {
    parsed = parseJson(withSentinels, sentinel.pattern);
  } catch (error) {
    if (isParseFailure(error)) return { ok: false, reason: "invalid-template" };
    throw error;
  }
  if (!isPlainObject(parsed.value) || parsed.duplicateKeys.length > 0) return { ok: false, reason: "invalid-template" };

  const contexts = new Array<Placeholder["context"] | undefined>(count).fill(undefined);
  for (const { index: i, context } of parsed.placeholders) {
    if (i >= count || contexts[i] !== undefined) return { ok: false, reason: "invalid-template" };
    contexts[i] = context;
  }
  if (contexts.includes(undefined)) return { ok: false, reason: "invalid-template" };

  return {
    ok: true,
    contexts: contexts as Placeholder["context"][],
    keys: Object.keys(parsed.value),
    type: parsed.value.type,
    value: parsed.value,
  };
}

function encodeStringParam(param: string): string {
  try {
    JSON.parse(`"${param}"`);
    return param; // already a correctly escaped JSON string fragment
  } catch {
    return JSON.stringify(param).slice(1, -1);
  }
}

function encodeArrayParam(param: string): string | null {
  let values: unknown;
  try {
    values = JSON.parse(`[${param}]`);
  } catch {
    return null;
  }
  if (!Array.isArray(values) || !values.every((value) => typeof value === "string")) return null;
  return values.map((value) => JSON.stringify(value)).join(",");
}

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function encodeValueParam(param: string): string | null {
  const trimmed = param.trim();
  // keep number text as-is
  if (JSON_NUMBER.test(trimmed) || ["true", "false", "null"].includes(trimmed)) return trimmed;
  if (trimmed.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (typeof value === "string") return JSON.stringify(value);
    } catch {
      // fall through
    }
  }
  return null;
}

function substitute(templateText: string, encoded: readonly string[]): string {
  let index = 0;
  return templateText.replaceAll(PLACEHOLDER, () => encoded[index++] as string);
}

/** Why a question could not be rendered safely. */
export type RenderProblem =
  | "invalid-input"
  | "invalid-template"
  | "param-count-mismatch"
  | "extra-params"
  | "unsupported-placeholder"
  | "invalid-outcomes"
  | "invalid-value"
  | "invalid-json"
  | "duplicate-keys"
  | "key-mismatch"
  | "type-mismatch";

type Build =
  | { readonly ok: true; readonly question: Record<string, unknown> }
  | { readonly ok: false; readonly reason: RenderProblem };

function buildQuestion(templateText: string, analysis: Extract<Analysis, { ok: true }>, params: string[]): Build {
  const encoded: string[] = [];
  for (let i = 0; i < analysis.contexts.length; i++) {
    const param = params[i] === undefined ? "" : (params[i] as string);
    const context = analysis.contexts[i];
    if (context === "string") encoded.push(encodeStringParam(param));
    else if (context === "array") {
      const list = encodeArrayParam(param);
      if (list === null) return { ok: false, reason: "invalid-outcomes" };
      encoded.push(list);
    } else if (context === "value") {
      const value = encodeValueParam(param);
      if (value === null) return { ok: false, reason: "invalid-value" };
      encoded.push(value);
    } else return { ok: false, reason: "unsupported-placeholder" };
  }

  let parsed: ReturnType<typeof parseJson>;
  try {
    parsed = parseJson(substitute(templateText, encoded));
  } catch (error) {
    if (isParseFailure(error)) return { ok: false, reason: "invalid-json" };
    throw error;
  }
  if (parsed.duplicateKeys.length > 0) return { ok: false, reason: "duplicate-keys" };

  const question = parsed.value;
  if (!isPlainObject(question)) return { ok: false, reason: "key-mismatch" };
  const keys = Object.keys(question);
  if (keys.length !== analysis.keys.length || !analysis.keys.every((key) => keys.includes(key)))
    return { ok: false, reason: "key-mismatch" };
  if (!sameJson(question.type, analysis.type)) return { ok: false, reason: "type-mismatch" };

  for (const key of DERIVED_KEYS) delete question[key];
  return { ok: true, question };
}

export type SafeRender =
  | { readonly ok: true; readonly question: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly reason: RenderProblem;
      /** The question with missing parameters as "" and extra ones ignored, when that build succeeds. */
      readonly question?: Record<string, unknown>;
      readonly bestEffort?: true;
    };

/**
 * Populate a Reality.eth question template with the question parameters (split on U+241F), without letting the
 * parameters alter the structure of the resulting JSON.
 */
export function safePopulatedJSONForTemplate(templateText: unknown, questionText: unknown): SafeRender {
  if (typeof templateText !== "string" || typeof questionText !== "string")
    return { ok: false, reason: "invalid-input" };

  // reality-eth-lib strips NUL characters from the interpolated text before parsing: do the same.
  const template = templateText.replaceAll("\0", "");
  const questionData = questionText.replaceAll("\0", "");

  const analysis = analyzeTemplate(template);
  if (!analysis.ok) return analysis;

  const placeholderCount = analysis.contexts.length;
  const params = placeholderCount === 0 && questionData === "" ? [] : questionData.split(QUESTION_PARAMS_DELIMITER);

  if (params.length !== placeholderCount) {
    // Missing parameters are filled with "" and extra ones ignored, like reality-eth-lib does.
    const reason = params.length < placeholderCount ? "param-count-mismatch" : "extra-params";
    const bestEffort = buildQuestion(template, analysis, params);
    return bestEffort.ok
      ? { ok: false, reason, question: bestEffort.question, bestEffort: true }
      : { ok: false, reason };
  }

  return buildQuestion(template, analysis, params);
}

const LOCALIZED_LABELS: Readonly<Record<string, { readonly yes: string; readonly answeredTooSoon: string }>> = {
  es: { yes: "Sí", answeredTooSoon: "Respondió demasiado pronto" },
};

/** Ruling options as the derivation emits them (core/casefile.ts's finishCaseFile then sanitizes them). */
export interface RealityRulingOptions {
  readonly type: "single-select" | "multiple-select" | "uint" | "datetime";
  /** Option i is ruling i + 1. Outcomes as the question lists them (sanitize turns each into text). */
  readonly titles?: readonly unknown[];
  readonly precision?: number;
  readonly reserved?: Readonly<Record<string, string>>;
}

/** Why a rendered question gives no options. */
export type OptionsProblem = "unsupported-type" | "missing-outcomes" | "too-many-outcomes" | "invalid-precision";

export interface OptionsSettings {
  /** Offer the reserved "Answered Too Soon" answer (Reality.eth v3 only). Default true. */
  readonly answeredTooSoon?: boolean;
  /** The language whose labels are translated when the question uses it (Kleros Moderate's script: "es"). */
  readonly localizedLang?: string | null;
}

/** M-A3: the precision of a uint question, or undefined when `decimals` is not an integer 0..77. */
export function realityPrecision(decimals: unknown): number | undefined {
  if (decimals === undefined) return 0;
  const value =
    typeof decimals === "number"
      ? decimals
      : typeof decimals === "string" && /^\d+$/.test(decimals)
        ? Number(decimals)
        : Number.NaN;
  return Number.isInteger(value) && value >= 0 && value <= MAX_PRECISION ? value + 0 : undefined;
}

/**
 * Kleros ruling options for a Reality.eth question, as computed by the kleros/realitio-script dynamic script, with
 * the A1 cap and the M-A3 precision rule; otherwise why there are none.
 */
export function rulingOptionsFromRealityQuestion(
  question: unknown,
  { answeredTooSoon = true, localizedLang = null }: OptionsSettings = {},
):
  | { readonly ok: true; readonly rulingOptions: RealityRulingOptions }
  | { readonly ok: false; readonly reason: OptionsProblem } {
  if (!isPlainObject(question)) return { ok: false, reason: "unsupported-type" };
  const labels = (localizedLang && question.lang === localizedLang && LOCALIZED_LABELS[localizedLang]) || undefined;
  const withReserved = (rulingOptions: RealityRulingOptions) => ({
    ok: true as const,
    rulingOptions: answeredTooSoon
      ? { ...rulingOptions, reserved: { [ANSWERED_TOO_SOON]: labels?.answeredTooSoon ?? "Answered Too Soon" } }
      : rulingOptions,
  });
  switch (question.type) {
    case "bool":
      return withReserved({ type: "single-select", titles: ["No", labels?.yes ?? "Yes"] });
    case "uint": {
      const precision = realityPrecision(question.decimals);
      if (precision === undefined) return { ok: false, reason: "invalid-precision" };
      return withReserved({ type: "uint", precision });
    }
    case "single-select":
    case "multiple-select":
      if (!Array.isArray(question.outcomes)) return { ok: false, reason: "missing-outcomes" };
      if (question.outcomes.length > MAX_REALITY_OUTCOMES) return { ok: false, reason: "too-many-outcomes" };
      return withReserved({ type: question.type, titles: question.outcomes });
    case "datetime":
      return withReserved({ type: "datetime" });
    default:
      return { ok: false, reason: "unsupported-type" };
  }
}

/**
 * Kleros ruling options derived from the template alone, ignoring the question parameters. Only possible for question
 * types whose answers do not depend on the parameters (bool, datetime, and uint when `decimals` is literal or absent).
 * Used as a fallback when the question parameters are malformed. Null when the parameters are needed.
 */
export function rulingOptionsFromTemplate(
  templateText: unknown,
  options?: OptionsSettings,
): RealityRulingOptions | null {
  if (typeof templateText !== "string") return null;
  const analysis = analyzeTemplate(templateText.replaceAll("\0", ""));
  if (!analysis.ok) return null;
  const { type, decimals, lang } = analysis.value;
  const known = { type, lang: typeof lang === "string" ? lang : undefined };
  if (type !== "bool" && type !== "datetime" && type !== "uint") return null;
  // A placeholder in `decimals` reads as null or as sentinel text here, which the precision rule refuses.
  const result = rulingOptionsFromRealityQuestion(type === "uint" ? { ...known, decimals } : known, options);
  return result.ok ? result.rulingOptions : null;
}
