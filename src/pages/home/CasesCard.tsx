import { showsFailure, useServices, type DashboardCases, type DashboardRead } from "../../data/index.ts";
import { paths, useSubject } from "../../routing/index.ts";
import { CardRow, CardRowLink, Skeleton, StrokeIcon, TimeLeft } from "../../ui/index.ts";
import { RouterLink } from "../../widgets/index.ts";
import { FailedRow, HomeCard } from "./HomeCard.tsx";

/** The groups of the juror's cases: each one's words, its tab of My Cases and its count. */
const GROUPS = [
  ["Vote Pending", "vote-pending", "votePending"],
  ["Active", "active", "active"],
  ["Closed", "closed", "closed"],
] as const;

interface CasesCardProps {
  /** Undefined while the page shows no account: the card is its head alone. */
  readonly read: DashboardRead<DashboardCases> | undefined;
}

/** How many cases the juror has in each tab of My Cases, and the next deadline of a vote. */
export function CasesCard({ read }: CasesCardProps) {
  const { chainId } = useSubject();
  const { clock } = useServices();
  const counts = read?.data?.card;
  const deadline = counts?.nextDeadlineMs ?? null;
  return (
    <HomeCard tab={counts?.total ?? "folder"} title="Cases">
      {read !== undefined && showsFailure(read) && (
        <FailedRow read={read} text={read.errorTitle} retryLabel="Retry cases" />
      )}
      {read !== undefined &&
        !showsFailure(read) &&
        GROUPS.map(([words, tab, group]) => (
          <CardRow
            key={tab}
            className="text-base"
            end={
              counts === undefined ? (
                <Skeleton className="h-5 w-8" />
              ) : (
                <span className="font-semibold tabular-nums">{counts[group]}</span>
              )
            }
          >
            <CardRowLink to={paths.cases(chainId, tab)} linkAs={RouterLink}>
              {words}
            </CardRowLink>
          </CardRow>
        ))}
      {deadline !== null && (
        <CardRow
          className="bg-klerosUIComponentsMediumPurple text-sm"
          end={
            <TimeLeft deadline={deadline} endsAt={clock.onDevice(chainId, deadline)} className="ml-auto text-base" />
          }
        >
          <span className="flex items-center gap-2">
            <StrokeIcon name="hourglass" className="text-klerosUIComponentsSecondaryPurple size-5" />
            Next voting deadline
          </span>
        </CardRow>
      )}
    </HomeCard>
  );
}
