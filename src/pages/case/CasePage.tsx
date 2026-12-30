import { useEffect, useState, type ErrorInfo } from "react";
import { Period, type NumberDisplay } from "../../core/index.ts";
import {
  useAppliedRuling,
  useCase,
  useCaseEvidence,
  useCaseFile,
  useCasePeriods,
  useCaseRounds,
  useCaseRuling,
  useCourtPath,
  useFirstCourt,
  useLosingSide,
  useRoundCause,
  useVoteState,
  type CaseFileView,
  type CaseRead,
  type CaseSnapshot,
} from "../../data/index.ts";
import { useSubject, type CasePageProps as RoutedProps } from "../../routing/index.ts";
import { prepareFormatting } from "../../safe-content/index.ts";
import { ErrorState, Page, SCREEN_PAGE, SectionBoundary, Skeleton, StaleNotice } from "../../ui/index.ts";
import { useCourtLabels } from "../../widgets/index.ts";
import { NO_ANSWERS, useAnswers } from "./answers.ts";
import { CaseCard, CaseCardSkeleton } from "./CaseCard.tsx";
import { CaseHead, ViewerFigure } from "./CaseHead.tsx";
import { shownFile } from "./caseView.ts";
import { DecisionCard } from "./DecisionCard.tsx";
import { caseDecision } from "./decisionText.ts";
import { DisputeHistory, DisputeHistorySkeleton } from "./DisputeHistory.tsx";
import { Evidence, EvidenceSkeleton } from "./Evidence.tsx";
import { MissingCase } from "./MissingCase.tsx";
import { FoundCaseHead } from "./PeriodAction.tsx";
import { LESS_TIME, PeriodBand, PeriodBandSkeleton } from "./PeriodBand.tsx";
import { rulingPill } from "./rulingPill.tsx";
import { OwnVotes } from "./vote/OwnVotes.tsx";
import { VoteCard } from "./vote/VoteCard.tsx";

export interface CasePageProps extends RoutedProps {
  /** Reports a section that failed to draw, once; injected, so pages import no reporting code. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

interface FoundCaseProps extends CasePageProps {
  readonly snapshot: CaseSnapshot;
  /** The read `snapshot` is from. */
  readonly read: CaseRead;
  readonly evidenceOpen: boolean;
  readonly onEvidenceOpenChange: (isOpen: boolean) => void;
  readonly historyOpen: boolean;
  readonly onHistoryOpenChange: (isOpen: boolean) => void;
}

/** A case that was read, whatever its other reads do. */
function FoundCase(props: FoundCaseProps) {
  const { snapshot, read, evidenceOpen, onEvidenceOpenChange, historyOpen, onHistoryOpenChange, onError, ...head } =
    props;
  const { dispute } = snapshot;
  const subject = useSubject();
  const rounds = useCaseRounds(snapshot, read.isCurrent, "The dispute history could not load.");
  const votes = useVoteState(snapshot, rounds.data, subject.account, "We could not read your votes in this case.");
  const lengths = useCasePeriods(snapshot, "The period times could not load.");
  const path = useCourtPath(subject, dispute.subcourtID, "The court's name could not load.");
  const labels = useCourtLabels(subject, path.data ?? []);
  const file = useCaseFile(snapshot);
  const evidence = useCaseEvidence(snapshot, "The evidence could not load.");
  const shown = shownFile(file);
  const [numbers, setNumbers] = useState<NumberDisplay>("dec");
  const compared = useAnswers(shown, numbers);
  const answers = compared ?? NO_ANSWERS;
  const answersFile: CaseFileView = compared === undefined ? { status: "loading", load: file.load } : file;
  const firstCourt = useFirstCourt(snapshot, rounds, file);
  const ruling = useCaseRuling(snapshot, read.isCurrent, "The ruling could not load.");
  const losing = useLosingSide(snapshot, ruling, lengths, LESS_TIME);
  const cause = useRoundCause(snapshot, rounds.data, ruling.data, "How this ruling was reached could not load.");
  const applied = useAppliedRuling(snapshot, rounds.data, ruling.data, "The winner in this case could not load.");
  const facts = caseDecision(ruling.data, cause.data, applied.data, answers);
  return (
    <>
      <StaleNotice reads={[read, lengths, path, ...labels.map((label) => label.address), evidence, losing, votes]} />
      <FoundCaseHead
        {...head}
        snapshot={snapshot}
        rounds={rounds}
        lengths={lengths}
        figure={<ViewerFigure snapshot={snapshot} />}
        onError={onError}
      >
        <SectionBoundary failure="The periods of this case could not be shown." onError={onError}>
          <PeriodBand snapshot={snapshot} rounds={rounds} lengths={lengths} path={path} losing={losing} />
        </SectionBoundary>
      </FoundCaseHead>
      <SectionBoundary failure="The details of this case could not be shown." onError={onError}>
        <CaseCard
          snapshot={snapshot}
          path={path}
          labels={labels}
          firstCourt={firstCourt}
          file={file}
          shown={shown}
          answers={answers}
          onError={onError}
        />
      </SectionBoundary>
      <SectionBoundary failure="The evidence of this case could not be shown." onError={onError}>
        <Evidence
          snapshot={snapshot}
          evidence={evidence}
          shown={shown}
          pill={rulingPill(facts, answers, answersFile)}
          isOpen={evidenceOpen}
          onOpenChange={onEvidenceOpenChange}
          onError={onError}
        />
      </SectionBoundary>
      {dispute.period !== Period.execution && (
        <SectionBoundary failure="The voting section of this case could not be shown." onError={onError}>
          <VoteCard
            snapshot={snapshot}
            rounds={rounds.data}
            votes={votes}
            file={answersFile}
            shown={shown}
            answers={answers}
            onNumbersChange={setNumbers}
          />
        </SectionBoundary>
      )}
      {dispute.period === Period.execution && (
        <SectionBoundary failure="The decision of this case could not be shown." onError={onError}>
          <DecisionCard
            rounds={rounds}
            ruling={ruling}
            cause={cause}
            applied={applied}
            facts={facts}
            file={answersFile}
            shown={shown}
            answers={answers}
            onNumbersChange={setNumbers}
            ownVotes={
              <SectionBoundary failure="Your votes in this case could not be shown." onError={onError}>
                <OwnVotes votes={votes} file={answersFile} answers={answers} />
              </SectionBoundary>
            }
          />
        </SectionBoundary>
      )}
      <SectionBoundary failure="The history of this case could not be shown." onError={onError}>
        <DisputeHistory
          snapshot={snapshot}
          isCurrent={read.isCurrent}
          rounds={rounds}
          ruling={ruling.data}
          file={answersFile}
          answers={answers}
          isOpen={historyOpen}
          onOpenChange={onHistoryOpenChange}
        />
      </SectionBoundary>
    </>
  );
}

function CaseContent(props: CasePageProps) {
  const { chainLabel, caseId } = props;
  // Held here, so that a card opened while the case loads stays open.
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const read = useCase(useSubject(), caseId, `Case ${caseId.toString()} could not load.`);
  if (read.data === undefined)
    return read.isError ? (
      <CaseHead {...props}>
        <div role="alert" className="border-klerosUIComponentsStroke border-t p-4 sm:p-6">
          <ErrorState title={read.errorTitle} message="" onRetry={read.onRetry} />
        </div>
      </CaseHead>
    ) : (
      <>
        <CaseHead
          {...props}
          figure={
            <>
              <span>|</span>
              <Skeleton className="h-4 w-28" />
            </>
          }
        >
          <PeriodBandSkeleton />
        </CaseHead>
        <CaseCardSkeleton />
        <EvidenceSkeleton isOpen={evidenceOpen} onOpenChange={setEvidenceOpen} />
        <DisputeHistorySkeleton isOpen={historyOpen} onOpenChange={setHistoryOpen} />
      </>
    );
  if (read.data.dispute === undefined)
    return (
      <>
        <StaleNotice reads={[read]} />
        <MissingCase chainLabel={chainLabel} caseId={caseId} />
      </>
    );
  return (
    <FoundCase
      {...props}
      snapshot={read.data}
      read={read}
      evidenceOpen={evidenceOpen}
      onEvidenceOpenChange={setEvidenceOpen}
      historyOpen={historyOpen}
      onHistoryOpenChange={setHistoryOpen}
    />
  );
}

export function CasePage(props: CasePageProps) {
  const { chainId } = useSubject();
  useEffect(prepareFormatting, []);
  return (
    <Page gap={4} className={SCREEN_PAGE}>
      {/* Another case, or this number on another chain, starts over: nothing of the one before stays. */}
      <CaseContent key={`${chainId} ${props.caseId}`} {...props} />
    </Page>
  );
}
