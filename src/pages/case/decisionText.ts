import {
  decisionFacts,
  type DecisionFacts,
  type ExecutedRulingResult,
  type RoundCause,
  type RoundCauseResult,
} from "../../core/index.ts";
import { isInconsistent } from "../../data/index.ts";
import type { Answers } from "./answers.ts";

/**
 * What the reads of a decision come to (core decisionFacts); undefined without the court's ruling. To core, a read
 * without an answer yet is a failed one.
 */
export const caseDecision = (
  courtRuling: bigint | undefined,
  cause: RoundCauseResult | undefined,
  executed: ExecutedRulingResult | undefined,
  { options, lookAlikes }: Answers,
): DecisionFacts | undefined =>
  courtRuling === undefined
    ? undefined
    : decisionFacts({
        courtRuling,
        executed: executed ?? { status: "error", kind: "rpc" },
        cause: cause ?? { status: "error", kind: "read-failed" },
        options,
        lookAlikes,
      });

/** A sentence: its words, or the words before a ruling it names, that ruling and the words after it. */
export type Sentence = readonly [words: string, ruling?: bigint, after?: string];

/** What the decision card says; in place of a sentence, undefined while the cause of the ruling still loads. */
export interface DecisionText {
  readonly main: Sentence | undefined;
  readonly detail: readonly (Sentence | undefined)[];
}

/** Why the court's ruling is 0 although no answer won, for a case of one round and of more. */
const DEFAULTS: Readonly<Record<NonNullable<RoundCause["defaulted"]>, readonly [one: string, more: string]>> = {
  tie: ["The votes tied", "The last round’s votes tied"],
  "no-reveal": ["No vote was revealed", "No vote was revealed in the last round"],
  "no-vote": ["No juror voted", "No juror voted in the last round"],
};

/** How the court came to its ruling. A cause that is not known names neither the jurors nor the court. */
function rulingSentence(ruling: bigint, cause: RoundCauseResult): Sentence {
  if (cause.status !== "known") return ["Ruling: ", ruling, "."];
  const { defaulted, multipleRounds } = cause.cause;
  if (defaulted === undefined) return ["The jurors ruled ", ruling, "."];
  return [`${DEFAULTS[defaulted][multipleRounds ? 1 : 0]}, so the court defaulted to `, ruling, "."];
}

type Facts = Extract<DecisionFacts, { readonly status: "facts" }>;

/**
 * The decision of a case in the execution period. The winner is what the case's contract applied, which an appeal can
 * make another answer than the court's ruling. `cause` is undefined while it loads; `isAnswer` tells whether a ruling
 * is one of the case's answers, or may be while they are not loaded.
 */
export function decisionText(
  { courtRuling, execution, optionsKnown }: Facts,
  cause: RoundCauseResult | undefined,
  isAnswer: (ruling: bigint) => boolean,
): DecisionText {
  const ruled = cause === undefined ? undefined : rulingSentence(courtRuling, cause);
  if (execution.status === "not-executed") return { main: ruled, detail: [["The ruling has not been executed yet."]] };
  if (execution.status !== "applied" || isInconsistent(cause)) return { main: ruled, detail: [] };

  const { applied, sameAsCourt, reasonConfirmed } = execution;
  const winner: Sentence = ["The winner in this case was: ", applied, "."];
  if (sameAsCourt) {
    const byVotes = cause?.status === "known" && cause.cause.defaulted === undefined;
    return { main: winner, detail: byVotes ? [] : [ruled] };
  }
  if (!isAnswer(applied))
    return {
      main: ruled,
      detail: optionsKnown ? [["The contract applied a ruling that is not one of this case's options."]] : [],
    };
  const funded: Sentence = ["Only ", applied, " was fully funded for an appeal, so it won without a new round."];
  return { main: winner, detail: reasonConfirmed ? [ruled, funded] : [ruled] };
}
