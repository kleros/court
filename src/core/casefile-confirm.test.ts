// @vitest-environment node
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, stubGateway, timerClock, utf16le, type GatewayAnswer } from "../test/gateway-double.ts";
import { createCaseFileSession } from "./binding.ts";
import { TAMPER_NOTICE_TITLE, loadCaseFile, type CaseFileRequest } from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import { fakeClock, memoryStorage } from "./testing/http-fixture.ts";
import { disputeLog, logChain, metaEvidenceLog, type RawLog } from "./testing/log-fixture.ts";
import { addresses } from "./testing/rpc-fixture.ts";

// The case file's second download (D-58): a body flagged from its bytes (`schema`, `script-uri-not-content-addressed`)
// is downloaded once more in the same attempt with cache mode 'reload', bounded by 20 s or the window's end; a later
// GET of a file URL the load already requested uses 'reload' too. Expected values follow core/casefile.ts's rules.
// Small hand-written bodies; a fresh Response per GET.

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const RPC = "http://rpc.invalid/1";
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const GATEWAY = "http://gateway.invalid";
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_B = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const SCRIPT_CID = "QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj";
const URI_A = `/ipfs/${CID_A}/case.json`;
const URI_B = `/ipfs/${CID_B}`;
const FILE_A = `${GATEWAY}${URI_A}`;
const FILE_B = `${GATEWAY}${URI_B}`;
const ACCEPT = "application/json, text/plain, */*";

const CASE = { title: "Case", description: "What happened", rulingOptions: { titles: ["Yes", "No"] } };
const CASE_TEXT = JSON.stringify(CASE);
const CASE_LOADED = { ...CASE, rulingOptions: { titles: ["Yes", "No"], type: "single-select" } };
const CUT = CASE_TEXT.slice(0, 25);
const SCHEMA_BAD = JSON.stringify({ title: "Case", description: 5 });
const OTHER_BAD = JSON.stringify({ title: "Case", category: 7 });

function boundLogs(uri = URI_A): RawLog[] {
  return [
    metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri, block: 100, logIndex: 0 }),
    disputeLog({
      emitter: ARBITRABLE,
      arbitrator: KL,
      disputeId: 7n,
      metaEvidenceId: 3n,
      evidenceGroupId: 9n,
      block: 200,
      logIndex: 1,
    }),
  ];
}

interface WorldOptions {
  /** The chain's logs: bound by default; [] = unverifiable. */
  readonly logs?: readonly RawLog[];
  /** The service's n-th answer: the pointer it names (undefined: none). */
  readonly pointer?: (n: number) => string | undefined;
  /** The gateway's answer to the n-th GET of a file URL. */
  readonly file: (url: string, n: number) => GatewayAnswer | Promise<GatewayAnswer>;
  /** A session clock on the fake timers instead of one that jumps at once. */
  readonly timers?: boolean;
  readonly storage?: ReturnType<typeof memoryStorage>;
}

function world(options: WorldOptions) {
  const chain = logChain(options.logs ?? boundLogs());
  const config: CourtConfig = {
    rpcUrls: { 1: RPC },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    transport: chain.transport,
  };
  let services = 0;
  const http = stubGateway((url, n) => {
    if (url.startsWith(SERVICE)) {
      const uri = (options.pointer ?? (() => URI_A))(services++);
      return Response.json(uri === undefined ? {} : { metaEvidenceUri: uri });
    }
    return options.file(url, n);
  });
  const clock = options.timers ? timerClock() : fakeClock();
  const session = createCaseFileSession({ clock, storage: options.storage });
  const fileGets = () => http.requests.filter((request) => !request.url.startsWith(SERVICE));
  const serviceGets = () => http.requests.filter((request) => request.url.startsWith(SERVICE));
  return {
    config,
    session,
    clock,
    fileGets,
    serviceGets,
    /** Each file GET's cache mode (undefined: no `cache` key). */
    modes: () => fileGets().map((request) => request.init?.cache),
  };
}

const request = (overrides: Partial<CaseFileRequest> & { ruled?: boolean } = {}): CaseFileRequest => {
  const { ruled = false, ...rest } = overrides;
  return { chainId: 1, disputeId: 7n, dispute: { arbitrated: ARBITRABLE, ruled }, context: "page", ...rest };
};

/** The n-th GET of every file URL gets `bodies[n]` (the last one after that). */
type Planned = () => GatewayAnswer | Promise<GatewayAnswer>;
const inTurn =
  (...bodies: Planned[]) =>
  (_url: string, n: number) =>
    (bodies[Math.min(n, bodies.length - 1)] as Planned)();

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("loadCaseFile: a body flagged from its bytes is downloaded once more (D-58)", () => {
  it("a cut body, then the full one: the full file's result, 2 file GETs in the first attempt, no wait", async () => {
    const { config, session, clock, modes, serviceGets } = world({
      file: inTurn(
        () => answer(CUT, { declared: CASE_TEXT.length }),
        () => answer(CASE_TEXT),
      ),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "verified", caseFile: CASE_LOADED, problems: [], uri: URI_A });
    expect(result.fallback).toBeUndefined();
    expect(modes()).toEqual([undefined, "reload"]);
    expect(serviceGets()).toHaveLength(1);
    expect(clock.now()).toBe(0);
  });

  it("the same bad bytes twice: the schema fallback and its problems at once, 2 file GETs, no wait", async () => {
    const { config, session, clock, modes } = world({ file: () => answer(SCHEMA_BAD) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({
      status: "verified",
      fallback: "schema",
      problems: [{ field: "description", problem: "not a string" }],
      caseFile: { title: TAMPER_NOTICE_TITLE },
      uri: URI_A,
    });
    expect(modes()).toEqual([undefined, "reload"]);
    expect(clock.now()).toBe(0);
  });

  it("a body that is JSON null twice: the schema fallback 'not an object' at once, 2 file GETs, no wait", async () => {
    const { config, session, clock, modes } = world({ file: () => answer("null") });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({
      status: "verified",
      fallback: "schema",
      problems: [{ problem: "not an object" }],
      caseFile: { title: TAMPER_NOTICE_TITLE },
      uri: URI_A,
    });
    expect(modes()).toEqual([undefined, "reload"]);
    expect(clock.now()).toBe(0);
  });

  it("a body that is JSON null twice, one answer declaring more bytes than it sent: a failed GET for the loop", async () => {
    const { config, session, clock, modes } = world({
      file: inTurn(
        () => answer("null", { declared: 13 }),
        () => answer("null"),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload", "reload"]);
    expect(clock.now()).toBe(5000);
  });

  it("the same cut twice declaring the full length: a failed GET, so the loop's next attempt loads the file", async () => {
    const { config, session, clock, modes } = world({
      file: inTurn(
        () => answer(CUT, { declared: CASE_TEXT.length }),
        () => answer(CUT, { declared: CASE_TEXT.length }),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload", "reload"]);
    expect(clock.now()).toBe(5000);
  });

  it("two different bad bodies every time: the loop, each attempt's GET and second download with 'reload', retry-window at 120 s, nothing cached", async () => {
    const storage = memoryStorage();
    const { config, session, clock, modes, serviceGets } = world({
      storage,
      file: (_url, n) => answer(n % 2 === 0 ? SCHEMA_BAD : OTHER_BAD),
    });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    expect(result).toMatchObject({
      status: "verified",
      fallback: "retry-window",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(clock.now()).toBe(120000);
    expect(modes()).toEqual([undefined, ...Array.from({ length: 47 }, () => "reload")]);
    expect(serviceGets()).toHaveLength(1);
    expect(storage.items.size).toBe(0);
  });

  it("a script link that is not content-addressed twice, equal bytes: that fallback, 2 file GETs", async () => {
    const body = JSON.stringify({ ...CASE, dynamicScriptURI: "https://example.com/script.js" });
    const { config, session, modes } = world({ file: () => answer(body) });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      fallback: "script-uri-not-content-addressed",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(modes()).toEqual([undefined, "reload"]);
  });

  it("a file with a script: two different flagged bodies, then the full file in the loop's next attempt with 'reload'", async () => {
    const link = (uri: string) => () => answer(JSON.stringify({ ...CASE, dynamicScriptURI: uri }));
    const { config, session, clock, modes } = world({
      file: inTurn(link("https://example.com/one.js"), link("https://example.com/two.js"), link(`/ipfs/${SCRIPT_CID}`)),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result.script).toMatchObject({ dynamicScriptURI: `/ipfs/${SCRIPT_CID}` });
    expect(result.fallback).toBeUndefined();
    expect(modes()).toEqual([undefined, "reload", "reload"]);
    expect(clock.now()).toBe(5000);
  });

  it("a file with a script: a flagged body in the loop's next attempt gets its second download there, which passes: the script step at 5 s, 4 file GETs", async () => {
    const link = (uri: string) => () => answer(JSON.stringify({ ...CASE, dynamicScriptURI: uri }));
    const { config, session, clock, modes } = world({
      file: inTurn(
        link("https://example.com/one.js"),
        link("https://example.com/two.js"),
        link("https://example.com/three.js"),
        link(`/ipfs/${SCRIPT_CID}`),
      ),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result.script).toMatchObject({ dynamicScriptURI: `/ipfs/${SCRIPT_CID}` });
    expect(result.fallback).toBeUndefined();
    expect(modes()).toEqual([undefined, "reload", "reload", "reload"]);
    expect(clock.now()).toBe(5000);
  });

  it("a file with a script: two different flagged bodies every time: each attempt's GET and second download, retry-window at 120 s", async () => {
    const link = (uri: string) => answer(JSON.stringify({ ...CASE, dynamicScriptURI: uri }));
    const { config, session, clock, modes } = world({
      file: (_url, n) => link(n % 2 === 0 ? "https://example.com/one.js" : "https://example.com/two.js"),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      fallback: "retry-window",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(modes()).toEqual([undefined, ...Array.from({ length: 47 }, () => "reload")]);
    expect(clock.now()).toBe(120000);
  });

  it("a file with a script: a cut, then the full file gives the script step", async () => {
    const full = JSON.stringify({ ...CASE, dynamicScriptURI: `/ipfs/${SCRIPT_CID}` });
    const { config, session, modes } = world({
      file: inTurn(
        () => answer(full.slice(0, 30)),
        () => answer(full),
      ),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result.script).toMatchObject({ dynamicScriptURI: `/ipfs/${SCRIPT_CID}` });
    expect(result.fallback).toBeUndefined();
    expect(modes()).toEqual([undefined, "reload"]);
  });

  it("a case card: a cut, then the full file; the same bad bytes twice give the schema fallback", async () => {
    let { config, session, modes } = world({
      file: inTurn(
        () => answer(CUT),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request({ context: "card" }))).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload"]);
    ({ config, session, modes } = world({ file: () => answer(SCHEMA_BAD) }));
    expect(await loadCaseFile(config, session, request({ context: "card" }))).toMatchObject({ fallback: "schema" });
    expect(modes()).toEqual([undefined, "reload"]);
  });

  it("a small bad body, then a 2xx over 24 MiB: file-too-large at once, no third GET", async () => {
    const MiB = new Uint8Array(1024 * 1024).fill(0x61);
    let left = 24 * MiB.length + 1;
    const big = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (left <= 0) return controller.close();
            const chunk = MiB.subarray(0, Math.min(MiB.length, left));
            left -= chunk.length;
            controller.enqueue(chunk);
          },
        }),
      );
    const { config, session, clock, fileGets } = world({ file: inTurn(() => answer(SCHEMA_BAD), big) });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ fallback: "file-too-large" });
    expect(fileGets()).toHaveLength(2);
    expect(clock.now()).toBe(0);
  });

  it("a valid-looking 206 on the second download is used at once (any 2xx): 2 file GETs, no wait", async () => {
    const { config, session, clock, modes } = world({
      file: inTurn(
        () => answer(CUT),
        () => answer(CASE_TEXT, { status: 206 }),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload"]);
    expect(clock.now()).toBe(0);
  });

  it("equal bad bytes, one answer declaring more bytes than it sent: a failed GET for the loop", async () => {
    const { config, session, clock, modes } = world({
      file: inTurn(
        () => answer(SCHEMA_BAD, { declared: SCHEMA_BAD.length + 9 }),
        () => answer(SCHEMA_BAD),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload", "reload"]);
    expect(clock.now()).toBe(5000);
  });
});

describe("loadCaseFile: the second download and the cache", () => {
  /** The storage a ruled, verified load leaves when its file GETs get `bodies` in turn. */
  async function stored(...bodies: Planned[]) {
    const storage = memoryStorage();
    const { config, session } = world({ storage, file: inTurn(...bodies) });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    return { result, items: Object.fromEntries(storage.items) };
  }

  it("a second download that passes writes the cache exactly as a first download of those bytes", async () => {
    const direct = await stored(() => answer(CASE_TEXT));
    const confirmed = await stored(
      () => answer(CUT),
      () => answer(CASE_TEXT),
    );
    expect(Object.keys(confirmed.items)).toHaveLength(1);
    expect(confirmed).toEqual(direct);
  });

  it("equal bytes that pass only under the second answer's charset are used and cached as a first download", async () => {
    const utf16 = utf16le(CASE_TEXT);
    const direct = await stored(() =>
      answer(utf16, { headers: { "Content-Type": "application/json; charset=utf-16le" } }),
    );
    const confirmed = await stored(
      () => answer(utf16, { headers: { "Content-Type": "application/json" } }),
      () => answer(utf16, { headers: { "Content-Type": "application/json; charset=utf-16le" } }),
    );
    expect(direct.result).toMatchObject({ caseFile: CASE_LOADED });
    expect(Object.keys(confirmed.items)).toHaveLength(1);
    expect(confirmed).toEqual(direct);
  });

  it("equal flagged bytes write nothing", async () => {
    expect((await stored(() => answer(SCHEMA_BAD))).items).toEqual({});
  });
});

describe("loadCaseFile: 'reload' on a retry of the same URL only", () => {
  it("a null body, then the full file: the second download, with 'reload', in the same attempt; no wait", async () => {
    const { config, session, clock, modes } = world({
      file: inTurn(
        () => answer("null"),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload"]);
    expect(clock.now()).toBe(0);
  });

  it("a failed GET, then the retry of the same URL with 'reload'", async () => {
    const { config, session, modes } = world({
      file: inTurn(
        () => answer("", { status: 503 }),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(modes()).toEqual([undefined, "reload"]);
  });

  it("unverifiable with no pointer at first: the file's first GET, in a later attempt, keeps the default mode; its second download uses 'reload'", async () => {
    const { config, session, clock, modes, serviceGets } = world({
      logs: [],
      pointer: (n) => (n === 0 ? undefined : URI_A),
      file: inTurn(
        () => answer(CUT),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      status: "unverifiable",
      caseFile: CASE_LOADED,
    });
    expect(modes()).toEqual([undefined, "reload"]);
    expect(serviceGets()).toHaveLength(2);
    expect(clock.now()).toBe(5000);
  });

  it("an unverifiable pointer that changes: the new file's first GET keeps the default mode; a URL requested before uses 'reload'", async () => {
    const pointers = [URI_A, URI_B, URI_A];
    const { config, session, fileGets } = world({
      logs: [],
      pointer: (n) => pointers[Math.min(n, 2)],
      file: (url, n) => (url === FILE_A && n === 1 ? answer(CASE_TEXT) : answer("", { status: 503 })),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED, uri: URI_A });
    expect(fileGets().map((get) => [get.url, get.init?.cache])).toEqual([
      [FILE_A, undefined],
      [FILE_B, undefined],
      [FILE_A, "reload"],
    ]);
  });
});

describe("loadCaseFile: service GETs around the second download (D-14)", () => {
  it("bound: one service GET for the load, none for a second download or a later attempt", async () => {
    const { config, session, serviceGets } = world({
      file: inTurn(
        () => answer(SCHEMA_BAD),
        () => answer(OTHER_BAD),
        () => answer(CASE_TEXT),
      ),
    });
    await loadCaseFile(config, session, request());
    expect(serviceGets()).toHaveLength(1);
  });

  it("unverifiable: one service GET per iteration, the same count as a load whose file GETs fail, and no cache mode", async () => {
    const confirming = world({ logs: [], file: (_url, n) => answer(n % 2 === 0 ? SCHEMA_BAD : OTHER_BAD) });
    expect(await loadCaseFile(confirming.config, confirming.session, request())).toMatchObject({
      fallback: "retry-window",
    });
    const failing = world({ logs: [], file: () => answer("", { status: 503 }) });
    expect(await loadCaseFile(failing.config, failing.session, request())).toMatchObject({ fallback: "retry-window" });
    expect(confirming.serviceGets()).toHaveLength(24);
    expect(failing.serviceGets()).toHaveLength(24);
    expect(confirming.fileGets()).toHaveLength(48);
    for (const { init } of confirming.serviceGets()) expect(init).toEqual({ headers: { Accept: ACCEPT } });
  });
});

describe("loadCaseFile: the second download's bound (T01#8)", () => {
  it("a second download that never answers is aborted at 20 s; the loop's next attempt follows the 5 s wait", async () => {
    vi.useFakeTimers({ now: 0 });
    const { config, session, fileGets } = world({
      timers: true,
      file: inTurn(
        () => answer(SCHEMA_BAD),
        () => "never",
        () => answer(CASE_TEXT),
      ),
    });
    let settledAt: number | undefined;
    const load = loadCaseFile(config, session, request()).then((result) => {
      settledAt = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fileGets()[1]?.init?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fileGets()[1]?.init?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await load).toMatchObject({ caseFile: CASE_LOADED });
    expect(settledAt).toBe(25_000);
    expect(fileGets().map((get) => get.init?.cache)).toEqual([undefined, "reload", "reload"]);
  });

  it("a second download started 10 s before the window's end that never answers: aborted at 120 s, retry-window at 125 s, no further GET", async () => {
    vi.useFakeTimers({ now: 0 });
    const { config, session, fileGets } = world({
      timers: true,
      file: inTurn(
        () => new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve(answer(SCHEMA_BAD)), 110_000)),
        () => "never",
      ),
    });
    let settledAt: number | undefined;
    const load = loadCaseFile(config, session, request()).then((result) => {
      settledAt = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(119_999);
    expect(fileGets()[1]?.init?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fileGets()[1]?.init?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await load).toMatchObject({ fallback: "retry-window" });
    expect(settledAt).toBe(125_000);
    expect(fileGets()).toHaveLength(2);
  });

  it("a flagged body reached when the window ends (120 s): no second download, retry-window at 125 s, never the schema fallback", async () => {
    vi.useFakeTimers({ now: 0 });
    const { config, session, fileGets } = world({
      timers: true,
      file: inTurn(
        () => new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve(answer(SCHEMA_BAD)), 120_000)),
        () => answer(SCHEMA_BAD),
      ),
    });
    let settledAt: number | undefined;
    const load = loadCaseFile(config, session, request()).then((result) => {
      settledAt = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(125_000);
    expect(fileGets()).toHaveLength(1);
    expect(settledAt).toBe(125_000);
    expect(await load).toMatchObject({ fallback: "retry-window" });
  });

  it("a flagged body reached once the window is spent (121 s): no second download, retry-window at 126 s, never the schema fallback", async () => {
    vi.useFakeTimers({ now: 0 });
    const { config, session, fileGets } = world({
      timers: true,
      file: inTurn(
        () => new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve(answer(SCHEMA_BAD)), 121_000)),
        () => answer(SCHEMA_BAD),
      ),
    });
    let settledAt: number | undefined;
    const load = loadCaseFile(config, session, request()).then((result) => {
      settledAt = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(126_000);
    expect(fileGets()).toHaveLength(1);
    expect(settledAt).toBe(126_000);
    expect(await load).toMatchObject({ fallback: "retry-window" });
  });

  it("an answered second download leaves no timer behind", async () => {
    vi.useFakeTimers({ now: 0 });
    const { config, session } = world({
      timers: true,
      file: inTurn(
        () => answer(CUT),
        () => answer(CASE_TEXT),
      ),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({ caseFile: CASE_LOADED });
    expect(vi.getTimerCount()).toBe(0);
  });
});
