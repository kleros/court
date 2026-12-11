import type { StakeCheck, StakeWarning } from "../../core/index.ts";
import { unreachable, type SendEntry, type SendSubject } from "../../data/index.ts";
import { AlertMessage, FailedFigure, InfoCard, TxLink } from "../../ui/index.ts";
import { numberedCourt, useCourtLabel } from "./courtLabel.ts";
import {
  CHECK_FAILED,
  COURT_NOT_READ,
  PROGRESS,
  QUEUE_UNKNOWN,
  queuedDropped,
  unknownCourt,
} from "./stakeWindowWords.ts";

// What the stake window and Unstake All's window both show beside the request: the check's notes and a send's progress.

export const RETRY_FIGURES = "Retry staking figures";

/** A queued request of this juror's that the queue would drop, named by its court's name. */
function QueuedDropped({
  subject,
  warning,
  unit,
}: {
  readonly subject: SendSubject;
  readonly warning: Extract<StakeWarning, { kind: "queued-dropped" }>;
  readonly unit: string;
}) {
  const { name } = useCourtLabel(subject, warning.court);
  return (
    <InfoCard variant="warning">
      {queuedDropped(name ?? numberedCourt(warning.court), warning.value, unit, warning.by, warning.becauseOfThis)}
    </InfoCard>
  );
}

/**
 * The check's warnings about the juror's queued requests, each in a warning note. A request queued for this same court
 * is worded by `overwritten`, because the stake window and Unstake All say it differently; `withoutUnknown` leaves
 * out the unscanned queue's note where another note already says it.
 */
export function QueueWarnings({
  subject,
  warnings,
  unit,
  overwritten,
  withoutUnknown = false,
}: {
  readonly subject: SendSubject;
  readonly warnings: readonly StakeWarning[];
  readonly unit: string;
  readonly overwritten: (finalStake: bigint) => string;
  readonly withoutUnknown?: boolean;
}) {
  return warnings.map((warning) => {
    switch (warning.kind) {
      case "overwritten-by-queued":
        return (
          <InfoCard key={`over-${warning.index.toString()}`} variant="warning">
            {overwritten(warning.finalStake)}
          </InfoCard>
        );
      case "queued-dropped":
        return (
          <QueuedDropped key={`dropped-${warning.index.toString()}`} subject={subject} warning={warning} unit={unit} />
        );
      case "queue-unknown":
        return withoutUnknown ? null : (
          <InfoCard key="unknown" variant="warning">
            {QUEUE_UNKNOWN}
          </InfoCard>
        );
      default:
        return unreachable(warning);
    }
  });
}

/** The read failures a check can block on: the surface reads the figures again. */
const READ_BLOCKS: Partial<Record<NonNullable<StakeCheck["blockedBy"]>, string>> = {
  "court-not-read": COURT_NOT_READ,
  "invalid-request": CHECK_FAILED,
};

/** A block that is not about the amount: the court does not exist, or the check could not run. */
export function CheckBlock({
  blockedBy,
  chainId,
  onRetry,
}: {
  readonly blockedBy: StakeCheck["blockedBy"];
  readonly chainId: SendSubject["chainId"];
  readonly onRetry: () => void;
}) {
  if (blockedBy === "unknown-court")
    return (
      <div role="alert">
        <AlertMessage variant="error" title={unknownCourt(chainId)} msg="" />
      </div>
    );
  const sentence = blockedBy === undefined ? undefined : READ_BLOCKS[blockedBy];
  return sentence === undefined ? null : (
    <FailedFigure
      sentence
      text={sentence}
      title={sentence}
      retryLabel={RETRY_FIGURES}
      onRetry={onRetry}
      className="text-sm"
    />
  );
}

/** A send of this surface waiting for its result: where it stands, and its transaction once the wallet answered. */
export function SendProgress({ entry }: { readonly entry: SendEntry }) {
  return (
    <div role="status">
      <InfoCard>
        <p>{PROGRESS[entry.phase]}</p>
        {entry.hash === undefined ? null : (
          <p>
            Transaction <TxLink chainId={entry.chainId} hash={entry.hash} />
          </p>
        )}
      </InfoCard>
    </div>
  );
}
