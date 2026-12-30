import { stakeTokenId, type ApyResult, type CourtCardStake } from "../../core/index.ts";
import { showsFailure, type DashboardRead, type SectionData } from "../../data/index.ts";
import { paths, useSubject } from "../../routing/index.ts";
import {
  AmountText,
  CardRow,
  CardRowLink,
  FailedFigure,
  FailedLine,
  HelpNote,
  QueuedFigure,
  Skeleton,
} from "../../ui/index.ts";
import { numberedCourt, RouterLink, type CourtLabel } from "../../widgets/index.ts";
import { FailedRow, HomeCard } from "./HomeCard.tsx";

/** A court of the juror, each of its reads failing alone. */
export interface JurorCourt {
  readonly courtId: bigint;
  readonly label: CourtLabel;
  readonly stake: SectionData<CourtCardStake>;
}

function Apy({ read }: { readonly read: DashboardRead<ApyResult> }) {
  if (showsFailure(read))
    return (
      <FailedFigure
        text={read.errorTitle}
        title={read.errorTitle}
        retryLabel="Retry the APY"
        onRetry={read.onRetry}
        retrying={read.retrying}
      />
    );
  if (read.data === undefined) return <Skeleton className="h-5 w-24" />;
  if (read.data.status !== "ok")
    return <span className="text-klerosUIComponentsSecondaryText font-semibold">APY unavailable</span>;
  const { percent } = read.data;
  return (
    <HelpNote about="the APY" note="The current rate. Subject to change depending on total staked amount.">
      {(button) => (
        <span className="flex items-center justify-end gap-2 font-semibold whitespace-nowrap">
          {`${percent.toFixed(2)}% APY`}
          <span className="inline-flex *:top-0">{button}</span>
        </span>
      )}
    </HelpNote>
  );
}

function CourtRow({ courtId, label, stake }: JurorCourt) {
  const { chainId } = useSubject();
  let figure = <Skeleton className="h-5 w-24" />;
  if (showsFailure(stake))
    figure = (
      <FailedFigure
        className="text-sm"
        text="Not loaded"
        title={stake.errorTitle}
        retryLabel={`Retry the stake in ${label.name ?? numberedCourt(courtId)}`}
        onRetry={stake.onRetry}
      />
    );
  else if (stake.data !== undefined) {
    const { view, applied } = stake.data;
    const amount = <AmountText value={view} symbol={stakeTokenId(chainId)} fractionDigits={0} />;
    figure = applied === view ? amount : <QueuedFigure>{amount}</QueuedFigure>;
  }
  return (
    <CardRow className="text-base" end={figure}>
      {label.name === undefined ? (
        <Skeleton className="h-5 w-32" />
      ) : (
        <CardRowLink to={paths.joinCourt(chainId, courtId)} linkAs={RouterLink}>
          {/* A policy's name is creator text: isolated, so its own direction cannot reorder what is around it. */}
          <bdi>{label.name}</bdi>
        </CardRowLink>
      )}
    </CardRow>
  );
}

interface CourtsCardProps {
  /** The juror's court list; undefined while the page shows no account: the card is its head alone. */
  readonly read: SectionData<readonly JurorCourt[]> | undefined;
  readonly apy: DashboardRead<ApyResult>;
}

/** The courts the juror has a stake in, now or after the queue runs, and the APY of staking on the page's chain. */
export function CourtsCard({ read, apy }: CourtsCardProps) {
  const courts = read?.data;
  const unnamed = courts?.flatMap(({ label }) => label.failed ?? []) ?? [];
  return (
    <HomeCard tab={courts?.length ?? "scales"} title="Courts" end={<Apy read={apy} />}>
      {read?.isPending === true &&
        [0, 1].map((row) => (
          <CardRow key={row}>
            <Skeleton className="h-5 w-2/3" />
          </CardRow>
        ))}
      {read !== undefined && showsFailure(read) && (
        <FailedRow read={read} text={read.errorTitle} retryLabel="Retry courts" />
      )}
      {courts?.length === 0 && <CardRow className="text-base">You are not staked in any courts.</CardRow>}
      {courts?.map((court) => (
        <CourtRow key={court.courtId.toString()} {...court} />
      ))}
      {unnamed.length > 0 && (
        <CardRow>
          <FailedLine
            text="Some court names could not load."
            retryLabel="Retry court names"
            onRetry={() => {
              for (const name of unnamed) name.onRetry();
            }}
          />
        </CardRow>
      )}
    </HomeCard>
  );
}
