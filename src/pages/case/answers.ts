import { useEffect, useMemo, useState } from "react";
import {
  answerOptions,
  classifyLookAlikes,
  decodeRuling,
  needsNumber,
  optionsKnown,
  type AnswerOptions,
  type CaseFileLoad,
  type DecodedRuling,
  type LookAlikeResult,
  type NumberDisplay,
} from "../../core/index.ts";
import { caseAnswerOptions, type CaseFileView } from "../../data/index.ts";

/** What the page names the case's rulings with. */
export interface Answers {
  readonly options: AnswerOptions;
  /** Which of them look alike. */
  readonly lookAlikes: LookAlikeResult;
  /** How a number is written. */
  readonly numbers: NumberDisplay;
}

/** The answers of a case whose file is not shown. */
export const NO_ANSWERS: Answers = {
  options: answerOptions(undefined, { reality: false }),
  lookAlikes: { every: false, rulings: [], positions: [] },
  numbers: "dec",
};

/**
 * The answers of the case file the page shows. Undefined until it is known which look alike: one can be titled as the
 * court's "Refuse to Arbitrate / Invalid", and is never named without its number.
 */
export function useAnswers(shown: CaseFileLoad | undefined, numbers: NumberDisplay): Answers | undefined {
  const options = useMemo(() => (shown === undefined ? undefined : caseAnswerOptions(shown)), [shown]);
  const [found, setFound] = useState<Omit<Answers, "numbers">>();
  useEffect(() => {
    if (options === undefined) return undefined;
    let isWanted = true;
    void classifyLookAlikes(options).then((lookAlikes) => {
      if (isWanted) setFound({ options, lookAlikes });
    });
    return () => {
      isWanted = false;
    };
  }, [options]);
  if (options === undefined) return NO_ANSWERS;
  return found?.options === options ? { ...found, numbers } : undefined;
}

/** Whether another load may still give the answers, so a ruling without a name may have one yet. */
export const answersPending = (file: CaseFileView) => file.status === "loading" || file.onRetry !== undefined;

export const UNKNOWN_CHOICE = "Unknown Choice";

/** What a ruling is called in this case; undefined when it is none of the case's answers, or these are not known. */
export function rulingLabel({ options, numbers }: Answers, ruling: bigint): string | undefined {
  const decoded = decodeRuling(options, ruling, numbers);
  if (decoded.kind === "unknown") return undefined;
  // The case can have its own words for "Answered too soon", and jurors voted by those.
  if (decoded.kind !== "answered-too-soon") return decoded.label;
  return decoded.reservedLabel ?? (optionsKnown(options) ? decoded.label : undefined);
}

/** The second name the case file gives a ruling. "Answered too soon" in the case's own words has that one name. */
export const otherName = (decoded: DecodedRuling): string | undefined =>
  "reservedLabel" in decoded && decoded.kind !== "answered-too-soon" ? decoded.reservedLabel : undefined;

/** Text of which nothing is drawn: what core's look-alike check removes from a text or reads as a space. */
export const BLANK = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\uFFFC\u2800\u{1D159}]*$/u;

/** The ruling's number, to stand after its label, where another answer looks like it or it is blank; else nothing. */
export const rulingNumber = (answers: Answers, ruling: bigint): string =>
  needsNumber(answers.lookAlikes, ruling) || BLANK.test(rulingLabel(answers, ruling) ?? UNKNOWN_CHOICE)
    ? ` (ruling ${ruling})`
    : "";

const compare = (a: bigint, b: bigint) => Number(a > b) - Number(a < b);

/**
 * The answers a round's votes are listed under, Refuse to Arbitrate first: those of a case that lists them, then every
 * other one that got a vote, most votes first. While the votes are not known, the chosen one stands for the latter.
 */
export function roundChoices(
  options: AnswerOptions,
  votes: ReadonlyMap<bigint, bigint> | undefined,
  chosen: bigint | undefined,
): readonly bigint[] {
  const listed = options.input === "single-select" ? [...options.options, ...options.reserved] : [];
  const counted = [...(votes ?? [])].filter(([, count]) => count > 0n);
  counted.sort(([a, votesA], [b, votesB]) => compare(votesB, votesA) || compare(a, b));
  const voted = votes === undefined ? [chosen ?? 0n] : counted.map(([ruling]) => ruling);
  return [...new Set([0n, ...listed.map(({ ruling }) => ruling), ...voted])];
}
