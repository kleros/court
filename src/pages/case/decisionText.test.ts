import { describe, expect, it } from "vitest";
import type { DecisionFacts, RoundCause, RoundCauseResult } from "../../core/index.ts";
import { decisionText, type DecisionText } from "./decisionText.ts";

type Facts = Extract<DecisionFacts, { readonly status: "facts" }>;

const facts = (courtRuling: bigint, execution: Facts["execution"], optionsKnown = true): Facts => ({
  status: "facts",
  courtRuling,
  execution,
  optionsKnown,
  cause: { status: "not-final" },
  numbered: [],
});
const known = (cause: Partial<RoundCause>): RoundCauseResult => ({
  status: "known",
  cause: {
    votes: 3n,
    commits: 0n,
    tally: "most-votes",
    ruling: 1n,
    multipleRounds: false,
    source: "counter",
    ...cause,
  },
});
const VOTES = known({});
const byDefault = (defaulted: RoundCause["defaulted"], multipleRounds = false) =>
  known({ tally: "tied", defaulted, multipleRounds, ruling: 0n });

const applied = (ruling: bigint, courtRuling: bigint, reasonConfirmed = false): Facts["execution"] =>
  ruling === courtRuling
    ? { status: "applied", applied: ruling, sameAsCourt: true, reasonConfirmed: false }
    : { status: "applied", applied: ruling, sameAsCourt: false, reasonConfirmed };
const NOT_EXECUTED = { status: "not-executed" } as const;
const UNREADABLE = { status: "unreadable", reason: "no-ruling-log" } as const;

/** The sentences as they are read, each ruling as its number; "..." for what still loads. */
const read = ({ main, detail }: DecisionText) =>
  [main, ...detail].map((sentence) => {
    if (sentence === undefined) return "...";
    const [words, ruling, after = ""] = sentence;
    return ruling === undefined ? words : `${words}“${ruling}”${after}`;
  });
/** The case has the answers 1 and 2. */
const isAnswer = (ruling: bigint) => ruling <= 2n;

const JURORS = "The jurors ruled “1”.";
const TIED = "The votes tied, so the court defaulted to “0”.";
const ONLY_2 = "Only “2” was fully funded for an appeal, so it won without a new round.";
const NOT_YET = "The ruling has not been executed yet.";
const NO_OPTION = "The contract applied a ruling that is not one of this case's options.";

describe("the decision of a case", () => {
  it.each<[what: string, execution: (court: bigint) => Facts["execution"], votes: string[], tie: string[]]>([
    ["is not executed", () => NOT_EXECUTED, [JURORS, NOT_YET], [TIED, NOT_YET]],
    ["applied a ruling nobody can read", () => UNREADABLE, [JURORS], [TIED]],
    [
      "is the court's ruling",
      (court) => applied(court, court),
      ["The winner in this case was: “1”."],
      ["The winner in this case was: “0”.", TIED],
    ],
    [
      "is another answer",
      (court) => applied(2n, court),
      ["The winner in this case was: “2”.", JURORS],
      ["The winner in this case was: “2”.", TIED],
    ],
    [
      "is the answer that alone was funded",
      (court) => applied(2n, court, true),
      ["The winner in this case was: “2”.", JURORS, ONLY_2],
      ["The winner in this case was: “2”.", TIED, ONLY_2],
    ],
    ["is none of the answers", (court) => applied(9n, court, true), [JURORS, NO_OPTION], [TIED, NO_OPTION]],
  ])("that %s, by votes and by default", (_what, execution, votes, tie) => {
    expect(read(decisionText(facts(1n, execution(1n)), VOTES, isAnswer))).toEqual(votes);
    expect(read(decisionText(facts(0n, execution(0n)), byDefault("tie"), isAnswer))).toEqual(tie);
  });

  it.each([
    ["tie", false, "The votes tied, so the court defaulted to “0”."],
    ["tie", true, "The last round’s votes tied, so the court defaulted to “0”."],
    ["no-reveal", false, "No vote was revealed, so the court defaulted to “0”."],
    ["no-reveal", true, "No vote was revealed in the last round, so the court defaulted to “0”."],
    ["no-vote", false, "No juror voted, so the court defaulted to “0”."],
    ["no-vote", true, "No juror voted in the last round, so the court defaulted to “0”."],
  ] as const)("by default (%s, more than one round: %s) says why", (defaulted, multipleRounds, sentence) => {
    const text = decisionText(facts(0n, NOT_EXECUTED), byDefault(defaulted, multipleRounds), isAnswer);
    expect(read(text)[0]).toBe(sentence);
  });
});
