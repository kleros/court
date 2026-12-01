// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { answer, stubGateway, utf16le, utf8, type GatewayAnswer } from "../test/gateway-double.ts";
import type { CourtConfig } from "./config.ts";
import { EVIDENCE_STOPPED_ERROR, loadEvidence, reloadEvidenceItem, type EvidenceItem } from "./evidence.ts";

// An evidence file whose body is not-json or invalid is downloaded once more (D-58), with cache mode 'reload', in the
// same queue slot and the same 20 s as the first download. Small hand-written bodies; a fresh Response per GET.

const GATEWAY = "http://gateway.invalid";
const SUBGRAPH = "http://subgraph.invalid/1";
const CID = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const ACCEPT = "application/json, text/plain, */*";
const uri = (n: number) => `/ipfs/${CID}/${n}.json`;
const url = (n: number) => `${GATEWAY}/ipfs/${CID}/${n}.json`;
const CARD = '{"title":"Evidence","description":"d"}';
const BAD = "<html>Not found</html>";

/** A new config object per test, so each has its own evidence queue. */
const newConfig = (): CourtConfig => ({
  rpcUrls: {},
  contracts: {},
  displaySubgraphUrls: { 1: SUBGRAPH },
  ipfsGateway: GATEWAY,
});

/**
 * The subgraph lists `count` evidence files (file 0 the newest); `plan(n, k)` answers the k-th GET of file n. `gets(n)`
 * lists file n's requests.
 */
function world(count: number, plan: (n: number, k: number) => GatewayAnswer | Promise<GatewayAnswer>) {
  const rows = Array.from({ length: count }, (_, n) => ({
    URI: uri(n),
    sender: "0x1111111111111111111111111111111111111111",
    creationTime: String(1_700_000_000 - n),
  }));
  const http = stubGateway((target, k) => {
    if (target === SUBGRAPH) return Response.json({ data: { dispute: { evidenceGroup: { evidence: rows } } } });
    const n = Number(/\/(\d+)\.json$/.exec(target)?.[1]);
    return plan(n, k);
  });
  const gets = (n: number) => http.requests.filter((request) => request.url === url(n));
  return { gets, config: newConfig() };
}

const states = (items: readonly EvidenceItem[]) => items.map((item) => item.state);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("evidence files: the second download (D-58)", () => {
  it("not-json, then the card's JSON: loaded, 2 GETs, the second with cache 'reload' and the same signal", async () => {
    const { gets, config } = world(1, (_n, k) => (k === 0 ? answer(BAD) : answer(CARD)));
    const [item] = await loadEvidence(config, 1, 7n);
    expect(item).toMatchObject({ state: "loaded", evidenceJSON: { title: "Evidence", description: "d" } });
    expect(gets(0).map((request) => request.init)).toEqual([
      { headers: { Accept: ACCEPT }, signal: expect.any(AbortSignal) },
      { headers: { Accept: ACCEPT }, signal: expect.any(AbortSignal), cache: "reload" },
    ]);
    expect(gets(0)[1]?.init?.signal).toBe(gets(0)[0]?.init?.signal);
  });

  it("the same not-json or invalid body twice keeps its state; a card body is fetched once", async () => {
    const bodies = [BAD, "null", "[1]", CARD];
    const { gets, config } = world(bodies.length, (n) => answer(bodies[n] as string));
    expect(states(await loadEvidence(config, 1, 7n))).toEqual(["not-json", "invalid", "invalid", "loaded"]);
    expect(bodies.map((_, n) => gets(n).length)).toEqual([2, 2, 2, 1]);
  });

  it("two different bodies that fail: a failed item with Network Error", async () => {
    const { config } = world(1, (_n, k) => answer(k === 0 ? BAD : "null"));
    expect((await loadEvidence(config, 1, 7n))[0]).toMatchObject({
      state: "failed",
      error: `Network Error. Requested URI: ${url(0)}`,
    });
  });

  it("equal bytes that fail under both charsets with different states: the second download's state", async () => {
    const bytes = utf16le("null");
    const { config } = world(1, (_n, k) =>
      answer(bytes, {
        headers: { "Content-Type": k === 0 ? "application/json" : "application/json; charset=utf-16le" },
      }),
    );
    expect(states(await loadEvidence(config, 1, 7n))).toEqual(["invalid"]);
  });

  it("a valid-looking 206 on the second download: a failed item with the status text", async () => {
    const { config } = world(1, (_n, k) => (k === 0 ? answer(BAD) : answer(CARD, { status: 206 })));
    expect((await loadEvidence(config, 1, 7n))[0]).toMatchObject({
      state: "failed",
      error: `HTTP Error: Unable to fetch file at ${url(0)}. Returned status code 206. Requested URI: ${url(0)}`,
    });
  });

  it("a small not-json body, then a 200 over 65,536 bytes: too-large, no third GET", async () => {
    const { gets, config } = world(1, (_n, k) => (k === 0 ? answer(BAD) : answer("a".repeat(65_537))));
    expect(states(await loadEvidence(config, 1, 7n))).toEqual(["too-large"]);
    expect(gets(0)).toHaveLength(2);
  });

  it("a small not-json body, then a 200 declaring 65,537 bytes: too-large, no third GET", async () => {
    const { gets, config } = world(1, (_n, k) => (k === 0 ? answer(BAD) : answer(BAD, { declared: 65_537 })));
    expect(states(await loadEvidence(config, 1, 7n))).toEqual(["too-large"]);
    expect(gets(0)).toHaveLength(2);
  });

  it("too-large on the first download: one GET", async () => {
    const { gets, config } = world(1, () => answer("a".repeat(65_537)));
    expect(states(await loadEvidence(config, 1, 7n))).toEqual(["too-large"]);
    expect(gets(0)).toHaveLength(1);
  });

  it("a first download at 15 s, then a second one that never answers: the timeout at 20 s from the item's start", async () => {
    vi.useFakeTimers({ now: 0 });
    const { gets, config } = world(1, (_n, k) =>
      k === 0 ? new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve(answer(BAD)), 15_000)) : "never",
    );
    const settled: number[] = [];
    const load = loadEvidence(config, 1, 7n, () => settled.push(Date.now()));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(gets(0)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await load)[0]).toMatchObject({
      state: "failed",
      error: `timeout of 20000ms exceeded. Requested URI: ${url(0)}`,
    });
    expect(settled).toEqual([20_000]);
    expect(gets(0)[1]?.init?.signal?.aborted).toBe(true);
  });

  it("a page stopped during the second download: the request aborted, the item stopped, no item reported", async () => {
    const { gets, config } = world(1, (_n, k) => (k === 0 ? answer(BAD) : "never"));
    const controller = new AbortController();
    const reported: number[] = [];
    const load = loadEvidence(config, 1, 7n, (index) => reported.push(index), controller.signal);
    await vi.waitFor(() => expect(gets(0)).toHaveLength(2));
    controller.abort();
    expect((await load)[0]).toMatchObject({ state: "failed", error: EVIDENCE_STOPPED_ERROR });
    expect(gets(0)[1]?.init?.signal?.aborted).toBe(true);
    expect(reported).toEqual([]);
  });

  it("seven files that each need a second download, six slots: the seventh starts only when a slot frees", async () => {
    const releases: (() => void)[] = [];
    const { gets, config } = world(7, (_n, k) =>
      k === 0 ? answer(BAD) : new Promise<GatewayAnswer>((resolve) => releases.push(() => resolve(answer(CARD)))),
    );
    const load = loadEvidence(config, 1, 7n);
    await vi.waitFor(() => expect(releases).toHaveLength(6));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect([0, 1, 2, 3, 4, 5].map((n) => gets(n).length)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(gets(6)).toHaveLength(0);
    releases[0]?.();
    await vi.waitFor(() => expect(releases).toHaveLength(7));
    expect(gets(6)).toHaveLength(2);
    for (const release of releases.slice(1)) release();
    expect(states(await load)).toEqual(Array.from({ length: 7 }, () => "loaded"));
  });
});

describe("reloadEvidenceItem keeps the default cache mode on its GET", () => {
  it("a failed item's reload GET has no cache key; a not-json answer to it gets the second download with 'reload'", async () => {
    const { gets, config } = world(1, (_n, k) => {
      if (k === 0) return answer("busy", { status: 503 });
      if (k === 1) return answer(BAD);
      return answer(CARD);
    });
    const [item] = (await loadEvidence(config, 1, 7n)) as [EvidenceItem];
    expect(item.state).toBe("failed");
    expect(await reloadEvidenceItem(config, item)).toMatchObject({ state: "loaded" });
    expect(gets(0).map((request) => request.init?.cache)).toEqual([undefined, undefined, "reload"]);
    expect(gets(0)[1]?.init).not.toHaveProperty("cache");
  });
});

describe("the second download's bytes", () => {
  it("compares raw bytes: a body and the same text after a byte-order mark differ, so the item fails", async () => {
    const { config } = world(1, (_n, k) => answer(k === 0 ? BAD : new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(BAD)])));
    expect((await loadEvidence(config, 1, 7n))[0]).toMatchObject({ state: "failed" });
  });
});
