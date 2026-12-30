import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type {
  CaseFileRequest,
  CasesCard,
  NotificationRow,
  NotificationSession,
  NotificationsResult,
  OngoingCard,
} from "../../core/index.ts";
import { ARBITRABLE } from "../../core/testing/dashboard-fixture.ts";
import {
  createAppServices,
  createQueryClient,
  QueryProvider,
  ServicesProvider,
  type Services,
} from "../../data/index.ts";
import { HomePage } from "../../pages/home/index.ts";
import { createAppRoutes, type AppRoutingProps, type PageProps } from "../../routing/index.ts";
import { PageChainContext } from "../../routing/pageChain.ts";
import { ConnectProvider, type WalletConnect } from "../../wallet/index.ts";
import { pass, titled } from "../case/caseWorld.ts";
import { reports } from "../courts/coreMocks.ts";
import { courtWorldPerTest } from "../courts/courtWorld.ts";
import { PLACEHOLDERS } from "../routing/placeholderRoutes.tsx";
import { renderRouting, walletOf } from "../routing/renderRouting.tsx";
import { shownText } from "../ui/shownText.ts";
import { createConnectedTestWallet, createTestWallet, TEST_ACCOUNT } from "../wallet/testWallet.ts";
import { loadCaseFile, readApy } from "./homeMocks.ts";

// The home page among placeholders, without the frame, so every request is the page's own, over reads of the dashboard
// session that a test answers and the court world's reads (its test file mocks the core barrel with homeMocks.ts).

/** The moment the page opens. */
export const NOW = 1_800_000_000_000;

export const TITLES = [
  "Ongoing Cases",
  "Cases",
  "Courts",
  "Notifications",
  "Coherence Rewards",
  "Voting Performance",
] as const;
export type Title = (typeof TITLES)[number];

/** The dashboard session's reads. */
export const dashboard = {
  readCasesCard: vi.fn(),
  readOngoingCases: vi.fn(),
  readRewards: vi.fn(),
  readVotingPerformance: vi.fn(),
};

/** The notification session's calls. */
export const notifications = { readNotifications: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() };

export const FAILED = { status: "error", kind: "read-failed" };

export const counts = (changes: Partial<CasesCard> = {}, listedSeats = 9) => ({
  status: "ok",
  listedSeats,
  card: { total: 5, votePending: 2, active: 2, closed: 1, nextDeadlineMs: null, ...changes },
});

/** A case the juror can vote in now. */
export const openCase = (disputeId: bigint, changes: Partial<OngoingCard> = {}): OngoingCard => ({
  chainId: 1,
  account: TEST_ACCOUNT,
  disputeId,
  period: 2,
  stage: "voting",
  action: "vote",
  deadlineMs: null,
  dispute: { arbitrated: ARBITRABLE, ruled: false },
  ...changes,
});

export const list = (cards: readonly OngoingCard[], openCount = cards.length) => ({ status: "ok", openCount, cards });
/** Answers the load of each case's file by the case. */
export const titleOf =
  (answer: (asked: CaseFileRequest) => unknown) => async (_config: unknown, _files: unknown, asked: CaseFileRequest) =>
    answer(asked);

/** The notification of an appeal of case `disputeId`, a day old. */
export const appealed = (disputeId: number) =>
  ({
    kind: "appeal",
    chainId: 1,
    account: TEST_ACCOUNT,
    disputeId: BigInt(disputeId),
    id: `${disputeId}-0-0`,
    blockNumber: disputeId,
    logIndex: 0,
    timestamp: NOW / 1_000 - 86_400,
  }) satisfies NotificationRow;

/** A load of the notifications that ended with these rows and nothing more to find, but for `changes`. */
export const notified = (
  rows: readonly NotificationRow[],
  changes: Partial<Extract<NotificationsResult, { readonly status: "ok" }>> = {},
): NotificationsResult => ({
  status: "ok",
  chainId: 1,
  account: TEST_ACCOUNT,
  filter: "all",
  pages: 1,
  headBlock: 1_000_000,
  rows,
  more: false,
  unread: rows.length,
  unreadExact: true,
  appealsComplete: true,
  unchecked: false,
  trimmed: false,
  ...changes,
});

export const rewards = (eth: bigint, pnk: bigint) => ({ status: "ok", eth, pnk, shifts: 1 });
export const performance = (percent: number, countedRounds = 7) => ({ status: "ok", percent, countedRounds });
export const apy = (percent: number) => ({ status: "ok", chainId: 1, percent });

/** Before each test every read answers for a juror, and after it nothing of the test is left; returns the court world. */
export function homePerTest() {
  const world = courtWorldPerTest();
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    dashboard.readRewards.mockImplementation(async () => rewards(10n ** 18n, 2n * 10n ** 18n));
    dashboard.readVotingPerformance.mockImplementation(async () => performance(75));
    readApy.mockImplementation(async () => apy(8.857));
    dashboard.readCasesCard.mockImplementation(async () => counts());
    dashboard.readOngoingCases.mockImplementation(async () => list([openCase(12n), openCase(9n)]));
    loadCaseFile.mockImplementation(titleOf(({ disputeId }) => titled(`Title of ${disputeId}`)));
    notifications.readNotifications.mockImplementation(async () => notified([]));
    notifications.markRead.mockReturnValue({ status: "ok" });
    notifications.markAllRead.mockReturnValue({ status: "ok" });
  });
  afterEach(() => {
    for (const mock of [...Object.values(dashboard), ...Object.values(notifications), readApy, loadCaseFile])
      mock.mockReset();
  });
  return world;
}

const Home = (props: PageProps) => <HomePage {...props} onError={reports.render} />;
const HomeRoutes = createAppRoutes({ ...PLACEHOLDERS, Home });

interface Opening {
  readonly chainId?: 1 | 100 | 10200 | 11155111;
  /** The wallet; one connected on the page's chain by default, none for "none". */
  readonly wallet?: ReturnType<typeof createTestWallet> | "none";
  /** The page on its chain without the routes, which draw a screen of their own for a wallet on another chain. */
  readonly unrouted?: boolean;
  /** wagmi's own reconnect at load. */
  readonly reconnectOnMount?: boolean;
  /** Opens the wallet window; by default none opens. */
  readonly open?: WalletConnect["open"];
  /** Reads and marks the notifications in place of the calls a test answers. */
  readonly session?: NotificationSession;
}

export async function openHome({
  chainId = 1,
  wallet,
  unrouted = false,
  reconnectOnMount,
  open,
  session = notifications,
}: Opening = {}) {
  const client = createQueryClient();
  const used = wallet === "none" ? createTestWallet() : (wallet ?? (await createConnectedTestWallet({ chainId })));
  const services = {
    ...createAppServices(walletOf(used.config), undefined),
    dashboard,
    notifications: session,
  } as unknown as Services;
  function Routing(props: AppRoutingProps) {
    return (
      <ConnectProvider wallet={props.wallet} onEmbeddedWallet={() => undefined}>
        <QueryProvider client={client}>
          <ServicesProvider services={services}>
            {unrouted ? (
              <PageChainContext.Provider value={chainId}>
                <Home chainLabel="" />
              </PageChainContext.Provider>
            ) : (
              <HomeRoutes {...props} />
            )}
          </ServicesProvider>
        </QueryProvider>
      </ConnectProvider>
    );
  }
  const view = renderRouting(Routing, {
    config: used.config,
    entries: [`/${chainId}/`],
    reconnectOnMount,
    wallet: open && { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
  });
  await pass(0);
  return {
    ...view,
    wallet: used,
    /** Follows an address of the app. */
    async go(to: string) {
      act(() => void view.navigate()(to));
      await pass(0);
    },
  };
}

/** The cards' titles in the order of the page, which is the order of the Tab key. */
export const titles = () =>
  screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.firstChild?.textContent ?? "");

/** The card with this title: the largest element with no other card's title in it. */
export function card(title: Title): HTMLElement {
  const heading = screen
    .getAllByRole("heading", { level: 2 })
    .find((each) => (each.firstChild?.textContent ?? "") === title);
  if (heading === undefined) throw new Error(`No card is titled ${title}`);
  let element: HTMLElement = heading;
  while (element.parentElement !== null && element.parentElement.querySelectorAll("h1, h2").length === 1)
    element = element.parentElement;
  return element;
}

export const text = (title: Title): string => shownText(card(title));
