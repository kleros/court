import { realityPrecision } from "./reality-safe-question.ts";

/**
 * Answers of a dispute's ruling options: what the vote form offers, the ruling (KlerosLiquid choice) each answer sends,
 * the check on a ruling before it is sent, and how a ruling reads back. Pure functions: for any ruling options data,
 * input, ruling or bound every result is a value, an error included; nothing here sends a request. An `options`
 * argument is what answerOptions returned (another value may throw).
 *
 * Behaviour reference: master's src/helpers/reality-answer-format.js (answerToBytes32, getAnswerString: the
 * reality-eth-lib 3.4.6 formatters), src/temp/answer-string.js (vote - 1, getRulingLabel, the uint display modes) and
 * the vote form of src/components/case-details-card.jsx (origin/master 6df637a). A ruling is the Reality.eth answer + 1
 * (ruling 0 = Refuse to Arbitrate); for the same answer the ruling equals master's and the library's encoding, every
 * type, except a uint with precision 0, which reads the typed number as decimal (M-A3). Rules on top:
 * - Options (answerOptions): reserved keys only as canonical uint256 values (parseRuling); "", "0" and anything else
 *   dropped (M-R2, T04#1); creator titles and reserved labels kept as written (A3). A case file's single- or
 *   multiple-select with more than 255 titles, and a Reality-derived one with more than 128, offers only Refuse (A1,
 *   D5, C7). A uint or int precision counts only as an integer 0..77 (M-A3); without one, a case file's uint has
 *   precision 18 (A2), a Reality-derived uint and an int 0. Options that offer only Refuse say why (`problem`) and
 *   carry no option or reserved answer.
 * - Encoding (encodeAnswer): single-select position p -> ruling p + 1; multiple-select by position, bit p = option p,
 *   no ticked option = ruling 1, "None of the options" (M-A2, A6); uint = typed x 10^precision + 1, never rounded, at
 *   most 2^256 - 3 before the + 1 (M-A3); datetime = Date.UTC of the picked calendar day / 1000 + 1 (M-A4); hash =
 *   0x + 1..64 hex digits of one case + 1; a reserved answer = its canonical value; Refuse = 0. Then the final checks:
 *   0 or 1..numberOfChoices (M-A1) and the ruling decodes back to the input.
 * - Decoding (decodeRuling): every type, exact values (no rounding), ruling 0 as Refuse whether "0" or 0,
 *   multiple-select bits past the list named by option number, ruling 1 of a multiple-select = "None of the options",
 *   and 2^256 - 1 with both its echo text and the reserved label, when the options reserve it (the page picks).
 * Pages and later pieces read ruling options only through answerOptions: the case file keeps them as loaded.
 *
 * Exports and the screens that use them:
 * - answerOptions, AnswerOptions, AnswerOption, ReservedAnswer, InputType, AnswerOptionsProblem, DroppedReserved: the
 *   case page vote form (option buttons, checkboxes, number, date and hash inputs, reserved buttons, the unsupported
 *   and Refuse-only cases; 07.1-07.3, 03.5), round history option labels (06.10).
 * - encodeAnswer, AnswerInput, AnswerResult, AnswerError: the vote form's send step and its pre-send check dialog
 *   (07.1-07.3, A5); the commit and cast (core/vote.ts).
 * - checkRuling: the vote form's per-answer bound (M-A1: an answer above numberOfChoices is not offered); the final
 *   check on a stored or recovered vote before reveal (07.3).
 * - decodeRuling, DecodedRuling, NumberDisplay: every vote echo ("You voted for", "You committed to", the decision box,
 *   the evidence timeline; 03.6, 06.8, 06.11-06.12), round history (06.10, A7), the check dialog (A5).
 * - parseRuling: the commit hash over canonical values (M-R3) and stored votes.
 * - REFUSE_LABEL, NONE_OF_THE_OPTIONS_LABEL: the vote form's Refuse and "None of the options" buttons (07.1, A6).
 */

/** Master's RTA_LABEL (answer-string.js:6). */
export const REFUSE_LABEL = "Refuse to Arbitrate / Invalid";

/** A6: the fixed answer of every multiple-select case, ruling 1 (Reality answer 0x0, nothing selected). */
export const NONE_OF_THE_OPTIONS_LABEL = "None of the options";

/** How master's echoes name ruling 2^256 - 1 (reality-answer-format.js:148). */
const ANSWERED_TOO_SOON_TEXT = "Answered too soon";

const MAX_UINT256 = (1n << 256n) - 1n;

/** Reality.eth "Answered too soon" (answer 2^256 - 2) + 1. */
const ANSWERED_TOO_SOON_RULING = MAX_UINT256;

/** M-A3: answer + 1 fits in uint256 and stays below the two reserved Reality answers (2^256 - 2 and 2^256 - 1). */
const MAX_TYPED_ANSWER = MAX_UINT256 - 2n;

/** A1, D5, C7: titles of a case file's single- or multiple-select; in a multiple-select bit 254 is the last one an
 * answer sets (M-A2). */
const CASE_FILE_SELECT_CAP = 255;

/** A1: options of a Reality-derived select (the cap core/reality-safe-question.ts applies to the question). */
const REALITY_SELECT_CAP = 128;

/** A2: a case file's uint without a precision. */
const DEFAULT_UINT_PRECISION = 18;

/** Seconds of the last instant a JavaScript Date holds (8.64e15 ms). */
const MAX_DATE_SECONDS = 8_640_000_000_000n;

const SECONDS_PER_DAY = 86_400n;

/** The vote form's typed input for these options. */
export type InputType = "single-select" | "multiple-select" | "uint" | "datetime" | "hash";

/**
 * Why options offer no typed input: `unsupported-type` (int, bool, string, address or another type: Refuse and the
 * reserved answers only, as master); `too-many-options` (A1) and `invalid-precision` (M-A3): only Refuse.
 */
export type AnswerOptionsProblem = "unsupported-type" | "too-many-options" | "invalid-precision";

/** Option `position` (0-based, the title's index) and the ruling that selecting it alone sends. */
export interface AnswerOption {
  readonly position: number;
  readonly label: string;
  readonly ruling: bigint;
}

/** A reserved answer: its key as the options wrote it, its label and its canonical value, which is the ruling sent. */
export interface ReservedAnswer {
  readonly key: string;
  readonly label: string;
  readonly ruling: bigint;
}

/** A reserved key left out: not a canonical uint256 value, the value 0 (Refuse is the court's own), or the same value
 * as an earlier key (the first one in the options' key order is kept). */
export interface DroppedReserved {
  readonly key: string;
  readonly reason: "not-canonical" | "refuse-value" | "same-ruling";
}

export interface AnswerOptions {
  /** The type as the options state it; anything but text is "single-select" (master's sanitizeRulingOptions). */
  readonly type: string;
  /** The typed input the vote form offers; null when there is none (see `problem`). */
  readonly input: InputType | null;
  readonly problem?: AnswerOptionsProblem;
  /** Select options in title order (titles of other types are not answers). */
  readonly options: readonly AnswerOption[];
  /** uint and int: the precision (decimal places of the typed number). */
  readonly precision?: number;
  readonly reserved: readonly ReservedAnswer[];
  readonly dropped: readonly DroppedReserved[];
}

/** What the juror picked. Positions are 0-based; a date is the calendar day picked (month 1..12). */
export type AnswerInput =
  | { readonly kind: "refuse" }
  | { readonly kind: "reserved"; readonly ruling: bigint }
  | { readonly kind: "option"; readonly position: number }
  | { readonly kind: "options"; readonly positions: readonly number[] }
  | { readonly kind: "number"; readonly text: string }
  | { readonly kind: "date"; readonly year: number; readonly month: number; readonly day: number }
  | { readonly kind: "hash"; readonly text: string };

export type AnswerError =
  /** Not an AnswerInput. */
  | "invalid-input"
  /** These options take no answer of this kind (another input, or none). */
  | "not-offered"
  /** A position that is not an option of the list. */
  | "unknown-option"
  /** The same position twice. */
  | "duplicate-option"
  /** Not one of the options' reserved answers. */
  | "unknown-reserved"
  /** uint text that is not digits with an optional "." and digits. */
  | "not-a-number"
  /** More decimal places than the precision (never rounded). */
  | "too-many-decimals"
  /** A uint or hash answer above 2^256 - 3 (`max` = the largest number the precision allows). */
  | "above-max"
  /** Not a calendar day (e.g. 2026-02-30, month 13, non-integer parts). */
  | "invalid-date"
  /** A day before 1970-01-01 or after the last day a date can hold (275760-09-13). */
  | "date-out-of-range"
  /** A datetime ruling that is not a UTC midnight + 1 (checkRuling). */
  | "not-whole-day"
  /** Not 0x followed by 1..64 hex digits all lowercase or all uppercase. */
  | "invalid-hash"
  /** A ruling that is not a canonical uint256 value (parseRuling). */
  | "not-canonical"
  | "invalid-number-of-choices"
  /** M-A1: above the dispute's numberOfChoices. */
  | "above-number-of-choices"
  /** A ruling these options do not give: outside the list, bits past the list, 2^256 - 1 when not reserved. */
  | "not-an-answer"
  /** The ruling does not decode back to the input. */
  | "decode-mismatch";

export type AnswerResult =
  | { readonly ok: true; readonly ruling: bigint; readonly decoded: DecodedRuling }
  | { readonly ok: false; readonly error: AnswerError; readonly max?: string };

/** uint and int labels: master's Decimal, Scientific and Hex modes (answer-string.js:17-33), on the exact value. */
export type NumberDisplay = "dec" | "sci" | "hex";

/** Present on a type-decoded ruling that is also a reserved key's value: that key's label. */
interface Reserved {
  readonly reservedLabel?: string;
}

export type DecodedRuling =
  | { readonly kind: "refuse"; readonly ruling: 0n; readonly label: string }
  | ({
      readonly kind: "answered-too-soon";
      readonly ruling: bigint;
      /** Master's echo text. */
      readonly label: string;
    } & Reserved)
  | { readonly kind: "reserved"; readonly ruling: bigint; readonly label: string }
  | ({ readonly kind: "option"; readonly ruling: bigint; readonly position: number; readonly label: string } & Reserved)
  | ({
      readonly kind: "options";
      readonly ruling: bigint;
      /** Positions of the options set, in order. */
      readonly positions: readonly number[];
      /** Positions of the bits set past the list ("option <position + 1>, not in list" in the label). */
      readonly notInList: readonly number[];
      readonly label: string;
    } & Reserved)
  | ({ readonly kind: "none-of-the-options"; readonly ruling: bigint; readonly label: string } & Reserved)
  | ({
      readonly kind: "number";
      readonly ruling: bigint;
      /** The exact value as plain decimal text. */
      readonly value: string;
      readonly label: string;
    } & Reserved)
  | ({
      readonly kind: "date";
      readonly ruling: bigint;
      /** Seconds (the answer). */
      readonly timestamp: bigint;
      readonly wholeDay: boolean;
      /** The UTC date YYYY-MM-DD when `wholeDay`. */
      readonly date?: string;
      /** The UTC date, flagged with the time of day when not a whole day (reality-eth-lib's day-precision label). */
      readonly label: string;
    } & Reserved)
  | ({ readonly kind: "hash"; readonly ruling: bigint; readonly hash: string; readonly label: string } & Reserved)
  | ({
      readonly kind: "unknown";
      readonly ruling?: bigint;
      readonly reason: "not-a-ruling" | "not-in-list" | "no-options" | "unsupported-type" | "date-out-of-range";
      readonly label?: undefined;
    } & Reserved);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toText = (value: unknown): string => {
  try {
    return String(value);
  } catch {
    return "";
  }
};

const HEX_RULING = /^0x[0-9a-fA-F]{1,64}$/;

/** Decimal digits of 2^256 - 1. */
const MAX_DECIMAL_DIGITS = 78;

/**
 * Decimal text as its value: one or more ASCII digits, any number of leading zeros, then at most 78 digits (one digit
 * stays, so "000" is 0). One pass over the text; undefined for anything else.
 */
function decimalRuling(text: string): bigint | undefined {
  let start = 0;
  while (start < text.length - 1 && text.charCodeAt(start) === 0x30) start++;
  if (text.length === 0 || text.length - start > MAX_DECIMAL_DIGITS) return undefined;
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x30 || code > 0x39) return undefined;
  }
  return BigInt(text.slice(start));
}

/**
 * A ruling or reserved key as a canonical uint256 value (M-R2, M-R3): a bigint or a safe non-negative integer number
 * in range, decimal text or 0x followed by 1 to 64 hex digits, below 2^256. Decimal text is one or more ASCII digits:
 * any number of leading zeros, then at most 78 digits (one digit stays, so "000" is 0). So "0x03", "03", "3" and "3"
 * after 100 zeros are the same value; "", " 2", "2.5", "-1", "+1", "1e3", "abc", "0X3", "0x", 65 hex digits and 79
 * digits after the leading zeros are not values. Time is linear in the text's length.
 */
export function parseRuling(
  value: unknown,
): { readonly ok: true; readonly ruling: bigint } | { readonly ok: false; readonly error: "not-canonical" } {
  let ruling: bigint | undefined;
  if (typeof value === "bigint") ruling = value;
  else if (typeof value === "number") ruling = Number.isSafeInteger(value) ? BigInt(value) : undefined;
  else if (typeof value === "string") ruling = HEX_RULING.test(value) ? BigInt(value) : decimalRuling(value);
  return ruling !== undefined && ruling >= 0n && ruling <= MAX_UINT256
    ? { ok: true, ruling }
    : { ok: false, error: "not-canonical" };
}

/** M-A3 with A2: uint precision; null and absent count as absent. */
function precisionOf(type: "uint" | "int", value: unknown, reality: boolean): number | undefined {
  if (value === undefined || value === null) return type === "uint" && !reality ? DEFAULT_UINT_PRECISION : 0;
  return realityPrecision(value);
}

/**
 * The answers ruling options offer. `reality`: the options were derived from a Reality.eth question (registry
 * disputes, core/reality-ruling-options.ts); otherwise they are a case file's own. Options with a field that cannot
 * be read count as no options (as a value that is not an object).
 */
export function answerOptions(rulingOptions: unknown, { reality }: { readonly reality: boolean }): AnswerOptions {
  try {
    return readOptions(rulingOptions, reality);
  } catch {
    return readOptions(undefined, reality);
  }
}

/** answerOptions, reading each field of the options once. */
function readOptions(rulingOptions: unknown, reality: boolean): AnswerOptions {
  const source = isPlainObject(rulingOptions) ? rulingOptions : {};
  const { type: typeValue, titles: titleValues, reserved: reservedValues, precision: precisionValue } = source;
  const type = typeof typeValue === "string" ? typeValue : "single-select";
  const titles = Array.isArray(titleValues) ? titleValues.map(toText) : [];

  const reserved: ReservedAnswer[] = [];
  const dropped: DroppedReserved[] = [];
  // The rulings already kept: one lookup per key, so the time is linear in the number of keys.
  const kept = new Set<bigint>();
  if (isPlainObject(reservedValues))
    for (const [key, label] of Object.entries(reservedValues)) {
      const parsed = parseRuling(key);
      if (!parsed.ok) dropped.push({ key, reason: "not-canonical" });
      else if (parsed.ruling === 0n) dropped.push({ key, reason: "refuse-value" });
      else if (kept.has(parsed.ruling)) dropped.push({ key, reason: "same-ruling" });
      else {
        kept.add(parsed.ruling);
        reserved.push({ key, label: toText(label), ruling: parsed.ruling });
      }
    }

  const result = (input: InputType | null, rest: Pick<AnswerOptions, "problem" | "precision"> = {}): AnswerOptions => ({
    type,
    input,
    ...rest,
    options: [],
    reserved,
    dropped,
  });
  const refuseOnly = (problem: "too-many-options" | "invalid-precision"): AnswerOptions => ({
    type,
    input: null,
    problem,
    options: [],
    reserved: [],
    dropped,
  });

  switch (type) {
    case "single-select":
    case "multiple-select": {
      const cap = reality ? REALITY_SELECT_CAP : CASE_FILE_SELECT_CAP;
      if (titles.length > cap) return refuseOnly("too-many-options");
      const ruling = (position: number) =>
        type === "single-select" ? BigInt(position) + 1n : (1n << BigInt(position)) + 1n;
      const options = titles.map((label, position) => ({ position, label, ruling: ruling(position) }));
      return { ...result(type), options };
    }
    case "uint":
    case "int": {
      const precision = precisionOf(type, precisionValue, reality);
      if (precision === undefined) return refuseOnly("invalid-precision");
      return type === "uint" ? result("uint", { precision }) : result(null, { problem: "unsupported-type", precision });
    }
    case "datetime":
    case "hash":
      return result(type);
    default:
      return result(null, { problem: "unsupported-type" });
  }
}

const pad2 = (n: number) => `0${n}`.slice(-2);

const hex32 = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;

/** `text` without its trailing "0" characters, in one pass from the end (linear in the length of `text`). */
function trimTrailingZeros(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 48) end--;
  return text.slice(0, end);
}

/** |value| / 10^precision as plain decimal text, trailing zeros dropped. */
function plainDecimal(value: bigint, precision: number): string {
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString().padStart(precision + 1, "0");
  const whole = digits.slice(0, digits.length - precision);
  const fraction = trimTrailingZeros(digits.slice(digits.length - precision));
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * bignumber.js toString of value / 10^precision: exponent notation when the decimal exponent is <= `low` or >= `high`
 * (its EXPONENTIAL_AT pair), plain otherwise.
 */
function bigNumberText(value: bigint, precision: number, low: number, high: number): string {
  if (value === 0n) return "0";
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString();
  const exponent = digits.length - 1 - precision;
  if (exponent > low && exponent < high) return plainDecimal(value, precision);
  const coefficient = trimTrailingZeros(digits);
  const mantissa = coefficient.length > 1 ? `${coefficient[0]}.${coefficient.slice(1)}` : coefficient;
  return `${sign}${mantissa}e${exponent < 0 ? "-" : "+"}${Math.abs(exponent)}`;
}

/**
 * Master's number label (answer-string.js:17-33 over reality-answer-format.js:80-100), on the exact value: Decimal =
 * plain; Scientific = exponent notation from 0.001 down (EXPONENTIAL_AT [-3, 1e9]); Hex = the answer as 0x + 64 hex. A
 * negative int keeps the formatter's own text in every mode (bignumber.js defaults [-7, 21] when it has decimals).
 */
function numberLabel(value: bigint, answer: bigint, precision: number, display: NumberDisplay): string {
  if (value < 0n) return precision > 0 ? bigNumberText(value, precision, -7, 21) : plainDecimal(value, 0);
  if (display === "hex") return hex32(answer);
  if (display === "sci") return bigNumberText(value, precision, -3, 1e9);
  return plainDecimal(value, precision);
}

/** reality-eth-lib 3.4.6's datetime label at day precision (master's datetimeToString with no precision). */
function datetimeLabel(seconds: number): string {
  const date = new Date(seconds * 1000);
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
  const [hour, minute, second] = [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
  const hasSecond = second > 0;
  const hasMinute = hasSecond || minute > 0;
  const hasHour = hasMinute || hour > 0;
  let label = hasHour ? "[Invalid datetime]: " : "";
  label += `${year}-${pad2(month)}-${pad2(day)}`;
  if (hasHour) label += ` ${pad2(hour)}`;
  if (hasMinute) label += `:${pad2(minute)}`;
  else if (hasHour) label += "hr";
  if (hasSecond) label += `:${pad2(second)}`;
  return label;
}

type Typed = Exclude<DecodedRuling, { kind: "refuse" | "answered-too-soon" | "reserved" }>;

/** The ruling read as an answer of the options' type, or why it is none. */
function decodeAnswer(options: AnswerOptions, ruling: bigint, display: NumberDisplay): Typed {
  const answer = ruling - 1n;
  if (options.problem === "too-many-options" || options.problem === "invalid-precision")
    return { kind: "unknown", ruling, reason: "no-options" };
  const count = BigInt(options.options.length);
  switch (options.type) {
    case "single-select": {
      const option = answer < count ? options.options[Number(answer)] : undefined;
      return option
        ? { kind: "option", ruling, position: option.position, label: option.label }
        : { kind: "unknown", ruling, reason: "not-in-list" };
    }
    case "bool":
      return answer < 2n
        ? { kind: "option", ruling, position: Number(answer), label: answer === 1n ? "Yes" : "No" }
        : { kind: "unknown", ruling, reason: "not-in-list" };
    case "multiple-select": {
      if (answer === 0n) return { kind: "none-of-the-options", ruling, label: NONE_OF_THE_OPTIONS_LABEL };
      const positions: number[] = [];
      const notInList: number[] = [];
      for (let bit = 0; answer >> BigInt(bit) > 0n; bit++)
        if ((answer >> BigInt(bit)) & 1n) (BigInt(bit) < count ? positions : notInList).push(bit);
      const labels = [
        ...positions.map((position) => options.options[position]?.label ?? ""),
        ...notInList.map((position) => `option ${position + 1}, not in list`),
      ];
      return { kind: "options", ruling, positions, notInList, label: labels.join(" / ") };
    }
    case "uint":
    case "int": {
      const precision = options.precision ?? 0;
      const value = options.type === "int" && answer >= 1n << 255n ? answer - (1n << 256n) : answer;
      return {
        kind: "number",
        ruling,
        value: plainDecimal(value, precision),
        label: numberLabel(value, answer, precision, display),
      };
    }
    case "datetime": {
      if (answer > MAX_DATE_SECONDS) return { kind: "unknown", ruling, reason: "date-out-of-range" };
      const label = datetimeLabel(Number(answer));
      const wholeDay = answer % SECONDS_PER_DAY === 0n;
      return { kind: "date", ruling, timestamp: answer, wholeDay, ...(wholeDay ? { date: label } : {}), label };
    }
    case "hash": {
      const hash = hex32(answer);
      return { kind: "hash", ruling, hash, label: hash };
    }
    default:
      return { kind: "unknown", ruling, reason: "unsupported-type" };
  }
}

/** Reserved answers by ruling, built once per reserved list (the first answer of a ruling, in list order), so checking
 * every reserved answer reads the list once. */
const reservedByRuling = new WeakMap<readonly ReservedAnswer[], ReadonlyMap<bigint, ReservedAnswer>>();

function reservedAnswer(options: AnswerOptions, ruling: unknown): ReservedAnswer | undefined {
  let byRuling = reservedByRuling.get(options.reserved);
  if (byRuling === undefined) {
    const built = new Map<bigint, ReservedAnswer>();
    for (const answer of options.reserved) if (!built.has(answer.ruling)) built.set(answer.ruling, answer);
    reservedByRuling.set(options.reserved, built);
    byRuling = built;
  }
  return byRuling.get(ruling as bigint);
}

/** How a ruling reads for these options (every vote echo, round history, the check dialog). */
export function decodeRuling(options: AnswerOptions, value: unknown, display: NumberDisplay = "dec"): DecodedRuling {
  const parsed = parseRuling(value);
  if (!parsed.ok) return { kind: "unknown", reason: "not-a-ruling" };
  const { ruling } = parsed;
  if (ruling === 0n) return { kind: "refuse", ruling: 0n, label: REFUSE_LABEL };
  const reservedLabel = reservedAnswer(options, ruling)?.label;
  const reserved = reservedLabel === undefined ? {} : { reservedLabel };
  if (ruling === ANSWERED_TOO_SOON_RULING)
    return { kind: "answered-too-soon", ruling, label: ANSWERED_TOO_SOON_TEXT, ...reserved };
  const decoded = decodeAnswer(options, ruling, display);
  if (decoded.kind === "unknown" && reservedLabel !== undefined)
    return { kind: "reserved", ruling, label: reservedLabel };
  return { ...decoded, ...reserved };
}

/** The reserved label a decoded ruling carries, if any. */
const reservedLabelOf = (decoded: DecodedRuling) =>
  decoded.kind === "reserved" ? decoded.label : "reservedLabel" in decoded ? decoded.reservedLabel : undefined;

/** M-A1: 0 or 1..numberOfChoices. */
function boundError(ruling: bigint, numberOfChoices: unknown): AnswerError | undefined {
  const bound = parseRuling(numberOfChoices);
  if (!bound.ok) return "invalid-number-of-choices";
  return ruling > bound.ruling ? "above-number-of-choices" : undefined;
}

/**
 * The check on a ruling about to be sent (a stored or recovered vote included): a canonical uint256 value, 0 or
 * 1..numberOfChoices (M-A1), and an answer these options give: Refuse, a reserved answer, or a value of the offered
 * input (an option of the list, a set of options of the list, a number, a whole UTC day, a hash).
 */
export function checkRuling(options: AnswerOptions, value: unknown, numberOfChoices: unknown): AnswerResult {
  const parsed = parseRuling(value);
  if (!parsed.ok) return parsed;
  const { ruling } = parsed;
  const bound = boundError(ruling, numberOfChoices);
  if (bound) return { ok: false, error: bound };
  const decoded = decodeRuling(options, ruling);
  const ok = { ok: true, ruling, decoded } as const;
  if (decoded.kind === "refuse" || reservedLabelOf(decoded) !== undefined) return ok;
  if (decoded.kind === "unknown" || decoded.kind === "answered-too-soon") return { ok: false, error: "not-an-answer" };
  if (options.input === null) return { ok: false, error: "not-offered" };
  if (decoded.kind === "options" && decoded.notInList.length > 0) return { ok: false, error: "not-an-answer" };
  if (decoded.kind === "date" && !decoded.wholeDay) return { ok: false, error: "not-whole-day" };
  return ok;
}

const UINT_TEXT = /^([0-9]+)(?:\.([0-9]+))?$/;
const HASH_TEXT = /^0x(?:[0-9a-f]{1,64}|[0-9A-F]{1,64})$/;

type Built =
  | { readonly ok: true; readonly ruling: bigint; readonly matches: (decoded: DecodedRuling) => boolean }
  | { readonly ok: false; readonly error: AnswerError; readonly max?: string };

const fail = (error: AnswerError, max?: string): Built => ({ ok: false, error, ...(max === undefined ? {} : { max }) });

const sameNumbers = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * The input's fields, each read once, as plain data (positions copied); undefined when it is not an object with a text
 * `kind` or a field cannot be read.
 */
function readInput(input: unknown): AnswerInput | undefined {
  try {
    if (!isPlainObject(input)) return undefined;
    const { kind, ruling, position, positions, text, year, month, day } = input;
    if (typeof kind !== "string") return undefined;
    const copied = Array.isArray(positions) ? [...(positions as unknown[])] : positions;
    return { kind, ruling, position, positions: copied, text, year, month, day } as unknown as AnswerInput;
  } catch {
    return undefined;
  }
}

/** The ruling an input sends and what it must decode back to. */
function build(options: AnswerOptions, input: AnswerInput): Built {
  switch (input.kind) {
    case "refuse":
      return { ok: true, ruling: 0n, matches: (decoded) => decoded.kind === "refuse" };
    case "reserved": {
      const answer = reservedAnswer(options, input.ruling);
      if (!answer) return fail("unknown-reserved");
      return { ok: true, ruling: answer.ruling, matches: (decoded) => reservedLabelOf(decoded) === answer.label };
    }
    case "option": {
      if (options.input !== "single-select") return fail("not-offered");
      const option = Number.isInteger(input.position) ? options.options[input.position] : undefined;
      if (!option) return fail("unknown-option");
      return {
        ok: true,
        ruling: option.ruling,
        matches: (decoded) => decoded.kind === "option" && decoded.position === option.position,
      };
    }
    case "options": {
      if (options.input !== "multiple-select") return fail("not-offered");
      if (!Array.isArray(input.positions)) return fail("invalid-input");
      const positions: number[] = [];
      for (const position of input.positions as readonly unknown[]) {
        if (typeof position !== "number" || !Number.isInteger(position) || !options.options[position])
          return fail("unknown-option");
        if (positions.includes(position)) return fail("duplicate-option");
        positions.push(position);
      }
      positions.sort((a, b) => a - b);
      const answer = positions.reduce((sum, position) => sum | (1n << BigInt(position)), 0n);
      return {
        ok: true,
        ruling: answer + 1n,
        matches: (decoded) =>
          positions.length === 0
            ? decoded.kind === "none-of-the-options"
            : decoded.kind === "options" && decoded.notInList.length === 0 && sameNumbers(decoded.positions, positions),
      };
    }
    case "number": {
      if (options.input !== "uint") return fail("not-offered");
      const precision = options.precision ?? 0;
      const match = typeof input.text === "string" ? UINT_TEXT.exec(input.text) : null;
      if (!match) return fail("not-a-number");
      const whole = (match[1] as string).replace(/^0+(?=.)/, "");
      const fraction = trimTrailingZeros(match[2] ?? "");
      if (fraction.length > precision) return fail("too-many-decimals");
      const max = plainDecimal(MAX_TYPED_ANSWER, precision);
      if (whole.length > 78) return fail("above-max", max);
      const answer = BigInt(whole + fraction.padEnd(precision, "0"));
      if (answer > MAX_TYPED_ANSWER) return fail("above-max", max);
      const value = fraction ? `${whole}.${fraction}` : whole;
      return {
        ok: true,
        ruling: answer + 1n,
        matches: (decoded) => decoded.kind === "number" && decoded.value === value,
      };
    }
    case "date": {
      if (options.input !== "datetime") return fail("not-offered");
      const { year, month, day } = input;
      if (![year, month, day].every(Number.isInteger) || month < 1 || month > 12 || day < 1 || day > 31)
        return fail("invalid-date");
      if (year < 1970) return fail("date-out-of-range");
      const milliseconds = Date.UTC(year, month - 1, day);
      if (!Number.isFinite(milliseconds)) return fail("date-out-of-range");
      const picked = new Date(milliseconds);
      if (picked.getUTCFullYear() !== year || picked.getUTCMonth() !== month - 1 || picked.getUTCDate() !== day)
        return fail("invalid-date");
      const date = `${year}-${pad2(month)}-${pad2(day)}`;
      return {
        ok: true,
        ruling: BigInt(milliseconds / 1000) + 1n,
        matches: (decoded) => decoded.kind === "date" && decoded.wholeDay && decoded.date === date,
      };
    }
    case "hash": {
      if (options.input !== "hash") return fail("not-offered");
      if (typeof input.text !== "string" || !HASH_TEXT.test(input.text)) return fail("invalid-hash");
      const answer = BigInt(input.text);
      if (answer > MAX_TYPED_ANSWER) return fail("above-max", hex32(MAX_TYPED_ANSWER));
      const hash = hex32(answer);
      return { ok: true, ruling: answer + 1n, matches: (decoded) => decoded.kind === "hash" && decoded.hash === hash };
    }
    default:
      return fail("invalid-input");
  }
}

/**
 * The ruling an answer sends, checked: built from the input (see the module comment), then 0 or 1..numberOfChoices
 * (M-A1), an answer these options give (checkRuling), and decoded back to the input. `decoded` is what the check
 * dialog shows.
 */
export function encodeAnswer(options: AnswerOptions, input: AnswerInput, numberOfChoices: unknown): AnswerResult {
  const answer = readInput(input);
  if (!answer) return { ok: false, error: "invalid-input" };
  const built = build(options, answer);
  if (!built.ok) return built;
  const checked = checkRuling(options, built.ruling, numberOfChoices);
  if (!checked.ok) return checked;
  return built.matches(checked.decoded) ? checked : { ok: false, error: "decode-mismatch" };
}
