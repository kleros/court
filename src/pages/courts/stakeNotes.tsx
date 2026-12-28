import type { StakeCheck, StakeWarning } from "../../core/index.ts";
import { unreachable, type SendEntry, type SendSubject } from "../../data/index.ts";
import { FailedLine, InfoCard, TransactionLine } from "../../ui/index.ts";
import { numberedCourt, useCourtLabel } from "../../widgets/index.ts";
import { PROGRESS, QUEUE_UNKNOWN, queuedDropped, STAKE_NOT_CHECKED } from "./stakeWindowWords.ts";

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
 * is worded by `overwritten`, because the stake window and Unstake All say it differently.
 */
export function QueueWarnings({
  subject,
  warnings,
  unit,
  overwritten,
}: {
  readonly subject: SendSubject;
  readonly warnings: readonly StakeWarning[];
  readonly unit: string;
  readonly overwritten: (finalStake: bigint) => string;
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
        return (
          <InfoCard key="unknown" variant="warning">
            {QUEUE_UNKNOWN}
          </InfoCard>
        );
      default:
        return unreachable(warning);
    }
  });
}

/**
 * The blocks that are not about the amount: the read did not find the court (a node behind the court's creation block
 * finds none), did not have its figures, or could not be checked. Each is a read to try again, so it is one failure line.
 */
const READ_BLOCKS: ReadonlySet<StakeCheck["blockedBy"]> = new Set([
  "unknown-court",
  "court-not-read",
  "invalid-request",
]);

/**
 * A block that is not about the amount: the failure line, with a Retry that reads the figures again and shows busy
 * while `retrying`.
 */
export function CheckBlock({
  blockedBy,
  onRetry,
  retrying,
}: {
  readonly blockedBy: StakeCheck["blockedBy"];
  readonly onRetry: () => void;
  readonly retrying: boolean;
}) {
  return READ_BLOCKS.has(blockedBy) ? (
    <FailedLine text={STAKE_NOT_CHECKED} retryLabel={RETRY_FIGURES} onRetry={onRetry} retrying={retrying} />
  ) : null;
}

/** A send of this surface waiting for its result: where it stands, and its transaction once the wallet answered. */
export function SendProgress({ entry }: { readonly entry: SendEntry }) {
  return (
    <div role="status">
      <InfoCard>
        <p>{PROGRESS[entry.phase]}</p>
        {entry.hash === undefined ? null : (
          <p>
            <TransactionLine chainId={entry.chainId} hash={entry.hash} />
          </p>
        )}
      </InfoCard>
    </div>
  );
}
