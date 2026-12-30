import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, CaseFileRequest, CourtChainId } from "../core/index.ts";
import {
  ARBITRABLE,
  courtAnswers,
  disputeAnswers,
  E18,
  serveSubgraph,
  shiftRow,
} from "../core/testing/dashboard-fixture.ts";
import { serveHttp } from "../core/testing/http-fixture.ts";
import { addresses, calldata, MULTICALL3, words, type Answer } from "../core/testing/rpc-fixture.ts";
import { runScript } from "../runner/index.ts";
import {
  A,
  at,
  B,
  calls,
  CASE,
  disputeZeros,
  FIRST,
  GATEWAY,
  HOUR,
  LENGTHS,
  living,
  loaded,
  MINUTE,
  model,
  OPENED,
  pass,
  PERIOD_END,
  SERVICE,
  world,
  ZERO,
} from "../test/case/caseWorld.ts";
import { deferred } from "../test/deferred.ts";
import type { CaseFileOutcome, CaseSnapshot } from "./caseReads.ts";
import { QueryProvider } from "./queryClient.tsx";
import { ServicesProvider } from "./ServicesProvider.tsx";

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<(config: unknown, session: unknown, request: CaseFileRequest) => Promise<CaseFileLoad>>(),
  realLoadCaseFile: undefined as unknown as (
    config: unknown,
    session: unknown,
    request: CaseFileRequest,
  ) => Promise<CaseFileLoad>,
}));

vi.mock("../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../core/index.ts")>();
  core.realLoadCaseFile = original.loadCaseFile as typeof core.realLoadCaseFile;
  return { ...original, loadCaseFile: core.loadCaseFile };
});

const {
  caseAnswerOptions,
  useCase,
  useCaseFigure,
  useCaseFile,
  useCasePeriods,
  useCaseRounds,
  useCourtPath,
  useCaseElsewhere,
} = await import("./caseReads.ts");

const TITLE = "Case 7 could not load.";

/** What each hook gives, as the page and its parts got it on their last render. */
interface Shown {
  case: ReturnType<typeof useCase>;
  other: ReturnType<typeof useCaseElsewhere>;
  rounds: ReturnType<typeof useCaseRounds>;
  periods: ReturnType<typeof useCasePeriods>;
  path: ReturnType<typeof useCourtPath>;
  figure: ReturnType<typeof useCaseFigure>;
  file: ReturnType<typeof useCaseFile>;
}
type Report = <K extends keyof Shown>(name: K, value: Shown[K]) => void;

interface Opened {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  readonly account?: `0x${string}`;
}

/** A case page's reads: the case, then what depends on it, or the other chain's when there is no such case. */
function CasePage({ chainId, disputeId, account, report }: Opened & { readonly report: Report }) {
  const view = useCase({ chainId, account }, disputeId, TITLE);
  report("case", view);
  if (view.data === undefined) return null;
  if (view.data.dispute === undefined) return <Missing chainId={chainId} disputeId={disputeId} report={report} />;
  return <Found snapshot={view.data} isCurrent={view.isCurrent} account={account} report={report} />;
}

function Missing({ chainId, disputeId, report }: Opened & { readonly report: Report }) {
  report("other", useCaseElsewhere({ chainId, account: undefined }, disputeId));
  return null;
}

function Found({
  snapshot,
  isCurrent,
  account,
  report,
}: {
  readonly snapshot: CaseSnapshot;
  readonly isCurrent: boolean;
  readonly account: `0x${string}` | undefined;
  readonly report: Report;
}) {
  report("rounds", useCaseRounds(snapshot, isCurrent, "rounds"));
  report("periods", useCasePeriods(snapshot, "periods"));
  report("path", useCourtPath({ chainId: snapshot.chainId, account }, snapshot.dispute.subcourtID, "path"));
  report("figure", useCaseFigure(snapshot, account, "figure"));
  report("file", useCaseFile(snapshot));
  return null;
}

/** Opens the case page; `history` holds everything it showed since it was opened or since the last visit to a case. */
async function open(w: ReturnType<typeof world>, opened: Partial<Opened> = {}) {
  const shown: Partial<Shown> = {};
  let history: Partial<Shown>[] = [];
  const report: Report = (name, value) => {
    shown[name] = value;
    history.push({ [name]: value });
  };
  const tree = (at: Opened | undefined) => (
    <QueryProvider client={w.client}>
      <ServicesProvider services={w.services}>
        {at === undefined ? null : <CasePage key={`${at.chainId} ${at.disputeId}`} {...at} report={report} />}
      </ServicesProvider>
    </QueryProvider>
  );
  const view = render(tree({ chainId: 1, disputeId: CASE, ...opened }));
  await pass(0);
  return {
    shown,
    history: () => history,
    /** Another case, or another account on this one; `undefined` leaves the case pages. */
    async go(next: Partial<Opened> | undefined) {
      for (const name of Object.keys(shown)) delete shown[name as keyof Shown];
      history = [];
      view.rerender(tree(next === undefined ? undefined : { chainId: 1, disputeId: CASE, ...next }));
      await pass(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  core.loadCaseFile.mockReset().mockImplementation(() => Promise.resolve(loaded()));
  serveSubgraph({ shifts: { rows: [] } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the case's state", () => {
  it("is read at the latest block, which is read first: one block read, one contract call", async () => {
    const w = world();
    const page = await open(w);
    expect(page.shown.case).toMatchObject({ isPending: false, isError: false, errorTitle: TITLE });
    expect(page.shown.case?.data).toMatchObject({
      chainId: 1,
      disputeId: CASE,
      blockNumber: FIRST,
      dispute: { subcourtID: 2n, period: 0, arbitrated: expect.stringMatching(/ab1e0$/i) as string },
    });
    expect(w.sent("disputes(uint256)").map((call) => call.block)).toEqual([`0x${FIRST.toString(16)}`]);
    expect(w.counts().blocks).toBe(1);
  });

  for (const [what, block] of [
    ["number", { number: null, timestamp: OPENED }],
    ["time", { number: FIRST, timestamp: null }],
  ] as const)
    it(`fails on a block without a ${what}, with no contract call`, async () => {
      const w = world();
      w.node.latest = () => block;
      const page = await open(w);
      expect(page.shown.case).toMatchObject({ isError: true, data: undefined });
      expect(w.counts().eth_calls).toBe(0);
    });

  it("on Gnosis Chain says there is no such case from the contract's zeros, in one call", async () => {
    const w = world([disputeZeros(100, CASE)]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.case).toMatchObject({ isError: false, data: { blockNumber: FIRST, dispute: undefined } });
    expect(w.requests.filter((call) => call.chainId === 100 && call.method === "eth_call")).toHaveLength(1);
  });

  it("on Ethereum fails on zeros: neither a case nor a missing one", async () => {
    const page = await open(world([disputeZeros(1, CASE)]));
    expect(page.shown.case).toMatchObject({ isError: true, data: undefined });
  });

  for (const chainId of [10200, 11155111] as const)
    it(`on test network ${chainId} fails on zeros and on a failed call`, async () => {
      const zeros = await open(world([disputeZeros(chainId, CASE)]), { chainId });
      expect(zeros.shown.case).toMatchObject({ isError: true, data: undefined });
      const refused = await open(world([]), { chainId });
      expect(refused.shown.case).toMatchObject({ isError: true, data: undefined });
    });

  it("on Ethereum says there is no such case when case 0 reads and this one fails at the same block", async () => {
    const w = world(disputeAnswers(model({ disputeId: 0n })));
    const page = await open(w);
    expect(page.shown.case).toMatchObject({ isError: false, data: { blockNumber: FIRST, dispute: undefined } });
    const pair = w.requests.find((call) => call.chainId === 1 && call.inner !== undefined);
    expect(pair?.block).toBe(`0x${FIRST.toString(16)}`);
  });

  it("on Ethereum fails when its read fails and the check finds it, or fails too", async () => {
    const w = world([...disputeAnswers(model({ disputeId: 0n })), ...disputeAnswers(model())]);
    w.node.before = (request) => {
      if (calls("disputes(uint256)", request)) throw new Error("rate limited");
    };
    const found = await open(w);
    expect(w.requests.filter((call) => call.inner !== undefined)).toHaveLength(1);
    expect(found.shown.case).toMatchObject({ isError: true, data: undefined });
    const failed = await open(world([]));
    expect(failed.shown.case).toMatchObject({ isError: true, data: undefined });
  });

  it("is read again every minute, and an answer from an older block than the one shown changes nothing", async () => {
    const w = world([
      ...at(FIRST - 3n, disputeAnswers(model({ period: 4 }))),
      ...disputeAnswers(model()),
      ...courtAnswers(1, 2n, true, LENGTHS),
    ]);
    const page = await open(w);
    const first = page.shown.case?.data;
    w.node.latest = () => ({ number: FIRST - 3n, timestamp: OPENED - 36 });
    await pass(MINUTE);
    expect(w.counts().blocks).toBe(2);
    expect(page.shown.case?.data).toBe(first);
    expect(page.shown.case?.isError).toBe(false);
    w.node.latest = () => ({ number: FIRST + 6n, timestamp: OPENED + 72 });
    await pass(MINUTE);
    expect(page.shown.case?.data).toMatchObject({ blockNumber: FIRST + 6n });
  });

  it("on Gnosis Chain is never called missing by a block older than one that showed it, also on a later visit", async () => {
    const w = world([
      { ...disputeZeros(100, CASE), block: FIRST - 1n },
      ...disputeAnswers(model({ chainId: 100 })),
      ...courtAnswers(100, 2n, true, LENGTHS),
    ]);
    const page = await open(w, { chainId: 100 });
    w.node.latest = () => ({ number: FIRST - 1n, timestamp: OPENED - 5 });
    await pass(MINUTE);
    expect(w.counts().blocks).toBe(2);
    expect(page.shown.case?.data?.dispute).toBeDefined();
    await page.go(undefined);
    await pass(6 * MINUTE);
    await page.go({ chainId: 100 });
    expect(w.counts().blocks).toBe(3);
    expect(page.shown.case?.data?.dispute).toBeDefined();
    // Its rounds are kept with it: the node may no longer have the state of that block.
    expect(w.sent("getDispute(uint256)")).toHaveLength(1);
  });

  it("called missing by a node that does not have it yet, shows at the next read", async () => {
    const w = world([
      { ...disputeZeros(100, CASE), block: FIRST },
      ...disputeAnswers(model({ chainId: 100 })),
      ...courtAnswers(100, 2n, true, LENGTHS),
    ]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.case?.data).toMatchObject({ dispute: undefined });
    await pass(MINUTE);
    expect(page.shown.case?.data).toMatchObject({ dispute: { subcourtID: 2n } });
  });

  it("keeps the values shown when a later read fails, and says it failed", async () => {
    const w = world();
    const page = await open(w);
    w.set([]);
    await pass(MINUTE);
    expect(page.shown.case).toMatchObject({ isError: true, data: { blockNumber: FIRST, dispute: { period: 0 } } });
  });

  it("after a failed read still counts as failed when an older block answers, until a newer one does", async () => {
    const w = world();
    const page = await open(w);
    w.node.before = () => Promise.reject(new Error("down"));
    await pass(MINUTE);
    const kept = { isError: true, isCurrent: false, data: { blockNumber: FIRST } };
    expect(page.shown.case).toMatchObject(kept);
    w.node.before = undefined;
    w.node.latest = () => ({ number: FIRST - 1n, timestamp: OPENED - 12 });
    const { blocks } = w.counts();
    act(() => page.shown.case?.onRetry());
    await pass(0);
    expect(w.counts().blocks).toBe(blocks + 1);
    expect(page.shown.case).toMatchObject(kept);
    w.node.latest = () => ({ number: FIRST + 1n, timestamp: OPENED + 12 });
    await pass(MINUTE);
    expect(page.shown.case).toMatchObject({ isError: false, isCurrent: true, data: { blockNumber: FIRST + 1n } });
  });

  it("is read once for several presses of Retry", async () => {
    const w = world();
    const page = await open(w);
    w.node.before = () => Promise.reject(new Error("down"));
    await pass(MINUTE);
    expect(page.shown.case?.isError).toBe(true);
    const { blocks } = w.counts();
    const held = deferred<undefined>();
    let asked = 0;
    w.node.before = ({ method }) => {
      if (method === "eth_getBlockByNumber") asked += 1;
      return held.promise;
    };
    for (let press = 0; press < 5; press++) act(() => page.shown.case?.onRetry());
    await pass(0);
    expect(asked).toBe(1);
    held.resolve(undefined);
    await pass(0);
    expect(w.counts().blocks).toBe(blocks + 1);
    expect(page.shown.case?.isError).toBe(false);
  });
});

describe("the same case number on the other chain", () => {
  const ethereum = (...ids: readonly bigint[]) => ids.flatMap((disputeId) => disputeAnswers(model({ disputeId })));

  it("is looked up at that chain's own latest block, once this chain has no such case", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    expect(w.requests.filter((call) => call.chainId === 1).map((call) => call.method)).toEqual([
      "eth_getBlockByNumber",
      "eth_call",
    ]);
    w.set([disputeZeros(100, 9n)], ethereum(0n));
    await page.go({ chainId: 100, disputeId: 9n });
    expect(page.shown.other).toEqual({ chainId: 1, exists: false });
  });

  it("is not spoken of while its check runs, or after it failed", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const held = deferred<undefined>();
    w.node.before = ({ chainId }) => (chainId === 1 ? held.promise : undefined);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toBeUndefined();
    held.reject(new Error("rate limited"));
    await pass(0);
    expect(page.shown.other).toBeUndefined();
  });

  it("once missing there is checked anew on each visit, which begins without the last one's answer", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n)]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: false });
    await page.go(undefined);
    const held = deferred<undefined>();
    w.node.before = ({ chainId }) => (chainId === 1 ? held.promise : undefined);
    await page.go({ chainId: 100 });
    held.reject(new Error("rate limited"));
    await pass(0);
    const words = page.history().filter((shown) => "other" in shown);
    expect(words.length).toBeGreaterThan(0);
    expect(words.every(({ other }) => other === undefined)).toBe(true);
  });

  /** From now on the RPC answers from a node behind the one before, which has no case 7 on either chain. */
  const fallBehind = (w: ReturnType<typeof world>) => {
    w.set([disputeZeros(100, CASE)], ethereum(0n));
    w.node.latest = () => ({ number: FIRST - 1n, timestamp: OPENED - 12 });
  };

  it("is not called missing by a block older than the one that showed the case on its own page", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const page = await open(w);
    expect(page.shown.case?.data?.dispute).toBeDefined();
    fallBehind(w);
    await page.go({ chainId: 100 });
    const words = page.history().filter((shown) => "other" in shown);
    // Nothing while this visit's first check runs.
    expect(new Set(words.map(({ other }) => other?.exists))).toEqual(new Set([undefined, true]));
  });

  it("once found there is not called missing on its own page by an older block", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    fallBehind(w);
    await page.go({ chainId: 1 });
    expect(page.shown.case?.data?.dispute).toBeDefined();
  });

  it("is looked up again within a minute: a node without it yet, or a failed check, is not the last word", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n)]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: false });
    w.node.before = ({ chainId }) => (chainId === 1 ? Promise.reject(new Error("rate limited")) : undefined);
    await pass(MINUTE);
    expect(page.shown.other).toBeUndefined();
    w.node.before = undefined;
    w.set([disputeZeros(100, CASE)], ethereum(0n, CASE));
    await pass(MINUTE);
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
  });

  it("once found there stays offered while that chain is read again each minute, until such a read fails", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const page = await open(w, { chainId: 100 });
    const held = deferred<undefined>();
    const asked = vi.fn<() => void>();
    w.node.before = ({ chainId }) => {
      if (chainId !== 1) return undefined;
      asked();
      return held.promise;
    };
    await pass(MINUTE);
    expect(asked).toHaveBeenCalled();
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    held.reject(new Error("rate limited"));
    await pass(0);
    expect(page.shown.other).toBeUndefined();
  });

  it("once found there is not spoken of on a later visit before that visit's check answers", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const page = await open(w, { chainId: 100 });
    await page.go(undefined);
    const held = deferred<undefined>();
    w.node.before = ({ chainId }) => (chainId === 1 ? held.promise : undefined);
    await page.go({ chainId: 100 });
    expect(page.shown.case?.data).toMatchObject({ dispute: undefined });
    expect(page.shown.other).toBeUndefined();
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
  });

  it("whose read fails there is offered while the check finds the case, and is read again each minute", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    w.node.before = (request) => {
      if (request.chainId === 1 && calls("disputes(uint256)", request)) throw new Error("rate limited");
    };
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    const { eth_calls } = w.counts();
    await pass(MINUTE);
    expect(w.counts().eth_calls).toBeGreaterThan(eth_calls);
    const words = page.history().flatMap((shown) => ("other" in shown ? [shown.other?.exists] : []));
    expect(words.slice(words.indexOf(true)).every((exists) => exists === true)).toBe(true);
    w.node.before = ({ chainId }) => (chainId === 1 ? Promise.reject(new Error("rate limited")) : undefined);
    await pass(MINUTE);
    expect(page.shown.other).toBeUndefined();
    w.node.before = undefined;
    await pass(MINUTE);
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    await page.go({ chainId: 1 });
    expect(page.shown.case?.data?.dispute).toBeDefined();
  });

  it("read there before stays offered when the next read fails and its check finds the case", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    const page = await open(w, { chainId: 100 });
    w.node.before = (request) => {
      if (request.chainId === 1 && calls("disputes(uint256)", request)) throw new Error("rate limited");
    };
    await pass(MINUTE);
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    await page.go({ chainId: 1 });
    // Its own page keeps the values read before, and says that they could not be read again until they are.
    const kept = { isError: true, data: { blockNumber: FIRST, dispute: { period: 0 } } };
    expect(page.shown.case).toMatchObject(kept);
    const held = deferred<undefined>();
    w.node.before = () => held.promise;
    act(() => page.shown.case?.onRetry());
    await pass(0);
    expect(page.shown.case).toMatchObject(kept);
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.case).toMatchObject({ isError: false, data: { blockNumber: FIRST + 5n } });
  });

  it("found by the check alone is not called missing on its own page by an older block, but by a newer one", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n, CASE)]);
    w.node.before = (request) => {
      if (request.chainId === 1 && calls("disputes(uint256)", request)) throw new Error("rate limited");
    };
    const page = await open(w, { chainId: 100 });
    fallBehind(w);
    await page.go({ chainId: 1 });
    const states = page.history().flatMap((shown) => ("case" in shown ? [shown.case] : []));
    expect(states[0]).toMatchObject({ isPending: true, isError: false });
    expect(states.every((read) => read?.data === undefined)).toBe(true);
    expect(page.shown.case).toMatchObject({ isPending: false, isError: true, isCurrent: false });
    w.node.latest = () => ({ number: FIRST + 1n, timestamp: OPENED + 12 });
    await pass(MINUTE);
    expect(page.shown.case).toMatchObject({ isError: false, data: { blockNumber: FIRST + 1n, dispute: undefined } });
  });

  it("found by the check alone says nothing of another number, nor of this one on this chain", async () => {
    const w = world([disputeZeros(100, CASE), disputeZeros(100, 9n), ...ethereum(0n, CASE)]);
    w.node.before = (request) => {
      if (request.chainId === 1 && calls("disputes(uint256)", request)) throw new Error("rate limited");
    };
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    await page.go({ chainId: 100, disputeId: 9n });
    expect(page.shown.other).toEqual({ chainId: 1, exists: false });
    w.set([disputeZeros(100, CASE)], ethereum(0n));
    await page.go({ chainId: 1 });
    expect(page.shown.other).toEqual({ chainId: 100, exists: false });
  });

  it("once missing there stays so while it is read again, until that read answers", async () => {
    const w = world([disputeZeros(100, CASE), ...ethereum(0n)]);
    const page = await open(w, { chainId: 100 });
    const held = deferred<undefined>();
    const asked = vi.fn<() => void>();
    w.node.before = ({ chainId }) => {
      if (chainId !== 1) return undefined;
      asked();
      return held.promise;
    };
    await pass(MINUTE);
    expect(asked).toHaveBeenCalled();
    expect(page.shown.other).toEqual({ chainId: 1, exists: false });
    w.set([disputeZeros(100, CASE)], ethereum(0n, CASE));
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
  });

  it("is not looked up from a test network", async () => {
    const w = world(ethereum(0n, CASE));
    const report = vi.fn<(name: string, value: unknown) => void>();
    render(
      <QueryProvider client={w.client}>
        <ServicesProvider services={w.services}>
          <Missing chainId={10200} disputeId={CASE} report={report} />
        </ServicesProvider>
      </QueryProvider>,
    );
    await pass(0);
    expect(new Set(report.mock.calls.map(([, value]) => value))).toEqual(new Set([undefined]));
    expect(w.requests).toEqual([]);
  });
});

describe("the case's rounds", () => {
  const seats = (count: number) => ({
    seats: Array.from({ length: count }, () => ({ account: ARBITRABLE, voted: true })),
  });
  const appealed = () =>
    model({
      lastPeriodChange: BigInt(OPENED + 5),
      drawsInRound: 0n,
      rounds: [seats(3), { seats: [], length: 7n }],
    });
  const court = courtAnswers(1, 2n, true, LENGTHS);
  const lengths = (page: Awaited<ReturnType<typeof open>>) => page.shown.rounds?.data?.rounds.votesLengths;

  it("are read once at the case's block, and keep that state of the case while later ones are of the same period", async () => {
    const w = world();
    const page = await open(w);
    expect(page.shown.rounds?.data).toMatchObject({ snapshot: { blockNumber: FIRST }, rounds: { votesLengths: [3n] } });
    expect(w.sent("getDispute(uint256)").map((call) => call.block)).toEqual([`0x${FIRST.toString(16)}`]);
    w.set(disputeAnswers(model({ ruled: true })), court);
    await pass(MINUTE);
    expect(page.shown.case?.data).toMatchObject({ blockNumber: FIRST + 5n, dispute: { ruled: true } });
    expect(page.shown.rounds?.data?.snapshot).toMatchObject({ blockNumber: FIRST, dispute: { ruled: false } });
    expect(w.sent("getDispute(uint256)")).toHaveLength(1);
  });

  it("are read again when the period changes, with nothing of the last period shown meanwhile", async () => {
    const w = world([...disputeAnswers(model({ period: 3, rounds: [seats(3)] })), ...court]);
    const page = await open(w);
    expect(lengths(page)).toEqual([3n]);
    w.set(disputeAnswers(appealed()), court);
    const held = deferred<undefined>();
    w.node.before = (request) => (calls("getDispute(uint256)", request) ? held.promise : undefined);
    await pass(MINUTE);
    expect(page.shown.case?.data).toMatchObject({ dispute: { period: 0 } });
    expect(page.shown.rounds).toMatchObject({ isPending: true, data: undefined });
    held.resolve(undefined);
    await pass(0);
    expect(lengths(page)).toEqual([3n, 7n]);
  });

  it("are the case's own block's when an appeal is mined between the two reads, then the new round's in full", async () => {
    const before = [...disputeAnswers(model({ period: 3, rounds: [seats(3)] }))];
    const w = world([...at(FIRST, before), ...disputeAnswers(appealed()), ...court]);
    const page = await open(w);
    expect(page.shown.rounds?.data).toMatchObject({
      snapshot: { dispute: { period: 3 } },
      rounds: { votesLengths: [3n], votesInEachRound: [3n] },
    });
    await pass(MINUTE);
    expect(page.shown.rounds?.data).toMatchObject({
      snapshot: { dispute: { period: 0 } },
      rounds: { votesLengths: [3n, 7n], votesInEachRound: [3n, 0n] },
    });
  });

  it("are not the last period's when that read answers late", async () => {
    const w = world([...disputeAnswers(model({ period: 3, rounds: [seats(3)] })), ...court]);
    const held = deferred<undefined>();
    w.node.before = (request) => (calls("getDispute(uint256)", request) ? held.promise : undefined);
    const page = await open(w);
    expect(page.shown.rounds?.isPending).toBe(true);
    w.set(disputeAnswers(appealed()), court);
    w.node.before = undefined;
    await pass(MINUTE);
    expect(lengths(page)).toEqual([3n, 7n]);
    w.set(disputeAnswers(model({ period: 3, rounds: [seats(3)] })), court);
    held.resolve(undefined);
    await pass(0);
    expect(lengths(page)).toEqual([3n, 7n]);
  });

  it("of a case kept from an earlier view are first read at a block of this one, once the case is read again", async () => {
    const w = world([disputeZeros(100, CASE), ...disputeAnswers(model()), ...court]);
    const page = await open(w, { chainId: 100 });
    expect(page.shown.other).toEqual({ chainId: 1, exists: true });
    const blocks = () => w.sent("getDispute(uint256)").map((call) => BigInt(call.block as string));
    w.node.before = ({ chainId }) => (chainId === 1 ? Promise.reject(new Error("rate limited")) : undefined);
    await page.go({ chainId: 1 });
    expect(page.shown.case).toMatchObject({ isError: true, data: { blockNumber: FIRST } });
    expect(page.shown.rounds).toMatchObject({ isPending: true, isError: false, data: undefined });
    w.node.before = undefined;
    // A node behind the block of the kept state reads nothing of the case.
    w.node.latest = () => ({ number: FIRST - 1n, timestamp: OPENED - 12 });
    act(() => page.shown.case?.onRetry());
    await pass(0);
    expect(blocks()).toEqual([]);
    w.node.latest = () => ({ number: FIRST + 150n, timestamp: OPENED + 1800 });
    await pass(MINUTE);
    expect(page.shown.rounds?.data).toMatchObject({ snapshot: { blockNumber: FIRST + 150n } });
    expect(blocks()).toEqual([FIRST + 150n]);
  });

  it.each([0, 4])("after a failure in period %d are read each minute until they are read", async (period) => {
    const w = world([...disputeAnswers(model({ period })), ...court]);
    let asked = 0;
    let isDown = true;
    w.node.before = (request) => {
      if (!calls("getDispute(uint256)", request)) return;
      asked += 1;
      if (isDown) throw new Error("header not found");
    };
    const page = await open(w);
    expect(page.shown.rounds).toMatchObject({ isError: true, data: undefined });
    await pass(MINUTE);
    expect(asked).toBe(2);
    isDown = false;
    await pass(MINUTE);
    expect(lengths(page)).toEqual([3n]);
    await pass(2 * MINUTE);
    expect(asked).toBe(3);
  });

  it("after a failure are read by Retry at a new block, and once: the case is read first", async () => {
    const w = world([...disputeAnswers(model()), ...court]);
    w.node.before = (request) => {
      if (calls("getDispute(uint256)", request)) throw new Error("missing trie node");
    };
    const page = await open(w);
    expect(page.shown.rounds).toMatchObject({ isError: true, data: undefined, errorTitle: "rounds" });
    w.node.before = undefined;
    w.node.latest = () => ({ number: FIRST + 2n, timestamp: OPENED + 24 });
    act(() => page.shown.rounds?.onRetry());
    await pass(0);
    expect(page.shown.rounds?.data).toMatchObject({
      snapshot: { blockNumber: FIRST + 2n },
      rounds: { votesLengths: [3n] },
    });
    expect(w.sent("getDispute(uint256)").map((call) => call.block)).toEqual([`0x${(FIRST + 2n).toString(16)}`]);
  });

  it("after a failure and a new period are read once for the new one", async () => {
    const w = world([...disputeAnswers(model({ period: 3, rounds: [seats(3)] })), ...court]);
    w.node.before = (request) => {
      if (calls("getDispute(uint256)", request)) throw new Error("missing trie node");
    };
    const page = await open(w);
    w.node.before = undefined;
    w.set(disputeAnswers(appealed()), court);
    w.node.latest = () => ({ number: FIRST + 2n, timestamp: OPENED + 24 });
    act(() => page.shown.rounds?.onRetry());
    await pass(0);
    expect(page.shown.rounds?.data).toMatchObject({
      snapshot: { dispute: { period: 0 } },
      rounds: { votesLengths: [3n, 7n] },
    });
    expect(w.sent("getDispute(uint256)")).toHaveLength(1);
  });
});

describe("the period lengths and the current period's end", () => {
  // The minute's reads then fall between the period's last ones: 36 s before its end, 24 s after it.
  beforeEach(() => {
    vi.setSystemTime(OPENED * 1000 + 24_000);
  });

  const seconds = (...lengths: readonly [number, number, number, number]) => courtAnswers(1, 2n, true, lengths);

  for (const [device, skew] of [
    ["3 hours fast", 3 * HOUR],
    ["3 hours slow", -3 * HOUR],
  ] as const)
    it(`on a device ${device} the period ends when the chain's clock says so, and the case is then read once`, async () => {
      vi.setSystemTime(OPENED * 1000 + 24_000 + skew);
      const w = world();
      w.node.latest = living(skew);
      const page = await open(w);
      expect(page.shown.periods).toMatchObject({ data: LENGTHS.map(BigInt), endsAt: PERIOD_END + skew });
      // The last half minute before the end, past the minute's reads.
      await pass(PERIOD_END + skew - Date.now() - 30_000);
      expect((page.shown.periods?.endsAt as number) - Date.now()).toBeGreaterThan(0);
      const { blocks } = w.counts();
      await pass(32_000);
      expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
      expect(w.counts().blocks).toBe(blocks + 1);
    });

  it("keep the end where it was when the node falls 3 minutes behind between two reads", async () => {
    const w = world();
    const page = await open(w);
    const first = page.shown.case?.data?.blockNumber as bigint;
    w.node.latest = living(3 * MINUTE);
    await pass(5 * MINUTE);
    expect(page.shown.case?.data?.blockNumber).toBeGreaterThan(first);
    expect(page.shown.periods?.endsAt).toBe(PERIOD_END);
  });

  it("measure the end from the block's arrival, however long the case takes to answer after it", async () => {
    const w = world();
    const held = deferred<undefined>();
    w.node.before = (request) => (calls("disputes(uint256)", request) ? held.promise : undefined);
    const page = await open(w);
    await pass(10_000);
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.periods?.endsAt).toBe(PERIOD_END);
  });

  it("give no end before the chain has shown a block", async () => {
    const w = world();
    const snapshot = { chainId: 1, disputeId: CASE, blockNumber: FIRST } as const;
    const dispute = { ...(await open(world())).shown.case?.data?.dispute } as CaseSnapshot["dispute"];
    let periods: ReturnType<typeof useCasePeriods> | undefined;
    render(
      <QueryProvider client={w.client}>
        <ServicesProvider services={w.services}>
          <Found
            snapshot={{ ...snapshot, dispute }}
            isCurrent
            account={undefined}
            report={(name, value) => {
              if (name === "periods") periods = value as ReturnType<typeof useCasePeriods>;
            }}
          />
        </ServicesProvider>
      </QueryProvider>,
    );
    await pass(0);
    expect(periods).toMatchObject({ data: LENGTHS.map(BigInt), endsAt: undefined });
  });

  it("give no end while the lengths are not read", async () => {
    const unread = await open(world([...disputeAnswers(model())]));
    expect(unread.shown.periods).toMatchObject({ isError: true, endsAt: undefined, errorTitle: "periods" });
  });

  it("are not read in the last period, which has no end", async () => {
    const w = world([...disputeAnswers(model({ period: 4 })), ...seconds(...LENGTHS)]);
    const closed = await open(w);
    await pass(2 * MINUTE);
    expect(closed.shown.periods).toMatchObject({ isError: false, endsAt: undefined });
    expect(w.sent("getSubcourt(uint96)")).toEqual([]);
  });

  it("keep the end where it was when later reads fail", async () => {
    vi.setSystemTime(Date.now() + 3 * HOUR);
    const w = world();
    w.node.latest = living(3 * HOUR);
    const page = await open(w);
    const end = page.shown.periods?.endsAt;
    w.node.before = () => Promise.reject(new Error("The RPC is down."));
    await pass(3 * MINUTE);
    expect(page.shown.case?.isError).toBe(true);
    expect(page.shown.periods?.endsAt).toBe(end);
  });

  it("stay past the end while the chain gives the same block and the case answers slowly: one set of reads", async () => {
    const w = world();
    const page = await open(w);
    const last = { number: FIRST + 300n, timestamp: PERIOD_END / 1000 - 30 };
    await pass(PERIOD_END - Date.now() - 30_000);
    w.node.latest = () => last;
    act(() => page.shown.case?.onRetry());
    await pass(29_000);
    const reads = () => [w.counts().blocks, w.sent("disputes(uint256)").length, w.sent("getSubcourt(uint96)").length];
    const [blocks, disputes, subcourts] = reads() as [number, number, number];
    const held = deferred<undefined>();
    w.node.before = (request) => (calls("disputes(uint256)", request) ? held.promise : undefined);
    await pass(2_000);
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
    await pass(20_000);
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
    held.resolve(undefined);
    await pass(5_000);
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
    expect(reads()).toEqual([blocks + 1, disputes + 1, subcourts + 1]);
  });

  it("stay past the end when the node falls so far behind that a newer block would give time back", async () => {
    const w = world();
    const page = await open(w);
    await pass(PERIOD_END - Date.now() + 1_500);
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
    w.node.latest = () => ({ number: FIRST + 1_000n, timestamp: PERIOD_END / 1000 - 400 });
    act(() => page.shown.case?.onRetry());
    await pass(0);
    expect(page.shown.case?.data).toMatchObject({ blockNumber: FIRST + 1_000n });
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
  });

  it("show a longer period at once when the old end passes, and its own end once", async () => {
    const w = world();
    const page = await open(w);
    await pass(PERIOD_END - Date.now() - 1_000);
    w.set(disputeAnswers(model()), seconds(LENGTHS[0] + 300, 0, 0, 0));
    await pass(2_500);
    expect(page.shown.periods?.endsAt).toBeGreaterThan(Date.now() + 280_000);
    await pass(PERIOD_END + 300_000 - Date.now() - 30_000);
    const { blocks } = w.counts();
    await pass(32_000);
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
    expect(w.counts().blocks).toBe(blocks + 1);
  });

  it("changed by the court's governor give the new end within a minute, with no change to the case", async () => {
    const w = world();
    const page = await open(w);
    w.set(disputeAnswers(model()), seconds(LENGTHS[0] + 300, 0, 0, 0));
    await pass(MINUTE);
    expect((page.shown.periods?.endsAt as number) - PERIOD_END).toBe(300_000);
  });

  it("more than 25 days away is not taken for one that passed", async () => {
    const w = world([...disputeAnswers(model()), ...seconds(30 * 24 * 3600, 0, 0, 0)]);
    const page = await open(w);
    await pass(5_000);
    expect((page.shown.periods?.endsAt as number) - Date.now()).toBeGreaterThan(29 * 24 * HOUR);
    expect(w.counts().blocks).toBe(1);
  });

  it("of a period that was over when the page opened need no second read", async () => {
    vi.setSystemTime(PERIOD_END + HOUR);
    const w = world();
    const page = await open(w);
    await pass(5_000);
    expect(page.shown.periods?.endsAt).toBeLessThan(Date.now());
    expect(w.counts().blocks).toBe(1);
    expect(w.sent("getSubcourt(uint96)")).toHaveLength(1);
  });
});

describe("the court path", () => {
  const courts = (parents: Readonly<Record<number, number>>, hidden: number): Answer[] =>
    Object.entries(parents).map(([court, parent]) => ({
      chainId: 1,
      to: addresses[1].klerosLiquid,
      data: calldata("courts(uint256)", BigInt(court)),
      result: words(parent, Number(court) === hidden, 0, 0, 0, 0),
    }));

  it("leads from the General Court to the case's court, whose hidden votes it carries", async () => {
    const w = world([...disputeAnswers(model({ subcourtID: 9n })), ...courts({ 9: 4, 4: 1, 1: 0, 0: 0 }, 9)]);
    const page = await open(w);
    expect(page.shown.path).toMatchObject({ isError: false, data: [0n, 1n, 4n, 9n], hiddenVotes: true });
    w.set(disputeAnswers(model({ subcourtID: 9n, disputeId: 8n })), courts({ 9: 4, 4: 1, 1: 0, 0: 0 }, 4));
    await page.go({ disputeId: 8n });
    await pass(0);
    expect(page.shown.path).toMatchObject({ hiddenVotes: false });
  });

  it("of a court that cannot be read says nothing of its hidden votes, also after another court's were read", async () => {
    const w = world([...disputeAnswers(model({ subcourtID: 9n })), ...courts({ 9: 0, 0: 0 }, 9)]);
    const page = await open(w);
    expect(page.shown.path).toMatchObject({ hiddenVotes: true });
    w.set(disputeAnswers(model({ subcourtID: 4n, disputeId: 8n })));
    await page.go({ disputeId: 8n });
    expect(page.shown.path).toMatchObject({ isError: true, hiddenVotes: undefined });
  });

  it("of a case in the General Court is that court alone", async () => {
    const w = world([...disputeAnswers(model({ subcourtID: 0n })), ...courts({ 0: 0 }, 9)]);
    const page = await open(w);
    expect(page.shown.path).toMatchObject({ data: [0n], hiddenVotes: false });
    expect(w.sent("courts(uint256)")).toHaveLength(1);
  });

  it("ends at a court that comes a second time", async () => {
    const page = await open(world([...disputeAnswers(model({ subcourtID: 9n })), ...courts({ 9: 4, 4: 9 }, 9)]));
    expect(page.shown.path?.data).toEqual([4n, 9n]);
  });

  it("fails when a court above does, which leaves the hidden votes known, and is read again each minute", async () => {
    const w = world([...disputeAnswers(model({ subcourtID: 9n })), ...courts({ 9: 4 }, 9)]);
    const page = await open(w);
    expect(page.shown.path).toMatchObject({ isError: true, data: undefined, errorTitle: "path", hiddenVotes: true });
    w.set(disputeAnswers(model({ subcourtID: 9n })), courts({ 9: 0, 0: 0 }, 9));
    await pass(MINUTE);
    expect(page.shown.path).toMatchObject({ isError: false, data: [0n, 9n] });
  });

  it("is read again every 10 minutes once it is known", async () => {
    const w = world([...disputeAnswers(model({ subcourtID: 9n })), ...courts({ 9: 0, 0: 0 }, 9)]);
    await open(w);
    await pass(9 * MINUTE);
    expect(w.sent("courts(uint256)")).toHaveLength(2);
    await pass(MINUTE);
    expect(w.sent("courts(uint256)")).toHaveLength(4);
  });
});

describe("the viewer's figure", () => {
  const court = courtAnswers(1, 2n, true, LENGTHS);
  const seat = { account: A, voted: true, choice: 1n } as const;
  const closed = model({ period: 4, rounds: [{ seats: [seat], repartitions: 1n }] });
  /** How often the figure was read: only its read asks for the block number alone. */
  const reads = (w: ReturnType<typeof world>) => w.counts().heads;

  it("is read for the account, and again only when the case changes", async () => {
    const w = world();
    const page = await open(w, { account: A });
    expect(page.shown.figure?.data).toMatchObject({
      account: A,
      seats: 1,
      figures: { kind: "estimate", atStake: 1000n * E18 },
    });
    await pass(3 * MINUTE);
    expect(reads(w)).toBe(1);
    w.set(disputeAnswers(model({ period: 1, lastPeriodChange: BigInt(OPENED) })), court);
    await pass(MINUTE);
    expect(reads(w)).toBe(2);
    expect(page.shown.figure?.data).toMatchObject({ period: 1 });
  });

  it("is not read without an account, nor for the zero address", async () => {
    const w = world();
    const page = await open(w);
    expect(page.shown.figure).toMatchObject({ isError: false, data: undefined });
    await page.go({ account: ZERO });
    expect(page.shown.figure).toMatchObject({ isError: false, data: undefined });
    expect(reads(w)).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("from a block before the case's is loading, and is read again a minute later", async () => {
    const drawn = model({ drawsInRound: 3n });
    const w = world([
      ...at(
        FIRST - 1n,
        disputeAnswers(model({ rounds: [{ seats: [{ account: ZERO }, { account: ZERO }, { account: ZERO }] }] })),
      ),
      ...disputeAnswers(drawn),
      ...court,
    ]);
    w.node.head = FIRST - 1n;
    const page = await open(w, { account: A });
    expect(reads(w)).toBe(1);
    expect(page.shown.figure).toMatchObject({ isPending: true, isError: false, data: undefined });
    // The first state of the case with these figures counts, not the newest: this block is older than the newest.
    w.node.head = FIRST;
    await pass(MINUTE);
    expect(page.shown.case?.data).toMatchObject({ blockNumber: FIRST + 5n });
    expect(page.shown.figure).toMatchObject({ isPending: false, data: { seats: 1, blockNumber: FIRST } });
    await pass(3 * MINUTE);
    expect(reads(w)).toBe(2);
  });

  it("is read again when a seat is drawn or the case is executed", async () => {
    const w = world([...disputeAnswers(model({ drawsInRound: 1n })), ...court]);
    await open(w, { account: A });
    w.set(disputeAnswers(model({ drawsInRound: 2n })), court);
    await pass(MINUTE);
    expect(reads(w)).toBe(2);
    w.set(disputeAnswers(model({ drawsInRound: 2n, ruled: true })), court);
    await pass(MINUTE);
    expect(reads(w)).toBe(3);
  });

  it("is read every minute while a payout is pending, and shows it meanwhile", async () => {
    const w = world([...disputeAnswers(closed), ...court]);
    const page = await open(w, { account: A });
    expect(page.shown.figure?.data).toMatchObject({ figures: { kind: "pending" } });
    serveSubgraph({ shifts: { rows: [shiftRow(A, CASE, 0, 5n, 6n)] } });
    await pass(MINUTE);
    expect(page.shown.figure?.data).toMatchObject({ figures: { kind: "result", eth: 5n, pnk: 6n } });
    await pass(3 * MINUTE);
    expect(reads(w)).toBe(2);
  });

  it("with a payout pending is read again on a return to the case, a settled one is not", async () => {
    const w = world([...disputeAnswers(closed), ...court]);
    const page = await open(w, { account: A });
    serveSubgraph({ shifts: { rows: [shiftRow(A, CASE, 0, 5n, 6n)] } });
    await page.go(undefined);
    await page.go({ account: A });
    expect(page.shown.figure?.data).toMatchObject({ figures: { kind: "result" } });
    expect(reads(w)).toBe(2);
    await page.go(undefined);
    await page.go({ account: A });
    expect(reads(w)).toBe(2);
  });

  it("that fails, or has too many seats to read, fails", async () => {
    serveSubgraph({ shifts: { status: 500 } });
    const failed = await open(world(), { account: A });
    expect(failed.shown.figure).toMatchObject({
      isPending: false,
      isError: true,
      data: undefined,
      errorTitle: "figure",
    });
    serveSubgraph({ shifts: { rows: [] } });
    const crowded = await open(
      world([...disputeAnswers(model({ rounds: [{ seats: [], length: 5000n }] })), ...court]),
      {
        account: A,
      },
    );
    expect(crowded.shown.figure).toMatchObject({ isPending: false, isError: true, data: undefined });
  });

  it("is the only read of an account change, and an answer for the first account is not shown", async () => {
    const w = world();
    const held = deferred<undefined>();
    w.node.before = ({ to }) => (to === MULTICALL3 ? held.promise : undefined);
    const page = await open(w, { account: A });
    const before = w.requests.length;
    w.node.before = undefined;
    await page.go({ account: B });
    expect(page.shown.figure?.data).toMatchObject({ account: B });
    expect(w.requests.slice(before).map((request) => request.method)).toEqual([
      "eth_blockNumber",
      ...["eth_call", "eth_call", "eth_call"],
    ]);
    held.resolve(undefined);
    await pass(0);
    const accounts = page.history().flatMap(({ figure }) => figure?.data?.account ?? []);
    expect(new Set(accounts)).toEqual(new Set([B]));
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("is the first account's again after a quick change to another and back", async () => {
    const w = world();
    const held = deferred<undefined>();
    w.node.before = ({ to }) => (to === MULTICALL3 ? held.promise : undefined);
    const page = await open(w, { account: A });
    await page.go({ account: B });
    await page.go({ account: A });
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.figure?.data).toMatchObject({ account: A });
    expect(page.history().some(({ figure }) => figure?.isError)).toBe(false);
  });
});

describe("the case file", () => {
  const file = (page: Awaited<ReturnType<typeof open>>) =>
    page.shown.file as Extract<Shown["file"], { status: "loaded" }>;
  const court = courtAnswers(1, 2n, true, LENGTHS);
  const failedScript = loaded({ script: "failed" });
  /** Every result that another load may replace, and whether its notice offers Retry. */
  const PROVISIONAL: readonly (readonly [string, () => Promise<CaseFileLoad>, CaseFileOutcome, boolean])[] = [
    ["a failed script", () => Promise.resolve(failedScript), "options-not-loaded", true],
    ["a flagged file", () => Promise.resolve(loaded({ fallback: "schema" })), "flagged", false],
    ["a spent retry window", () => Promise.resolve(loaded({ fallback: "retry-window" })), "not-loaded", true],
    ["a load that throws", () => Promise.reject(new Error("SENTINEL")), "not-loaded", true],
    [
      "a question that could not be looked up",
      () => Promise.resolve(loaded({ reality: { outcome: "unavailable", reason: "throttled" } })),
      "options-not-loaded",
      true,
    ],
    [
      "a question that failed its check",
      () => Promise.resolve(loaded({ reality: { outcome: "invalid", reason: "template-mismatch" } })),
      "question-invalid",
      false,
    ],
  ];

  it("is loaded once for the page, for a page, with the script runner", async () => {
    const w = world();
    const page = await open(w);
    expect(file(page)).toEqual({ status: "loaded", outcome: "ok", load: loaded(), onRetry: undefined });
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
    expect(core.loadCaseFile).toHaveBeenCalledWith(w.services.config, w.services.caseFile, {
      chainId: 1,
      disputeId: CASE,
      dispute: expect.objectContaining({ arbitrated: expect.any(String) as string, ruled: false }) as unknown,
      context: "page",
      runScript,
    });
  });

  it("whose script failed is not loaded again by the page's other reads, failing and recovering ones included", async () => {
    core.loadCaseFile.mockResolvedValue(failedScript);
    const w = world();
    const page = await open(w);
    w.node.before = () => Promise.reject(new Error("The RPC is down."));
    await pass(2 * MINUTE);
    expect(page.shown.case?.isError).toBe(true);
    w.node.before = undefined;
    await pass(2 * MINUTE);
    expect(page.shown.case?.isError).toBe(false);
    expect(file(page).outcome).toBe("options-not-loaded");
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("is loaded once when its page is left and opened again before it arrived, and each page shows its own", async () => {
    const loads = new Map<bigint, ReturnType<typeof deferred<CaseFileLoad>>>();
    core.loadCaseFile.mockImplementation((_config, _session, { disputeId }) => {
      const load = deferred<CaseFileLoad>();
      loads.set(disputeId, load);
      return load.promise;
    });
    const w = world([7n, 8n, 9n].flatMap((disputeId) => disputeAnswers(model({ disputeId }))).concat(court));
    const page = await open(w);
    for (const disputeId of [8n, 9n, CASE]) await page.go({ disputeId });
    const titled = (title: string) => loaded({ caseFile: { title } });
    for (const disputeId of [8n, 9n, 7n]) {
      loads.get(disputeId)?.resolve(titled(`Case ${disputeId}`));
      await pass(0);
    }
    expect(core.loadCaseFile.mock.calls.map(([, , { disputeId }]) => disputeId)).toEqual([7n, 8n, 9n]);
    const shown = page
      .history()
      .flatMap((entry) => (entry.file?.status === "loaded" ? [entry.file.load?.caseFile] : []));
    expect(shown.length).toBeGreaterThan(0);
    for (const caseFile of shown) expect(caseFile).toEqual({ title: "Case 7" });
  });

  it("that arrived whole is kept for the document: a return asks for nothing", async () => {
    const w = world();
    const page = await open(w);
    await page.go(undefined);
    await pass(HOUR);
    await page.go({});
    expect(file(page).outcome).toBe("ok");
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("that arrived whole but unchecked on the chain is kept too, with the reason and no Retry", async () => {
    const reasons = [
      "dispute-log-count",
      "no-metaevidence-before",
      "invalid-log",
      "range-error",
      "throttled",
      "failed",
      "cap-reached",
    ] as const;
    const w = world(reasons.flatMap((_, n) => disputeAnswers(model({ disputeId: BigInt(n) }))).concat(court));
    core.loadCaseFile.mockImplementation((_config, _session, { disputeId }) =>
      Promise.resolve(loaded({ status: "unverifiable", reason: reasons[Number(disputeId)] })),
    );
    const page = await open(w, { disputeId: 0n });
    for (const [n, reason] of reasons.entries()) {
      await page.go({ disputeId: BigInt(n) });
      expect(file(page)).toMatchObject({ outcome: "ok", load: { reason }, onRetry: undefined });
    }
    for (const n of reasons.keys()) await page.go({ disputeId: BigInt(n) });
    expect(core.loadCaseFile).toHaveBeenCalledTimes(reasons.length);
  });

  for (const [what, load, outcome, retry] of PROVISIONAL)
    it(`after ${what} is loaded again on the next visit, and what arrives then replaces the notice`, async () => {
      core.loadCaseFile.mockImplementationOnce(load);
      const page = await open(world());
      expect(file(page)).toMatchObject({ status: "loaded", outcome });
      expect(file(page).onRetry !== undefined).toBe(retry);
      await page.go(undefined);
      expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
      await page.go({});
      expect(core.loadCaseFile).toHaveBeenCalledTimes(2);
      expect(file(page)).toMatchObject({ outcome: "ok", onRetry: undefined });
    });

  it("stays, and is not loaded again, when the case is executed while it is open", async () => {
    const w = world([...disputeAnswers(model({ period: 4 })), ...court]);
    const page = await open(w);
    const shown = file(page).load;
    w.set(disputeAnswers(model({ period: 4, ruled: true })), court);
    await pass(MINUTE);
    expect(page.shown.case?.data).toMatchObject({ dispute: { ruled: true } });
    expect(file(page).load).toBe(shown);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("that neither the chain's logs nor the service gave shows after Retry once the service answers, unchecked", async () => {
    core.loadCaseFile.mockImplementation((...request) => core.realLoadCaseFile(...request));
    const uri = "/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/case.json";
    const caseFile = { title: "From the service", rulingOptions: { type: "single-select", titles: ["Yes", "No"] } };
    let up = false;
    serveHttp({
      service: { url: SERVICE, answer: () => (up ? { body: { metaEvidenceUri: uri } } : "network error") },
      files: { [`${GATEWAY}${uri}`]: { body: caseFile } },
    });
    const w = world();
    w.node.before = ({ method }) => {
      if (method === "eth_getLogs") throw new Error("node down");
    };
    const page = await open(w);
    await pass(3 * MINUTE);
    expect(file(page)).toMatchObject({
      outcome: "not-loaded",
      load: { status: "unverifiable", fallback: "retry-window" },
    });
    up = true;
    act(() => file(page).onRetry?.());
    await pass(MINUTE);
    expect(file(page)).toMatchObject({
      outcome: "ok",
      load: { status: "unverifiable", reason: "cap-reached", caseFile },
      onRetry: undefined,
    });
  });
});

describe("what a case file's load comes to", () => {
  const options = (rulingOptions: unknown, rest: Partial<CaseFileLoad> = {}) =>
    loaded({ caseFile: { title: "Case", rulingOptions }, ...rest });

  const reserved = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [n + 1_000, "x"]));
  const rows: readonly (readonly [string, CaseFileLoad, CaseFileOutcome])[] = [
    ["a file whose script ran", loaded({ script: "merged" }), "ok"],
    ...(
      [
        "uri-not-content-addressed",
        "script-uri-not-content-addressed",
        "script-mismatch",
        "script-duplicate-keys",
        "file-too-large",
      ] as const
    ).map((fallback) => [`a file refused for ${fallback}`, loaded({ fallback }), "flagged"] as const),
    ["a script with no runner", options(undefined, { script: "not-run" }), "options-not-loaded"],
    ["as many reserved answers as the page lists", options({ titles: ["Yes"], reserved: reserved(255) }), "ok"],
    ["more reserved answers than that", options({ titles: ["Yes"], reserved: reserved(256) }), "too-many-options"],
    ["far more reserved answers", options({ titles: ["Yes"], reserved: reserved(80_000) }), "too-many-options"],
    ["as many of an unsupported type", options({ type: "int", reserved: reserved(255) }), "unsupported-type"],
    ["more than that of an unsupported type", options({ type: "int", reserved: reserved(256) }), "too-many-options"],
    ["far more of an unsupported type", options({ type: "address", reserved: reserved(80_000) }), "too-many-options"],
    ["no titles but a reserved answer", options({ type: "single-select", reserved: { 1: "Early" } }), "ok"],
    ["a number", options({ type: "uint" }), "ok"],
    [
      "a file whose title is core's tamper text",
      loaded({ caseFile: { title: "Invalid or tampered case data", rulingOptions: { titles: ["Yes"] } } }),
      "ok",
    ],
  ];
  for (const [what, load, outcome] of rows)
    it(`${what}: ${outcome}`, async () => {
      core.loadCaseFile.mockResolvedValue(load);
      const page = await open(world());
      expect(page.shown.file).toMatchObject({ outcome, load });
    });

  it("gives the same answers, none, for too many reserved ones as for too many titles", () => {
    const titles = Array<string>(256).fill("x");
    expect(caseAnswerOptions(options({ titles: ["Yes"], reserved: reserved(256) }))).toEqual(
      caseAnswerOptions(options({ titles })),
    );
  });

  it("keeps the reserved answers of an unsupported type up to that limit, and none above it", () => {
    const answers = (count: number) => caseAnswerOptions(options({ type: "int", reserved: reserved(count) }));
    expect(answers(255).reserved).toHaveLength(255);
    expect(answers(256)).toMatchObject({ input: null, problem: "too-many-options", options: [], reserved: [] });
  });
});
