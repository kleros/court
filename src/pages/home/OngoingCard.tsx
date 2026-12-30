import type { OngoingCard as OngoingCase } from "../../core/index.ts";
import { showsFailure, useCaseTitle, type DashboardCases, type DashboardRead } from "../../data/index.ts";
import { paths, useSubject } from "../../routing/index.ts";
import { CARD_LINK, CardRow, CardRowLink, cn, Skeleton, StatusBadge, StrokeIcon } from "../../ui/index.ts";
import { caseLinkName, CaseTitle, RouterLink } from "../../widgets/index.ts";
import { FailedRow, HomeCard } from "./HomeCard.tsx";

const STAGES = {
  voting: { word: "Voting", tone: "accent", icon: "gavel", colour: "text-klerosUIComponentsSecondaryPurple" },
  appealed: { word: "Appealed", tone: "error", icon: "gavel", colour: "text-klerosUIComponentsError" },
  pending: { word: "Pending", tone: "neutral", icon: "hourglass", colour: "text-klerosUIComponentsSecondaryText" },
} as const;

function CaseRow({ card }: { readonly card: OngoingCase }) {
  const read = useCaseTitle(card, "Title not loaded");
  const { word, tone, icon, colour } = STAGES[card.stage];
  const number = `Case #${card.disputeId}`;
  return (
    <CardRow className="sm:py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-klerosUIComponentsSecondaryText text-sm font-semibold">
          <CardRowLink
            to={paths.case(card.chainId, card.disputeId)}
            linkAs={RouterLink}
            aria-label={caseLinkName(number, read)}
          >
            {number}
          </CardRowLink>
        </span>
        <StatusBadge tone={tone} dot={false}>
          <StrokeIcon name={icon} className={cn("size-3", colour)} />
          {word}
        </StatusBadge>
      </div>
      <CaseTitle read={read} disputeId={card.disputeId} />
    </CardRow>
  );
}

interface OngoingCardProps {
  /** Undefined while the page shows no account: the card is its head alone. */
  readonly read: DashboardRead<DashboardCases> | undefined;
}

/** The juror's open cases that press most; its head is violet while one of them waits for the juror. */
export function OngoingCard({ read }: OngoingCardProps) {
  const { chainId } = useSubject();
  const cases = read?.data?.ongoing;
  return (
    <HomeCard
      tab="gavel"
      title="Ongoing Cases"
      count={cases?.openCount === 0 ? undefined : cases?.openCount}
      live={cases?.cards.some(({ action }) => action !== null)}
    >
      {read?.isPending === true && (
        <CardRow className="flex flex-col gap-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
        </CardRow>
      )}
      {read !== undefined && showsFailure(read) && (
        <FailedRow read={read} text="Your ongoing cases could not load." retryLabel="Retry ongoing cases" />
      )}
      {cases?.openCount === 0 && <CardRow className="text-base">You have no ongoing cases</CardRow>}
      {cases?.cards.map((card) => (
        <CaseRow key={card.disputeId.toString()} card={card} />
      ))}
      {cases !== undefined && cases.openCount > cases.cards.length && (
        <CardRow>
          <span className={CARD_LINK}>
            <CardRowLink
              to={paths.cases(chainId, read?.data?.card.votePending === 0 ? "active" : undefined)}
              linkAs={RouterLink}
            >
              See all in My Cases
            </CardRowLink>
          </span>
        </CardRow>
      )}
    </HomeCard>
  );
}
