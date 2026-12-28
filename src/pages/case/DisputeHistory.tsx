import { useState } from "react";
import { Period } from "../../core/index.ts";
import {
  showsFailure,
  useRoundCounts,
  useRoundReasons,
  type CaseFileView,
  type CaseRounds,
  type CaseSnapshot,
  type RoundReasons,
  type SectionData,
} from "../../data/index.ts";
import { PlainText } from "../../safe-content/index.ts";
import {
  cn,
  CollapseCard,
  CompactPagination,
  CustomRadio,
  FailedLine,
  RadioIndicator,
  Skeleton,
  StrokeIcon,
  Tag,
  type CollapseCardProps,
} from "../../ui/index.ts";
import { roundChoices, rulingLabel, rulingNumber, UNKNOWN_CHOICE, type Answers } from "./answers.ts";
import { withoutAnswers } from "./notices.tsx";
import { BodySkeleton } from "./skeletons.tsx";

const HEADING = "text-base font-semibold";
const MUTED = "text-klerosUIComponentsSecondaryText";

interface ReasonsProps {
  readonly reasons: SectionData<RoundReasons>;
  readonly choice: bigint | undefined;
}

/** The reasons jurors gave for one answer in one round, one at a time. */
function Reasons({ reasons, choice }: ReasonsProps) {
  const [page, setPage] = useState(1);
  const read = reasons.data?.status === "read" ? reasons.data.reasons : [];
  const given = read.filter((reason) => reason.choice === choice);
  const text = given[page - 1]?.text;
  let shown = <p className={cn(MUTED, "mt-2 text-base")}>No Justifications for this selection</p>;
  if (reasons.isPending) shown = <Skeleton className="mt-2 h-4 w-full" count={2} />;
  else if (showsFailure(reasons))
    shown = (
      <FailedLine
        className="mt-2"
        text={reasons.errorTitle}
        retryLabel="Retry justifications"
        onRetry={reasons.onRetry}
      />
    );
  else if (text !== undefined)
    shown = (
      <PlainText text={text} className="bg-klerosUIComponentsMediumPurple rounded-base mt-2 px-4 py-3 text-base" />
    );
  return (
    <div>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4">
        <h3 className={HEADING}>Justification</h3>
        {text !== undefined && (
          <nav aria-label="Justification pages">
            <CompactPagination
              currentPage={page}
              numPages={given.length}
              callback={setPage}
              label={`${page} / ${given.length}`}
            />
          </nav>
        )}
      </div>
      {shown}
    </div>
  );
}

interface HistoryProps {
  readonly snapshot: CaseSnapshot;
  /** Whether `snapshot` is the case as it is now (useCase). */
  readonly isCurrent: boolean;
  /** The court's ruling, chosen at first once the case is in the execution period. */
  readonly ruling: bigint | undefined;
  readonly file: CaseFileView;
  readonly answers: Answers;
}

interface RoundProps extends Omit<HistoryProps, "ruling"> {
  readonly rounds: CaseRounds;
  /** From 0. */
  readonly round: number;
  readonly choice: bigint | undefined;
  readonly onChoose: (choice: bigint) => void;
}

/** How the jurors of one round voted, and why. */
function RoundVotes({ snapshot, isCurrent, rounds, round, file, answers, choice, onChoose }: RoundProps) {
  const counts = useRoundCounts(snapshot, isCurrent, rounds, round, "The vote counts could not load.");
  const reasons = useRoundReasons(snapshot, isCurrent, rounds, round, "The justifications could not load.");
  if (counts.data?.status === "open")
    return <p className={cn(MUTED, "text-base")}>Votes and justifications appear here when the voting period ends.</p>;

  const { votesInEachRound, votesLengths } = rounds.rounds;
  const votes = counts.data?.status === "counted" ? counts.data.votes : undefined;
  const missing = file.status === "loaded" ? withoutAnswers(file.outcome) : undefined;
  let choices;
  if (file.status === "loading") choices = <Skeleton className="mt-3 h-5 w-64 max-w-full" count={2} />;
  else if (missing !== undefined)
    choices = (
      <div className="mt-3">
        {file.onRetry === undefined ? (
          <p className="text-base">{missing}</p>
        ) : (
          <FailedLine text={missing} retryLabel="Retry answer options" onRetry={file.onRetry} />
        )}
      </div>
    );
  else
    choices = (
      <>
        {showsFailure(counts) && (
          <FailedLine
            className="mt-2"
            text={counts.errorTitle}
            retryLabel="Retry vote counts"
            onRetry={counts.onRetry}
          />
        )}
        <CustomRadio
          aria-label="Votes"
          className="mt-3"
          value={choice?.toString() ?? null}
          onChange={(value) => {
            onChoose(BigInt(value));
          }}
          items={roundChoices(answers.options, votes, choice).map((ruling) => ({
            value: ruling.toString(),
            content: (radio) => (
              <span className="flex items-start gap-2">
                <span className="mt-1 flex flex-none">
                  <RadioIndicator small {...radio} />
                </span>
                <span className="min-w-0 text-base wrap-anywhere">
                  <bdi>{rulingLabel(answers, ruling) ?? UNKNOWN_CHOICE}</bdi>
                  {rulingNumber(answers, ruling)}
                  {votes !== undefined && `\u00A0(${votes.get(ruling) ?? 0n})`}
                </span>
              </span>
            ),
          }))}
        />
        {counts.isPending && answers.options.input !== "single-select" && (
          <Skeleton className="mt-3 h-5 w-64 max-w-full" />
        )}
      </>
    );
  return (
    <>
      <div>
        <h3 className={HEADING}>Votes</h3>
        <p className={cn(MUTED, "mt-1 text-sm")}>{`${votesInEachRound[round]} of ${votesLengths[round]} votes cast`}</p>
        {choices}
      </div>
      {file.status === "loaded" && missing === undefined && (
        <Reasons key={`${round} ${choice}`} reasons={reasons} choice={choice} />
      )}
    </>
  );
}

function History({ rounds, ruling, ...props }: HistoryProps & { readonly rounds: CaseRounds }) {
  const count = rounds.rounds.votesLengths.length;
  const [round = count - 1, setRound] = useState<number>();
  const [picked, setPicked] = useState<bigint>();
  const isDecided = props.snapshot.dispute.period === Period.execution;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h3 className={HEADING}>Round</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {rounds.rounds.votesLengths.map((_, index) => (
            <Tag
              key={index}
              text={`Round ${index + 1}`}
              toggle
              active={index === round}
              onPress={() => {
                setRound(index);
              }}
            />
          ))}
        </div>
      </div>
      <RoundVotes
        {...props}
        rounds={rounds}
        round={round}
        choice={picked ?? (isDecided ? ruling : undefined)}
        onChoose={setPicked}
      />
    </div>
  );
}

type FoldingProps = Pick<CollapseCardProps, "isOpen" | "onOpenChange">;

const TITLE = "Dispute History";

export function DisputeHistorySkeleton(props: FoldingProps) {
  return (
    <CollapseCard icon={<StrokeIcon name="scales" />} title={TITLE} {...props}>
      <BodySkeleton />
    </CollapseCard>
  );
}

interface DisputeHistoryProps extends HistoryProps, FoldingProps {
  readonly rounds: SectionData<CaseRounds>;
}

/** The case's rounds with their votes and the jurors' reasons; nothing of them is read while the card is closed. */
export function DisputeHistory({ rounds, isOpen, onOpenChange, ...props }: DisputeHistoryProps) {
  const count = rounds.data?.rounds.votesLengths.length;
  let body = <BodySkeleton />;
  if (rounds.data !== undefined) body = <History {...props} rounds={rounds.data} />;
  else if (rounds.isError)
    body = <FailedLine text={rounds.errorTitle} retryLabel="Retry dispute history" onRetry={rounds.onRetry} />;
  return (
    <CollapseCard
      icon={<StrokeIcon name="scales" />}
      title={count === undefined ? TITLE : `${TITLE} (Current Round: ${count})`}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      {body}
    </CollapseCard>
  );
}
