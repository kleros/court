// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CaseFileLoad } from "../../../core/index.ts";
import type { CaseFileOutcome, CaseFileView } from "../../../data/index.ts";
import { loaded } from "../../../test/case/caseWorld.ts";
import { answersPlace, type AnswersPlace } from "./answersPlace.ts";
import type { VoteCardRow } from "./voteCardRow.ts";

const ONLY_REFUSE = "You can only refuse to arbitrate.";
const AFTER_REFRESH = "If this stays the same after you refresh the page, refuse to arbitrate.";

const file = (outcome: CaseFileOutcome, load: CaseFileLoad | undefined = loaded()): CaseFileView => ({
  status: "loaded",
  outcome,
  load,
  onRetry: undefined,
});
const LOADING: CaseFileView = { status: "loading", load: undefined };
/** A juror with a vote to cast, in a case file without reserved answers. */
const voting = { row: "vote", reservedOffered: false } as const;

const OUTCOMES: Readonly<Record<CaseFileOutcome, [place: AnswersPlace["place"], advice: string | undefined]>> = {
  ok: ["inputs", undefined],
  "not-loaded": ["retry", undefined],
  "options-not-loaded": ["retry", undefined],
  flagged: ["nothing", AFTER_REFRESH],
  "question-invalid": ["nothing", AFTER_REFRESH],
  "question-unresolvable": ["nothing", ONLY_REFUSE],
  "no-options": ["nothing", ONLY_REFUSE],
  "too-many-options": ["nothing", ONLY_REFUSE],
  "invalid-precision": ["nothing", ONLY_REFUSE],
  "unsupported-type": ["reserved", ONLY_REFUSE],
};
const EVERY_OUTCOME = Object.entries(OUTCOMES) as [CaseFileOutcome, (typeof OUTCOMES)[CaseFileOutcome]][];

/** The rows in which the juror cannot vote with an answer of their choice any more, or not yet. */
const WITHOUT_ADVICE: Readonly<Record<Exclude<VoteCardRow, "vote">, true>> = {
  connect: true,
  nothing: true,
  reading: true,
  "not-read": true,
  "evidence-drawn": true,
  "evidence-not-drawn": true,
  drawing: true,
  "commit-not-drawn": true,
  commit: true,
  committed: true,
  "vote-not-drawn": true,
  reveal: true,
  voted: true,
  "vote-not-committed": true,
  "ended-not-drawn": true,
  "ended-voted": true,
  "ended-not-revealed": true,
  "ended-not-committed": true,
  "ended-not-cast": true,
};

describe("the place of the answers", () => {
  it.each(EVERY_OUTCOME)("for a case file that came to %s, with the advice to a juror who can vote", (outcome, row) => {
    const [place, advice] = row;
    expect(answersPlace(file(outcome), voting)).toEqual({ place, advice });
  });

  it("waits for a file that is loading, without advice, also while Retry loads the answers of one that is shown", () => {
    expect(answersPlace(LOADING, voting)).toEqual({ place: "loading", advice: undefined });
    expect(answersPlace({ ...LOADING, load: loaded() }, voting)).toEqual({ place: "loading", advice: undefined });
  });

  it("offers Retry for a load that failed itself, without advice", () => {
    const failed: CaseFileView = { status: "loaded", outcome: "not-loaded", load: undefined, onRetry: () => undefined };
    expect(answersPlace(failed, voting)).toEqual({ place: "retry", advice: undefined });
  });

  it("keeps the reserved answers of a type the court does not support, and advises only when none can be chosen", () => {
    const unsupported = file("unsupported-type");
    expect(answersPlace(unsupported, { ...voting, reservedOffered: true })).toEqual({
      place: "reserved",
      advice: undefined,
    });
    expect(answersPlace(unsupported, voting)).toEqual({ place: "reserved", advice: ONLY_REFUSE });
  });
});

describe("the advice to refuse to arbitrate", () => {
  it("is the outcome's own or none, in every row, for every result of the file's check on the chain", () => {
    const rows = [...Object.keys(WITHOUT_ADVICE), "vote"] as VoteCardRow[];
    for (const row of rows)
      for (const reservedOffered of [true, false])
        for (const [outcome, [place, advice]] of EVERY_OUTCOME) {
          const otherAnswer = outcome === "unsupported-type" && reservedOffered;
          const given = row === "vote" && !otherAnswer ? advice : undefined;
          for (const [status, expected] of [
            ["verified", given],
            ["mismatch", given],
            ["no-pointer", given],
            ["unverifiable", undefined],
          ] as const)
            expect(
              answersPlace(file(outcome, loaded({ status })), { row, reservedOffered }),
              `${outcome}, ${status}, ${row}, reserved ${reservedOffered}`,
            ).toEqual({ place, advice: expected });
        }
  });
});
