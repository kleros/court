import { act, cleanup, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readVoteState, type CourtConfig } from "../core/index.ts";
import {
  courtAnswers,
  disputeAnswers,
  drawRowsOf,
  serveSubgraph,
  SOME_COMMIT,
  type DisputeModel,
  type SeatModel,
} from "../core/testing/dashboard-fixture.ts";
import {
  drawLog,
  notificationChain,
  SECONDS_PER_BLOCK,
  timeOf,
  type NotificationChain,
} from "../core/testing/notification-fixture.ts";
import { createQueryClient, createServices } from "../data/index.ts";
import { createAppRoutes } from "../routing/index.ts";
import { LENGTHS, pass, SUBGRAPH, titled } from "../test/case/caseWorld.ts";
import { openCase } from "../test/case/openCase.tsx";
import { numbers, panel, press } from "../test/cases/casesWorld.tsx";
import { card, text } from "../test/home/homeWorld.tsx";
import { PLACEHOLDERS } from "../test/routing/placeholderRoutes.tsx";
import { shownText } from "../test/ui/shownText.ts";
import { coreWalletDouble } from "../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet, OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { voteCardRow, type VoteCardRow } from "./case/vote/voteCardRow.ts";
import { CasesPage } from "./cases/index.ts";
import { HomePage } from "./home/index.ts";

// Whether a juror has a vote to cast, from one case on the chain: what Home's Cases and Notifications cards and My Cases
// show of it, the step core gives for Ongoing Cases, and the row the case page's vote card takes for the same votes.

vi.mock("../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadCaseFile: async () => titled("A title"),
}));
vi.mock("../env.ts", async (importOriginal) =>
  (await import("../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../env.ts")>()),
);

const CASE = 7n;
const HEAD = 400_000;
const COURT = 2n;

const Routes = createAppRoutes({
  ...PLACEHOLDERS,
  Home: (props) => <HomePage {...props} onError={vi.fn()} />,
  Cases: (props) => <CasesPage {...props} onError={vi.fn()} />,
});

beforeEach(() => {
  vi.useFakeTimers({ now: timeOf(HEAD) * 1000 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Court = "open" | "hidden";

/** The juror's seats: "-" nothing done, "c" committed, "v" voted, which in a court with hidden votes is a commit
 * revealed. */
const seatsOf = (kinds: string, court: Court) =>
  [...kinds].map((kind): SeatModel => ({
    account: TEST_ACCOUNT,
    voted: kind === "v",
    commit: kind === "c" || (kind === "v" && court === "hidden") ? SOME_COMMIT : undefined,
  }));

/**
 * The case on its chain, whose latest block is `head`: in its second round, whose period began `seconds` ago, after a
 * first in which the juror voted.
 */
function chainWith(period: number, court: Court, kinds: string, seconds: number, chainId: 1 | 100 = 100, head = HEAD) {
  const model: DisputeModel = {
    chainId,
    disputeId: CASE,
    subcourtID: COURT,
    period,
    lastPeriodChange: BigInt(timeOf(head) - seconds),
    rounds: [
      { seats: [...seatsOf("v", court), { account: OTHER_ACCOUNT }] },
      { seats: [...seatsOf(kinds, court), { account: OTHER_ACCOUNT }] },
    ],
  };
  const logs = model.rounds.flatMap(({ seats }, round) =>
    seats
      .filter(({ account }) => account === TEST_ACCOUNT)
      .map((_seat, voteId) =>
        drawLog({
          juror: TEST_ACCOUNT,
          disputeId: CASE,
          round: BigInt(round),
          voteId: BigInt(voteId),
          block: head - 1000 + 100 * round,
          logIndex: voteId,
        }),
      ),
  );
  const chain: NotificationChain = { latest: head, logs };
  const { config } = notificationChain(chain, [
    ...disputeAnswers(model),
    ...courtAnswers(chainId, COURT, court === "hidden", LENGTHS),
  ]);
  return {
    chain,
    config: { ...config, displaySubgraphUrls: { 1: SUBGRAPH, 100: SUBGRAPH } },
    draws: drawRowsOf(model, TEST_ACCOUNT),
  };
}

/** The words of `text` found in it, in this order. */
const found = (shown: string, words: readonly string[]) => words.filter((word) => shown.includes(word)).join(", ");

/** Opens the juror's page of the app at `path`, on a chain whose draws the subgraph lists. */
async function open({ config, draws }: ReturnType<typeof chainWith>, path = "/100/") {
  serveSubgraph({ draws: { rows: draws }, shifts: { rows: [] } });
  const services = createServices(config, undefined, coreWalletDouble(TEST_ACCOUNT, {}).wallet);
  const wallet = await createConnectedTestWallet({ chainId: Number(path.split("/")[1]) });
  const view = await openCase({ services, client: createQueryClient() }, { path, Routes, wallet });
  return {
    services,
    wallet,
    go: async (to: string) => {
      act(() => void view.navigate()(to));
      await pass(0);
    },
  };
}

/** What the cards show, read by their pages, then the step of Ongoing Cases and the vote card's row, from core's reads. */
async function told(period: number, court: Court, kinds: string) {
  const chain = chainWith(period, court, kinds, 600);
  const { services, go } = await open(chain);
  const counted = text("Cases");
  const unread = text("Notifications");
  await press("button", "Still to vote on");
  const toVote = text("Notifications");
  await go("/100/cases");
  const tabs = [];
  for (const tab of ["Vote Pending", "In Progress", "Closed"]) {
    await press("tab", tab);
    if (numbers().length > 0) tabs.push(tab, found(shownText(panel()), FOOT));
  }
  const votes = await readVoteState(chain.config, 100, CASE, TEST_ACCOUNT);
  const ongoing = await services.dashboard.readOngoingCases(100, TEST_ACCOUNT);
  if (!votes.ok || ongoing.status !== "ok") throw new Error("expected ok");
  return [
    found(counted, ["Vote Pending|1", "Active|1", "Closed|1", "Next voting deadline"]),
    ongoing.cards[0]?.action ?? "",
    ...tabs,
    found(unread, ["You have been drawn", "Vote missed"]),
    found(toVote, ["You have been drawn"]),
    voteCardRow({ account: TEST_ACCOUNT, waiting: false, period }, { data: votes.state, isError: false }),
  ];
}

/** What a card of My Cases can say of the case's period. */
const FOOT = [
  "Committed",
  "Evidence Deadline",
  "Commit Deadline",
  "Voting Deadline",
  "Reveal Deadline",
  "Appeal Deadline",
];

const DUE = "Vote Pending|1, Next voting deadline";
const DRAWN = "You have been drawn";
const MISSED = "You have been drawn, Vote missed";

/**
 * By period, court and the juror's seats in the case's last round: what Home's Cases card counts; the step for which
 * Ongoing Cases puts the case first; the tab of My Cases and what the card there says; the draw among the unread
 * notifications; the draw among those still to vote on, which stays there while a seat can be committed, voted or
 * revealed, now or later; the row of the case page's vote card.
 */
const ROWS: readonly (readonly [
  period: number,
  court: Court,
  seats: string,
  counted: string,
  step: string,
  tab: string,
  card: string,
  unread: string,
  toVote: string,
  row: VoteCardRow,
])[] = [
  [0, "open", "", "Active|1", "", "In Progress", "", "", "", "evidence-not-drawn"],
  [0, "open", "-", "Active|1", "", "In Progress", "Evidence Deadline", DRAWN, DRAWN, "evidence-drawn"],
  [0, "hidden", "", "Active|1", "", "In Progress", "", "", "", "evidence-not-drawn"],
  [0, "hidden", "-", "Active|1", "", "In Progress", "Evidence Deadline", DRAWN, DRAWN, "evidence-drawn"],

  [1, "hidden", "", "Active|1", "", "In Progress", "", "", "", "commit-not-drawn"],
  [1, "hidden", "-", DUE, "commit", "Vote Pending", "Commit Deadline", DRAWN, DRAWN, "commit"],
  [1, "hidden", "c", "Active|1", "", "In Progress", "Committed, Commit Deadline", "", DRAWN, "committed"],
  [1, "hidden", "-c", DUE, "commit", "Vote Pending", "Commit Deadline", DRAWN, DRAWN, "commit"],

  [2, "open", "", "Active|1", "", "In Progress", "", "", "", "vote-not-drawn"],
  [2, "open", "-", DUE, "vote", "Vote Pending", "Voting Deadline", DRAWN, DRAWN, "vote"],
  [2, "open", "v", "Active|1", "", "In Progress", "Voting Deadline", "", "", "voted"],
  [2, "open", "-v", DUE, "vote", "Vote Pending", "Voting Deadline", DRAWN, DRAWN, "vote"],

  [2, "hidden", "", "Active|1", "", "In Progress", "", "", "", "vote-not-drawn"],
  [2, "hidden", "-", "Active|1", "", "In Progress", "Voting Deadline", MISSED, "", "vote-not-committed"],
  [2, "hidden", "c", DUE, "reveal", "Vote Pending", "Reveal Deadline", "", DRAWN, "reveal"],
  [2, "hidden", "v", "Active|1", "", "In Progress", "Voting Deadline", "", "", "voted"],
  [2, "hidden", "-c", DUE, "reveal", "Vote Pending", "Reveal Deadline", DRAWN, DRAWN, "reveal"],
  [2, "hidden", "-v", "Active|1", "", "In Progress", "Voting Deadline", MISSED, "", "voted"],
  [2, "hidden", "cv", DUE, "reveal", "Vote Pending", "Reveal Deadline", "", DRAWN, "reveal"],
  [2, "hidden", "-cv", DUE, "reveal", "Vote Pending", "Reveal Deadline", DRAWN, DRAWN, "reveal"],

  [3, "open", "", "Active|1", "", "In Progress", "", "", "", "ended-not-drawn"],
  [3, "open", "-", "Active|1", "", "In Progress", "Appeal Deadline", MISSED, "", "ended-not-cast"],
  [3, "open", "v", "Active|1", "", "In Progress", "Appeal Deadline", "", "", "ended-voted"],
  [3, "hidden", "-", "Active|1", "", "In Progress", "Appeal Deadline", MISSED, "", "ended-not-committed"],
  [3, "hidden", "c", "Active|1", "", "In Progress", "Appeal Deadline", "", "", "ended-not-revealed"],
  [3, "hidden", "v", "Active|1", "", "In Progress", "Appeal Deadline", "", "", "ended-voted"],

  [4, "open", "", "Closed|1", "", "Closed", "", "", "", "ended-not-drawn"],
  [4, "open", "-", "Closed|1", "", "Closed", "", MISSED, "", "ended-not-cast"],
  [4, "open", "v", "Closed|1", "", "Closed", "", "", "", "ended-voted"],
  [4, "hidden", "-", "Closed|1", "", "Closed", "", MISSED, "", "ended-not-committed"],
  [4, "hidden", "c", "Closed|1", "", "Closed", "", "", "", "ended-not-revealed"],
  [4, "hidden", "v", "Closed|1", "", "Closed", "", "", "", "ended-voted"],
];

it.each(ROWS)(
  "period %s, %s votes, seats '%s': the lists and the vote card's row agree",
  async (period, court, kinds, ...expected) => {
    expect(await told(period, court, kinds)).toEqual(expected);
  },
);

const HOUR = 3_600;

/** The times that `place` tells, each with the deadline itself, on the chain's clock, for machines and on hover. */
const times = (place: HTMLElement, deadline: number) =>
  within(place)
    .queryAllByRole("time")
    .map((time) => {
      const date = new Date(deadline * 1000);
      expect(time.getAttribute("datetime")).toBe(date.toISOString());
      expect(time.getAttribute("title")).toBe(date.toLocaleString("en", { dateStyle: "full", timeStyle: "medium" }));
      return time.textContent;
    });

// The vote period lasts 3 hours.
it.each([
  ["3 hours fast", 3 * HOUR],
  ["3 hours slow", -3 * HOUR],
])("on a device %s Home and My Cases tell the time left by the chain's clock", async (_device, skew) => {
  vi.setSystemTime((timeOf(HEAD) + skew) * 1000);
  for (const [seconds, onHome, onMyCases] of [
    [600, ["in 2 hours"], ["in 2 hours"]],
    [4 * HOUR, [], ["1 hour ago"]],
  ] as const) {
    const { go } = await open(chainWith(2, "open", "-", seconds));
    const deadline = timeOf(HEAD) - seconds + 3 * HOUR;
    expect(text("Cases")).toContain("Vote Pending|1");
    expect(times(card("Cases"), deadline)).toEqual(onHome);
    await go("/100/cases");
    await press("tab", "Vote Pending");
    expect(times(panel(), deadline)).toEqual(onMyCases);
    cleanup();
  }
  // In the last minute, 55 seconds from the end, it goes on between two reads.
  await open(chainWith(2, "open", "-", 3 * HOUR - 55));
  expect(text("Cases")).toMatch(/in 54 seconds$/);
  await pass(10_000);
  expect(text("Cases")).toMatch(/in 44 seconds$/);
  // Once it is over, the case still waits for the vote, and no deadline is ahead.
  await pass(50_000);
  expect(text("Cases")).toBe("1|Cases|1|Vote Pending|1|Active|0|Closed|0");
});

it("Home and My Cases give no time back when the node falls 3 minutes behind between two reads", async () => {
  // The vote period ends in 10 minutes.
  const opened = chainWith(2, "open", "-", 3 * HOUR - 600);
  const { go } = await open(opened);
  expect(text("Cases")).toMatch(/in 9 minutes$/);
  await pass(180_000);
  opened.chain.latest = HEAD + 60 / SECONDS_PER_BLOCK;
  await pass(60_000);
  expect(text("Cases")).toMatch(/in 5 minutes$/);
  await go("/100/cases");
  await press("tab", "Vote Pending");
  expect(times(panel(), timeOf(HEAD) + 600)).toEqual(["in 5 minutes"]);
});

it("Home tells the next deadline by the device's clock while the chain's latest block cannot be read", async () => {
  // The vote period ends in 55 seconds.
  const opened = chainWith(2, "open", "-", 3 * HOUR - 55);
  opened.chain.override = (method, [block]) => {
    if (method === "eth_getBlockByNumber" && block === "latest") throw new Error("down");
    return undefined;
  };
  await open(opened);
  expect(times(card("Cases"), timeOf(HEAD) + 55)).toEqual(["in 54 seconds"]);
  // Once it is over, the case still waits for the vote, and no deadline is ahead.
  await pass(60_000);
  expect(text("Cases")).toBe("1|Cases|1|Vote Pending|1|Active|0|Closed|0");
});

it.each([
  [1, 100],
  [100, 1],
] as const)("chains %i and %i, with clocks 5 hours apart, each tell the time by their own", async (onTime, ahead) => {
  // The device goes by the clock of the first. On the second the period ended an hour ago.
  const later = HEAD + (5 * HOUR) / SECONDS_PER_BLOCK;
  const first = chainWith(2, "open", "-", 600, onTime);
  const second = chainWith(2, "open", "-", 4 * HOUR, ahead, later);
  type Transport = NonNullable<CourtConfig["transport"]>;
  const transport: Transport = (url, id) => ((id === ahead ? second : first).config.transport as Transport)(url, id);
  const { go, wallet } = await open({ ...first, config: { ...first.config, transport } }, `/${ahead}/cases`);
  const visit = async (chainId: 1 | 100, page: "home" | "cases") => {
    act(() => wallet.changeChain(chainId));
    await go(page === "home" ? `/${chainId}/` : `/${chainId}/cases?tab=vote-pending`);
    const deadline = chainId === ahead ? timeOf(later) - HOUR : timeOf(HEAD) - 600 + 3 * HOUR;
    return times(page === "home" ? card("Cases") : panel(), deadline);
  };
  expect(await visit(ahead, "cases")).toEqual(["1 hour ago"]);
  expect(await visit(onTime, "cases")).toEqual(["in 2 hours"]);
  expect(await visit(ahead, "home")).toEqual([]);
  expect(text("Cases")).toContain("Vote Pending|1");
  expect(await visit(onTime, "home")).toEqual(["in 2 hours"]);
  expect(await visit(ahead, "cases")).toEqual(["1 hour ago"]);
});
