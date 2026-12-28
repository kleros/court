import type { ReactElement } from "react";
import type { DecisionFacts } from "../../core/index.ts";
import type { CaseFileView } from "../../data/index.ts";
import { StatusBadge } from "../../ui/index.ts";
import { answersPending, rulingLabel, rulingNumber, UNKNOWN_CHOICE, type Answers } from "./answers.ts";

/**
 * The court's ruling in short, for the evidence list, by who made it: the jurors, or the court when no answer had the
 * most votes. Undefined while that, or the ruling's name, is not known, and when the decision's reads do not agree.
 */
export function rulingPill(
  facts: DecisionFacts | undefined,
  answers: Answers,
  file: CaseFileView,
): ReactElement | undefined {
  if (facts?.status !== "facts" || facts.cause.status !== "known") return undefined;
  const { ruling, defaulted } = facts.cause.cause;
  const label = rulingLabel(answers, ruling);
  if (label === undefined && answersPending(file)) return undefined;
  return (
    <StatusBadge tone="accent">
      <span className="min-w-0 wrap-anywhere">
        {defaulted === undefined ? "Jurors ruled" : "Court’s ruling"}: <bdi>{label ?? UNKNOWN_CHOICE}</bdi>
        {rulingNumber(answers, ruling)}
      </span>
    </StatusBadge>
  );
}
