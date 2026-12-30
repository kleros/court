import { act, fireEvent, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import type { CaseResult } from "../../core/index.ts";
import { ARBITRABLE, E18 } from "../../core/testing/dashboard-fixture.ts";
import {
  createAppServices,
  createQueryClient,
  QueryProvider,
  ServicesProvider,
  type Services,
} from "../../data/index.ts";
import { CasesPage } from "../../pages/cases/index.ts";
import { createAppRoutes, type AppRoutingProps, type PageProps } from "../../routing/index.ts";
import { PageChainContext } from "../../routing/pageChain.ts";
import { ConnectProvider, type WalletConnect } from "../../wallet/index.ts";
import { pass, titled } from "../case/caseWorld.ts";
import { loadCaseFile } from "../home/homeMocks.ts";
import { PLACEHOLDERS } from "../routing/placeholderRoutes.tsx";
import { renderRouting, walletOf } from "../routing/renderRouting.tsx";
import { createConnectedTestWallet, createTestWallet } from "../wallet/testWallet.ts";

// My Cases among placeholders, without the frame, over the two reads a test answers: core's list of the juror's cases,
// and the load of a case file (its test file mocks the core barrel with homeMocks.ts).

/** The moment the page opens. */
export const NOW = 1_800_000_000_000;
export const DAY = 86_400_000;

/** The dashboard session's list of an account's cases. */
export const readCaseResults = vi.fn();
/** Where the page reports a card that failed. */
export const reported = vi.fn();

export const FAILED = { status: "error", kind: "read-failed" };

/** A case in the first round's evidence period, which ends in a day and a minute, with a seat of the juror. */
export const openCase = (disputeId: bigint, changes: Partial<CaseResult> = {}): CaseResult => ({
  disputeId,
  period: 0,
  group: "active",
  dispute: { arbitrated: ARBITRABLE, ruled: false },
  step: { round: 0n, hiddenVotes: false, deadlineMs: NOW + DAY + 60_000 },
  figures: { kind: "estimate", coherenceReward: 5n * 10n ** 16n, atStake: 1500n * E18 },
  ...changes,
});
/** A case that waits for the juror's vote. */
export const dueCase = (disputeId: bigint, changes: Partial<CaseResult> = {}) =>
  openCase(disputeId, { period: 2, group: "vote-pending", ...changes });
export const closedCase = (disputeId: bigint, figures: CaseResult["figures"] = { kind: "result", eth: 0n, pnk: 0n }) =>
  openCase(disputeId, {
    period: 4,
    group: "closed",
    dispute: { arbitrated: ARBITRABLE, ruled: true },
    step: null,
    figures,
  });

export const listed = (cases: readonly CaseResult[]) => ({ status: "ok", listedSeats: 9, cases });

/** Before each test the juror has one case in each tab and every file has a title; after it nothing is left. */
export function casesPerTest() {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    readCaseResults.mockImplementation(async () => listed([closedCase(3n), openCase(5n), dueCase(8n)]));
    loadCaseFile.mockImplementation(async (_config, _files, { disputeId }: { readonly disputeId: bigint }) =>
      titled(`Title of ${disputeId}`),
    );
  });
  afterEach(() => {
    for (const mock of [readCaseResults, loadCaseFile, reported]) mock.mockReset();
    vi.useRealTimers();
  });
}

const Cases = (props: PageProps) => <CasesPage {...props} onError={reported} />;
const CasesRoutes = createAppRoutes({ ...PLACEHOLDERS, Cases });

interface Opening {
  /** The addresses visited, the last one shown. */
  readonly entries?: readonly string[];
  /** The wallet; one connected on Ethereum by default, none for "none". */
  readonly wallet?: ReturnType<typeof createTestWallet> | "none";
  /** The page on its chain without the routes, which draw a screen of their own for a wallet on another chain. */
  readonly unrouted?: boolean;
  /** wagmi's own reconnect at load. */
  readonly reconnectOnMount?: boolean;
  /** Opens the wallet window; by default none opens. */
  readonly open?: WalletConnect["open"];
  /** The routes around the page: the placeholders' by default. */
  readonly Routes?: ComponentType<AppRoutingProps>;
}

export async function openCases({
  entries = ["/1/cases"],
  wallet,
  unrouted = false,
  reconnectOnMount,
  open,
  Routes = CasesRoutes,
}: Opening = {}) {
  const client = createQueryClient();
  const used = wallet === "none" ? createTestWallet() : (wallet ?? (await createConnectedTestWallet()));
  const services = {
    ...createAppServices(walletOf(used.config), undefined),
    dashboard: { readCaseResults },
  } as unknown as Services;
  function Routing(props: AppRoutingProps) {
    return (
      <ConnectProvider wallet={props.wallet} onEmbeddedWallet={() => undefined}>
        <QueryProvider client={client}>
          <ServicesProvider services={services}>
            {unrouted ? (
              <PageChainContext.Provider value={1}>
                <Cases chainLabel="" />
              </PageChainContext.Provider>
            ) : (
              <Routes {...props} />
            )}
          </ServicesProvider>
        </QueryProvider>
      </ConnectProvider>
    );
  }
  const view = renderRouting(Routing, {
    config: used.config,
    entries,
    reconnectOnMount,
    wallet: open && { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
  });
  await pass(0);
  return {
    ...view,
    wallet: used,
    /** Follows an address of the app, or goes Back (-1) and Forward (1). */
    async go(to: string | number) {
      act(() => void (typeof to === "number" ? view.navigate()(to) : view.navigate()(to)));
      await pass(0);
    },
  };
}

export const NOTICE = "This page could not refresh. What you see may be out of date.";

export async function press(role: "button" | "link" | "tab", name: string) {
  fireEvent.click(screen.getByRole(role, { name }));
  await pass(0);
}

/** The tab that is picked; undefined where the page shows no tabs. */
export const picked = () => screen.queryByRole("tab", { selected: true })?.textContent;

/** The picked tab's panel. */
export const panel = () => screen.getByRole("tabpanel");

/** The numbers of the cases in the picked tab, in their order. */
export const numbers = () =>
  within(panel())
    .queryAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);

/** The kit's Skeletons on the page. */
export const skeletons = () => document.querySelectorAll(".animate-pulse").length;
