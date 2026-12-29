import { Fragment, type ReactNode } from "react";
import type {
  CaseFileLoad,
  DecisionFacts,
  ExecutedRulingResult,
  NumberDisplay,
  RoundCauseResult,
} from "../../core/index.ts";
import {
  isInconsistent,
  showsFailure,
  type CaseFileView,
  type CaseRounds,
  type SectionData,
} from "../../data/index.ts";
import { FailedLine, HelpNote, NumberDisplayRadio, Skeleton, StrokeIcon } from "../../ui/index.ts";
import { answersPending, rulingLabel, rulingNumber, UNKNOWN_CHOICE, type Answers } from "./answers.ts";
import { REFUSE_MEANS } from "./caseView.ts";
import { decisionText, type DecisionText, type Sentence } from "./decisionText.ts";
import { OPTIONS_NOT_LOADED } from "./notices.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { BodySkeleton } from "./skeletons.tsx";

interface SentenceProps {
  readonly sentence: Sentence;
  readonly answers: Answers;
  /** The button that explains the ruling, to stand beside its name. */
  readonly help?: ReactNode;
}

function DecisionSentence({ sentence: [words, ruling, after], answers, help }: SentenceProps) {
  if (ruling === undefined) return <>{words}</>;
  return (
    <>
      {words}“<bdi>{rulingLabel(answers, ruling) ?? UNKNOWN_CHOICE}</bdi>”{rulingNumber(answers, ruling)}
      {help === undefined ? (
        after
      ) : (
        // The button stays beside the last word of the name, and the full stop beside the button.
        <span className="whitespace-nowrap">
          {"\u00A0"}
          {help}
          {after}
        </span>
      )}
    </>
  );
}

interface DecisionProps extends DecisionText {
  readonly answers: Answers;
  readonly file: CaseFileView;
  /** The failures of what the text is made of. */
  readonly children: ReactNode;
}

/** The decision in words; a ruling that may have a name in a file still to load is not named without it. */
function Decision({ main, detail, answers, file, children }: DecisionProps) {
  const isNamed = ([, ruling]: Sentence) => ruling === undefined || rulingLabel(answers, ruling) !== undefined;
  const lines = [main, ...detail]
    .map((sentence) => {
      if (sentence === undefined) return "loading";
      if (isNamed(sentence) || !answersPending(file)) return sentence;
      return file.status === "loading" ? "loading" : "not-loaded";
    })
    // One Retry for the case's answers, in the place of the first sentence without them.
    .filter((line, index, all) => line !== "not-loaded" || index === all.indexOf(line));
  const explained = lines.findIndex((line) => typeof line !== "string" && line[1] === 0n);
  const drawn = lines.map((line, index) => {
    if (line === "loading")
      return <Skeleton key={index} className={index === 0 ? "h-6 w-64 max-w-full" : "mt-2 h-4 w-full"} />;
    if (line === "not-loaded")
      return (
        <FailedLine
          key={index}
          className="text-base"
          text={OPTIONS_NOT_LOADED}
          retryLabel="Retry answer options"
          onRetry={() => {
            if (file.status === "loaded") file.onRetry?.();
          }}
        />
      );
    const words = (help?: ReactNode) => {
      const sentence = <DecisionSentence sentence={line} answers={answers} help={help} />;
      if (index > 0) return <>{sentence} </>;
      return <p className={isNamed(line) ? "text-lg font-semibold" : "text-base"}>{sentence}</p>;
    };
    if (index !== explained) return <Fragment key={index}>{words()}</Fragment>;
    return (
      <HelpNote key={index} about="Refuse to Arbitrate" note={REFUSE_MEANS}>
        {words}
      </HelpNote>
    );
  });
  return (
    <div className="bg-klerosUIComponentsMediumPurple rounded-base flex items-start gap-3 px-4 py-3">
      <StrokeIcon name="gavel" className="text-klerosUIComponentsSecondaryPurple mt-0.5 size-6" />
      <div className="min-w-0 flex-1 wrap-anywhere">
        {drawn[0]}
        <div className="mt-1 text-base empty:hidden">
          {drawn.slice(1)}
          {children}
        </div>
      </div>
    </div>
  );
}

interface DecisionCardProps {
  readonly rounds: SectionData<CaseRounds>;
  readonly ruling: SectionData<bigint>;
  readonly cause: SectionData<RoundCauseResult>;
  /** The ruling the case's contract applied. */
  readonly applied: SectionData<ExecutedRulingResult>;
  /** What `ruling`, `cause` and `applied` come to. */
  readonly facts: DecisionFacts | undefined;
  readonly file: CaseFileView;
  /** `file`, when it may be shown. */
  readonly shown: CaseFileLoad | undefined;
  readonly answers: Answers;
  readonly onNumbersChange: (numbers: NumberDisplay) => void;
  /** What the viewer's own votes were, right above the decision. */
  readonly ownVotes?: ReactNode;
}

/** The question of a case in the execution period, and how the court and the case's contract answered it. */
export function DecisionCard(props: DecisionCardProps) {
  const { rounds, ruling, cause, applied, facts, file, shown, answers, onNumbersChange, ownVotes } = props;
  const failed = [rounds, ruling].filter(showsFailure);

  let decision: ReactNode;
  if (failed.length > 0)
    decision = (
      <FailedLine
        text={ruling.errorTitle}
        retryLabel="Retry ruling"
        onRetry={() => {
          for (const read of failed) read.onRetry();
        }}
      />
    );
  else if (facts === undefined || rounds.data === undefined || applied.isPending) decision = <BodySkeleton lines={1} />;
  else {
    const isAnswer = (value: bigint) => rulingLabel(answers, value) !== undefined || answersPending(file);
    // Reads that do not agree tell nothing but the ruling itself.
    const agree = facts.status === "facts";
    const text: DecisionText = agree
      ? decisionText(facts, cause.isPending ? undefined : facts.cause, isAnswer)
      : { main: ["Ruling: ", ruling.data, "."], detail: [] };
    decision = (
      <Decision {...text} answers={answers} file={file}>
        {(!agree || isInconsistent(cause.data) || showsFailure(cause)) && (
          <FailedLine
            className="text-base"
            text={cause.errorTitle}
            retryLabel="Retry how the ruling was reached"
            onRetry={() => {
              cause.onRetry();
              if (!agree) applied.onRetry();
            }}
          />
        )}
        {showsFailure(applied) && (
          <FailedLine
            className="text-base"
            text={applied.errorTitle}
            retryLabel="Retry winner"
            onRetry={applied.onRetry}
          />
        )}
      </Decision>
    );
  }

  return (
    <QuestionCard file={file} shown={shown} title="Decision">
      {answers.options.input === "uint" && <NumberDisplayRadio value={answers.numbers} onChange={onNumbersChange} />}
      {ownVotes}
      {decision}
    </QuestionCard>
  );
}
