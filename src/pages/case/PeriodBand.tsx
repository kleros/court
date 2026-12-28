import type { ReactElement, ReactNode } from "react";
import { Period } from "../../core/index.ts";
import {
  showsFailure,
  type CasePeriods,
  type CaseRounds,
  type CaseSnapshot,
  type CourtPath,
  type LosingSide,
  type SectionData,
} from "../../data/index.ts";
import { CAPS_LABEL, cn, FacetSeam, FailedLine, Skeleton, StrokeIcon, useCountdown } from "../../ui/index.ts";

const LABELS = ["Evidence", "Commit", "Voting", "Appeal"];

/** A length of time as "02d 14h 22m"; the seconds are left out. */
function timeText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const parts = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  const [days, hours, left] = parts.map((part) => part.toString().padStart(2, "0"));
  return `${days}d ${hours}h ${left}m`;
}

/** The time left until `endsAt`, on this device's clock in ms. */
function TimeLeft({ endsAt }: { readonly endsAt: number }) {
  const { msLeft, isOver } = useCountdown(endsAt);
  return isOver ? <span className="text-lg">Waiting for the next period</span> : timeText(msLeft);
}

const LINE = "mt-2 flex items-start gap-2 text-sm sm:text-base";
export const LESS_TIME = "The losing side may have less time to fund an appeal than the full period.";

const InfoMark = () => <StrokeIcon name="info" className="text-klerosUIComponentsPrimaryBlue mt-0.5 size-4 sm:mt-1" />;

/** The losing side's own end of the appeal period; `endsAt` as in TimeLeft. */
function LosingDeadline({ endsAt }: { readonly endsAt: number }) {
  const { msLeft, isOver } = useCountdown(endsAt);
  return (
    <p className={LINE}>
      <StrokeIcon name="clock" className="text-klerosUIComponentsWarning mt-0.5 size-4 sm:mt-1" />
      <span>
        <b className="text-klerosUIComponentsWarning font-semibold">
          Losing side appeal deadline:{" "}
          <span className="whitespace-nowrap">{isOver ? "concluded" : timeText(msLeft)}.</span>
        </b>{" "}
        <span className="block">The winning side has until the period ends.</span>
      </span>
    </p>
  );
}

/** What the page says about the losing side's time to fund an appeal; undefined when there is nothing to say. */
function losingLine(losing: SectionData<LosingSide>): ReactElement | undefined {
  if (showsFailure(losing))
    return (
      <FailedLine
        className="mt-2"
        text={losing.errorTitle}
        retryLabel="Retry losing side appeal deadline"
        onRetry={losing.onRetry}
      />
    );
  if (losing.data?.status === "none") return undefined;
  if (losing.data?.status === "unknown")
    return (
      <p className={LINE}>
        <InfoMark />
        {LESS_TIME}
      </p>
    );
  const endsAt = losing.data?.endsAt;
  return endsAt === undefined ? <Skeleton className="mt-2 h-4 w-56 max-w-full" /> : <LosingDeadline endsAt={endsAt} />;
}

export function PeriodBandSkeleton() {
  return (
    <div className="border-klerosUIComponentsStroke grid min-h-24 grid-cols-3 gap-6 border-t px-4 py-4 sm:px-6">
      {[1, 2, 3].map((face) => (
        <div key={face} className="flex flex-col gap-2">
          <Skeleton className="h-3 w-20 max-w-full" />
          <Skeleton className="h-5 w-28 max-w-full" />
        </div>
      ))}
    </div>
  );
}

interface PeriodBandProps {
  readonly snapshot: CaseSnapshot;
  readonly rounds: SectionData<CaseRounds>;
  readonly lengths: CasePeriods;
  /** The case's court: whether it has the Commit period. */
  readonly path: CourtPath;
  readonly losing: SectionData<LosingSide>;
}

/** The case's periods in order: the ones that ended, the running one with the time it has left, the ones to come. */
export function PeriodBand({ snapshot, rounds, lengths, path, losing }: PeriodBandProps) {
  const { period } = snapshot.dispute;
  // A case in the Commit period is in a court that has it, whatever the read of the court says.
  const hiddenVotes = period === Period.commit || path.hiddenVotes;
  if (hiddenVotes === undefined)
    return showsFailure(path) ? (
      <div className="border-klerosUIComponentsStroke border-t p-4 sm:px-6">
        <FailedLine text="The periods of this case could not load." retryLabel="Retry periods" onRetry={path.onRetry} />
      </div>
    ) : (
      <PeriodBandSkeleton />
    );

  // In a later round the jurors are drawn during the evidence period, which then does not wait for its full length.
  const endsWithDraws = period === Period.evidence && (rounds.data?.rounds.votesLengths.length ?? 0) > 1;
  const deadline = losingLine(losing);
  const timesFailed = showsFailure(lengths);
  let running: ReactNode;
  if (timesFailed)
    running = <FailedLine text={lengths.errorTitle} retryLabel="Retry period times" onRetry={lengths.onRetry} />;
  else if (lengths.endsAt === undefined) running = <Skeleton className="h-6 w-28" />;
  else running = <TimeLeft endsAt={lengths.endsAt} />;

  const steps = LABELS.flatMap((label, step) => (step === Period.commit && !hiddenVotes ? [] : [{ label, step }]));
  const current = steps.findIndex(({ step }) => step === period);
  // Two columns on a phone: a face takes both when it has a line of text, or when the faces would not pair up. Without
  // the times every face takes both, so the slant never covers the Retry.
  const lastWide = deadline !== undefined || (endsWithDraws && steps.length % 2 === 0);
  const firstWide = (steps.length % 2 === 1) !== lastWide;
  // A running face on the left is the wider one of its pair, so that its words end before the slant.
  const uneven = deadline === undefined && current % 2 === (firstWide ? 1 : 0);
  return (
    <ol
      className={cn(
        "bg-klerosUIComponentsWhiteBackground grid gap-y-0.5 lg:flex",
        uneven ? "grid-cols-11" : "grid-cols-2",
      )}
    >
      {steps.map(({ label, step }, index) => {
        const isRunning = index === current;
        const wide = timesFailed || (firstWide && index === 0) || (lastWide && index === steps.length - 1);
        const right = !wide && index % 2 === (firstWide ? 0 : 1);
        // A slant between two faces of one colour needs a line of its own.
        const besideRunning = isRunning || index - 1 === current;
        const length = lengths.data?.[step];
        return (
          <li
            key={label}
            aria-current={isRunning ? "step" : undefined}
            className={cn(
              "relative min-w-0 px-4 py-3 lg:min-h-24 lg:basis-0 lg:pt-4 lg:pb-3 lg:pl-4",
              isRunning
                ? cn(
                    "bg-klerosUIComponentsWhiteBackground",
                    endsWithDraws || deadline !== undefined ? "lg:grow-4" : "lg:grow-3",
                    index < steps.length - 1 && "lg:pr-16",
                  )
                : "bg-klerosUIComponentsMediumPurple lg:grow-2",
              index === 0 && "lg:pl-6",
              wide ? "col-span-full" : uneven && (right ? "col-span-5" : "col-span-6"),
            )}
          >
            {index > 0 && (
              <FacetSeam
                edge={!besideRunning}
                fillClassName={
                  isRunning ? "fill-klerosUIComponentsWhiteBackground" : "fill-klerosUIComponentsMediumPurple"
                }
                className={cn(besideRunning && "translate-x-px", !right && "max-lg:hidden")}
              />
            )}
            <div className={cn(wide && "max-lg:flex max-lg:items-center max-lg:justify-between max-lg:gap-4")}>
              <p
                className={cn(
                  CAPS_LABEL,
                  "flex-none",
                  isRunning ? "text-klerosUIComponentsPrimaryText" : "text-klerosUIComponentsSecondaryText",
                )}
              >
                {index + 1} {label}
              </p>
              {isRunning && (
                <div className="mt-0.5 text-xl font-semibold tabular-nums font-stretch-112% sm:text-2xl">{running}</div>
              )}
              {step < period && (
                <p className="mt-1 flex items-center gap-2 text-base font-semibold">
                  Concluded <StrokeIcon name="check" className="text-klerosUIComponentsSuccess size-4" />
                </p>
              )}
              {step > period && length !== undefined && (
                <p className="text-klerosUIComponentsSecondaryText mt-1 text-base tabular-nums font-stretch-112%">
                  {timeText(Number(length) * 1000)}
                </p>
              )}
            </div>
            {isRunning && endsWithDraws && (
              <p className={LINE}>
                <InfoMark />
                <span className="text-balance">This period can end as soon as all jurors are drawn.</span>
              </p>
            )}
            {isRunning && deadline}
          </li>
        );
      })}
    </ol>
  );
}
