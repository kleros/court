import { parsePnkAmount } from "../../core/index.ts";
// The messages join an amount as typed to its unit with withUnit, never formatExactAmount, which would group it ("1500"
// as "1,500").
import { withUnit } from "../AmountText/index.ts";

/**
 * What the amount rule says of the field's text: the signed change to send, in wei, or blocked, with the message that
 * says why (none for an empty field or "-" alone, where the hint is enough).
 */
export type AmountVerdict =
  { readonly ok: true; readonly change: bigint } | { readonly ok: false; readonly message?: string };

const MAX_DECIMALS = 18;
/** ".", "5.", ".5", with an optional "-". */
const PARTIAL = /^-?(\.|\d+\.|\.\d+)$/;
/** An optional "-", ASCII digits, optionally one "." and digits. */
const ACCEPT = /^-?\d+(\.\d+)?$/;
/** A 0 followed by a digit at the start. */
const LEADING_ZERO = /^-?0\d/;
/** 1 to 999, ".", exactly three digits: a "." that may have been meant to group thousands. */
const AMBIGUOUS = /^-?[1-9]\d{0,2}\.\d{3}$/;

const SPACE = "Type the amount without spaces, as in 1500.5.";
const HALF_DECIMAL = 'Type a digit on both sides of ".", as in 0.5.';
const OTHER = 'Type the amount with one "." for decimals, and "-" in front to unstake, as in 1500.5.';
const START_ZERO = 'Start with 0 only before ".", as in 0.5.';
/** Also the stake window's words for a new stake above the same bound, from an amount the rule accepted. */
export const TOO_LARGE = "That amount is too large.";

const blocked = (message?: string): AmountVerdict => ({ ok: false, ...(message === undefined ? {} : { message }) });

/**
 * `digits` without its trailing zeros ("1500" -> "15"). A walk back rather than a regular expression, which would
 * backtrack quadratically on a long run of zeros followed by another digit.
 */
function withoutTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits.charAt(end - 1) === "0") end -= 1;
  return digits.slice(0, end);
}

/**
 * A text of digits that starts with 0 ("05", "-007", "00012") names both readings, when both are amounts the rule
 * accepts: the digits after the first 0 as decimals, and the whole number. Any other leading-zero text ("01.5") gets
 * the fixed message, because "delete the 0" would turn a meant 0.5 into 5.
 */
function leadingZeroMessage(raw: string, unit: string): string {
  const digits = /^(-?)0(\d+)$/.exec(raw);
  if (digits !== null) {
    const [, sign = "", rest = ""] = digits;
    const decimals = withoutTrailingZeros(rest);
    const asDecimals = `${sign}0.${decimals}`;
    const asWhole = `${sign}${rest.replace(/^0+/, "")}`;
    if (decimals.length <= MAX_DECIMALS && parsePnkAmount(asWhole).ok)
      return `${raw} can mean ${asDecimals} or ${withUnit(asWhole, unit)}. Type ${asDecimals} or ${asWhole}.`;
  }
  return START_ZERO;
}

/** "1.500 can mean 1.5 or 1500 PNK. Type 1.5 or 1500.": the decimal reading is offered with a fourth digit when it
 * keeps three, because typed as it is it would be refused again. */
function ambiguousMessage(raw: string, unit: string): string {
  // The rule reaches here only with an optional "-", 1 to 999 and exactly three decimals: no leading zero to drop.
  const [whole = "", fraction = ""] = raw.split(".");
  const decimals = withoutTrailingZeros(fraction);
  const withPoint = decimals === "" ? whole : `${whole}.${decimals}`;
  const withoutPoint = `${whole}${fraction}`;
  const typed = decimals.length === 3 ? `${withPoint}0` : withPoint;
  return `${raw} can mean ${withPoint} or ${withUnit(withoutPoint, unit)}. Type ${typed} or ${withoutPoint}.`;
}

/**
 * The stake amount rule: judges the field's text exactly as typed, never a reformatted form, and never guesses what a
 * text meant. The first step that matches decides. An ok text has at most 18 decimals and is at most 2^128 - 1 wei, so
 * core's parser reads the same value from it; zero is an amount ("0", "-0", "00"). `unit` is the stake token, named
 * where a message names the token.
 */
export function amountRule(raw: string, unit: string): AmountVerdict {
  if (raw === "") return blocked();
  // Before the space step: a comma is a wrong format with or without a space beside it ("1, 5").
  if (raw.includes(",")) return blocked(OTHER);
  if (/\s/.test(raw)) return blocked(SPACE);
  if (raw === "-") return blocked();
  if (PARTIAL.test(raw)) return blocked(HALF_DECIMAL);
  if (!ACCEPT.test(raw)) return blocked(OTHER);
  if (LEADING_ZERO.test(raw) && /[1-9]/.test(raw)) return blocked(leadingZeroMessage(raw, unit));
  if (AMBIGUOUS.test(raw)) return blocked(ambiguousMessage(raw, unit));
  // Counted on the typed text: "1.0000000000000000000" is 1, but it was typed with 19 decimals.
  if ((raw.split(".")[1] ?? "").length > MAX_DECIMALS) return blocked(`${unit} amounts have at most 18 decimals.`);
  const parsed = parsePnkAmount(raw);
  return parsed.ok ? { ok: true, change: parsed.value } : blocked(TOO_LARGE);
}
