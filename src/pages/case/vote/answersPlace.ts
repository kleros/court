import { unreachable, type CaseFileOutcome, type CaseFileView } from "../../../data/index.ts";
import type { VoteCardRow } from "./voteCardRow.ts";

export interface AnswersPlace {
  /**
   * What stands where the answers would: a placeholder while the file loads, its Retry where that may help, nothing,
   * the file's reserved answers alone, or every input of its type.
   */
  readonly place: "loading" | "retry" | "nothing" | "reserved" | "inputs";
  /** The one advice to refuse the page gives, right above Refuse to Arbitrate. */
  readonly advice: string | undefined;
}

/** For a file that was read, and that offers no other answer. */
const ONLY_REFUSE = "You can only refuse to arbitrate.";
/** For a file that gave no usable answers, and that the next load reads again. */
const AFTER_REFRESH = "If this stays the same after you refresh the page, refuse to arbitrate.";

/** What a loaded file leaves of the answers, and the advice to a juror who has a vote to cast. */
function placeOf(outcome: CaseFileOutcome, reservedOffered: boolean): AnswersPlace {
  switch (outcome) {
    case "ok":
      return { place: "inputs", advice: undefined };
    case "not-loaded":
    case "options-not-loaded":
      return { place: "retry", advice: undefined };
    case "flagged":
    case "question-invalid":
      return { place: "nothing", advice: AFTER_REFRESH };
    case "question-unresolvable":
    case "no-options":
    case "too-many-options":
    case "invalid-precision":
      return { place: "nothing", advice: ONLY_REFUSE };
    case "unsupported-type":
      return { place: "reserved", advice: reservedOffered ? undefined : ONLY_REFUSE };
    default:
      return unreachable(outcome);
  }
}

/**
 * The place of the answers in the vote card, by the case file. `reservedOffered`: the case accepts a reserved answer of
 * the file.
 *
 * The advice goes only to a juror who can vote now, and never for a file that could not be checked on the chain: it may
 * not be this case's.
 */
export function answersPlace(
  file: CaseFileView,
  viewer: { readonly row: VoteCardRow; readonly reservedOffered: boolean },
): AnswersPlace {
  if (file.status === "loading") return { place: "loading", advice: undefined };
  const { place, advice } = placeOf(file.outcome, viewer.reservedOffered);
  return { place, advice: viewer.row === "vote" && file.load?.status !== "unverifiable" ? advice : undefined };
}
