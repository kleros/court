import { showsFailure, type VotingPerformanceRead } from "../../data/index.ts";
import { CardRow, CircularProgress, Skeleton } from "../../ui/index.ts";
import { FailedRow, HomeCard } from "./HomeCard.tsx";

interface PerformanceCardProps {
  /** Undefined while the page shows no account: the card is its head alone. */
  readonly read: VotingPerformanceRead | undefined;
}

/** In how many of the juror's counted rounds they voted coherently. */
export function PerformanceCard({ read }: PerformanceCardProps) {
  const performance = read?.data;
  return (
    <HomeCard tab="%" title="Voting Performance">
      {read?.isPending === true && (
        <CardRow className="flex items-center gap-4 py-4">
          <Skeleton className="size-20 rounded-full" />
          <Skeleton className="h-5 w-32" />
        </CardRow>
      )}
      {read !== undefined && showsFailure(read) && (
        <FailedRow read={read} text={read.errorTitle} retryLabel="Retry voting performance" />
      )}
      {/* The contract cannot be asked for it, so there is nothing to retry. */}
      {read !== undefined && performance?.status === "unreadable" && (
        <CardRow className="text-base">{read.errorTitle}</CardRow>
      )}
      {performance?.status === "ok" &&
        (performance.countedRounds === 0 ? (
          <CardRow className="text-base">No rounds counted yet</CardRow>
        ) : (
          <CardRow className="flex items-center gap-4 py-2 text-base">
            <CircularProgress small value={Math.round(performance.percent)} aria-label="Rounds coherent" />
            Rounds coherent
          </CardRow>
        ))}
    </HomeCard>
  );
}
