import type { ErrorInfo, ReactNode } from "react";
import { useNavigate } from "react-router";
import {
  useApy,
  useCases,
  useCourtCardStakes,
  useJuror,
  useNotifications,
  useRewards,
  useVotingPerformance,
} from "../../data/index.ts";
import { paths, useSubject, type PageProps } from "../../routing/index.ts";
import { OUTLINED_LINK } from "../../safe-content/index.ts";
import {
  Button,
  cn,
  ExternalLink,
  Page,
  PageHead,
  SCREEN_PAGE,
  SectionBoundary,
  StaleNotice,
  useMediaQuery,
} from "../../ui/index.ts";
import { useConnect, useWallet } from "../../wallet/index.ts";
import { BuyPnkButton, ConnectCard, useCourtLabels } from "../../widgets/index.ts";
import { CasesCard } from "./CasesCard.tsx";
import { CourtsCard, type JurorCourt } from "./CourtsCard.tsx";
import { NotificationsCard } from "./NotificationsCard.tsx";
import { useNotificationsView } from "./notificationsView.ts";
import { OngoingCard } from "./OngoingCard.tsx";
import { PerformanceCard } from "./PerformanceCard.tsx";
import { RewardsCard } from "./RewardsCard.tsx";

const STAKING_REWARDS = "https://rewards.kleros.io/staking-rewards";

const PHONE_BUTTON = "max-sm:w-full max-sm:px-2";

export interface HomePageProps extends PageProps {
  /** Reports a render error of a card. Pages never import the shell, so the app's routes pass its reporter. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/**
 * The home page: the juror's cases, courts, notifications, rewards and voting performance on the page's chain. Without a
 * wallet one prompt to connect, above the cards' heads.
 */
export function HomePage({ chainLabel, onError }: Readonly<HomePageProps>) {
  const subject = useSubject();
  const { chainId, account } = subject;
  const wallet = useWallet();
  const connect = useConnect();
  const navigate = useNavigate();
  const wide = useMediaQuery("(min-width: 56.25rem)");
  // The page holds every read but the titles, and what a card shows of a list, so a card drawn in another layout shows
  // the same and reads nothing again.
  const cases = useCases(subject, "Your cases could not load.");
  const rewards = useRewards(subject, "Your rewards could not load.");
  const performance = useVotingPerformance(subject, "Your voting performance could not load.");
  const [view, setView] = useNotificationsView(subject);
  // One page more than the open list shows: core does not fill up a load of one page again when a row of it was read, so
  // the next page would begin past a row that no page shows.
  const notificationPages = view.open ? view.page + 1 : 1;
  const notifications = useNotifications(subject, view.filter, notificationPages, "Your notifications could not load.");
  const apy = useApy(chainId, "APY not loaded");
  const juror = useJuror(subject, "Your courts could not load.");
  const courtIds = juror.data?.courtIds ?? [];
  const stakes = useCourtCardStakes(subject, courtIds, "Stake not loaded");
  const labels = useCourtLabels(subject, courtIds);
  const courts = {
    ...juror,
    data: juror.data?.courtIds.map((courtId, index) => ({
      courtId,
      stake: stakes[index] as JurorCourt["stake"],
      label: labels[index] as JurorCourt["label"],
    })),
  };

  // While a wallet connected before is being restored, the cards show their places.
  const shown = account !== undefined || connect.waiting;
  const part = (card: ReactNode) => (
    <SectionBoundary failure="This part of your dashboard could not be shown." onError={onError}>
      {card}
    </SectionBoundary>
  );
  const ongoingCard = part(<OngoingCard read={shown ? cases : undefined} />);
  const casesCard = part(<CasesCard read={shown ? cases : undefined} />);
  const courtsCard = part(<CourtsCard read={shown ? courts : undefined} apy={apy} />);
  const notificationsCard = part(
    <NotificationsCard read={shown ? notifications : undefined} view={view} onView={setView} />,
  );
  const rewardsCard = part(<RewardsCard read={shown ? rewards : undefined} />);
  const performanceCard = part(<PerformanceCard read={shown ? performance : undefined} />);

  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <StaleNotice
        reads={[
          cases,
          // A first load that failed says so in its card, with the rows it found.
          ...(notifications.data?.status === "error" ? [] : [notifications]),
          rewards,
          performance,
          apy,
          juror,
          ...stakes,
          ...labels.map(({ address }) => address),
        ]}
      />
      <PageHead
        title="My Dashboard"
        chain={chainLabel}
        actions={
          <div className="flex flex-wrap gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
            <BuyPnkButton chainId={chainId} className={PHONE_BUTTON} />
            {/* The library's Button cannot be a link. The kit link's trailing arrow (its last span) is hidden. */}
            <ExternalLink
              href={STAKING_REWARDS}
              className={cn(
                OUTLINED_LINK,
                "justify-center px-8 py-3 text-center leading-none no-underline max-sm:min-w-0 max-sm:px-0 [&>span:last-child]:hidden",
              )}
            >
              Staking Rewards
            </ExternalLink>
            {/* On a phone the last action, alone on its line, takes the whole of it. */}
            <Button
              text="See Courts"
              className={cn(PHONE_BUTTON, "max-sm:odd:col-span-2")}
              onPress={() => {
                void navigate(paths.courts(chainId));
              }}
            />
          </div>
        }
      />
      {!shown && wallet.kind !== "connected" && <ConnectCard chainId={chainId} />}
      {/* Rendered in the order the eye reads, so the Tab key goes the same way at every width. */}
      {wide ? (
        <div className="grid grid-cols-3 items-start gap-6">
          <div className="col-span-2 flex min-w-0 flex-col gap-6">
            {ongoingCard}
            {courtsCard}
            {notificationsCard}
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            {casesCard}
            {rewardsCard}
            {performanceCard}
          </div>
        </div>
      ) : (
        <div className="grid items-start gap-4 *:min-w-0 sm:grid-cols-2">
          <div className="sm:col-span-2">{ongoingCard}</div>
          {casesCard}
          {courtsCard}
          <div className="sm:col-span-2">{notificationsCard}</div>
          {rewardsCard}
          {performanceCard}
        </div>
      )}
    </Page>
  );
}
