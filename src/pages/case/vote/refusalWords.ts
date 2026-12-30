import { decodeRuling, type AnswerInput, type AnswerOptions } from "../../../core/index.ts";
import { voteCheckWords } from "../../../data/index.ts";

/** The ruling of the largest number that can be typed: the only higher one means "Answered Too Soon". */
const LARGEST_TYPED = 2n ** 256n - 2n;

/** Why core does not take an answer; `numberOfChoices`: the highest ruling that the case accepts. */
export function refusalWords(
  error: Parameters<typeof voteCheckWords>[0],
  answer: AnswerInput,
  options: AnswerOptions,
  numberOfChoices: bigint,
): string {
  const largest = decodeRuling(options, numberOfChoices < LARGEST_TYPED ? numberOfChoices : LARGEST_TYPED);
  return voteCheckWords(error, {
    answer,
    precision: options.precision ?? 0,
    // On a phone the number starts a line of its own.
    largest: largest.kind === "number" ? `\n${largest.value}` : "",
  });
}
