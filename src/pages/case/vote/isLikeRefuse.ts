import {
  answerOptions,
  classifyLookAlikes,
  needsNumber,
  REFUSE_LABEL,
  type AnswerOptions,
  type DecodedRuling,
  type VoteCheck,
} from "../../../core/index.ts";

/** Unseen characters that can have a name painted in another order than the stored one, which core compares. */
const TURNS_ORDER = /[\u061C\u200F\u202A\u202B\u202D\u202E\u2066-\u2068]/u;

/** The case's names for a ruling. */
function namesOf(decoded: DecodedRuling, options: AnswerOptions): readonly (string | undefined)[] {
  if (decoded.kind === "refuse") return [];
  const own =
    decoded.kind === "options"
      ? decoded.positions.map((position) => options.options[position]?.label)
      : [decoded.label];
  return "reservedLabel" in decoded ? [...own, decoded.reservedLabel] : own;
}

/**
 * Whether one of the case's names for what is about to be sent may read like the court's own Refuse to Arbitrate. Core
 * compares each name alone with it: its result for the whole file does not say which answers look alike, and its limits
 * count for all the texts it gets, so a very long name would hide another. A name that core cannot compare counts as
 * one that may, and so does one with a character that can turn its order. Without core's table of look-alikes only the
 * same words tell for the rest.
 */
export async function isLikeRefuse({ plan, lookAlike }: Extract<VoteCheck, { readonly ok: true }>): Promise<boolean> {
  const names = plan.groups.flatMap(({ decoded }) => namesOf(decoded, plan.options));
  if (names.some((name = "") => TURNS_ORDER.test(name))) return true;
  if (lookAlike.every && lookAlike.reason === "data-unavailable") return names.includes(REFUSE_LABEL);
  const found = await Promise.all(
    names.map((name) => classifyLookAlikes(answerOptions({ titles: [name] }, { reality: false }))),
  );
  return found.some((each) => needsNumber(each, 0n));
}
