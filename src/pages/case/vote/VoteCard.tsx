import { useEffect, useId, useRef, useState } from "react";
import {
  justificationRule,
  Period,
  voteStateChanges,
  type AnswerInput,
  type CaseFileLoad,
  type NumberDisplay,
  type VoteCheck as Checked,
  type VoteState,
} from "../../../core/index.ts";
import {
  subscribeVotes,
  useJustificationDraft,
  useVoteLock,
  useVoteOutcomes,
  useVoteSend,
  useVoteWarnings,
  voteProgressWords,
  type CaseFileView,
  type CaseRounds,
  type CaseSnapshot,
  type SectionData,
} from "../../../data/index.ts";
import { useSubject } from "../../../routing/index.ts";
import { BusyLine, ClosableAlert, FailedLine, InfoCard, Skeleton } from "../../../ui/index.ts";
import { useConnect } from "../../../wallet/index.ts";
import { NO_ANSWERS, type Answers } from "../answers.ts";
import { fieldsOf } from "../caseView.ts";
import { OPTIONS_NOT_LOADED } from "../notices.tsx";
import { QuestionCard } from "../QuestionCard.tsx";
import { AnswerInputs, NumberFormat } from "./AnswerInputs.tsx";
import { answersPlace } from "./answersPlace.ts";
import { isLikeRefuse } from "./isLikeRefuse.ts";
import { JustificationBox } from "./JustificationBox.tsx";
import { refusalWords } from "./refusalWords.ts";
import { voteCardRow } from "./voteCardRow.ts";
import { VoteCheck } from "./VoteCheck.tsx";
import { VoteLines } from "./VoteLines.tsx";
import { VoteOutcomes } from "./VoteOutcomes.tsx";

export interface VoteCardProps {
  readonly snapshot: CaseSnapshot;
  readonly rounds: CaseRounds | undefined;
  /** The viewer's votes in the case; `errorTitle` says that they could not be read. */
  readonly votes: SectionData<VoteState>;
  readonly file: CaseFileView;
  /** `file`, when it may be shown. */
  readonly shown: CaseFileLoad | undefined;
  readonly answers: Answers;
  readonly onNumbersChange: (numbers: NumberDisplay) => void;
}

/**
 * What a case that is not closed asks the jurors, how the viewer's votes in it stand, and what to answer with. Another
 * account or another round starts over: nothing that the one before entered or was told shows. A new period does not,
 * so the round stays the last one known while the reads of the next period run.
 */
export function VoteCard({ rounds, ...props }: VoteCardProps) {
  const { account } = useSubject();
  const round = props.votes.data?.round ?? (rounds && BigInt(rounds.rounds.votesLengths.length - 1));
  const [last, setLast] = useState({ round, changes: 0 });
  if (round !== undefined && round !== last.round)
    setLast({ round, changes: last.round === undefined ? 0 : last.changes + 1 });
  return <RoundVoteCard key={`${account} ${last.changes}`} {...props} account={account} />;
}

const CHANGED = "Something changed since you opened this, so nothing was sent.";

/** An answer that the juror pressed, on the way to its check. */
interface Asked {
  /** The votes and the file it was pressed on. */
  readonly votes: VoteState;
  readonly shown: CaseFileLoad | undefined;
  /** What its check shows; neither this nor `refusal` while it is being prepared. */
  readonly check?: Extract<Checked, { readonly ok: true }>;
  readonly isLikeRefuse?: boolean;
  /** Why there is no check, or no more. */
  readonly refusal?: string;
}

interface RoundVoteCardProps extends Omit<VoteCardProps, "rounds"> {
  readonly account: `0x${string}` | undefined;
}

function RoundVoteCard(props: RoundVoteCardProps) {
  const { account, snapshot, votes, file, shown, answers, onNumbersChange } = props;
  const { chainId, disputeId, dispute } = snapshot;
  const { waiting } = useConnect();
  const outcomes = useVoteOutcomes(chainId, account, disputeId);
  const { running } = outcomes;
  const lock = useVoteLock(chainId, account, disputeId);
  const [text, writeText] = useJustificationDraft(chainId, account, disputeId, votes.data);
  const warnings = useVoteWarnings(chainId, account);
  const { prepare, press } = useVoteSend();
  const [asked, setAsked] = useState<Asked>();
  const heading = useRef<HTMLHeadingElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  /** The control that gave the last answer. */
  const pressed = useRef<Element | null>(null);
  const isConfirmed = useRef(false);
  const linesId = useId();
  const noticeId = useId();
  const progressId = useId();
  const tooShortId = useId();

  const row = voteCardRow({ account, waiting, period: dispute.period }, votes);
  // As the row, these come from the votes once they are read.
  const { period, numberOfChoices } = votes.data ?? dispute;
  const canVote = row === "vote";
  const isLive = canVote || row === "commit" || row === "reveal";
  const hasBox = isLive || row === "committed";
  const hasInputs = period <= Period.vote && row !== "voted";
  // As every control of a running vote, and of a hidden one, which cannot be sent yet.
  const isFormatDisabled = running !== undefined || (hasBox && !canVote) || row === "ended-not-revealed";
  // While a vote runs, the open request can be its own.
  const notice = canVote && running === undefined ? lock.notice : undefined;
  const isTooShort = canVote && !justificationRule({ action: "vote", refuse: false, text }).canSend;
  // One reason at a time: the lock's comes first.
  const shortLine = isTooShort && !lock.disabled ? tooShortId : undefined;
  /** The text that says why the whole form is off. */
  const offId = canVote ? running && progressId : linesId;
  const { place, advice } = answersPlace(file, {
    row,
    reservedOffered: answers.options.reserved.some(({ ruling }) => ruling <= numberOfChoices),
  });
  const hasAnswers = place === "inputs" || place === "reserved";

  const isAsking = asked !== undefined && asked.refusal === undefined;
  if (isAsking && (asked.shown !== shown || votes.data === undefined || voteStateChanges(asked.votes, votes.data).any))
    setAsked({ ...asked, check: undefined, refusal: CHANGED });

  const ask = async (answer: AnswerInput) => {
    if (votes.data === undefined) return;
    pressed.current = document.activeElement;
    isConfirmed.current = false;
    const mine: Asked = { votes: votes.data, shown };
    setAsked(mine);
    const check = await prepare({
      state: mine.votes,
      answer,
      rulingOptions: fieldsOf(shown?.caseFile).rulingOptions,
      reality: shown?.reality?.outcome === "derived",
      text,
    });
    const isLike = check.ok && (await isLikeRefuse(check));
    // A later press, or a change that ended this one, stands.
    setAsked((now) => {
      if (now !== mine) return now;
      return check.ok
        ? { ...mine, check, isLikeRefuse: isLike }
        : { ...mine, refusal: refusalWords(check.error, answer, answers.options, mine.votes.numberOfChoices) };
    });
  };

  const isChecking = asked?.check !== undefined;
  useEffect(() => {
    if (isChecking || pressed.current === null) return undefined;
    // The window that closed gives the focus back to the control within a frame, unless that is off or gone, or never
    // had it: a screen reader can press a control that has no focus.
    const frame = requestAnimationFrame(() => {
      if (isConfirmed.current && progress.current !== null) {
        progress.current.focus();
        return;
      }
      const isBack = pressed.current?.isConnected && !pressed.current.matches("body, :disabled");
      if (document.activeElement === document.body && !isBack) heading.current?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [isChecking]);

  /** What had the focus in the lines of the votes right before their last change. */
  const focusedLine = useRef<Element | null>(null);
  useEffect(
    () =>
      subscribeVotes(() => {
        const { activeElement } = document;
        focusedLine.current = progress.current?.contains(activeElement) ? activeElement : null;
      }),
    [],
  );
  useEffect(() => {
    if (focusedLine.current?.isConnected === false) heading.current?.focus({ preventScroll: true });
  }, [outcomes]);

  return (
    <QuestionCard file={file} shown={shown} title="What is your decision?" live={isLive} headingRef={heading}>
      <VoteLines id={linesId} row={row} votes={votes} file={file} answers={answers} />
      {notice !== undefined && (
        <div id={noticeId} role="status">
          <InfoCard>{notice}</InfoCard>
        </div>
      )}
      {hasBox && (
        <>
          <JustificationBox
            text={text}
            onTextChange={writeText}
            isDisabled={!canVote || running !== undefined}
            describedBy={offId}
            tooShortId={shortLine}
          />
          {warnings.texts.map((warning) => (
            <ClosableAlert
              key={warning}
              variant="warning"
              title={warning}
              role="status"
              onClose={() => {
                warnings.close(warning);
              }}
            />
          ))}
        </>
      )}
      <VoteOutcomes {...outcomes} lineId={progressId} focusRef={progress} />
      {isAsking && !isChecking && <BusyLine text={voteProgressWords("checking")} />}
      {asked?.refusal !== undefined && (
        <ClosableAlert
          variant="warning"
          title={asked.refusal}
          role="alert"
          onClose={() => {
            setAsked(undefined);
          }}
        />
      )}
      {hasInputs && (
        <div role="group" aria-label="Vote" aria-describedby={offId ?? (notice === undefined ? shortLine : noticeId)}>
          <AnswerInputs
            answers={hasAnswers ? answers : NO_ANSWERS}
            numberOfChoices={numberOfChoices}
            isDisabled={!canVote || lock.disabled || isTooShort}
            onAnswer={(answer) => void ask(answer)}
            onNumbersChange={onNumbersChange}
            isFormatDisabled={isFormatDisabled}
          >
            {place === "loading" && <Skeleton className="h-12 w-full" count={2} />}
            {place === "retry" && (
              // The case card announces this failure.
              <FailedLine
                quiet
                className="text-base"
                text={OPTIONS_NOT_LOADED}
                retryLabel="Retry answer options"
                onRetry={() => {
                  if (file.status === "loaded") file.onRetry?.();
                }}
              />
            )}
            {advice !== undefined && <p className="text-base">{advice}</p>}
          </AnswerInputs>
        </div>
      )}
      {/* The inputs have the control beside their field. */}
      {answers.options.input === "uint" && !(hasInputs && hasAnswers) && (
        <NumberFormat value={answers.numbers} onChange={onNumbersChange} isDisabled={isFormatDisabled} />
      )}
      {asked?.check !== undefined && (
        <VoteCheck
          check={asked.check}
          isLikeRefuse={asked.isLikeRefuse === true}
          lock={lock}
          isEarlierOut={outcomes.isEarlierOut}
          onBack={() => {
            setAsked(undefined);
          }}
          onConfirm={() => {
            if (asked.check === undefined || !press({ plan: asked.check.plan, text, snapshot }).ok) return;
            isConfirmed.current = true;
            setAsked(undefined);
          }}
        />
      )}
    </QuestionCard>
  );
}
