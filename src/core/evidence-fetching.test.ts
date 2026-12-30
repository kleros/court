// @vitest-environment node
import { getEventListeners } from "node:events";
import { getAddress } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lazyBody } from "../test/gateway-double.ts";
import { createCaseFileSession } from "./binding.ts";
import type { CourtConfig } from "./config.ts";
import {
  isSenderAddress,
  loadBoundEvidence,
  loadEvidence,
  loadEvidenceItem,
  loadEvidencePage,
  readBoundEvidence,
  reloadEvidenceItem,
  type EvidenceEntry,
  type EvidenceItem,
} from "./evidence.ts";
import { fakeClock } from "./testing/http-fixture.ts";
import { disputeLog, evidenceLog, logChain, metaEvidenceLog, type RawLog } from "./testing/log-fixture.ts";
import { addresses } from "./testing/rpc-fixture.ts";

// Expected values are written from core/evidence.ts's page rules:
// only the shown page's files are fetched, another page replaces them, at most 6 files at a time, 20 s per file; and
// the file cap: a successful (2xx) answer over 65,536 bytes is too-large, any other answer keeps fetchFile's
// general cap (24 MiB) and fails.

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const CAROL = "0x3333333333333333333333333333333333333333";
const GATEWAY = "http://gateway.invalid";
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_C = "QmVkcsYWd22JkG2rq29wQzNeXP5WEZ9vyVrrnhzry5vdHa";
const CAP = 65_536;
const GENERAL_CAP = 24 * 1024 * 1024;
const STOPPED = "Not fetched: the page load was stopped";

const url = (uri: string) => `${GATEWAY}/ipfs/${uri.replace(/^\/ipfs\//, "")}`;
const fileUri = (n: number | string) => `/ipfs/${CID_C}/${n}.json`;

const evidence = (uri: string, block: number) =>
  evidenceLog({ emitter: ARBITRABLE, arbitrator: KL, evidenceGroupId: 9n, party: ALICE, uri, block, logIndex: 0 });

function binding(): RawLog[] {
  return [
    metaEvidenceLog({
      emitter: ARBITRABLE,
      metaEvidenceId: 3n,
      uri: `/ipfs/${CID_A}/case.json`,
      block: 100,
      logIndex: 0,
    }),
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

type Answer = Response | Promise<Response>;

/**
 * A chain with the binding logs plus `logs`, and a fetch stub: POSTs get the subgraph `rows` once `subgraph` (the
 * POST's gate) resolves, GETs get `answer(url, signal)` (undefined: the file is a JSON object naming its URL). Records
 * every GET, the GETs in flight (peak) and the GETs whose signal aborted while they were open.
 */
function world(
  logs: readonly RawLog[],
  answer: (url: string, signal: AbortSignal) => Answer | undefined,
  rows: unknown[] = [],
  subgraph: () => Promise<void> = () => Promise.resolve(),
) {
  const chain = logChain([...binding(), ...logs]);
  const config: CourtConfig = {
    rpcUrls: { 1: "http://rpc.invalid/1" },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    displaySubgraphUrls: { 1: "http://subgraph.invalid/1" },
    transport: chain.transport,
  };
  const http = { gets: [] as string[], signals: [] as AbortSignal[], open: 0, peak: 0, aborted: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const target = String(input);
      if (init?.method === "POST") {
        await subgraph();
        return Response.json({ data: { dispute: { evidenceGroup: { evidence: rows } } } });
      }
      const signal = init?.signal as AbortSignal;
      http.gets.push(target);
      http.signals.push(signal);
      http.peak = Math.max(http.peak, ++http.open);
      const onAbort = () => http.aborted++;
      signal.addEventListener("abort", onAbort);
      try {
        const planned = answer(target, signal);
        if (planned === undefined) {
          await Promise.resolve();
          return Response.json({ title: target });
        }
        return await planned;
      } finally {
        signal.removeEventListener("abort", onAbort);
        http.open--;
      }
    }),
  );
  const session = createCaseFileSession({ clock: fakeClock() });
  const dispute = { arbitrated: ARBITRABLE, ruled: false } as const;
  const list = () => readBoundEvidence(config, session, 1, 7n, dispute);
  const load = (options?: Parameters<typeof loadBoundEvidence>[5]) =>
    loadBoundEvidence(config, session, 1, 7n, dispute, options);
  return { config, http, list, load };
}

/** A GET that never answers and ends (Network Error) when its signal aborts, as a browser fetch does. */
function hang(signal: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) =>
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }),
  );
}

const pageUrls = (from: number, to: number) =>
  new Set(Array.from({ length: to - from }, (_, n) => url(fileUri(from + n))));
const states = (items: readonly EvidenceItem[]) => items.map((item) => item.state);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("evidence fetching: another page replaces the previous page's GETs", () => {
  it("loading page 2 while page 1 is fetching ends page 1's 6 GETs, starts none of its others and keeps 6 in flight", async () => {
    // 250 logs at blocks 300..549: page 1 = files 249..150, page 2 = files 149..50.
    const { config, http, list } = world(
      Array.from({ length: 250 }, (_, n) => evidence(fileUri(n), 300 + n)),
      (_target, signal) => hang(signal),
    );
    const entries = await list();
    const reported: number[] = [];
    const first = loadEvidencePage(config, entries, 1, (index) => reported.push(index));
    await vi.waitFor(() => expect(http.open).toBe(6));
    const second = loadEvidencePage(config, entries, 2);
    await vi.waitFor(() => expect(http.gets.filter((get) => pageUrls(50, 150).has(get))).toHaveLength(6));
    expect(http.peak).toBe(6);
    expect(http.open).toBe(6);
    expect(http.aborted).toBe(6);
    expect(http.gets).toHaveLength(12);
    expect(http.gets.slice(0, 6).every((get) => pageUrls(150, 250).has(get))).toBe(true);
    // The replaced page resolves at once: no item reported after it was replaced, every unsettled item failed.
    const items = await first;
    expect(items).toHaveLength(100);
    expect(items.every((item) => item.state === "failed" && item.error === STOPPED)).toBe(true);
    expect(reported).toEqual([]);
    void second;
  });

  it("page loads started one after another keep 6 GETs in flight, all of the newest page", async () => {
    const { config, http } = world([], (_target, signal) => hang(signal));
    const pageEntries = (p: number): EvidenceEntry[] =>
      Array.from({ length: 100 }, (_, i) => ({
        uri: fileUri(`p${p}f${i}`),
        submittedAt: "1",
        submittedBy: ALICE,
        hasSubgraphRow: true,
      }));
    const loads: Promise<EvidenceItem[]>[] = [];
    for (let p = 0; p < 5; p++) {
      loads.push(loadEvidencePage(config, { entries: pageEntries(p) }, 1));
      await vi.waitFor(() => expect(http.gets.filter((get) => get.includes(`/p${p}f`))).toHaveLength(6));
    }
    expect(http.peak).toBe(6);
    expect(http.open).toBe(6);
    expect(http.gets).toHaveLength(30);
    expect(http.aborted).toBe(24);
    for (const load of loads.slice(0, 4)) expect(new Set(states(await load))).toEqual(new Set(["failed"]));
  });

  it("the same page loaded again gets its files anew, none from the stopped load", async () => {
    const { config, http, list } = world([evidence(fileUri(1), 300)], (_url, signal) =>
      http.gets.length === 1 ? hang(signal) : undefined,
    );
    const first = await list();
    const stopped = loadEvidencePage(config, first);
    await vi.waitFor(() => expect(http.open).toBe(1));
    expect(states(await loadEvidencePage(config, first))).toEqual(["loaded"]);
    expect(await stopped).toMatchObject([{ state: "failed", error: STOPPED }]);
  });

  it("loadEvidence and loadBoundEvidence replace a page load as loadEvidencePage does", async () => {
    const { config, http, list, load } = world(
      Array.from({ length: 20 }, (_, n) => evidence(fileUri(n), 300 + n)),
      (_target, signal) => hang(signal),
    );
    const first = loadEvidencePage(config, await list(), 1);
    await vi.waitFor(() => expect(http.open).toBe(6));
    const bound = load();
    expect(states(await first)).toEqual(Array.from({ length: 20 }, () => "failed"));
    await vi.waitFor(() => expect(http.gets).toHaveLength(12));
    const subgraph = loadEvidence(config, 1, 7n);
    expect(states((await bound).items)).toEqual(Array.from({ length: 20 }, () => "failed"));
    expect(await subgraph).toEqual([]);
    expect(http.peak).toBe(6);
    expect(http.open).toBe(0);
  });
  it("a page load stops the previous one when called: a bound load still reading its list does not stop a later page", async () => {
    let releaseSubgraph: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (releaseSubgraph = resolve));
    const { config, http, load } = world(
      Array.from({ length: 20 }, (_, n) => evidence(fileUri(n), 300 + n)),
      (_target, signal) => hang(signal),
      [],
      () => gate,
    );
    const bound = load();
    const later = Array.from({ length: 10 }, (_, i): EvidenceEntry => ({
      uri: fileUri(`later${i}`),
      submittedAt: "1",
      submittedBy: ALICE,
      hasSubgraphRow: true,
    }));
    void loadEvidencePage(config, { entries: later }, 1);
    await vi.waitFor(() => expect(http.open).toBe(6));
    releaseSubgraph();
    const { items } = await bound;
    expect(items.every((item) => item.state === "failed" && item.error === STOPPED)).toBe(true);
    expect(http.aborted).toBe(0);
    expect(http.open).toBe(6);
    expect(http.gets.every((get) => get.includes("/later"))).toBe(true);
  });
});

describe("evidence fetching: a page load's signal", () => {
  it("aborting it ends the open GETs, starts no other file and resolves the load at once", async () => {
    const { http, load } = world(
      Array.from({ length: 20 }, (_, n) => evidence(fileUri(n), 300 + n)),
      (_target, signal) => hang(signal),
    );
    const controller = new AbortController();
    const reported: number[] = [];
    const loading = load({ signal: controller.signal, onItem: (index) => reported.push(index) });
    await vi.waitFor(() => expect(http.open).toBe(6));
    controller.abort();
    const result = await loading;
    expect(result.items).toHaveLength(20);
    expect(result.items.every((item) => item.state === "failed" && item.error === STOPPED)).toBe(true);
    expect(reported).toEqual([]);
    expect(http.gets).toHaveLength(6);
    expect(http.aborted).toBe(6);
    expect(http.open).toBe(0);
  });

  it("an aborted signal fetches nothing; loadEvidencePage and loadEvidence take one too", async () => {
    const rows = [{ URI: fileUri(1), sender: ALICE, creationTime: "5" }];
    const { config, http, list, load } = world([evidence(fileUri(1), 300)], () => undefined, rows);
    const entries = await list();
    const aborted = AbortSignal.abort();
    expect(states((await load({ signal: aborted })).items)).toEqual(["failed"]);
    expect(states(await loadEvidencePage(config, entries, 1, undefined, aborted))).toEqual(["failed"]);
    expect(await loadEvidence(config, 1, 7n, undefined, aborted)).toMatchObject([{ state: "failed", error: STOPPED }]);
    expect(http.gets).toEqual([]);
    expect(states(await loadEvidencePage(config, entries, 1))).toEqual(["loaded"]);
  });
  it("aborting it after the load settled stops the reloads started under it: each returns its item as it was", async () => {
    let failing = true;
    const { config, http, load } = world([evidence(fileUri(1), 300)], (_target, signal) =>
      failing ? new Response("busy", { status: 503 }) : hang(signal),
    );
    const controller = new AbortController();
    const [item] = (await load({ signal: controller.signal })).items as [EvidenceItem];
    expect(item.state).toBe("failed");
    failing = false;
    const reload = reloadEvidenceItem(config, item);
    await vi.waitFor(() => expect(http.open).toBe(1));
    controller.abort();
    expect(await reload).toBe(item);
    expect(http.aborted).toBe(1);
    expect(http.open).toBe(0);
  });

  it("page loads that ended leave no listener on a signal they share", async () => {
    const { load } = world([evidence(fileUri(1), 300)], () => undefined);
    const { signal } = new AbortController();
    for (let n = 0; n < 3; n++) await load({ signal });
    // The last load's own, which stops the reloads of its items.
    expect(getEventListeners(signal, "abort")).toHaveLength(1);
  });
});

describe("evidence fetching: reloads", () => {
  it("7 failed items reloaded at once keep 6 GETs in flight; all 7 load", async () => {
    let failing = true;
    const releases: (() => void)[] = [];
    const { http, config, load } = world(
      Array.from({ length: 7 }, (_, n) => evidence(fileUri(n), 300 + n)),
      (target) =>
        failing
          ? new Response("busy", { status: 503 })
          : new Promise<Response>((resolve) => releases.push(() => resolve(Response.json({ title: target })))),
    );
    const { items } = await load();
    expect(states(items)).toEqual(Array.from({ length: 7 }, () => "failed"));
    failing = false;
    http.peak = 0;
    const reloads = items.map((item) => reloadEvidenceItem(config, item));
    await vi.waitFor(() => expect(http.open).toBe(6));
    expect(http.peak).toBe(6);
    while (releases.length > 0 || http.open > 0) {
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(states(await Promise.all(reloads))).toEqual(Array.from({ length: 7 }, () => "loaded"));
    expect(http.peak).toBe(6);
  });

  it("a new page load stops the reloads of the previous one: each returns its item as it was", async () => {
    let failing = true;
    const { http, config, load } = world([evidence(fileUri(1), 300)], (_target, signal) =>
      failing ? new Response("busy", { status: 503 }) : hang(signal),
    );
    const [item] = (await load()).items as [EvidenceItem];
    expect(item.state).toBe("failed");
    failing = false;
    const reload = reloadEvidenceItem(config, item);
    await vi.waitFor(() => expect(http.open).toBe(1));
    const next = loadEvidencePage(config, { entries: [] }, 1);
    expect(await reload).toBe(item);
    expect(http.aborted).toBe(1);
    expect(await next).toEqual([]);
  });

  it("a loaded item is returned as it is, with no GET", async () => {
    const { config, http, load } = world([evidence(fileUri(1), 300)], () => undefined);
    const [item] = (await load()).items as [EvidenceItem];
    expect(item.state).toBe("loaded");
    expect(await reloadEvidenceItem(config, item)).toBe(item);
    expect(http.gets).toHaveLength(1);
  });
});

describe("evidence fetching: one entry on its own", () => {
  it("loads its file alone, in the queue: nothing loading or reloading stops or is asked again", async () => {
    const logs = Array.from({ length: 5 }, (_, n) => evidence(fileUri(n), 300 + n));
    const releases = new Map<string, () => void>();
    let failing = true;
    const { config, http, list } = world(logs, (target) => {
      if (target === url(fileUri(0)) && failing) return new Response("busy", { status: 503 });
      return new Promise<Response>((resolve) => releases.set(target, () => resolve(Response.json({ title: target }))));
    });
    const shown: EvidenceItem[] = [];
    const page = loadEvidencePage(config, await list(), 1, (index, item) => (shown[index] = item));
    await vi.waitFor(() => expect(shown[4]?.state).toBe("failed"));
    failing = false;
    const reload = reloadEvidenceItem(config, shown[4] as EvidenceItem);
    await vi.waitFor(() => expect(http.open).toBe(5));
    const entry: EvidenceEntry = {
      uri: fileUri("new"),
      submittedAt: "9",
      submittedBy: ALICE,
      hasSubgraphRow: true,
      log: { blockNumber: 400n, logIndex: 2, transactionHash: "0x1" },
    };
    const added = loadEvidenceItem(config, entry);
    await vi.waitFor(() => expect(http.open).toBe(6));
    releases.get(url(fileUri("new")))?.();
    expect(await added).toEqual({ ...entry, state: "loaded", evidenceJSON: { title: url(fileUri("new")) } });
    releases.forEach((release) => release());
    expect(states(await page)).toEqual(["loaded", "loaded", "loaded", "loaded", "failed"]);
    expect((await reload).state).toBe("loaded");
    expect(http.aborted).toBe(0);
    // Each file once, and the failed one once more for its reload.
    expect(http.gets.toSorted()).toEqual([0, 0, 1, 2, 3, 4, "new"].map((n) => url(fileUri(n))).toSorted());
  });

  it("shares the GET of its file with the entries that wait for it, not its outcome: a failed one loads again", async () => {
    const releases: ((response: Response) => void)[] = [];
    let answer: () => Answer = () => new Promise<Response>((resolve) => releases.push(resolve));
    const { config, http, list } = world([evidence(fileUri(1), 300)], () => answer());
    const { entries } = await list();
    const page = loadEvidencePage(config, { entries });
    const added = [BOB, CAROL].map((submittedBy) => ({ ...(entries[0] as EvidenceEntry), submittedBy }));
    const items = added.map((entry) => loadEvidenceItem(config, entry));
    await vi.waitFor(() => expect(http.open).toBe(1));
    releases[0]?.(new Response("busy", { status: 503 }));
    expect(states(await page)).toEqual(["failed"]);
    const [bob, carol] = await Promise.all(items);
    expect([bob, carol]).toMatchObject([
      { submittedBy: BOB, state: "failed" },
      { submittedBy: CAROL, state: "failed" },
    ]);
    expect(http.gets).toEqual([url(fileUri(1))]);
    answer = () => Response.json({ title: "one" });
    expect(await reloadEvidenceItem(config, bob as EvidenceItem)).toEqual({
      ...added[0],
      state: "loaded",
      evidenceJSON: { title: "one" },
    });
    expect(http.gets).toHaveLength(2);
  });

  it.each([
    ["https://example.com/e.json", {}, "not-content-addressed"],
    [undefined, { uriTooLong: true }, "not-content-addressed"],
    [undefined, {}, "undecodable"],
  ] as const)("an entry with no file to fetch (%s, %o) gets its state with no GET", async (uri, more, state) => {
    const { config, http } = world([], () => undefined);
    const entry: EvidenceEntry = { uri, ...more, submittedAt: "1", submittedBy: ALICE, hasSubgraphRow: true };
    expect(await loadEvidenceItem(config, entry)).toEqual({ ...entry, state });
    expect(http.gets).toEqual([]);
  });

  it("a file that fails is a failed item; one its page load stopped says so", async () => {
    let answer: (signal: AbortSignal) => Answer = () => new Response("busy", { status: 503 });
    const { config, http, list } = world([evidence(fileUri(1), 300)], (_target, signal) => answer(signal));
    const [entry] = (await list()).entries as [EvidenceEntry];
    const failed = await loadEvidenceItem(config, entry);
    expect(failed).toMatchObject({ ...entry, state: "failed" });
    expect(failed).not.toMatchObject({ error: STOPPED });
    answer = hang;
    const stopped = loadEvidenceItem(config, entry);
    await vi.waitFor(() => expect(http.open).toBe(1));
    void loadEvidencePage(config, { entries: [] }, 1);
    expect(await stopped).toEqual({ ...entry, state: "failed", error: STOPPED });
  });
});

describe("isSenderAddress", () => {
  it.each([
    "0xabcdef0000000000000000000000000000ab1e00",
    // Letters in both cases that are not its EIP-55 form.
    "0xABCDef0000000000000000000000000000ab1e00",
  ])("accepts %s", (sender) => {
    expect(isSenderAddress(sender)).toBe(true);
  });

  it.each([
    undefined,
    null,
    "",
    7,
    "0xabcdef0000000000000000000000000000ab1e0",
    "0xabcdef0000000000000000000000000000ab1e000",
    "abcdef0000000000000000000000000000ab1e00",
    " 0xabcdef0000000000000000000000000000ab1e00",
    "0xabcdef0000000000000000000000000000ab1e0g",
    ["0xabcdef0000000000000000000000000000ab1e00"],
  ])("refuses %j", (sender) => {
    expect(isSenderAddress(sender)).toBe(false);
  });
});

describe("evidence fetching: limits of one file and of the pages", () => {
  it("a file that has not answered within 20 s has its request ended at 20 s and is a failed item", async () => {
    vi.useFakeTimers();
    const { http, load } = world([evidence(fileUri("dead"), 300)], (_target, signal) => hang(signal));
    const loading = load();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(http.signals).toHaveLength(1);
    expect(http.signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(http.signals[0]?.aborted).toBe(true);
    expect((await loading).items[0]).toMatchObject({
      state: "failed",
      error: `timeout of 20000ms exceeded. Requested URI: ${url(fileUri("dead"))}`,
    });
    expect(http.open).toBe(0);
  });

  it("a successful answer declaring exactly 65,536 bytes is read and loads", async () => {
    const body = `{"title":"${"a".repeat(CAP - 12)}"}`;
    const { load } = world(
      [evidence(fileUri("edge"), 300)],
      () => new Response(body, { status: 200, headers: { "Content-Length": String(CAP) } }),
    );
    const [item] = (await load()).items;
    expect(item?.state).toBe("loaded");
  });

  it("a 206 answer over 65,536 bytes is too-large, its body not read far past the cap", async () => {
    const { body, counter } = lazyBody(CAP * 4);
    const { load } = world([evidence(fileUri("partial"), 300)], () => new Response(body, { status: 206 }));
    expect(states((await load()).items)).toEqual(["too-large"]);
    expect(counter.pulled).toBeLessThanOrEqual(CAP + 4096 * 2);
  });

  it("a 404 answer over the general 24 MiB cap is a failed item, not too-large", async () => {
    const { body, counter } = lazyBody(GENERAL_CAP + 4096);
    const { load } = world([evidence(fileUri("gone"), 300)], () => new Response(body, { status: 404 }));
    expect((await load()).items[0]).toMatchObject({
      state: "failed",
      error: `File larger than ${GENERAL_CAP} bytes. Requested URI: ${url(fileUri("gone"))}`,
    });
    expect(counter.pulled).toBeLessThanOrEqual(GENERAL_CAP + 4096 * 2);
  });

  it("a page past the last is the last page", async () => {
    const { config, list, load } = world(
      Array.from({ length: 250 }, (_, n) => evidence(fileUri(n), 300 + n)),
      () => undefined,
    );
    const items = await loadEvidencePage(config, await list(), 99);
    expect(items.map((item) => item.log?.blockNumber)).toEqual(Array.from({ length: 50 }, (_, n) => BigInt(349 - n)));
    const result = await load({ page: 99 });
    expect(result.page).toBe(3);
    expect(result.items).toHaveLength(50);
  });
});
