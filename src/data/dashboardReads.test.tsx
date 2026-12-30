import { onlineManager } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { numberToHex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ApyResult, CaseFileLoad, CaseResult, CourtChainId, OngoingCard } from "../core/index.ts";
import {
  ARBITRABLE,
  courtAnswers,
  disputeAnswers,
  drawRowsOf,
  SOME_COMMIT,
  type DisputeModel,
  type SeatModel,
} from "../core/testing/dashboard-fixture.ts";
import { disputeLog, metaEvidenceLog } from "../core/testing/log-fixture.ts";
import { addresses } from "../core/testing/rpc-fixture.ts";
import {
  A,
  B,
  GATEWAY,
  hold,
  LENGTHS,
  loaded,
  model,
  pass,
  SERVICE,
  SUBGRAPH,
  titled,
  world,
} from "../test/case/caseWorld.ts";
import { deferred } from "../test/deferred.ts";
import { createChainClock } from "./chainClock.ts";
import type { DashboardCases, DashboardRead } from "./dashboardReads.ts";
import { createQueryClient, QueryProvider } from "./queryClient.tsx";
import type { Services } from "./services.ts";
import { ServicesProvider } from "./ServicesProvider.tsx";

const core = vi.hoisted(() => ({
  readApy: vi.fn<(config: unknown, chainId: unknown) => Promise<ApyResult>>(),
  loadCaseFile: vi.fn(),
  realLoadCaseFile: undefined as unknown as (...input: never[]) => Promise<CaseFileLoad>,
}));

vi.mock("../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../core/index.ts")>();
  core.realLoadCaseFile = original.loadCaseFile;
  return { ...original, readApy: core.readApy, loadCaseFile: core.loadCaseFile };
});

const { useApy, useCases, useCaseTitle, useMyCases, useRewards, useVotingPerformance } =
  await import("./dashboardReads.ts");
const { useNotifications } = await import("./notificationReads.ts");
const { courtConfig } = await import("../env.ts");

const TITLE = "It could not load.";
const SECOND = 1_000;
const START = 1_800_000_000_000;

interface Subject {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}` | undefined;
}
const FIRST: Subject = { chainId: 1, account: A };
const GNOSIS: Subject = { chainId: 100, account: A };

/** The dashboard session, each read answered by the test. */
const dashboard = {
  readCasesCard: vi.fn(),
  readOngoingCases: vi.fn(),
  readCaseResults: vi.fn(),
  readRewards: vi.fn(),
  readVotingPerformance: vi.fn(),
};
const readNotifications = vi.fn();
const config = {};
const caseFile = {};
const runScript = () => undefined;

const counts = (nextDeadlineMs: number | null = null, total = 3) => ({
  status: "ok",
  listedSeats: total,
  card: { total, votePending: 1, active: 1, closed: 1, nextDeadlineMs },
});
const list = (openCount = 2) => ({ status: "ok", openCount, cards: [] });
/** A case whose period ends at `deadlineMs`; undefined when the juror has no seat in its current round. */
const drawn = (disputeId: bigint, deadlineMs: number | null | undefined): CaseResult => ({
  disputeId,
  period: 0,
  group: "active",
  dispute: { arbitrated: ARBITRABLE, ruled: false },
  step: deadlineMs === undefined ? null : { round: 0n, hiddenVotes: false, deadlineMs },
  figures: { kind: "estimate", coherenceReward: 1n, atStake: 2n },
});
const results = (cases: readonly CaseResult[], listedSeats = 3) => ({ status: "ok", listedSeats, cases });
const card = ({ chainId, account }: Subject, changes: Partial<OngoingCard> = {}): OngoingCard => ({
  chainId,
  account: account ?? A,
  disputeId: 7n,
  period: 0,
  stage: "pending",
  action: null,
  deadlineMs: null,
  dispute: { arbitrated: ARBITRABLE, ruled: false },
  ...changes,
});
/** An ended load of no notification. */
const NOTIFIED = { status: "ok", rows: [], unread: 0 };

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  for (const read of [...Object.values(dashboard), readNotifications, core.readApy, core.loadCaseFile])
    read.mockReset();
  dashboard.readCasesCard.mockResolvedValue(counts());
  dashboard.readOngoingCases.mockResolvedValue(list());
});

/** Leaves the tab, or comes back to it. */
function hide(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
  act(() => void window.dispatchEvent(new Event("visibilitychange")));
}

/** The browser loses its connection, or gets it back. */
const online = (is: boolean) => act(() => onlineManager.setOnline(is));

afterEach(() => {
  hide(false);
  online(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The clock of chains that go by the device's, just read. */
const RIGHT_CLOCK = { ...createChainClock(), isRecent: () => true };

/**
 * A place of the page that shows one read, for a subject the test changes; `undefined` leaves the page. `chain`: the
 * chain's node and its clock; by default no node answers and the clock is right.
 */
function show<T>(
  use: (subject: Subject) => DashboardRead<T>,
  subject: Subject,
  chain: Pick<Services, "config" | "clock"> = { config: config as Services["config"], clock: RIGHT_CLOCK },
) {
  const client = createQueryClient();
  const services = {
    dashboard,
    notifications: { readNotifications },
    caseFile,
    runScript,
    config: chain.config,
    clock: chain.clock,
  } as unknown as Services;
  let shown: DashboardRead<T> | undefined;
  function Place({ at }: { readonly at: Subject }) {
    shown = use(at);
    return null;
  }
  const tree = (at: Subject | undefined) => (
    <QueryProvider client={client}>
      <ServicesProvider services={services}>{at === undefined ? null : <Place at={at} />}</ServicesProvider>
    </QueryProvider>
  );
  const view = render(tree(subject));
  return {
    /** What the place shows now, without the parts that never change. */
    state() {
      const { isPending, isError, data, retrying } = shown as DashboardRead<T>;
      return { isPending, isError, data, retrying };
    },
    retry: () => act(() => shown?.onRetry()),
    go: (next: Subject | undefined) => view.rerender(tree(next)),
    unmount: view.unmount,
  };
}

const FAILED = [{ status: "error", kind: "read-failed" }, { status: "superseded" }, new Error("down")];

const LOADING = { isPending: true, isError: false, data: undefined, retrying: true };
const FAILURE = { isPending: false, isError: true, data: undefined };

const REWARDS = { status: "ok", eth: 1n, pnk: -5n, shifts: 1 };
const PERFORMANCE = { status: "ok", percent: 60, countedRounds: 3 };
const APY = { status: "ok", chainId: 1, percent: 8.857 };

const subjectOf = ({ chainId, account }: Subject) => [chainId, account];

/** Each read of the page: its hook, the call of core's the test answers, and what the hook gives for the answer. */
const READS: readonly {
  readonly name: string;
  readonly use: (subject: Subject) => DashboardRead<unknown>;
  readonly read: Mock;
  /** What the call names of a subject. */
  readonly asked: (subject: Subject) => readonly unknown[];
  readonly failures: readonly unknown[];
  readonly answer: unknown;
  readonly given: unknown;
  /** What the next read answers, given as it is; by default the same again. */
  readonly next?: unknown;
}[] = [
  {
    name: "the cases, by their counts",
    use: (subject) => useCases(subject, TITLE),
    read: dashboard.readCasesCard,
    asked: subjectOf,
    failures: FAILED,
    answer: counts(null, 5),
    given: { card: counts(null, 5).card, listedSeats: 5, ongoing: list() },
  },
  {
    name: "the cases, by the open ones",
    use: (subject) => useCases(subject, TITLE),
    read: dashboard.readOngoingCases,
    asked: subjectOf,
    failures: FAILED,
    answer: list(1),
    given: { card: counts().card, listedSeats: 3, ongoing: list(1) },
  },
  {
    name: "the cases, each with its figures",
    use: (subject) => useMyCases(subject, TITLE),
    read: dashboard.readCaseResults,
    asked: subjectOf,
    failures: [...FAILED, { status: "error", kind: "inconsistent" }, { status: "error", kind: "not-configured" }],
    answer: results([drawn(9n, START + SECOND)]),
    given: { cases: [drawn(9n, START + SECOND)], listedSeats: 3, nextDeadlineMs: START + SECOND },
  },
  {
    name: "the rewards",
    use: (subject) => useRewards(subject, TITLE),
    read: dashboard.readRewards,
    asked: subjectOf,
    failures: FAILED,
    answer: REWARDS,
    given: REWARDS,
    next: { ...REWARDS, eth: 2n },
  },
  {
    name: "the voting performance",
    use: (subject) => useVotingPerformance(subject, TITLE),
    read: dashboard.readVotingPerformance,
    asked: subjectOf,
    failures: FAILED,
    answer: PERFORMANCE,
    given: PERFORMANCE,
  },
  {
    name: "the notifications",
    use: (subject) => useNotifications(subject, "draw", 2, TITLE),
    read: readNotifications,
    asked: (subject) => [
      ...subjectOf(subject),
      { signal: expect.any(AbortSignal) as unknown, filter: "draw", pages: 2 },
    ],
    failures: [
      { status: "error", kind: "invalid-request" },
      { status: "superseded" },
      { status: "cancelled" },
      new Error("down"),
    ],
    answer: NOTIFIED,
    given: NOTIFIED,
  },
  {
    name: "a case's title",
    use: (subject) => useCaseTitle(card(subject), TITLE),
    read: core.loadCaseFile,
    asked: ({ chainId }) => [
      config,
      caseFile,
      { chainId, disputeId: 7n, dispute: { arbitrated: ARBITRABLE, ruled: false }, context: "card" },
    ],
    failures: [
      titled("The notice", { fallback: "retry-window" }),
      titled("The notice", { status: "unverifiable", fallback: "schema" }),
      new Error("down"),
    ],
    answer: titled("T"),
    given: { title: "T", category: "", flagged: false, unchecked: false },
  },
  {
    name: "the APY",
    use: ({ chainId }) => useApy(chainId, TITLE),
    read: core.readApy,
    asked: ({ chainId }) => [courtConfig, chainId],
    failures: [{ status: "unavailable", chainId: 1, reason: "read-failed" }, new Error("down")],
    answer: APY,
    given: APY,
  },
];

it.each(READS)(
  "$name: loads, says a first failure and keeps saying it while it reads again, then shows the answer",
  async ({ use, read, failures, answer, given }) => {
    for (const failure of failures) {
      const calls = hold(read);
      const place = show(use, FIRST);
      expect(place.state()).toEqual(LOADING);
      await calls.answer(0, failure);
      expect(place.state()).toEqual({ ...FAILURE, retrying: false });
      place.retry();
      await pass(0);
      expect(calls.count()).toBe(2);
      expect(place.state()).toEqual({ ...FAILURE, retrying: true });
      await calls.answer(1, answer);
      expect(place.state()).toEqual({ isPending: false, isError: false, data: given, retrying: false });
      place.unmount();
    }
  },
);

it.each(READS)(
  "$name: asks core for the chain and the account shown, after each change too",
  ({ use, read, asked }) => {
    hold(read);
    const place = show(use, FIRST);
    for (const subject of [FIRST, { chainId: 100, account: A }, { chainId: 100, account: B }] as const) {
      place.go(subject);
      expect(read).toHaveBeenLastCalledWith(...asked(subject));
    }
  },
);

it.each(READS)(
  "$name: without a connection failed, also over the answer it holds, and runs by itself once there is one",
  async ({ use, read, answer, given, next }) => {
    const calls = hold(read);
    online(false);
    const place = show(use, FIRST);
    await pass(0);
    expect(place.state()).toEqual({ ...FAILURE, retrying: false });
    expect(calls.count()).toBe(0);
    online(true);
    await pass(0);
    expect(place.state()).toEqual(LOADING);
    await calls.answer(0, answer);
    online(false);
    place.retry();
    await pass(0);
    expect(place.state()).toEqual({ isPending: false, isError: true, data: given, retrying: false });
    expect(calls.count()).toBe(1);
    online(true);
    await pass(0);
    expect(calls.count()).toBe(2);
    await calls.answer(1, next ?? answer);
    expect(place.state()).toEqual({ isPending: false, isError: false, data: next ?? given, retrying: false });
  },
);

/** Records when each read of `read` started, in ms after the page opened; `answer` gives the n-th answer (from 1). */
function clocked(read: Mock, answer: (n: number) => unknown) {
  const starts: number[] = [];
  read.mockImplementation(async () => {
    starts.push(Date.now() - START);
    return answer(starts.length);
  });
  return starts;
}

/** Lets `seconds` pass, second by second. */
async function wait(seconds: number, each?: (second: number) => void) {
  for (let second = 1; second <= seconds; second++) {
    await act(() => vi.advanceTimersByTimeAsync(SECOND));
    each?.(second);
  }
}

describe("a read that follows the chain", () => {
  it.each([
    ["the cases", (s: Subject) => useCases(s, TITLE), dashboard.readCasesCard, counts()],
    [
      "the cases with their figures",
      (s: Subject) => useMyCases(s, TITLE),
      dashboard.readCaseResults,
      results([drawn(9n, undefined)]),
    ],
    ["the rewards", (s: Subject) => useRewards(s, TITLE), dashboard.readRewards, REWARDS],
    [
      "the voting performance",
      (s: Subject) => useVotingPerformance(s, TITLE),
      dashboard.readVotingPerformance,
      PERFORMANCE,
    ],
    ["the notifications", (s: Subject) => useNotifications(s, "all", 1, TITLE), readNotifications, NOTIFIED],
  ] as const)(
    "%s are not read while the tab is hidden nor on a return within a minute, and at once on one after it",
    async (_name, use, read, answer) => {
      const starts = clocked(read, () => answer);
      show<unknown>(use, FIRST);
      await wait(25);
      hide(true);
      await wait(10);
      hide(false);
      await wait(1);
      hide(true);
      await wait(189);
      expect(starts).toEqual([0]);
      hide(false);
      await wait(61);
      expect(starts).toEqual([0, 225_000, 285_000]);
    },
  );

  // The timing is one rule for all of them.
  const open = () => show((subject) => useRewards(subject, TITLE), FIRST);

  it("is read each minute after the last read ended, also with re-renders", async () => {
    const starts = clocked(
      dashboard.readRewards,
      () => new Promise((done) => setTimeout(() => done(REWARDS), 5 * SECOND)),
    );
    const place = open();
    await wait(140, (second) => {
      if (second % 7 === 0) place.go({ ...FIRST });
    });
    expect(starts).toEqual([0, 65_000, 130_000]);
  });

  it("is not read on a return after 10 seconds", async () => {
    const starts = clocked(dashboard.readRewards, () => REWARDS);
    open();
    await wait(25);
    hide(true);
    await wait(10);
    hide(false);
    await wait(24);
    expect(starts).toEqual([0]);
    await wait(1);
    expect(starts).toEqual([0, 60_000]);
  });

  it("is read at once on a return after a minute also when it only failed so far", async () => {
    const starts = clocked(dashboard.readRewards, (n) => (n === 1 ? FAILED[0] : REWARDS));
    const place = open();
    await wait(25);
    hide(true);
    await wait(60);
    expect(place.state()).toMatchObject(FAILURE);
    hide(false);
    await pass(0);
    expect(starts).toEqual([0, 85_000]);
    expect(place.state()).toMatchObject({ isPending: false, isError: false });
  });

  it("is read each time the page opens, the last answer shown meanwhile", async () => {
    const starts = clocked(dashboard.readRewards, () => REWARDS);
    const place = open();
    await wait(3);
    place.go(undefined);
    await wait(4);
    place.go(FIRST);
    expect(place.state()).toMatchObject({ isPending: false, retrying: true });
    await wait(1);
    expect(starts).toEqual([0, 7_000]);
  });

  it("is read again each minute after a first failure", async () => {
    const starts = clocked(dashboard.readRewards, () => FAILED[0]);
    const place = open();
    await wait(121, (second) => {
      if (second % 7 === 0) place.go({ ...FIRST });
      expect(place.state()).toMatchObject(FAILURE);
    });
    expect(starts).toEqual([0, 60_000, 120_000]);
  });

  describe("the cases, with the next voting deadline", () => {
    const deadlineIn = (seconds: number) => counts(START + seconds * SECOND);
    const open = () => show((subject) => useCases(subject, TITLE), FIRST);

    it("are read each minute until it is less than a minute away, also with re-renders", async () => {
      const starts = clocked(dashboard.readCasesCard, () => deadlineIn(90));
      const place = open();
      await wait(155, (second) => {
        if (second % 7 === 0) place.go({ ...FIRST });
      });
      expect(starts).toEqual([0, 60_000, 90_000, 150_000]);
    });

    it("are read at once on a return after it passed", async () => {
      const starts = clocked(dashboard.readCasesCard, () => deadlineIn(30));
      open();
      await wait(25);
      hide(true);
      await wait(10);
      hide(false);
      await wait(61);
      expect(starts).toEqual([0, 35_000, 95_000]);
    });

    it("are read when it passes also after a failed read", async () => {
      const starts = clocked(dashboard.readCasesCard, (n) => (n === 2 ? FAILED[0] : deadlineIn(90)));
      open();
      await wait(155);
      expect(starts).toEqual([0, 60_000, 90_000, 150_000]);
    });

    it("are read a minute after a read that it passed during", async () => {
      const starts = clocked(dashboard.readCasesCard, (n) =>
        n === 1 ? deadlineIn(62) : new Promise((done) => setTimeout(() => done(deadlineIn(62)), 5 * SECOND)),
      );
      open();
      await wait(130);
      expect(starts).toEqual([0, 60_000, 125_000]);
    });
  });
});

describe("the cases with their figures", () => {
  const open = () => show((subject) => useMyCases(subject, TITLE), FIRST);

  it("are read at each deadline that is still ahead, whatever other cases are past theirs or have none", async () => {
    const at = (seconds: number) => START + seconds * SECOND;
    const cases = [at(-3600), at(45), undefined, at(30), null, at(400)].map((end, n) => drawn(BigInt(n), end));
    const starts = clocked(dashboard.readCaseResults, () => results(cases));
    open();
    await wait(110);
    expect(starts).toEqual([0, 30_000, 45_000, 105_000]);
  });

  it("stay as they were when a later answer lists fewer seats, and that read has failed", async () => {
    const place = open();
    const answer = async (cases: readonly CaseResult[], listedSeats: number) => {
      dashboard.readCaseResults.mockResolvedValue(results(cases, listedSeats));
      await pass(60 * SECOND);
      return [place.state().isError, place.state().data?.cases.map(({ disputeId }) => disputeId)];
    };
    expect(await answer([drawn(7n, null)], 3)).toEqual([false, [7n]]);
    expect(await answer([drawn(8n, null)], 2)).toEqual([true, [7n]]);
    expect(await answer([drawn(8n, null)], 3)).toEqual([false, [8n]]);
    expect(await answer([drawn(7n, null), drawn(8n, null)], 4)).toEqual([false, [7n, 8n]]);
  });

  it("are not read for the zero address, which no wallet signs for", async () => {
    const place = show((subject) => useMyCases(subject, TITLE), { chainId: 1, account: `0x${"0".repeat(40)}` });
    await pass(0);
    expect(dashboard.readCaseResults).not.toHaveBeenCalled();
    expect(place.state().isPending).toBe(true);
  });

  it("and those of the home page keep an answer each", async () => {
    dashboard.readCaseResults.mockResolvedValue(results([drawn(7n, null)]));
    let home: DashboardRead<DashboardCases> | undefined;
    const place = show((subject) => {
      home = useCases(subject, TITLE);
      return useMyCases(subject, TITLE);
    }, FIRST);
    await pass(0);
    expect(home?.data).toEqual({ card: counts().card, listedSeats: 3, ongoing: list() });
    expect(place.state().data).toEqual({ cases: [drawn(7n, null)], listedSeats: 3, nextDeadlineMs: Infinity });
  });
});

describe("the lists of cases on a device whose clock is wrong", () => {
  const HOUR = 3_600 * SECOND;
  const BLOCK = "eth_getBlockByNumber";
  const CASES = (subject: Subject) => useCases(subject, TITLE);
  const MY_CASES = (subject: Subject) => useMyCases(subject, TITLE);

  /** A chain whose latest block is of this second, seen from a device whose clock is `skew` ms ahead. */
  function chainBehind(skew: number) {
    const w = world([]);
    w.node.latest = () => {
      const seconds = Math.floor((Date.now() - skew) / SECOND);
      return { number: BigInt(seconds), timestamp: seconds };
    };
    return { ...w, chain: { config: w.services.config, clock: createChainClock() } };
  }

  it.each([
    ["3 hours fast", 3 * HOUR, FIRST],
    ["3 hours slow", -3 * HOUR, FIRST],
    ["3 hours slow, on Gnosis,", -3 * HOUR, GNOSIS],
  ])("%s are read again when a deadline comes on the chain, whatever deadline it has passed", async (...row) => {
    const [, skew, subject] = row;
    const onChain = (seconds: number) => START - skew + seconds * SECOND;
    const home = clocked(dashboard.readCasesCard, () => counts(onChain(30)));
    const mine = clocked(dashboard.readCaseResults, () =>
      results([onChain(-3_600), onChain(40), onChain(7_200)].map((end, n) => drawn(BigInt(n), end))),
    );
    show<unknown>(CASES, subject, chainBehind(skew).chain);
    show<unknown>(MY_CASES, subject, chainBehind(skew).chain);
    await wait(110);
    expect(home).toEqual([0, 30_000, 90_000]);
    expect(mine).toEqual([0, 40_000, 100_000]);
  });

  it("ask the chain for its time once a read at most, and not within a minute of its last block", async () => {
    const { chain, counts: sent } = chainBehind(0);
    show<unknown>(CASES, FIRST, chain);
    await pass(0);
    expect(sent().blocks).toBe(1);
    await wait(25);
    show<unknown>(MY_CASES, FIRST, chain);
    await wait(30);
    expect(dashboard.readCaseResults).toHaveBeenCalledTimes(1);
    expect(sent().blocks).toBe(1);
    await wait(35);
    expect(dashboard.readCasesCard).toHaveBeenCalledTimes(2);
    expect(dashboard.readCaseResults).toHaveBeenCalledTimes(2);
    expect(sent().blocks).toBe(2);
  });

  it("are asked of core once the chain has told its time, by which core finds the next deadline", async () => {
    const { chain, node } = chainBehind(0);
    const block = deferred<undefined>();
    node.before = ({ method }) => (method === BLOCK ? block.promise : undefined);
    const place = show<unknown>(CASES, FIRST, chain);
    await pass(5 * SECOND);
    expect(dashboard.readCasesCard).not.toHaveBeenCalled();
    expect(place.state()).toEqual(LOADING);
    block.resolve(undefined);
    await pass(0);
    expect(dashboard.readCasesCard).toHaveBeenCalledTimes(1);
    expect(place.state()).toMatchObject({ isPending: false, isError: false });
  });

  it("go by the device's clock while the chain's time cannot be read, and then by the last one read", async () => {
    const { chain, node } = chainBehind(3 * HOUR);
    const down = () => {
      throw new Error("down");
    };
    node.before = ({ method }) => (method === BLOCK ? down() : undefined);
    let deadline = START + 30 * SECOND;
    const starts = clocked(dashboard.readCasesCard, () => counts(deadline));
    const place = show<unknown>(CASES, FIRST, chain);
    await wait(31);
    expect(starts).toEqual([0, 30_000]);
    expect(place.state()).toMatchObject({ isPending: false, isError: false });
    node.before = undefined;
    await wait(60);
    node.before = ({ method }) => (method === BLOCK ? down() : undefined);
    deadline = START - 3 * HOUR + 170 * SECOND;
    await wait(90);
    expect(starts).toEqual([0, 30_000, 90_000, 150_000, 170_000]);
    expect(place.state()).toMatchObject({ isPending: false, isError: false });
  });

  const blockAnswer = (result: object | null) => Response.json({ jsonrpc: "2.0", id: 1, result });
  it.each<[string, (init: RequestInit) => Response | Promise<Response>, number]>([
    ["is down", () => new Response("", { status: 503 }), 0],
    ["asks to wait", () => new Response("", { status: 429, headers: { "Retry-After": "30" } }), 0],
    [
      "does not answer in 10 seconds",
      ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason as Error))),
      10_000,
    ],
    ["answers no block", () => blockAnswer(null), 0],
    [
      "answers a block without its number",
      () => blockAnswer({ number: "", timestamp: numberToHex(START / SECOND) }),
      0,
    ],
    ["answers a block without its time", () => blockAnswer({ number: "0x1", timestamp: "" }), 0],
  ])("ask once for the chain's time when the node %s, and go by the device's clock", async (_name, answer, after) => {
    const asked = vi.fn((...[, init]: [url: string, init: RequestInit]) => Promise.resolve(answer(init)));
    vi.stubGlobal("fetch", asked);
    const node = { rpcUrls: { 1: "https://rpc.invalid/1" }, contracts: {} };
    const starts = clocked(dashboard.readCasesCard, () => counts(START + 50 * SECOND));
    const place = show<unknown>(CASES, FIRST, { config: node, clock: createChainClock() });
    await wait(40);
    expect(asked.mock.calls.map(([, { body }]) => JSON.parse(String(body)) as unknown)).toEqual([
      expect.objectContaining({ method: BLOCK, params: ["latest", false] }),
    ]);
    expect(starts).toEqual([after]);
    expect(place.state()).toMatchObject({ isPending: false, isError: false });
    await wait(10);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("are not asked of core for an account left while the chain's time was read", async () => {
    const { chain, node } = chainBehind(0);
    const block = deferred<undefined>();
    node.before = ({ method }) => (method === BLOCK ? block.promise : undefined);
    const place = show<unknown>(MY_CASES, FIRST, chain);
    await pass(0);
    place.go({ chainId: 1, account: B });
    block.resolve(undefined);
    await pass(0);
    expect(dashboard.readCaseResults.mock.calls).toEqual([[1, B]]);
  });
});

describe("the APY", () => {
  it("is read each time the page opens, never by a timer or a return to the tab, the held one shown meanwhile", async () => {
    const starts = clocked(core.readApy, (n) => ({ status: "ok", chainId: 1, percent: n }));
    const place = show(({ chainId }) => useApy(chainId, TITLE), FIRST);
    await wait(200);
    hide(true);
    await wait(100);
    hide(false);
    await wait(100);
    expect(starts).toEqual([0]);
    place.go(undefined);
    await wait(1);
    place.go(FIRST);
    expect(place.state()).toMatchObject({ isPending: false, data: { percent: 1 } });
    await pass(0);
    expect(place.state().data).toMatchObject({ percent: 2 });
    expect(starts).toEqual([0, 401_000]);
  });
});

describe("a case's title", () => {
  const open = () => {
    let changes: Partial<OngoingCard> = {};
    const place = show((subject) => useCaseTitle(card(subject, changes), TITLE), FIRST);
    return {
      ...place,
      /** The next list holds the case with these facts. */
      list(next: Partial<OngoingCard>) {
        changes = next;
        place.go({ ...FIRST });
      },
    };
  };

  it.each([
    ["without the space around it", "\n T ", "T"],
    ["whole at 200 characters", "x".repeat(200), "x".repeat(200)],
    ["cut at 200 when it is longer", "x".repeat(201), `${"x".repeat(200)}…`],
  ])("and its category are the file's %s", async (_name, text, shown) => {
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: { title: text, category: text } }));
    const place = open();
    await pass(0);
    expect(place.state().data).toEqual({ title: shown, category: shown, flagged: false, unchecked: false });
  });

  it.each([
    ["loaded", titled("T"), 1],
    ["missing in its file", titled(undefined), 1],
    ["not checked on the chain", titled("T", { status: "unverifiable" }), 2],
    ["flagged", titled("T", { fallback: "schema" }), 2],
    ["not loaded", titled("T", { fallback: "retry-window" }), 2],
  ] as const)("once %s is read again on the next visit only when that may change it", async (_name, answer, reads) => {
    core.loadCaseFile.mockResolvedValue(answer);
    const place = open();
    await wait(200);
    hide(true);
    await wait(100);
    hide(false);
    await pass(0);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
    place.go(undefined);
    // Longer than a read that no view shows is kept by default.
    await pass(10 * 60 * SECOND);
    place.go(FIRST);
    await pass(0);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(reads);
  });

  it("is not read again for a new deadline, but for the case's ruling", async () => {
    core.loadCaseFile.mockResolvedValue(titled("T"));
    const place = open();
    await pass(0);
    place.list({ period: 2, deadlineMs: START, stage: "voting" });
    await pass(0);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
    place.list({ dispute: { arbitrated: ARBITRABLE, ruled: true } });
    await pass(0);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(2);
  });

  it("is not that of the case with the same number held for another chain", async () => {
    core.loadCaseFile.mockResolvedValue(titled("T"));
    const place = open();
    await pass(0);
    expect(place.state().data).toMatchObject({ title: "T" });
    place.go({ chainId: 100, account: A });
    expect(place.state()).toEqual(LOADING);
  });

  it("is the one held also for another account, unread", async () => {
    core.loadCaseFile.mockResolvedValue(titled("T"));
    const place = open();
    await pass(0);
    place.go({ chainId: 1, account: B });
    expect(place.state()).toMatchObject({ data: { title: "T" }, retrying: false });
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it.each([{ title: 7 }, null])("is left out when the file holds no text for it: %j", async (file) => {
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: file }));
    const place = open();
    await pass(0);
    expect(place.state()).toMatchObject({ isError: false, data: { title: "" } });
  });
});

describe("the titles of the listed cases", () => {
  const known: DisputeModel = model();
  // A case of a shorter period, so it is the more pressing one.
  const fresh: DisputeModel = model({ disputeId: 8n, subcourtID: 3n });
  // The known case in the vote period of its appeal round, where A has two seats and revealed the vote of the first.
  const seats: readonly SeatModel[] = [
    { account: B },
    { account: A, commit: SOME_COMMIT, voted: true, choice: 1n },
    { account: A, commit: SOME_COMMIT },
  ];
  const appealed = (drawn: readonly SeatModel[]) => model({ period: 2, rounds: [...known.rounds, { seats: drawn }] });
  const again = appealed(seats);

  /** A's open cases and their titles, on the real session; `answerFile` ends every read of a case file. */
  function openList({ answerFile = () => Promise.resolve() }: { readonly answerFile?: () => Promise<void> } = {}) {
    vi.setSystemTime(1_700_000_600_000);
    core.loadCaseFile.mockImplementation(core.realLoadCaseFile);
    const uri = ({ disputeId }: DisputeModel) =>
      `/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/${disputeId}.json`;
    const w = world();
    w.node.logs.push(
      ...[known, fresh].flatMap((dispute, n) => [
        metaEvidenceLog({
          emitter: ARBITRABLE,
          metaEvidenceId: BigInt(n),
          uri: uri(dispute),
          block: 100 + n,
          logIndex: 0,
        }),
        disputeLog({
          emitter: ARBITRABLE,
          arbitrator: addresses[1].klerosLiquid,
          disputeId: dispute.disputeId,
          metaEvidenceId: BigInt(n),
          evidenceGroupId: BigInt(n),
          block: 200 + n,
          logIndex: 1,
        }),
      ]),
    );
    const courts = [courtAnswers(1, 2n, true, LENGTHS), courtAnswers(1, 3n, true, [1800, 1800, 1800, 1800])];
    let listed: readonly DisputeModel[];
    /** The chain has the cases `open`; the service that lists the draws has those of `drawn`. */
    const list = (open: readonly DisputeModel[], drawn = open) => {
      listed = drawn;
      w.set(...open.map(disputeAnswers), ...courts);
    };
    list([known]);
    const files: string[] = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === SUBGRAPH) {
        const ofA = String(init?.body).toLowerCase().includes(A.toLowerCase());
        return Response.json({ data: { draws: ofA ? listed.flatMap((dispute) => drawRowsOf(dispute, A)) : [] } });
      }
      const dispute = [known, fresh].find((each) =>
        url.startsWith(SERVICE) ? url.includes(`=${each.disputeId}`) : url === `${GATEWAY}${uri(each)}`,
      );
      if (dispute === undefined) throw new Error("An address the test does not answer");
      if (url.startsWith(SERVICE)) return Response.json({ metaEvidenceUri: uri(dispute) });
      files.push(dispute.disputeId.toString());
      await answerFile();
      return Response.json({
        title: `Title of ${dispute.disputeId}`,
        rulingOptions: { type: "single-select", titles: ["Yes", "No"] },
      });
    });

    const titles: Record<string, string | undefined> = {};
    function Title({ of }: { readonly of: OngoingCard }) {
      const { data, isError } = useCaseTitle(of, TITLE);
      titles[of.disputeId.toString()] = isError ? "failed" : data?.title;
      return null;
    }
    let cases: DashboardRead<DashboardCases> | undefined;
    function List({ subject }: { readonly subject: Subject }) {
      cases = useCases(subject, TITLE);
      return cases.data?.ongoing.cards.map((each) => <Title key={each.disputeId.toString()} of={each} />);
    }
    const tree = (subject: Subject | undefined) => (
      <QueryProvider client={w.client}>
        <ServicesProvider services={w.services}>{subject && <List subject={subject} />}</ServicesProvider>
      </QueryProvider>
    );
    const view = render(tree(FIRST));
    return {
      list,
      files,
      titles,
      cases: () => cases,
      order: () => cases?.data?.ongoing.cards.map(({ disputeId }) => disputeId.toString()),
      go: (subject: Subject | undefined) => view.rerender(tree(subject)),
    };
  }

  it("load for a new case at the first place, and the known case after it keeps its title unread", async () => {
    const page = openList();
    await pass(10 * SECOND);
    expect(page.order()).toEqual(["7"]);
    expect(page.titles).toEqual({ 7: "Title of 7" });

    page.list([known, fresh]);
    await pass(70 * SECOND);
    expect(page.order()).toEqual(["8", "7"]);
    expect(page.titles).toEqual({ 7: "Title of 7", 8: "Title of 8" });
    expect(page.files).toEqual(["7", "8"]);
  });

  it.each([
    ["one of them", [again]],
    ["the seats in a case's appeal round", [known, fresh]],
    ["one of the two seats in that round, whose vote is still due", [appealed(seats.slice(0, 2)), fresh]],
  ])("stay with their cases when a later answer lacks %s, and that read has failed", async (_name, drawn) => {
    const page = openList();
    page.list([again, fresh]);
    await pass(70 * SECOND);
    const whole = page.cases()?.data;
    expect(whole?.ongoing.cards[0]).toMatchObject({ disputeId: 7n, stage: "voting", action: "reveal" });
    page.list([again, fresh], drawn);
    await pass(60 * SECOND);
    expect(page.cases()).toMatchObject({ isError: true, data: whole });
    expect(page.titles).toEqual({ 7: "Title of 7", 8: "Title of 8" });
    page.list([again, fresh]);
    await pass(60 * SECOND);
    expect(page.cases()?.isError).toBe(false);
  });

  it("load after a change to another account and back that left one of them unread", async () => {
    const first = deferred<undefined>();
    const page = openList({ answerFile: () => first.promise });
    await pass(10 * SECOND);
    expect(page.order()).toEqual(["7"]);
    expect(page.titles).toEqual({ 7: undefined });
    page.go({ chainId: 1, account: B });
    await pass(10 * SECOND);
    expect(page.order()).toEqual([]);
    first.resolve(undefined);
    page.go(FIRST);
    expect(page.order()).toEqual(["7"]);
    await pass(10 * SECOND);
    expect(page.titles).toEqual({ 7: "Title of 7" });
  });
});
