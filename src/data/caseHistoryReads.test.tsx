import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, CaseFileRequest } from "../core/index.ts";
import { appealTopics } from "../core/testing/appeal-fixture.ts";
import { ARBITRABLE, courtAnswers, disputeAnswers, type SeatModel } from "../core/testing/dashboard-fixture.ts";
import {
  disputeLog,
  evidenceLog,
  metaEvidenceLog,
  providerErrors,
  topic0,
  type RawLog,
} from "../core/testing/log-fixture.ts";
import { addresses, calldata, words, type Answer } from "../core/testing/rpc-fixture.ts";
import {
  A,
  at,
  B,
  calls,
  CASE,
  disputeZeros,
  FIRST,
  GATEWAY,
  JUSTIFICATIONS,
  LENGTHS,
  loaded,
  MINUTE,
  model,
  OPENED,
  pass,
  PERIOD_START,
  SERVICE,
  SUBGRAPH,
  world,
} from "../test/case/caseWorld.ts";
import { deferred } from "../test/deferred.ts";
import type { CaseSnapshot } from "./caseReads.ts";
import { QueryProvider } from "./queryClient.tsx";
import { ServicesProvider } from "./ServicesProvider.tsx";

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<(config: unknown, session: unknown, request: CaseFileRequest) => Promise<CaseFileLoad>>(),
  realLoadCaseFile: undefined as unknown as (
    config: unknown,
    session: unknown,
    request: CaseFileRequest,
  ) => Promise<CaseFileLoad>,
  /** Made-up code of a contract that gives the losing side the share it names, and of one that gives it half. */
  shareCode: "0x6001",
  halfCode: "0x6002",
}));

vi.mock("../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../core/index.ts")>();
  core.realLoadCaseFile = original.loadCaseFile as typeof core.realLoadCaseFile;
  return { ...original, loadCaseFile: core.loadCaseFile };
});

vi.mock("../core/appeal-families.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../core/appeal-families.ts")>();
  const { keccak256 } = await import("viem");
  const code = {
    [keccak256(core.shareCode as `0x${string}`)]: "disputeResolver",
    [keccak256(core.halfCode as `0x${string}`)]: "governor",
  };
  return { ...original, RECOGNISED_CODE: { 1: { code, cloneTargets: {}, proxies: {} } } };
});

const { useCase, useCaseFigure, useCaseFile, useCasePeriods, useCaseRounds, useCourtPath } =
  await import("./caseReads.ts");
const {
  useAppliedRuling,
  useCaseEvidence,
  useCaseRuling,
  useEvidenceFiles,
  useFirstCourt,
  useLosingSide,
  useRoundCause,
  useRoundCounts,
  useRoundReasons,
} = await import("./caseHistoryReads.ts");

/** What each hook gave its part of the page on the last render. */
interface Shown {
  case: ReturnType<typeof useCase>;
  rounds: ReturnType<typeof useCaseRounds>;
  periods: ReturnType<typeof useCasePeriods>;
  evidence: ReturnType<typeof useCaseEvidence>;
  files: ReturnType<typeof useEvidenceFiles>;
  ruling: ReturnType<typeof useCaseRuling>;
  counts: ReturnType<typeof useRoundCounts>;
  reasons: ReturnType<typeof useRoundReasons>;
  cause: ReturnType<typeof useRoundCause>;
  applied: ReturnType<typeof useAppliedRuling>;
  losing: ReturnType<typeof useLosingSide>;
  file: ReturnType<typeof useCaseFile>;
  court: ReturnType<typeof useFirstCourt>;
}
type Report = <K extends keyof Shown>(name: K, value: Shown[K]) => void;

interface View {
  /** Ethereum unless given. */
  readonly chainId?: 1 | 100;
  /** The connected account, for the case's figure. */
  readonly account?: `0x${string}`;
  /** The page of the open evidence card; none: it is closed. */
  readonly page?: number;
  /** The chosen round of the open dispute history; none: it is closed. */
  readonly round?: number;
}

function CasePage({ report, ...view }: View & { readonly report: Report }) {
  const state = useCase({ chainId: view.chainId ?? 1, account: view.account }, CASE, "case");
  report("case", state);
  if (state.data?.dispute === undefined) return null;
  return <Found snapshot={state.data} isCurrent={state.isCurrent} report={report} {...view} />;
}

interface Part {
  readonly snapshot: CaseSnapshot;
  readonly isCurrent: boolean;
  readonly report: Report;
}

function Found({ snapshot, isCurrent, report, account, page, round }: Part & View) {
  const rounds = useCaseRounds(snapshot, isCurrent, "rounds");
  const periods = useCasePeriods(snapshot, "periods");
  useCourtPath({ chainId: snapshot.chainId, account }, snapshot.dispute.subcourtID, "path");
  useCaseFigure(snapshot, account, "figure");
  const file = useCaseFile(snapshot);
  const ruling = useCaseRuling(snapshot, isCurrent, "ruling");
  report("rounds", rounds);
  report("periods", periods);
  report("ruling", ruling);
  report("evidence", useCaseEvidence(snapshot, "evidence"));
  report("cause", useRoundCause(snapshot, rounds.data, ruling.data, "cause"));
  report("applied", useAppliedRuling(snapshot, rounds.data, ruling.data, "applied"));
  report("losing", useLosingSide(snapshot, ruling, periods, "losing side"));
  report("file", file);
  report("court", useFirstCourt(snapshot, rounds, file));
  return (
    <>
      {page !== undefined && <Files snapshot={snapshot} report={report} page={page} />}
      {round !== undefined && <Round snapshot={snapshot} isCurrent={isCurrent} report={report} round={round} />}
    </>
  );
}

function Files({ snapshot, report, page }: Omit<Part, "isCurrent"> & { readonly page: number }) {
  const { data } = useCaseEvidence(snapshot, "evidence");
  return data === undefined ? null : <FilesOf {...{ snapshot, report, page }} list={data} />;
}

function FilesOf(props: Omit<Part, "isCurrent"> & { page: number; list: NonNullable<Shown["evidence"]["data"]> }) {
  props.report("files", useEvidenceFiles(props.snapshot, props.list, props.page, "file"));
  return null;
}

function Round({ snapshot, isCurrent, report, round }: Part & { readonly round: number }) {
  const { data } = useCaseRounds(snapshot, isCurrent, "rounds");
  return data === undefined ? null : <RoundOf {...{ snapshot, isCurrent, report, round }} rounds={data} />;
}

function RoundOf({
  snapshot,
  isCurrent,
  report,
  round,
  rounds,
}: Part & { readonly round: number; readonly rounds: NonNullable<Shown["rounds"]["data"]> }) {
  report("counts", useRoundCounts(snapshot, isCurrent, rounds, round, "counts"));
  report("reasons", useRoundReasons(snapshot, isCurrent, rounds, round, "reasons"));
  return null;
}

/** Opens the case page; `history` holds everything it has shown. */
async function open(w: ReturnType<typeof world>, first: View = {}) {
  const shown: Partial<Shown> = {};
  const history: Partial<Shown>[] = [];
  const report: Report = (name, value) => {
    shown[name] = value;
    history.push({ [name]: value });
  };
  const tree = (view: View | undefined) => (
    <QueryProvider client={w.client}>
      <ServicesProvider services={w.services}>
        {view === undefined ? null : <CasePage {...view} report={report} />}
      </ServicesProvider>
    </QueryProvider>
  );
  const rendered = render(tree(first));
  await pass(0);
  return {
    shown,
    history,
    /** Opens or closes cards; `undefined` leaves the case page. */
    async go(view: View | undefined) {
      for (const name of Object.keys(shown)) delete shown[name as keyof Shown];
      rendered.rerender(tree(view));
      await pass(0);
    },
  };
}

/** The visitor comes back to the tab. */
async function comeBack() {
  act(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await pass(0);
}

const press = async (onPress: (() => void) | undefined) => {
  act(() => onPress?.());
  await pass(0);
};

/** What the index, the file server, the case-file service and the justifications' service answer. */
let web: {
  /** The index's evidence rows. */
  rows: object[] | "down";
  /** Each file's body by its address, or what makes its answer; one that is not here cannot be downloaded. */
  readonly files: Map<string, unknown>;
  /** The justifications of every round. */
  reasons: object[] | "down";
  /** Runs before each answer: a promise holds it. */
  before: ((what: string) => Promise<void> | void) | undefined;
  /** Every request: a file's address, "index", "draws", "service" or "reasons". */
  readonly asked: string[];
};

function serve() {
  web = { rows: [], files: new Map(), reasons: [], before: undefined, asked: [] };
  const answer = (body: unknown) => {
    if (body === undefined || body === "down") return undefined;
    return typeof body === "function" ? (body as () => Response)() : Response.json(body);
  };
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const what =
      input === SUBGRAPH
        ? String(init?.body).includes("evidenceGroup")
          ? "index"
          : "draws"
        : input.startsWith(SERVICE)
          ? "service"
          : input.startsWith(JUSTIFICATIONS)
            ? "reasons"
            : input.slice(GATEWAY.length);
    web.asked.push(what);
    await web.before?.(what);
    const { rows, reasons } = web;
    const response = {
      index: () => answer(rows === "down" ? rows : { data: { dispute: { evidenceGroup: { evidence: rows } } } }),
      draws: () => answer({ data: { draws: [], tokenAndETHShifts: [] } }),
      service: () => answer({ metaEvidenceUri: CASE_FILE }),
      reasons: () => answer(reasons === "down" ? reasons : { payload: { justifications: reasons } }),
    }[what];
    const given = response === undefined ? answer(web.files.get(what)) : response();
    if (given === undefined) throw new TypeError("Failed to fetch");
    return given;
  });
}

const askedOf = (what: string) => web.asked.filter((asked) => asked === what).length;

const KLEROS_LIQUID = addresses[1].klerosLiquid;
const hex = (block: bigint) => `0x${block.toString(16)}`;
/** A file's address (no real content id). */
const fileUri = (name: string | number) => `/ipfs/Qm${"e".repeat(44)}/${name}.json`;
const CASE_FILE = fileUri("case");

const rulingAnswer = (ruling: bigint): Answer => ({
  chainId: 1,
  to: KLEROS_LIQUID,
  data: calldata("currentRuling(uint256)", CASE),
  result: words(ruling),
});
/** Counts the node's requests of one contract function, answered or not; `fail` makes them fail. */
function requestsOf(w: ReturnType<typeof world>, signature: string) {
  const counted = { count: 0, fail: false };
  const { before } = w.node;
  w.node.before = async (request) => {
    await before?.(request);
    if (!calls(signature, request)) return;
    counted.count++;
    if (counted.fail) throw new Error("header not found");
  };
  return counted;
}

/** A round of three seats, the first of which voted for `choices`. */
const voted = (...choices: readonly bigint[]) => ({
  seats: ([A, B, ARBITRABLE] as const).map((account, seat): SeatModel => {
    const choice = choices[seat];
    return choice === undefined ? { account } : { account, voted: true, choice };
  }),
});

/** The logs of the case's creation, at blocks 100 and 200. */
const created: readonly RawLog[] = [
  metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 0n, uri: CASE_FILE, block: 100, logIndex: 0 }),
  disputeLog({
    emitter: ARBITRABLE,
    arbitrator: KLEROS_LIQUID,
    disputeId: CASE,
    metaEvidenceId: 0n,
    evidenceGroupId: 5n,
    block: 200,
    logIndex: 1,
  }),
];
/** One submission: its log and the index's row of it. */
const submission = (name: string | number, block: number) => ({
  log: evidenceLog({
    emitter: ARBITRABLE,
    arbitrator: KLEROS_LIQUID,
    evidenceGroupId: 5n,
    party: A,
    uri: fileUri(name),
    block,
    logIndex: 0,
  }),
  row: { URI: fileUri(name), sender: A.toLowerCase(), creationTime: `${1_700_000_000 + block}` },
});

/** The data of a submission's log with this text as its address. */
const submissionData = (uri: string) =>
  evidenceLog({
    emitter: ARBITRABLE,
    arbitrator: KLEROS_LIQUID,
    evidenceGroupId: 5n,
    party: A,
    uri,
    block: 0,
    logIndex: 0,
  }).data;

/** Puts submissions on the chain and in the index, and the file of each on the file server. */
function submit(w: ReturnType<typeof world>, ...submissions: readonly ReturnType<typeof submission>[]) {
  w.node.logs.push(...submissions.map(({ log }) => log));
  if (web.rows !== "down") web.rows.push(...submissions.map(({ row }) => row));
  for (const { row } of submissions) web.files.set(row.URI, { title: row.URI });
}

/** A case at its first block with these submissions. */
function submitted(...submissions: readonly ReturnType<typeof submission>[]) {
  const w = world();
  w.node.logs.push(...created);
  submit(w, ...submissions);
  return w;
}

/** The log reads the node was asked for, by the event of each; `down` fails those of one event. */
function logReads(w: ReturnType<typeof world>) {
  const asked: string[] = [];
  const down = new Map<string, () => Error>();
  const names = new Map(Object.entries(topic0).map(([name, topic]) => [topic as string, name]));
  w.node.before = ({ method, topics }) => {
    if (method !== "eth_getLogs") return;
    const name = names.get(topics?.[0] ?? "") ?? "other";
    asked.push(name);
    const error = down.get(name);
    if (error !== undefined) throw error();
  };
  return { asked, down };
}

const uris = (page: { readonly shown: Partial<Shown> }) => page.shown.evidence?.data?.entries.map(({ uri }) => uri);

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  core.loadCaseFile.mockReset().mockImplementation(() => Promise.resolve(loaded()));
  serve();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the evidence list", () => {
  it("is pending while it is first read, then has every submission, newest first", async () => {
    const w = submitted(submission("one", 210), submission("two", 220));
    const held = deferred<undefined>();
    web.before = (what) => (what === "index" ? held.promise : undefined);
    const page = await open(w);
    expect(page.shown.evidence).toMatchObject({ isPending: true, isError: false, data: undefined });
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.evidence).toMatchObject({ isPending: false, isError: false, incomplete: undefined });
    expect(page.shown.evidence?.onRetryDates).toBeUndefined();
    expect(uris(page)).toEqual([fileUri("two"), fileUri("one")]);
  });

  it("of a case without submissions is empty, and complete", async () => {
    const page = await open(submitted());
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: undefined, data: { entries: [] } });
  });

  it("is read again when the visitor comes back a minute after the last read: one log read and one of the index", async () => {
    const w = submitted(submission("one", 210));
    const { asked } = logReads(w);
    const page = await open(w);
    submit(w, submission("two", 220));
    await pass(MINUTE - 5_000);
    asked.length = 0;
    web.asked.length = 0;
    await comeBack();
    expect([...asked, ...web.asked]).toEqual([]);
    await pass(5_000);
    expect(uris(page)).toEqual([fileUri("one")]);
    await comeBack();
    expect([...asked, ...web.asked]).toEqual(["Evidence", "index"]);
    expect(uris(page)).toEqual([fileUri("two"), fileUri("one")]);
    await comeBack();
    expect([...asked, ...web.asked]).toEqual(["Evidence", "index"]);
  });

  it("is read again on a later visit to the case after a minute, not before", async () => {
    const w = submitted(submission("one", 210));
    const { asked } = logReads(w);
    const page = await open(w);
    submit(w, submission("two", 220));
    asked.length = 0;
    await page.go(undefined);
    await page.go({});
    expect(asked).toEqual([]);
    await page.go(undefined);
    await pass(10 * MINUTE);
    await page.go({});
    expect(asked).toEqual(["Evidence"]);
    expect(uris(page)).toEqual([fileUri("two"), fileUri("one")]);
  });

  it("of an executed case is read once", async () => {
    const w = submitted(submission("one", 210));
    w.set(disputeAnswers(model({ period: 4, ruled: true, rounds: [voted(1n)] })), [rulingAnswer(1n)]);
    const { asked } = logReads(w);
    const page = await open(w);
    expect(uris(page)).toEqual([fileUri("one")]);
    const before = asked.filter((name) => name === "Evidence").length;
    await pass(2 * MINUTE);
    await comeBack();
    await page.go(undefined);
    await pass(2 * MINUTE);
    await page.go({});
    expect(asked.filter((name) => name === "Evidence")).toHaveLength(before);
    expect(askedOf("index")).toBe(1);
  });

  it("that could not be read at first is read by Retry, as a first read is", async () => {
    const w = submitted(submission("one", 210));
    const { down } = logReads(w);
    down.set("Dispute", providerErrors.range);
    const rows = web.rows;
    web.rows = "down";
    const page = await open(w);
    expect(page.shown.evidence).toMatchObject({ isPending: false, isError: true, data: undefined });
    web.rows = rows;
    await press(page.shown.evidence?.onRetry);
    // The chain never confirmed it.
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: "range-error" });
    expect(uris(page)).toEqual([fileUri("one")]);
  });

  it("that could not be read at first is read again on coming back a minute after the failure, not before", async () => {
    const w = submitted(submission("one", 210));
    const { down } = logReads(w);
    down.set("Dispute", providerErrors.range);
    const rows = web.rows;
    web.rows = "down";
    const page = await open(w);
    web.rows = rows;
    await pass(MINUTE / 2);
    await comeBack();
    expect(page.shown.evidence).toMatchObject({ isError: true, data: undefined });
    expect(askedOf("index")).toBe(1);
    await pass(MINUTE / 2);
    await comeBack();
    expect(uris(page)).toEqual([fileUri("one")]);
  });

  it("not checked on the chain says so, also when it is empty, and a failed later read changes nothing", async () => {
    const w = submitted(submission("one", 210));
    const { asked, down } = logReads(w);
    down.set("Evidence", providerErrors.throttled);
    web.rows = [];
    const page = await open(w);
    // Core tries the logs twice.
    await pass(1_000);
    const first = page.shown.evidence;
    expect(first).toMatchObject({ isError: false, incomplete: "throttled", data: { entries: [] } });
    await pass(MINUTE);
    asked.length = 0;
    await comeBack();
    expect(asked).toEqual(["Evidence"]);
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: "throttled", data: first?.data });
    down.clear();
    await pass(MINUTE);
    await comeBack();
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: undefined });
    expect(uris(page)).toEqual([fileUri("one")]);
  });

  it("without dates has a Retry that asks the index alone, and the next return reads the whole list", async () => {
    const w = submitted(submission("one", 210));
    const { asked } = logReads(w);
    const rows = web.rows;
    web.rows = "down";
    const page = await open(w);
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: undefined });
    expect(page.shown.evidence?.data?.entries).toMatchObject([{ uri: fileUri("one"), submittedAt: undefined }]);
    asked.length = 0;
    await press(page.shown.evidence?.onRetryDates);
    expect(page.shown.evidence).toMatchObject({ isError: false });
    expect(page.shown.evidence?.onRetryDates).toBeDefined();
    web.rows = rows;
    await press(page.shown.evidence?.onRetryDates);
    expect(asked).toEqual([]);
    expect(page.shown.evidence?.data?.entries).toMatchObject([{ submittedAt: "1700000210" }]);
    expect(page.shown.evidence?.onRetryDates).toBeUndefined();
    await pass(MINUTE);
    await comeBack();
    expect(asked).toEqual(["Evidence"]);
  });

  it.each([
    ["the index fails", undefined],
    ["the provider throttles", providerErrors.throttled],
    ["the log read fails, with a good and empty index", providerErrors.failed],
  ])("stays, and says it could not refresh, when %s, until a later read is good", async (_, error) => {
    const w = submitted(submission("one", 210));
    const { asked, down } = logReads(w);
    const page = await open(w);
    const first = page.shown.evidence?.data;
    const rows = web.rows;
    if (error === undefined) web.rows = "down";
    else {
      web.rows = [];
      down.set("Evidence", error);
    }
    await pass(MINUTE);
    await comeBack();
    expect(page.shown.evidence).toMatchObject({ isError: true, incomplete: undefined, data: first });
    // The minute counts from this attempt, and Retry does not wait for it.
    await pass(MINUTE / 2);
    asked.length = 0;
    await comeBack();
    expect(asked).toEqual([]);
    web.rows = rows;
    down.clear();
    submit(w, submission("two", 220));
    await press(page.shown.evidence?.onRetry);
    expect(asked).toEqual(["Evidence"]);
    expect(page.shown.evidence).toMatchObject({ isError: false });
    expect(uris(page)).toEqual([fileUri("two"), fileUri("one")]);
  });

  it("the provider refuses to read again stays, may lack evidence, and is not asked for any more", async () => {
    const w = submitted(submission("one", 210));
    const { asked, down } = logReads(w);
    const page = await open(w);
    const first = page.shown.evidence?.data;
    down.set("Evidence", providerErrors.range);
    await pass(MINUTE);
    await comeBack();
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: "range-error", data: first });
    asked.length = 0;
    web.asked.length = 0;
    await pass(2 * MINUTE);
    await comeBack();
    expect([...asked, ...web.asked]).toEqual([]);
    expect(page.shown.evidence).toMatchObject({ isError: false, incomplete: "range-error", data: first });
  });
});

describe("the evidence files", () => {
  const files = (page: Awaited<ReturnType<typeof open>>) =>
    new Map(page.shown.files?.map(({ entry, file }) => [entry.uri, file]));
  const isLoaded = ({ file }: NonNullable<Shown["files"]>[number]) => file.data?.state === "loaded";
  const isFile = (what: string) => what.startsWith("/ipfs/");
  const many = (count: number) => Array.from({ length: count }, (_, n) => submission(n, 210 + n));

  it("load only while the card is open, and stay when it is closed", async () => {
    const w = submitted(submission("one", 210), submission("two", 220));
    const page = await open(w);
    expect(web.asked.filter(isFile)).toEqual([]);
    await page.go({ page: 1 });
    expect(page.shown.files?.map(({ file }) => file.data)).toEqual([
      { state: "loaded", evidenceJSON: { title: fileUri("two") } },
      { state: "loaded", evidenceJSON: { title: fileUri("one") } },
    ]);
    await page.go({});
    await page.go({ page: 1 });
    expect(page.shown.files?.every(isLoaded)).toBe(true);
    expect(web.asked.filter(isFile)).toEqual([fileUri("two"), fileUri("one")]);
  });

  it("stop when the card is closed, and load when it is opened again", async () => {
    const w = submitted(...many(10));
    const held = deferred<undefined>();
    web.before = (what) => (isFile(what) ? held.promise : undefined);
    const page = await open(w, { page: 1 });
    // Core asks for 6 at a time.
    expect(web.asked.filter(isFile)).toHaveLength(6);
    await page.go({});
    held.resolve(undefined);
    await pass(1_000);
    expect(web.asked.filter(isFile)).toHaveLength(6);
    await page.go({ page: 1 });
    expect(page.shown.files?.filter(isLoaded)).toHaveLength(10);
  });

  it("of page 1 stop when page 2 is pressed while they load: they are pending, not failed, and load on return", async () => {
    const w = submitted(...many(130));
    const held = deferred<undefined>();
    web.before = (what) => (isFile(what) ? held.promise : undefined);
    const page = await open(w, { page: 1 });
    expect(page.shown.files).toHaveLength(100);
    expect(page.shown.files?.every(({ file }) => file.isPending)).toBe(true);
    await page.go({ page: 2 });
    // Page 2's own files do not wait for page 1's.
    expect(web.asked.filter(isFile).slice(6)).toEqual([29, 28, 27, 26, 25, 24].map(fileUri));
    held.resolve(undefined);
    await pass(1_000);
    expect(page.shown.files).toHaveLength(30);
    expect(page.shown.files?.every(isLoaded)).toBe(true);
    expect(web.asked.filter(isFile)).toHaveLength(36);
    web.before = () => new Promise(() => undefined);
    await page.go({ page: 1 });
    expect(page.shown.files?.every(({ file }) => file.isPending)).toBe(true);
    await page.go({});
    web.before = undefined;
    await page.go({ page: 1 });
    await pass(1_000);
    expect(page.shown.files?.every(isLoaded)).toBe(true);
    expect(page.history.some((shown) => shown.files?.some(({ file }) => file.isError))).toBe(false);
  });

  it("that two pages share does not stop with the first of them", async () => {
    const w = submitted(submission("same", 200), ...many(99), submission("same", 500));
    const held = deferred<undefined>();
    web.before = (what) => (what === fileUri("same") ? held.promise : undefined);
    const page = await open(w, { page: 1 });
    await page.go({ page: 2 });
    expect(page.shown.files).toMatchObject([{ entry: { uri: fileUri("same") }, file: { isPending: true } }]);
    held.resolve(undefined);
    await pass(0);
    expect(page.shown.files?.every(isLoaded)).toBe(true);
    expect(page.history.some((shown) => shown.files?.some(({ file }) => file.isError))).toBe(false);
  });

  it("of a new entry is asked for alone, while others load and one is loaded again", async () => {
    const w = submitted(...many(103));
    web.files.delete(fileUri(0));
    const page = await open(w);
    await pass(MINUTE - 1_000);
    const held = deferred<undefined>();
    web.before = (what) => (what === fileUri(1) ? held.promise : undefined);
    await page.go({ page: 2 });
    expect(page.shown.files).toMatchObject([
      { entry: { uri: fileUri(2) }, file: { data: { state: "loaded" } } },
      { entry: { uri: fileUri(1) }, file: { isPending: true } },
      { entry: { uri: fileUri(0) }, file: { isError: true, data: undefined, errorTitle: "file" } },
    ]);
    web.before = (what) => (isFile(what) ? held.promise : undefined);
    web.files.set(fileUri(0), { title: "zero" });
    await press(files(page).get(fileUri(0))?.onRetry);
    submit(w, submission("new", 500));
    await pass(1_000);
    web.asked.length = 0;
    await comeBack();
    // The new entry stands on page 1 and moves one from there to page 2.
    expect(page.shown.files?.map(({ entry }) => entry.uri)).toEqual([3, 2, 1, 0].map(fileUri));
    expect(web.asked).toEqual(["index", fileUri(3)]);
    expect(page.shown.files?.map(({ file }) => file.isPending)).toEqual([true, false, true, true]);
    held.resolve(undefined);
    await pass(1_000);
    expect(page.shown.files?.every(isLoaded)).toBe(true);
    expect(web.asked).toEqual(["index", fileUri(3)]);
  });

  it("that failed are loaded again one by one by their own Retry, and on the next opening", async () => {
    const w = submitted(submission("one", 210), submission("two", 220), submission("three", 230));
    web.files.delete(fileUri("one"));
    web.files.delete(fileUri("two"));
    const page = await open(w, { page: 1 });
    expect(page.shown.files?.map(({ file }) => file.isError)).toEqual([false, true, true]);
    web.files.set(fileUri("one"), { title: "one" });
    web.files.set(fileUri("two"), { title: "two" });
    web.asked.length = 0;
    await press(files(page).get(fileUri("one"))?.onRetry);
    expect(web.asked).toEqual([fileUri("one")]);
    expect(page.shown.files?.map(({ file }) => file.isError)).toEqual([false, true, false]);
    await page.go({});
    await page.go({ page: 1 });
    expect(web.asked).toEqual([fileUri("one"), fileUri("two")]);
    expect(page.shown.files?.every(isLoaded)).toBe(true);
  });

  it("that failed are loaded by Retry also after another page was left while it loaded", async () => {
    const w = submitted(...many(101));
    web.files.delete(fileUri(100));
    const page = await open(w, { page: 1 });
    web.before = () => new Promise(() => undefined);
    await page.go({ page: 2 });
    web.before = undefined;
    await page.go({ page: 1 });
    expect(files(page).get(fileUri(100))).toMatchObject({ isError: true });
    web.files.set(fileUri(100), { title: "hundred" });
    await press(files(page).get(fileUri(100))?.onRetry);
    expect(files(page).get(fileUri(100))).toMatchObject({ isError: false, data: { state: "loaded" } });
  });

  it("say what is wrong with one that arrived, which is no failure", async () => {
    const w = submitted();
    const add = (uri: string, block: number, body: unknown) => {
      submit(w, submission(block, block));
      const log = w.node.logs.at(-1) as RawLog;
      w.node.logs.splice(-1, 1, { ...log, data: submissionData(uri) });
      web.files.set(uri, body);
    };
    add(fileUri("large"), 210, { title: "x".repeat(70_000) });
    add(fileUri("text"), 211, () => new Response("not json"));
    add(fileUri("list"), 212, []);
    add("a sentence in place of an address", 213, undefined);
    add(`/ipfs/${"x".repeat(9_000)}`, 214, undefined);
    const page = await open(w, { page: 1 });
    expect(page.shown.files?.map(({ file }) => [file.isError, file.data?.state])).toEqual([
      [false, "not-content-addressed"],
      [false, "not-content-addressed"],
      [false, "invalid"],
      [false, "not-json"],
      [false, "too-large"],
    ]);
    expect(page.shown.files?.map(({ entry }) => entry.uriTooLong)).toEqual([true, ...Array<undefined>(4)]);
  });

  it("stay when the list gets its dates, and are shown for each entry that names them", async () => {
    const w = submitted(submission("one", 210), submission("one", 220));
    // The index gives its rows in no order of time.
    const rows = (web.rows as object[]).toReversed();
    web.rows = "down";
    const page = await open(w, { page: 1 });
    expect(page.shown.files).toMatchObject([
      { entry: { submittedAt: undefined }, file: { data: { state: "loaded" } } },
      { entry: { submittedAt: undefined }, file: { data: { state: "loaded" } } },
    ]);
    web.rows = rows;
    await press(page.shown.evidence?.onRetryDates);
    expect(page.shown.files?.map(({ entry }) => entry.submittedAt)).toEqual(["1700000220", "1700000210"]);
    expect(askedOf(fileUri("one"))).toBe(1);
  });
});

/** The case in the appeal period, or in `period`, with these rounds and this ruling. */
const ruled = (ruling: bigint, changes: Parameters<typeof model>[0] = {}) => [
  ...disputeAnswers(model({ period: 3, rounds: [voted(1n, 1n)], ...changes })),
  ...courtAnswers(1, 2n, true, LENGTHS),
  ...courtAnswers(1, 0n, false, LENGTHS),
  rulingAnswer(ruling),
];
const RULING = "currentRuling(uint256)";
const COUNTER = "getVoteCounter(uint256,uint256)";

describe("the court's ruling", () => {
  it.each([0, 2])("is not read in period %d", async (period) => {
    const w = world(ruled(1n, { period }));
    const page = await open(w);
    await pass(MINUTE);
    expect(page.shown.ruling).toMatchObject({ isPending: true, isError: false, data: undefined });
    expect(w.sent(RULING)).toEqual([]);
  });

  it("is read once at the case's block, and again when the period changes", async () => {
    const w = world(ruled(1n));
    const page = await open(w);
    expect(page.shown.ruling).toMatchObject({ isPending: false, isError: false, data: 1n });
    await pass(3 * MINUTE);
    expect(w.sent(RULING).map((call) => call.block)).toEqual([hex(FIRST)]);
    w.set(ruled(2n, { period: 4, lastPeriodChange: BigInt(OPENED + 180) }));
    page.history.length = 0;
    await pass(MINUTE);
    expect(page.shown.ruling?.data).toBe(2n);
    expect(w.sent(RULING).map((call) => call.block)).toEqual([FIRST, FIRST + 20n].map(hex));
    // Nothing of the old period is shown under the new one.
    const later = page.history.slice(page.history.findIndex((shown) => shown.case?.data?.dispute?.period === 4));
    expect(later.some((shown) => shown.ruling?.data === 1n)).toBe(false);
  });

  it("that failed is read again each minute in the appeal period", async () => {
    const w = world(ruled(1n));
    const asked = requestsOf(w, RULING);
    asked.fail = true;
    const page = await open(w);
    expect(page.shown.ruling).toMatchObject({ isError: true, data: undefined, errorTitle: "ruling" });
    await pass(MINUTE);
    expect(asked.count).toBe(2);
    asked.fail = false;
    await pass(MINUTE);
    expect(page.shown.ruling?.data).toBe(1n);
    await pass(2 * MINUTE);
    expect(asked.count).toBe(3);
  });

  it("that failed in the execution period is read by Retry alone, once, after the case", async () => {
    const w = world(ruled(1n, { period: 4 }));
    const asked = requestsOf(w, RULING);
    asked.fail = true;
    const page = await open(w);
    await pass(2 * MINUTE + 12_000);
    expect(asked.count).toBe(1);
    asked.fail = false;
    await press(page.shown.ruling?.onRetry);
    expect(page.shown.ruling).toMatchObject({ isError: false, data: 1n });
    expect(w.sent(RULING).map((call) => call.block)).toEqual([hex(FIRST + 11n)]);
  });

  it("is not read for a state kept from an earlier view", async () => {
    const w = world(ruled(1n));
    const asked = requestsOf(w, RULING);
    asked.fail = true;
    const page = await open(w);
    await page.go(undefined);
    const state = requestsOf(w, "disputes(uint256)");
    state.fail = true;
    asked.count = 0;
    await page.go({});
    expect(page.shown.case).toMatchObject({ isError: true, isCurrent: false });
    expect(asked.count).toBe(0);
  });
});

describe("a round's votes", () => {
  const counts = (page: Awaited<ReturnType<typeof open>>) => {
    const data = page.shown.counts?.data;
    return data?.status === "counted" ? [...data.votes].filter(([, votes]) => votes > 0n) : data;
  };

  it("are the contract's, read at the newest block when the history opens, and kept", async () => {
    const w = world(ruled(1n, { rounds: [voted(1n, 2n, 1n)] }));
    const page = await open(w);
    await pass(MINUTE);
    expect(w.sent(COUNTER)).toEqual([]);
    const held = deferred<undefined>();
    w.node.before = (request) => (calls(COUNTER, request) ? held.promise : undefined);
    await page.go({ round: 0 });
    expect(page.shown.counts).toMatchObject({ isPending: true, isError: false, data: undefined });
    held.resolve(undefined);
    await pass(0);
    expect(counts(page)).toEqual([
      [1n, 2n],
      [2n, 1n],
    ]);
    await page.go({});
    await pass(10 * MINUTE);
    await page.go({ round: 0 });
    expect(counts(page)).toHaveLength(2);
    expect(w.sent(COUNTER).map((call) => call.block)).toEqual([hex(FIRST + 5n)]);
  });

  it("have no number while the round is open; an earlier round has its own", async () => {
    const w = world(ruled(0n, { period: 2, rounds: [voted(1n, 2n, 1n), voted(2n)] }));
    const page = await open(w, { round: 1 });
    expect(page.shown.counts).toMatchObject({ isPending: false, isError: false, data: { status: "open" } });
    expect(page.shown.reasons).toMatchObject({ isPending: false, isError: false, data: { status: "open" } });
    expect(w.sent(COUNTER)).toEqual([]);
    expect(askedOf("reasons")).toBe(0);
    await page.go({ round: 0 });
    expect(counts(page)).toEqual([
      [1n, 2n],
      [2n, 1n],
    ]);
  });

  it("are counted from the seats where the case has too many choices for the contract's counter", async () => {
    const w = world(ruled(600n, { numberOfChoices: 600n, rounds: [voted(600n, 3n, 600n)] }));
    const page = await open(w, { round: 0 });
    expect(counts(page)).toEqual([
      [3n, 1n],
      [600n, 2n],
    ]);
  });

  it.each([
    ["counter", 2n],
    ["seats", 600n],
  ])("from before the last vote are a failure, not kept: the %s", async (_, numberOfChoices) => {
    const late = ruled(1n, { numberOfChoices, rounds: [voted(1n, 1n, 2n)] });
    const early = disputeAnswers(model({ period: 3, numberOfChoices, rounds: [voted(1n, 1n)] }));
    // A node that is behind: the case as it is, its counter and its seats as they were.
    const w = world([...late.filter(({ data }) => !isVoteRead(data)), ...early.filter(({ data }) => isVoteRead(data))]);
    const page = await open(w, { round: 0 });
    expect(page.shown.counts).toMatchObject({ isPending: false, isError: true, data: undefined });
    w.set(late);
    await pass(MINUTE);
    expect(page.shown.counts).toMatchObject({ isError: true });
    await press(page.shown.counts?.onRetry);
    expect(page.shown.counts).toMatchObject({ isError: false });
    expect(counts(page)).toEqual([
      [1n, 2n],
      [2n, 1n],
    ]);
  });

  it("of more seats than core counts are none, which is no failure", async () => {
    const w = world(ruled(1n, { numberOfChoices: 600n, rounds: [{ ...voted(1n), length: 2_049n }] }));
    const page = await open(w, { round: 0 });
    expect(page.shown.counts).toMatchObject({ isError: false, data: { status: "uncountable" } });
  });
});

const isVoteRead = (data: string) =>
  [COUNTER, "getVote(uint256,uint256,uint256)"].some((signature) => data.startsWith(calldata(signature)));

describe("a round's reasons", () => {
  const row = (voteID: number, justification: string) => ({ voteID, justification, disputeIDAndAppeal: `${CASE}-0` });

  it("each have the choice their seat voted for, and are kept; one whose seat did not vote is left out", async () => {
    web.reasons = [row(0, "Because."), row(1, "I refuse."), row(2, "Too late.")];
    const page = await open(world(ruled(1n, { rounds: [voted(1n, 0n)] })), { round: 0 });
    expect(page.shown.reasons).toMatchObject({ isPending: false, isError: false });
    expect(page.shown.reasons?.data).toEqual({
      status: "read",
      reasons: [
        { voteID: 0n, text: "Because.", choice: 1n },
        { voteID: 1n, text: "I refuse.", choice: 0n },
      ],
    });
    await page.go({});
    await pass(10 * MINUTE);
    await page.go({ round: 0 });
    expect(askedOf("reasons")).toBe(1);
  });

  it("have the choices of the rounds' own block, whatever block the chain has reached", async () => {
    web.reasons = [row(0, "Because.")];
    const w = world(ruled(1n));
    let block = FIRST;
    w.node.latest = () => ({ number: block++, timestamp: OPENED });
    const page = await open(w, { round: 0 });
    expect(page.shown.reasons?.data).toMatchObject({ reasons: [{ choice: 1n }] });
    // The seats are read in one bundle, which holds the data of each read.
    const seat = calldata("getVote(uint256,uint256,uint256)").slice(2);
    const seats = w.requests.filter(({ data }) => data?.includes(seat));
    expect(seats.map((call) => call.block)).toEqual([hex(page.shown.rounds?.data?.snapshot.blockNumber ?? 0n)]);
  });

  it("may be none", async () => {
    const page = await open(world(ruled(1n)), { round: 0 });
    expect(page.shown.reasons).toMatchObject({ isError: false, data: { status: "read", reasons: [] } });
  });

  it("are pending, then failed when the service or a seat could not be read, until Retry", async () => {
    web.reasons = "down";
    const w = world(ruled(1n));
    const page = await open(w, { round: 0 });
    expect(page.history.some((shown) => shown.reasons?.isPending)).toBe(true);
    expect(page.shown.reasons).toMatchObject({ isPending: false, isError: true, data: undefined });
    web.reasons = [row(0, "Because.")];
    w.set(ruled(1n).filter(({ data }) => !isVoteRead(data)));
    await press(page.shown.reasons?.onRetry);
    expect(page.shown.reasons).toMatchObject({ isError: true, data: undefined });
    w.set(ruled(1n));
    await press(page.shown.reasons?.onRetry);
    expect(page.shown.reasons?.data).toMatchObject({ reasons: [{ text: "Because.", choice: 1n }] });
  });
});

describe("how the ruling came about", () => {
  it.each([0, 3])("is not read in period %d", async (period) => {
    const page = await open(world(ruled(0n, { period, rounds: [voted(1n, 2n)] })));
    expect(page.shown.cause).toMatchObject({ isPending: true, isError: false, data: undefined });
    expect(page.shown.applied).toMatchObject({ isPending: true, isError: false, data: undefined });
  });

  it("is the last round's votes, asked for only when the ruling alone does not tell", async () => {
    const jurors = world(ruled(1n, { period: 4 }));
    const byVotes = await open(jurors);
    expect(byVotes.shown.cause?.data).toMatchObject({ status: "known", cause: { tally: "most-votes" } });
    expect(jurors.sent(COUNTER)).toEqual([]);
    const byDefault = await open(world(ruled(0n, { period: 4, rounds: [voted(1n, 2n)] })));
    expect(byDefault.shown.cause?.data).toMatchObject({ status: "known", cause: { defaulted: "tie" } });
  });

  it("is read from the rounds and the state they were read in, whatever block the case has reached", async () => {
    const w = world(ruled(0n, { period: 4, rounds: [voted(1n, 2n)] }));
    const asked = requestsOf(w, RULING);
    asked.fail = true;
    const page = await open(w);
    await pass(MINUTE);
    asked.fail = false;
    await press(page.shown.ruling?.onRetry);
    expect(page.shown.case?.data?.blockNumber).toBe(FIRST + 5n);
    expect(page.shown.cause?.data).toMatchObject({ status: "known" });
    expect(w.sent(COUNTER).map((call) => call.block)).toEqual([hex(FIRST)]);
  });

  it("that failed is read by Retry from new rounds of the newest block", async () => {
    const w = world(ruled(0n, { period: 4, rounds: [voted(1n, 2n)] }));
    const asked = requestsOf(w, COUNTER);
    asked.fail = true;
    const page = await open(w);
    expect(page.shown.cause).toMatchObject({ isPending: false, isError: true, data: undefined });
    await pass(2 * MINUTE + 12_000);
    expect(asked.count).toBe(1);
    asked.fail = false;
    await press(page.shown.cause?.onRetry);
    expect(page.shown.cause).toMatchObject({ isError: false, data: { status: "known" } });
    expect(w.sent(COUNTER).map((call) => call.block)).toEqual([hex(FIRST + 11n)]);
    expect(page.shown.rounds?.data?.snapshot.blockNumber).toBe(FIRST + 11n);
  });

  it("that failed leaves the applied ruling as it was read when Retry reads the cause", async () => {
    const w = world(ruled(0n, { period: 4, ruled: true, rounds: [voted(1n, 2n)] }));
    w.node.logs.push(appliedLog(1n));
    const asked = requestsOf(w, COUNTER);
    asked.fail = true;
    const page = await open(w);
    const { applied } = page.shown;
    expect(applied?.data).toMatchObject({ status: "applied", sameAsCourt: false, source: "chain" });
    asked.fail = false;
    await press(page.shown.cause?.onRetry);
    expect(page.shown.cause).toMatchObject({ isError: false, data: { status: "known" } });
    // Another read may fail to confirm why the contract applied it.
    expect(page.shown.applied?.data).toBe(applied?.data);
  });

  /** Every request of the reads a decision is made of. */
  const decisionReads = (w: ReturnType<typeof world>) =>
    ["disputes(uint256)", "getDispute(uint256)", RULING, COUNTER].map((signature) => w.sent(signature).length);

  it("that does not agree with the ruling is read again with all it depends on, once, then told as it is", async () => {
    const w = world(ruled(0n, { period: 4, ruled: true, rounds: [voted(1n, 1n)] }));
    w.node.logs.push(appliedLog(0n));
    const held = deferred<undefined>();
    w.node.before = (request) => (calls(COUNTER, request) ? held.promise : undefined);
    const page = await open(w);
    expect(page.shown.applied?.data).toMatchObject({ status: "applied", source: "chain" });
    held.resolve(undefined);
    await pass(0);
    const disagreement = { isPending: false, isError: false, data: { status: "unreadable", reason: "inconsistent" } };
    expect(page.shown.cause).toMatchObject(disagreement);
    expect(decisionReads(w)).toEqual([2, 2, 2, 2]);
    // Core answers a second read of an applied ruling from its session.
    expect(page.shown.applied?.data).toMatchObject({ status: "applied", source: "session" });
    await pass(3 * MINUTE);
    expect(decisionReads(w)).toEqual([5, 2, 2, 2]);
    await press(page.shown.cause?.onRetry);
    expect(decisionReads(w)).toEqual([6, 3, 3, 3]);
    expect(page.shown.cause).toMatchObject(disagreement);
    await page.go(undefined);
    w.set(ruled(1n, { period: 4, ruled: true, rounds: [voted(1n, 1n)] }));
    await page.go({});
    await pass(0);
    expect(page.shown.cause?.data).toMatchObject({ status: "known", cause: { ruling: 1n } });
  });

  it("agrees with the ruling after they were read again: a new ruling comes with its own cause", async () => {
    const good = { period: 4, rounds: [voted(1n, 1n)] };
    const w = world([...at(FIRST, ruled(0n, good)), ...ruled(1n, good)]);
    let block = FIRST;
    w.node.latest = () => ({ number: block++, timestamp: OPENED });
    const page = await open(w);
    expect(page.shown.ruling?.data).toBe(1n);
    expect(page.shown.cause).toMatchObject({ isError: false, data: { status: "known", cause: { ruling: 1n } } });
    expect(page.shown.rounds?.data?.snapshot.blockNumber).toBe(FIRST + 1n);
    expect(page.history.some((shown) => shown.cause?.isError)).toBe(false);
  });

  it("of more seats than core counts cannot be told, which is no failure", async () => {
    const rounds = [{ ...voted(1n, 2n), length: 2_049n }];
    const page = await open(world(ruled(0n, { period: 4, numberOfChoices: 600n, rounds })));
    expect(page.shown.cause).toMatchObject({ isError: false, data: { reason: "too-many-seats" } });
  });
});

/** The log of the ruling the case's contract applied, minutes before the page opened. */
const appliedLog = (ruling: bigint): RawLog => ({
  ...(created[1] as RawLog),
  topics: [
    "0x394027a5fa6e098a1191094d1719d6929b9abc535fcc0c8f448d6a4e75622276",
    `0x${words(KLEROS_LIQUID).slice(2)}`,
    words(CASE),
  ],
  data: words(ruling),
  blockNumber: hex(FIRST - 5n),
});

describe("the ruling the case's contract applied", () => {
  it("is none until the case is executed, told without a request, and read then", async () => {
    const w = world(ruled(1n, { period: 4 }));
    const page = await open(w);
    expect(page.shown.applied).toMatchObject({ isError: false, data: { status: "not-executed" } });
    expect(w.requests.filter(({ method }) => method === "eth_getLogs")).toHaveLength(1);
    w.set(ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(2n));
    page.history.length = 0;
    await pass(MINUTE);
    const states = page.history.flatMap(({ applied }) => (applied === undefined ? [] : [applied]));
    expect(states.some(({ isPending }) => isPending)).toBe(true);
    expect(page.shown.applied?.data).toMatchObject({ status: "applied", applied: 2n, sameAsCourt: false });
    const { requests } = w;
    const before = requests.length;
    await pass(MINUTE);
    // The case alone.
    expect(requests.length - before).toBe(2);
  });

  it("that could not be read has failed until Retry", async () => {
    const w = world(ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(1n));
    w.node.before = ({ method, to }) => {
      if (method === "eth_getLogs" && to === undefined) throw providerErrors.failed();
    };
    const page = await open(w);
    await pass(10_000);
    expect(page.shown.applied).toMatchObject({ isPending: false, isError: true, data: undefined });
    w.node.before = undefined;
    await press(page.shown.applied?.onRetry);
    expect(page.shown.applied).toMatchObject({ isError: false, data: { status: "applied", sameAsCourt: true } });
  });

  it.each([
    ["has not reached the last period", OPENED - 12],
    ["has reached the last period, not the execution", PERIOD_START],
  ])("has failed until Retry when the node that is asked %s", async (_, start) => {
    const w = world(ruled(1n, { period: 4, ruled: true, lastPeriodChange: BigInt(start) }));
    w.node.logs.push({ ...appliedLog(2n), blockNumber: hex(FIRST) });
    const { latest } = w.node;
    let asked = 0;
    // The first is the case's own read.
    w.node.latest = () => (asked++ === 0 ? latest() : { number: FIRST - 2n, timestamp: OPENED - 24 });
    const page = await open(w);
    expect(page.shown.applied).toMatchObject({ isPending: false, isError: true, data: undefined });
    w.node.latest = latest;
    await press(page.shown.applied?.onRetry);
    expect(page.shown.applied).toMatchObject({ isError: false, data: { status: "applied", applied: 2n } });
  });

  it("without a log cannot be told, which is no failure, and is read again on the next visit", async () => {
    const w = world(ruled(1n, { period: 4, ruled: true }));
    const page = await open(w);
    expect(page.shown.applied).toMatchObject({ isError: false, data: { status: "unreadable" } });
    w.node.logs.push(appliedLog(1n));
    await page.go(undefined);
    await page.go({});
    expect(page.shown.applied?.data).toMatchObject({ status: "applied", sameAsCourt: true });
  });
});

describe("why the contract applied another ruling than the court's", () => {
  it("is read again on the next visit when that alone failed; the ruling it applied stays meanwhile", async () => {
    const w = world(ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(2n));
    let up = false;
    let asked = 0;
    w.node.before = ({ method }) => {
      if (method !== "eth_getCode") return;
      asked++;
      if (!up) throw providerErrors.failed();
    };
    const page = await open(w);
    await pass(10_000);
    const applied = { status: "applied", applied: 2n };
    expect(page.shown.applied).toMatchObject({ isError: false, data: { ...applied, reason: { status: "error" } } });
    up = true;
    page.history.length = 0;
    await page.go(undefined);
    await page.go({});
    expect(page.shown.applied?.data).toMatchObject({ ...applied, reason: { status: "unknown" } });
    expect(page.history.every((shown) => shown.applied === undefined || shown.applied.data !== undefined)).toBe(true);
    // One that was answered is kept.
    asked = 0;
    await page.go(undefined);
    await page.go({});
    expect(asked).toBe(0);
  });

  it("is read again on the next visit also when the contract's state was read from before its ruling", async () => {
    const local = 23n;
    const answer = (signature: string, id: bigint, result: Answer["result"]): Answer => ({
      chainId: 1,
      to: ARBITRABLE,
      data: calldata(signature, id),
      result,
    });
    const contract = (isRuled: boolean) => [
      answer("externalIDtoLocalID(uint256)", CASE, words(local)),
      answer("disputes(uint256)", local, words(128n, isRuled, 0n, CASE, 0n)),
    ];
    const executed = ruled(1n, { period: 4, ruled: true });
    const w = world([...executed, ...contract(false)]);
    w.node.code = core.shareCode;
    const log = (address: string, block: bigint, ...topics: readonly string[]): RawLog => ({
      ...appliedLog(2n),
      address,
      topics,
      blockNumber: hex(block),
    });
    w.node.logs.push(
      log(KLEROS_LIQUID, FIRST - 7n, appealTopics.AppealPossible, words(CASE), words(ARBITRABLE)),
      log(ARBITRABLE, FIRST - 6n, appealTopics.RulingFunded, words(local), words(0n), words(2n)),
      appliedLog(2n),
    );
    const page = await open(w);
    const applied = { status: "applied", applied: 2n };
    expect(page.shown.applied?.data).toMatchObject({ ...applied, reason: { status: "unreadable", what: "dispute" } });
    w.set(executed, contract(true));
    page.history.length = 0;
    await page.go(undefined);
    await page.go({});
    expect(page.shown.applied?.data).toMatchObject({ ...applied, reason: { status: "confirmed" } });
    expect(page.history.every((shown) => shown.applied === undefined || shown.applied.data !== undefined)).toBe(true);
  });
});

describe("the losing side's time", () => {
  const share = (basisPoints: bigint): Answer => ({
    chainId: 1,
    to: ARBITRABLE,
    data: calldata("loserAppealPeriodMultiplier()"),
    result: words(basisPoints),
  });
  const SHARE = "loserAppealPeriodMultiplier()";
  /** A case whose contract gives the losing side half of the appeal period: until 7,200 s after its start. */
  function sharing(...answers: readonly Answer[]) {
    const w = world([...ruled(1n), ...answers, share(5_000n)]);
    w.node.code = core.shareCode;
    return w;
  }
  const HALF = (PERIOD_START + 7_200) * 1000;

  it("is pending while it is read, then ends when the contract says, for everyone", async () => {
    const page = await open(sharing());
    expect(page.history.some((shown) => shown.losing?.isPending)).toBe(true);
    expect(page.shown.losing).toMatchObject({
      isPending: false,
      isError: false,
      data: { status: "known", endsAt: HALF },
    });
  });

  it.each([2, 4])("is nothing to speak of in period %d", async (period) => {
    const w = sharing(...ruled(1n, { period }));
    const asked = requestsOf(w, SHARE);
    w.set(ruled(1n, { period }), [share(5_000n)]);
    const page = await open(w);
    expect(page.shown.losing).toMatchObject({ isPending: false, isError: false, data: { status: "none" } });
    expect(asked.count).toBe(0);
  });

  it("is read each minute, so a new share of the contract gives a new end", async () => {
    const w = sharing();
    const asked = requestsOf(w, SHARE);
    const page = await open(w);
    w.set(ruled(1n), [share(2_500n)]);
    await pass(MINUTE);
    expect(asked.count).toBe(2);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: (PERIOD_START + 3_600) * 1000 });
  });

  it("of a new round is never the last one's, also while it is read and when that fails", async () => {
    const w = sharing();
    const page = await open(w);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: HALF });
    const held = deferred<undefined>();
    w.node.before = (request) => (calls(SHARE, request) ? held.promise : undefined);
    const start = PERIOD_START + 650;
    w.set(ruled(1n, { lastPeriodChange: BigInt(start), rounds: [voted(1n, 1n), voted(1n, 1n)] }), [share(5_000n)]);
    await pass(MINUTE);
    expect(page.shown.losing).toMatchObject({ isPending: true, data: undefined });
    held.reject(new Error("down"));
    await pass(10_000);
    expect(page.shown.losing).toMatchObject({ isError: true, data: undefined });
    w.node.before = undefined;
    await press(page.shown.losing?.onRetry);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: (start + 7_200) * 1000 });
  });

  it("follows the length of the appeal period, which the court's governor can change", async () => {
    const w = sharing();
    const page = await open(w);
    const longer = [3600, 7200, 10_800, 28_800] as const;
    w.set(disputeAnswers(model({ period: 3, rounds: [voted(1n, 1n)] })), courtAnswers(1, 2n, true, longer), [
      rulingAnswer(1n),
      share(5_000n),
    ]);
    await pass(MINUTE);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: (PERIOD_START + 14_400) * 1000 });
  });

  it("is over from its end on, whatever later blocks say, and is read once more then", async () => {
    // Its end is 14 s after one of the page's reads, 46 s before the next.
    const w = sharing(share(5_010n));
    const end = HALF + 14_000;
    const asked = requestsOf(w, SHARE);
    const page = await open(w);
    await pass(end - Date.now() - 1_000);
    expect(page.shown.losing?.data).toMatchObject({ endsAt: end });
    asked.count = 0;
    await pass(1_000);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: 0 });
    expect(asked.count).toBe(1);
    // The chain's clock falls behind the device's.
    w.node.latest = () => ({ number: FIRST + 10_000n, timestamp: Math.floor(Date.now() / 1000) - 300 });
    await pass(2 * MINUTE);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: 0 });
    expect(asked.count).toBe(3);
  });

  it("that was over before the page opened is over, and is read once", async () => {
    const w = sharing();
    const asked = requestsOf(w, SHARE);
    vi.setSystemTime(HALF + 1_000);
    const seconds = HALF / 1000 + 1;
    w.node.latest = () => ({ number: FIRST, timestamp: seconds });
    const page = await open(w);
    expect(page.shown.losing?.data).toEqual({ status: "known", endsAt: 0 });
    expect(asked.count).toBe(1);
  });

  it("is nothing to speak of once the period's time is over", async () => {
    const w = sharing();
    const asked = requestsOf(w, SHARE);
    const page = await open(w);
    await pass((PERIOD_START + LENGTHS[3]) * 1000 - Date.now());
    expect(page.shown.periods?.endsAt).toBe(0);
    expect(page.shown.losing?.data).toEqual({ status: "none" });
    asked.count = 0;
    await pass(2 * MINUTE);
    expect(asked.count).toBe(0);
  });

  it("is nothing to speak of where every side has the same", async () => {
    const whole = await open(sharing(share(10_000n)));
    expect(whole.shown.losing).toMatchObject({ isPending: false, isError: false, data: { status: "none" } });
    const w = world(ruled(0n, { rounds: [voted(1n, 2n)] }));
    w.node.code = core.halfCode;
    const refused = await open(w);
    expect(refused.shown.losing).toMatchObject({ isPending: false, isError: false, data: { status: "none" } });
  });

  it("is unknown for a contract the app does not know, and for one whose answer cannot be read", async () => {
    const stranger = await open(world(ruled(1n)));
    expect(stranger.shown.losing).toMatchObject({ isPending: false, isError: false, data: { status: "unknown" } });
    const garbled = await open(sharing({ ...share(0n), result: "0x01" }));
    expect(garbled.shown.losing).toMatchObject({ isPending: false, isError: false, data: { status: "unknown" } });
  });

  it("that failed at first is read by Retry; one that fails later stays, with the failure beside it", async () => {
    const w = sharing();
    const asked = requestsOf(w, SHARE);
    asked.fail = true;
    const page = await open(w);
    await pass(10_000);
    expect(page.shown.losing).toMatchObject({ isPending: false, isError: true, data: undefined });
    asked.fail = false;
    await press(page.shown.losing?.onRetry);
    expect(page.shown.losing).toMatchObject({ isError: false, data: { status: "known", endsAt: HALF } });
    asked.fail = true;
    await pass(MINUTE + 10_000);
    expect(page.shown.losing).toMatchObject({ isError: true, data: { status: "known", endsAt: HALF } });
  });

  it.each([
    ["ruling", RULING],
    ["period lengths", "getSubcourt(uint96)"],
  ])("has failed when the %s could not be read, and Retry reads that", async (_, signature) => {
    const w = sharing();
    const asked = requestsOf(w, signature);
    asked.fail = true;
    const page = await open(w);
    expect(page.shown.losing).toMatchObject({ isPending: false, isError: true, data: undefined });
    asked.fail = false;
    await press(page.shown.losing?.onRetry);
    expect(page.shown.losing).toMatchObject({ isError: false, data: { status: "known", endsAt: HALF } });
  });
});

describe("the court the case started in", () => {
  const facts = {
    arbitrated: ARBITRABLE,
    arbitrator: KLEROS_LIQUID,
    disputeLog: { blockNumber: 200n, logIndex: 1, transactionHash: words(1), metaEvidenceId: 0n, evidenceGroupId: 5n },
    metaEvidence: { blockNumber: 100n, logIndex: 0, transactionHash: words(2), uri: CASE_FILE },
    metaEvidenceCandidates: 1,
  } as const;
  const appealed = (creation: readonly Answer[]) =>
    world([...at(200n, creation), ...ruled(1n, { rounds: [voted(1n), voted(2n), voted(1n, 1n)] })]);
  const DISPUTE = "disputes(uint256)";
  const atCreation = (w: ReturnType<typeof world>) => w.sent(DISPUTE).filter(({ block }) => block === hex(200n)).length;

  beforeEach(() => {
    core.loadCaseFile.mockResolvedValue(loaded({ binding: facts }));
  });

  it("is the court of now for a case with one round, without a read", async () => {
    const w = world(ruled(1n));
    const page = await open(w);
    expect(page.shown.court).toEqual({ status: "known", courtId: 2n });
    expect(w.sent(DISPUTE)).toHaveLength(1);
  });

  it("is read at the block of the creation for a case that was appealed, once", async () => {
    const held = deferred<CaseFileLoad>();
    core.loadCaseFile.mockReturnValue(held.promise);
    const w = appealed(disputeAnswers(model({ subcourtID: 9n })));
    const page = await open(w);
    expect(page.shown.court).toEqual({ status: "loading" });
    held.resolve(loaded({ binding: facts }));
    await pass(0);
    expect(page.shown.court).toEqual({ status: "known", courtId: 9n });
    await pass(2 * MINUTE);
    expect(atCreation(w)).toBe(1);
    expect(page.history.some(({ court }) => court?.status === "known" && court.courtId === 2n)).toBe(false);
  });

  /** An appealed case whose node refuses the read at the block of the creation until `accept`. */
  function refused() {
    const w = appealed(disputeAnswers(model({ subcourtID: 9n })));
    let read = 0;
    // The first of these reads is the case's own.
    w.node.before = (request) => {
      if (calls(DISPUTE, request) && ++read > 1) throw new Error("missing trie node");
    };
    return {
      w,
      accept: () => {
        w.node.before = undefined;
      },
    };
  }

  it("that a node refused to read has failed until Retry", async () => {
    const { w, accept } = refused();
    const page = await open(w);
    expect(page.shown.court).toMatchObject({ status: "failed" });
    accept();
    const { court } = page.shown;
    await press(court?.status === "failed" ? court.onRetry : undefined);
    expect(page.shown.court).toEqual({ status: "known", courtId: 9n });
  });

  it("that a node refused to read has no Retry while the case file, which knows the block, loads again", async () => {
    const notLoaded = loaded({ binding: facts, fallback: "retry-window" });
    core.loadCaseFile.mockResolvedValue(notLoaded);
    const { w, accept } = refused();
    const page = await open(w);
    expect(page.shown.court).toMatchObject({ status: "failed" });
    accept();
    const held = deferred<CaseFileLoad>();
    core.loadCaseFile.mockReturnValue(held.promise);
    const { file } = page.shown;
    await press(file?.status === "loaded" ? file.onRetry : undefined);
    expect(page.shown.court).toEqual({ status: "loading" });
    held.resolve(notLoaded);
    await pass(0);
    // Read again by itself once the block is known.
    expect(page.shown.court).toEqual({ status: "known", courtId: 9n });
  });

  it.each([1, 100] as const)("is a failure when chain %d has no such case at that block", async (chainId) => {
    const w = world([
      ...at(200n, [disputeZeros(chainId, CASE)]),
      ...disputeAnswers(model({ chainId, period: 3, rounds: [voted(1n), voted(1n, 1n)] })),
      ...courtAnswers(chainId, 2n, true, LENGTHS),
    ]);
    const page = await open(w, { chainId });
    expect(page.shown.case?.data?.dispute?.subcourtID).toBe(2n);
    expect(page.shown.court).toMatchObject({ status: "failed" });
  });

  it("cannot be told without the log of the creation: the reason, and no Retry", async () => {
    core.loadCaseFile.mockResolvedValue(loaded({ status: "unverifiable", reason: "cap-reached" }));
    const w = appealed([]);
    const page = await open(w);
    expect(page.shown.court).toEqual({ status: "unbound", reason: "cap-reached" });
    expect(atCreation(w)).toBe(0);
  });

  it("is not told while the case's rounds are not known, and Retry reads those", async () => {
    const w = appealed(disputeAnswers(model({ subcourtID: 9n })));
    const asked = requestsOf(w, "getDispute(uint256)");
    asked.fail = true;
    const page = await open(w);
    expect(page.shown.court).toMatchObject({ status: "failed" });
    asked.fail = false;
    const { court } = page.shown;
    await press(court?.status === "failed" ? court.onRetry : undefined);
    expect(page.shown.court).toEqual({ status: "known", courtId: 9n });
  });
});
