import type { ReactNode } from "react";
import { Period, stakeTokenId, type CaseFigures, type CaseResult, type CourtChainId } from "../../core/index.ts";
import { useCaseTitle, useServices } from "../../data/index.ts";
import { paths } from "../../routing/index.ts";
import {
  AmountText,
  Card,
  FacetTab,
  HelpNote,
  nativeUnit,
  PageLink,
  Skeleton,
  StrokeIcon,
  TimeLeft,
} from "../../ui/index.ts";
import { caseLinkName, CaseResult as CaseResultText, CaseTitle, RouterLink } from "../../widgets/index.ts";

interface CaseFrameProps {
  /** Beside the tab with the icon. */
  readonly head: ReactNode;
  readonly body: ReactNode;
  readonly foot: ReactNode;
}

const FOOT_ROW = "flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2";

/** A card of the list. Its head, body and foot take three rows of the list, so they line up with its neighbours'. */
function CaseFrame({ head, body, foot }: CaseFrameProps) {
  return (
    <Card fluid className="relative row-span-3 grid grid-cols-1 grid-rows-subgrid gap-0 overflow-hidden">
      <div className="border-klerosUIComponentsStroke flex min-h-10 items-start gap-2 border-b sm:min-h-14">
        <FacetTab variant="head" icon={<StrokeIcon name="scales" />} />
        {head}
      </div>
      <div className="flex flex-col justify-between gap-4 p-4 sm:p-6">{body}</div>
      <div className="border-klerosUIComponentsStroke flex flex-col gap-2 border-t p-4 sm:px-6">{foot}</div>
    </Card>
  );
}

/** Stands for a card while the list is first read. */
export function LoadingCard() {
  return (
    <CaseFrame
      head={<Skeleton className="h-5 w-24 self-center" />}
      body={
        <>
          <Skeleton className="h-6 w-4/5" />
          <Skeleton className="h-10" />
          <Skeleton className="h-6" />
        </>
      }
      foot={
        <div className={FOOT_ROW}>
          <Skeleton className="h-12 w-28" />
          <Skeleton className="h-8 w-32" />
        </div>
      }
    />
  );
}

interface EstimateProps {
  readonly chainId: CourtChainId;
  readonly figures: Extract<CaseFigures, { kind: "estimate" }>;
}

/** What an open case can earn at least, and what it locks. */
function Estimate({ chainId, figures }: EstimateProps) {
  const { symbol, rewardDigits } = nativeUnit(chainId);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span>
          Coherence Reward
          <span className="text-klerosUIComponentsSecondaryText block">minimum estimate</span>
        </span>
        <span className="text-base">
          <AmountText value={figures.coherenceReward} symbol={symbol} fractionDigits={rewardDigits} />
        </span>
      </div>
      <HelpNote about="Stake locked" note="These are the tokens you have locked for the duration of the dispute.">
        {(button) => (
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <span className="inline-flex items-center gap-2">
              Stake locked
              <span className="inline-flex *:top-0">{button}</span>
            </span>
            <span className="text-base">
              <AmountText value={figures.atStake} symbol={stakeTokenId(chainId)} fractionDigits={0} />
            </span>
          </div>
        )}
      </HelpNote>
    </div>
  );
}

/** What the end of each period of an open case is called. */
const DEADLINES = ["Evidence Deadline", "Commit Deadline", "Voting Deadline", "Appeal Deadline"];

interface MyCaseCardProps {
  readonly chainId: CourtChainId;
  readonly myCase: CaseResult;
}

/** A case the juror was drawn in. The card itself is not pressable: its link is the way in. */
export function MyCaseCard({ chainId, myCase }: MyCaseCardProps) {
  const { disputeId, dispute, period, group, step, figures } = myCase;
  const { clock } = useServices();
  const read = useCaseTitle({ chainId, disputeId, dispute }, "Title not loaded");
  const category = read.data?.category ?? "";
  const deadlineMs = step?.deadlineMs ?? null;
  const canReveal = period === Period.vote && step?.hiddenVotes === true && group === "vote-pending";
  return (
    <CaseFrame
      head={
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 self-center py-2 pr-4 text-sm sm:pr-6">
          <h2 className="text-base font-semibold">{`Case #${disputeId}`}</h2>
          {category !== "" && (
            <span className="text-klerosUIComponentsSecondaryText line-clamp-2 min-w-0 wrap-anywhere">
              <bdi>{category}</bdi>
            </span>
          )}
        </div>
      }
      body={
        <>
          {/* Takes back the space the title keeps above itself, and none at all in a case without a title. */}
          <div className="-mt-1 wrap-anywhere empty:hidden">
            <CaseTitle read={read} disputeId={disputeId} className="text-klerosUIComponentsPrimaryText" quiet />
          </div>
          {figures.kind === "estimate" && <Estimate chainId={chainId} figures={figures} />}
        </>
      }
      foot={
        <>
          {/* In the commit period a case waits for a vote until each seat of the juror's has committed. */}
          {period === Period.commit && group === "active" && step !== null && (
            <p className="flex flex-wrap items-center gap-x-1 text-sm">
              <StrokeIcon name="check" className="text-klerosUIComponentsSecondaryPurple size-4" />
              <b className="font-semibold">Committed</b>
              <span className="ml-2">Reveal when Voting opens</span>
            </p>
          )}
          <div className={FOOT_ROW}>
            {deadlineMs !== null && (
              <div className="min-w-0 text-sm">
                <p className="text-klerosUIComponentsSecondaryText">
                  {canReveal ? "Reveal Deadline" : DEADLINES[period]}
                </p>
                <TimeLeft deadline={deadlineMs} endsAt={clock.onDevice(chainId, deadlineMs)} className="text-lg" />
              </div>
            )}
            {(figures.kind === "result" || figures.kind === "pending") && (
              <p className="w-32 grow text-base">
                <CaseResultText chainId={chainId} figures={figures} />
              </p>
            )}
            <PageLink
              to={paths.case(chainId, disputeId)}
              linkAs={RouterLink}
              variant="outlined"
              className="ml-auto flex-none"
              aria-label={caseLinkName(`See Details of case #${disputeId}`, read)}
            >
              See Details
            </PageLink>
          </div>
          {period === Period.evidence && step !== null && step.round > 0n && (
            <p className="text-klerosUIComponentsSecondaryText text-sm">
              This period can end as soon as all jurors are drawn.
            </p>
          )}
        </>
      }
    />
  );
}
