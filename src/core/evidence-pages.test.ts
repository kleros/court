// @vitest-environment node
import { getAddress } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCaseFileSession } from "./binding.ts";
import type { CourtConfig } from "./config.ts";
import {
  createEvidenceReloads,
  loadBoundEvidence,
  loadEvidence,
  loadEvidencePage,
  reloadEvidenceItem,
  type EvidenceItem,
} from "./evidence.ts";
import { fakeClock } from "./testing/http-fixture.ts";
import { disputeLog, evidenceLog, logChain, metaEvidenceLog, type RawLog } from "./testing/log-fixture.ts";
import { addresses, word } from "./testing/rpc-fixture.ts";

// Expected values are written from core/evidence.ts's page rules:
// pages of 100 newest first, only the shown page's files fetched and held, a 65,536-byte evidence file cap (11x the
// largest real court evidence file, 5,871 bytes), every log an item with its state, 6 GETs at a time, each URI once per
// page, 20 s per file, items settling one by one, the 8,192-character URI limit, and reloads kept only when loaded.

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const GATEWAY = "http://gateway.invalid";
const SUBGRAPH = "http://subgraph.invalid/1";
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_C = "QmVkcsYWd22JkG2rq29wQzNeXP5WEZ9vyVrrnhzry5vdHa";
const CAP = 65_536;
const PAGE = 100;

const url = (uri: string) => `${GATEWAY}/ipfs/${uri.replace(/^\/ipfs\//, "")}`;
const topic = (value: bigint) => `0x${word(value)}` as const;
const fileUri = (n: number | string) => `/ipfs/${CID_C}/${n}.json`;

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

const evidence = (uri: string, block: number, logIndex = 0) =>
  evidenceLog({ emitter: ARBITRABLE, arbitrator: KL, evidenceGroupId: 9n, party: ALICE, uri, block, logIndex });

type Answer = Response | Promise<Response> | (() => Response | Promise<Response>);

/**
 * A chain with the binding logs plus `logs`, and a fetch stub: POSTs get the subgraph `rows`, GETs get `answer(url)`
 * (undefined: the file is a JSON object naming its URL). Records every GET and the GETs in flight.
 */
function world(
  logs: readonly RawLog[],
  answer: (url: string) => Answer | undefined = () => undefined,
  rows: unknown[] = [],
) {
  const chain = logChain([...binding(), ...logs]);
  const config: CourtConfig = {
    rpcUrls: { 1: "http://rpc.invalid/1" },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    displaySubgraphUrls: { 1: SUBGRAPH },
    transport: chain.transport,
  };
  const http = { gets: [] as string[], open: 0, peak: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const target = String(input);
      if (init?.method === "POST") return Response.json({ data: { dispute: { evidenceGroup: { evidence: rows } } } });
      http.gets.push(target);
      http.peak = Math.max(http.peak, ++http.open);
      try {
        const planned = answer(target);
        if (planned === undefined) {
          await Promise.resolve();
          return Response.json({ title: target });
        }
        return await (typeof planned === "function" ? planned() : planned);
      } finally {
        http.open--;
      }
    }),
  );
  const session = createCaseFileSession({ clock: fakeClock() });
  const load = (options?: Parameters<typeof loadBoundEvidence>[5]) =>
    loadBoundEvidence(config, session, 1, 7n, { arbitrated: ARBITRABLE, ruled: false }, options);
  return { chain, config, http, session, load, getLogs: () => chain.count("eth_getLogs") };
}

/** A lazy body of `total` bytes of "a" in 4 KiB chunks; `pulled` counts the bytes the reader took. */
function lazyBody(total: number) {
  const chunk = new Uint8Array(4096).fill(0x61);
  const counter = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (counter.pulled >= total) return controller.close();
      const part = chunk.subarray(0, Math.min(chunk.length, total - counter.pulled));
      counter.pulled += part.length;
      controller.enqueue(part);
    },
  });
  return { body, counter };
}

/** A JSON object body of exactly `bytes` bytes: {"title":"aaa..."}. */
const objectOfBytes = (bytes: number) => `{"title":"${"a".repeat(bytes - 12)}"}`;

const blocks = (items: readonly EvidenceItem[]) => items.map((item) => item.log?.blockNumber);
const states = (items: readonly EvidenceItem[]) => items.map((item) => item.state);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("evidence pages: order, pages and what is fetched", () => {
  it("250 Evidence logs: 3 pages of 100, newest first; only page 1's 100 files are fetched", async () => {
    const logs = Array.from({ length: 250 }, (_, n) => evidence(fileUri(n), 300 + n));
    const { http, load } = world(logs);
    const result = await load();
    expect(result).toMatchObject({ status: "bound", page: 1, pageCount: 3 });
    expect(result.entries).toHaveLength(250);
    expect(result.items).toHaveLength(PAGE);
    expect(blocks(result.items)).toEqual(Array.from({ length: PAGE }, (_, n) => BigInt(549 - n)));
    expect(new Set(http.gets)).toEqual(new Set(Array.from({ length: PAGE }, (_, n) => url(fileUri(249 - n)))));
    expect(http.gets).toHaveLength(PAGE);
    // The held list keeps small facts per log, no file content.
    expect(result.entries[0]).toEqual({
      uri: fileUri(249),
      submittedAt: undefined,
      submittedBy: ALICE,
      hasSubgraphRow: false,
      log: { blockNumber: 549n, logIndex: 0, transactionHash: topic(549000n) },
    });
  });

  it("newest first: newer blocks first, chain order kept inside a block", async () => {
    const logs = [
      evidence(fileUri("a"), 300, 0),
      evidence(fileUri("b"), 300, 1),
      evidence(fileUri("c"), 300, 2),
      evidence(fileUri("d"), 301, 0),
    ];
    const { load } = world(logs);
    const result = await load();
    expect(result.items.map((item) => [item.log?.blockNumber, item.log?.logIndex])).toEqual([
      [301n, 0],
      [300n, 0],
      [300n, 1],
      [300n, 2],
    ]);
  });

  it("another page fetches only its own files and never reads the logs again", async () => {
    const logs = Array.from({ length: 250 }, (_, n) => evidence(fileUri(n), 300 + n));
    const { config, getLogs, http, load } = world(logs);
    const first = await load();
    const readsBefore = getLogs();
    http.gets.length = 0;
    const third = await loadEvidencePage(config, first, 3);
    expect(blocks(third)).toEqual(Array.from({ length: 50 }, (_, n) => BigInt(349 - n)));
    expect(http.gets).toHaveLength(50);
    expect(getLogs()).toBe(readsBefore);
    const second = await load({ page: 2 });
    expect(second).toMatchObject({ page: 2, pageCount: 3 });
    expect(blocks(second.items)).toEqual(Array.from({ length: PAGE }, (_, n) => BigInt(449 - n)));
    expect(getLogs()).toBe(readsBefore);
  });

  it("keeps at most 6 file GETs in flight and fetches each URI once per page", async () => {
    const logs = Array.from({ length: 40 }, (_, n) => evidence(fileUri(n % 20), 300 + n));
    const { http, load } = world(logs);
    const result = await load();
    expect(http.peak).toBe(6);
    expect(http.gets).toHaveLength(20);
    expect(new Set(http.gets).size).toBe(20);
    expect(result.items).toHaveLength(40);
    expect(
      result.items.every((item) => item.state === "loaded" && item.evidenceJSON.title === url(item.uri as string)),
    ).toBe(true);
  });
});

describe("evidence pages: the 65,536-byte evidence file cap", () => {
  it("a successful answer above the cap is too-large, its body never read far past the cap", async () => {
    const { body, counter } = lazyBody(24 * 1024 * 1024);
    const { load } = world([evidence(fileUri("big"), 300)], () => new Response(body, { status: 200 }));
    const [item] = (await load()).items;
    expect(item).toEqual({
      state: "too-large",
      uri: fileUri("big"),
      submittedAt: undefined,
      submittedBy: ALICE,
      hasSubgraphRow: false,
      log: { blockNumber: 300n, logIndex: 0, transactionHash: topic(300000n) },
    });
    expect(counter.pulled).toBeLessThanOrEqual(CAP + 4096 * 2);
  });

  it("a declared length above the cap is too-large before any byte is read", async () => {
    const { body, counter } = lazyBody(CAP + 1);
    const { load } = world(
      [evidence(fileUri("declared"), 300)],
      () => new Response(body, { status: 200, headers: { "Content-Length": String(CAP + 1) } }),
    );
    expect(states((await load()).items)).toEqual(["too-large"]);
    expect(counter.pulled).toBeLessThanOrEqual(4096);
  });

  it("a file of exactly 65,536 bytes loads", async () => {
    const { load } = world([evidence(fileUri("edge"), 300)], () => new Response(objectOfBytes(CAP)));
    const [item] = (await load()).items;
    expect(item?.state).toBe("loaded");
    expect(item?.state === "loaded" && (item.evidenceJSON.title as string).length).toBe(CAP - 12);
  });

  it("a refused answer keeps the general cap: a 404 page above 65,536 bytes is a failed item with the error text", async () => {
    const { load } = world([evidence(fileUri("gone"), 300)], () => new Response("x".repeat(CAP * 2), { status: 404 }));
    const [item] = (await load()).items;
    expect(item).toMatchObject({
      state: "failed",
      error: `Request failed with status code 404. Requested URI: ${url(fileUri("gone"))}`,
    });
  });

  it("a body cut short is a failed item", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"title":'));
        controller.error(new Error("connection reset"));
      },
    });
    const { load } = world([evidence(fileUri("cut"), 300)], () => new Response(body));
    expect((await load()).items[0]).toMatchObject({
      state: "failed",
      error: `Network Error. Requested URI: ${url(fileUri("cut"))}`,
    });
  });
});

describe("evidence pages: every log an item in its place", () => {
  it("not-json, invalid, failed, not-content-addressed and loaded items keep their places", async () => {
    // A fresh answer per GET: a not-json or invalid body is downloaded a second time (D-58).
    const bodies: Record<string, Answer> = {
      [url(fileUri("html"))]: () => new Response("<html>Welcome</html>"),
      [url(fileUri("empty"))]: () => new Response(""),
      [url(fileUri("number"))]: () => new Response("42"),
      [url(fileUri("array"))]: () => new Response('[{"title":"x"}]'),
      [url(fileUri("null"))]: () => new Response("null"),
      [url(fileUri("string"))]: () => new Response('"text"'),
      [url(fileUri("206"))]: () => new Response('{"title":"partial"}', { status: 206 }),
      [url(fileUri("ok"))]: () => new Response('{"title":"ok"}'),
    };
    const order = ["html", "empty", "number", "array", "null", "string", "206", "ok"];
    const logs = [
      ...order.map((name, n) => evidence(fileUri(name), 400 - n)),
      evidence("https://example.com/e.json", 300),
      evidence(`/ipfs/${CID_C}/../../ipns/example.invalid`, 299),
    ];
    const { http, load } = world(logs, (target) => bodies[target]);
    const { items } = await load();
    expect(states(items)).toEqual([
      "not-json",
      "not-json",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "failed",
      "loaded",
      "not-content-addressed",
      "not-content-addressed",
    ]);
    expect(items.map((item) => item.uri)).toEqual([
      ...order.map((name) => fileUri(name)),
      "https://example.com/e.json",
      `/ipfs/${CID_C}/../../ipns/example.invalid`,
    ]);
    expect(items[6]).toMatchObject({
      error: `HTTP Error: Unable to fetch file at ${url(fileUri("206"))}. Returned status code 206. Requested URI: ${url(fileUri("206"))}`,
    });
    // One GET per file, and a second one for each of the six not-json and invalid files.
    expect(http.gets).toHaveLength(order.length + 6);
  });

  it("a loaded item keeps only the card's fields (title, name, description, fileURI, fileTypeExtension)", async () => {
    const full = {
      title: "T",
      name: "N",
      description: "D",
      fileURI: "/ipfs/x/a.pdf",
      fileTypeExtension: "pdf",
      evidence: "/ipfs/y",
      extra: Array.from({ length: 1000 }, () => ({})),
    };
    const bodies: Record<string, Answer> = {
      [url(fileUri("full"))]: Response.json(full),
      [url(fileUri("poh"))]: Response.json({ name: "PoH", evidence: "/ipfs/QmPoH/video.mp4" }),
      [url(fileUri("scalars"))]: Response.json({ title: 5, description: null, fileTypeExtension: true }),
    };
    const { load } = world(
      [evidence(fileUri("full"), 303), evidence(fileUri("poh"), 302), evidence(fileUri("scalars"), 301)],
      (target) => bodies[target],
    );
    const { items } = await load();
    expect(items.map((item) => (item.state === "loaded" ? item.evidenceJSON : item.state))).toEqual([
      { title: "T", name: "N", description: "D", fileURI: "/ipfs/x/a.pdf", fileTypeExtension: "pdf" },
      { name: "PoH", fileURI: "/ipfs/QmPoH/video.mp4" },
      { title: 5, description: null, fileTypeExtension: true },
    ]);
  });

  it("a card field the card shows that is an object or array, or a truthy fileURI that is not text, makes the item invalid; an unshown one is dropped", async () => {
    const cases: [string, unknown][] = [
      ["title-object", { title: { a: 1 } }],
      ["name-array", { name: ["x"] }],
      ["description-object", { title: "t", description: { text: "x" } }],
      ["fileuri-number", { title: "t", fileURI: 5 }],
      ["evidence-object", { title: "t", evidence: { uri: "x" } }],
      ["extension-object", { title: "t", fileTypeExtension: {} }],
      ["unshown-name", { title: "t", name: { big: [1, 2, 3] } }],
      ["unshown-evidence", { title: "t", fileURI: "/ipfs/f", evidence: { uri: "x" } }],
    ];
    const { load } = world(
      cases.map(([name], n) => evidence(fileUri(name), 400 - n)),
      (target) => {
        const found = cases.find(([name]) => url(fileUri(name)) === target);
        return found === undefined ? undefined : Response.json(found[1]);
      },
    );
    const { items } = await load();
    expect(items.map((item) => (item.state === "loaded" ? item.evidenceJSON : item.state))).toEqual([
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      { title: "t" },
      { title: "t", fileURI: "/ipfs/f" },
    ]);
  });

  it("a URI over 8,192 characters, or a gateway URL over 8,192, is not-content-addressed and never fetched", async () => {
    const long = `/ipfs/${CID_C}/${"a".repeat(8192)}`;
    const nearLimit = `/ipfs/${CID_C}/${"b".repeat(8192 - 7 - CID_C.length)}`;
    const fits = `/ipfs/${CID_C}/${"c".repeat(8000)}`;
    expect(nearLimit).toHaveLength(8192);
    const { http, load } = world([evidence(long, 302), evidence(nearLimit, 301), evidence(fits, 300)]);
    const { entries, items } = await load();
    expect(states(items)).toEqual(["not-content-addressed", "not-content-addressed", "loaded"]);
    expect(items[0]).toMatchObject({
      uri: undefined,
      uriTooLong: true,
      submittedBy: ALICE,
      log: { blockNumber: 302n },
    });
    expect(items[1]?.uri).toBe(nearLimit);
    expect(entries.map((entry) => entry.uri?.length ?? 0)).toEqual([0, 8192, fits.length]);
    expect(http.gets).toEqual([url(fits)]);
  });

  it("the Evidence read holds no URI text over 8,192 bytes: 4,070 two-byte characters (8,193 bytes) are not held, 8,192 one-byte ones are", async () => {
    const twoByte = `/ipfs/${CID_C}/${"é".repeat(4070)}`;
    expect(new TextEncoder().encode(twoByte)).toHaveLength(8193);
    const ascii = `/ipfs/${CID_C}/${"a".repeat(8192 - 7 - CID_C.length)}`;
    const { http, load } = world([evidence(twoByte, 301), evidence(ascii, 300)]);
    const { entries, items } = await load();
    expect(entries.map((entry) => [entry.uri, entry.uriTooLong])).toEqual([
      [undefined, true],
      [ascii, undefined],
    ]);
    expect(states(items)).toEqual(["not-content-addressed", "not-content-addressed"]);
    expect(http.gets).toEqual([]);
  });

  it("a log whose URI is not held matches no subgraph row; the row is reported without a log", async () => {
    const long = `/ipfs/${CID_C}/${"a".repeat(9000)}`;
    const row = { URI: long, sender: ALICE, creationTime: "5" };
    const { load } = world([evidence(long, 300)], undefined, [row]);
    expect(await load()).toMatchObject({
      status: "bound",
      items: [{ state: "not-content-addressed", uriTooLong: true, hasSubgraphRow: false }],
      rowsWithoutLog: [row],
      logsWithoutRow: 1,
    });
  });

  it("a subgraph row whose URI is over 8,192 characters holds no URI text and is not-content-addressed", async () => {
    const long = `/ipfs/${CID_C}/${"a".repeat(8192)}`;
    const { config, http } = world([], undefined, [{ URI: long, sender: ALICE, creationTime: "5" }]);
    expect(await loadEvidence(config, 1, 7n)).toEqual([
      {
        state: "not-content-addressed",
        uri: undefined,
        uriTooLong: true,
        submittedAt: "5",
        submittedBy: ALICE,
        hasSubgraphRow: true,
      },
    ]);
    expect(http.gets).toEqual([]);
  });
});

describe("evidence pages: 20 s per file, items settling one by one", () => {
  it("a file that has not answered within 20 s is a failed item; the others settle first, each as it settles", async () => {
    vi.useFakeTimers();
    let releaseSlow: (response: Response) => void = () => undefined;
    const slow = new Promise<Response>((resolve) => (releaseSlow = resolve));
    const { load } = world(
      [evidence(fileUri("dead"), 303), evidence(fileUri("slow"), 302), evidence(fileUri("fast"), 301)],
      (target) => {
        if (target === url(fileUri("dead"))) return new Promise<Response>(() => undefined);
        if (target === url(fileUri("slow"))) return slow;
        return undefined;
      },
    );
    const settled: string[] = [];
    const loading = load({ onItem: (index, item) => settled.push(`${index}:${item.state}`) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toEqual(["2:loaded"]);
    releaseSlow(Response.json({ title: "slow" }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toEqual(["2:loaded", "1:loaded"]);
    await vi.advanceTimersByTimeAsync(18_000);
    const result = await loading;
    expect(settled).toEqual(["2:loaded", "1:loaded", "0:failed"]);
    expect(result.items[0]).toMatchObject({
      state: "failed",
      error: `timeout of 20000ms exceeded. Requested URI: ${url(fileUri("dead"))}`,
    });
  });

  it("an item that needs no GET settles at once, before any file answers", async () => {
    let release: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => (release = resolve));
    const { load } = world([evidence(fileUri("held"), 301), evidence("https://example.com/e.json", 300)], () => held);
    const settled: string[] = [];
    const loading = load({ onItem: (index, item) => settled.push(`${index}:${item.state}`) });
    await vi.waitFor(() => expect(settled).toEqual(["1:not-content-addressed"]));
    release(Response.json({ title: "held" }));
    await loading;
    expect(settled).toEqual(["1:not-content-addressed", "0:loaded"]);
  });
});

describe("evidence pages: the subgraph list is at most one page", () => {
  it("loadEvidence keeps the first 100 of 150 rows, newest first by submittedAt, and fetches only those", async () => {
    const rows = Array.from({ length: 150 }, (_, n) => ({
      URI: fileUri(n),
      sender: ALICE,
      creationTime: String(1700000000 + n),
    }));
    const { config, http } = world([], undefined, rows);
    const items = await loadEvidence(config, 1, 7n);
    expect(items).toHaveLength(PAGE);
    expect(items.map((item) => item.submittedAt)).toEqual(
      Array.from({ length: PAGE }, (_, n) => String(1700000000 + 99 - n)),
    );
    expect(http.gets).toHaveLength(PAGE);
  });

  it("a row that is not an object, or whose URI is not text, is an undecodable item in its place", async () => {
    const rows = [
      { URI: fileUri(1), sender: BOB, creationTime: "3" },
      null,
      { URI: { toString: null }, sender: ALICE, creationTime: "2" },
      { URI: "https://example.com/e.json", sender: ALICE, creationTime: "1" },
    ];
    const { config, http } = world([], undefined, rows);
    const items = await loadEvidence(config, 1, 7n);
    expect(items.map((item) => [item.state, item.submittedAt])).toEqual([
      ["loaded", "3"],
      ["undecodable", undefined],
      ["undecodable", "2"],
      ["not-content-addressed", "1"],
    ]);
    expect(http.gets).toEqual([url(fileUri(1))]);
  });
});

describe("evidence pages: reloads", () => {
  it("reloadEvidenceItem fetches a failed item's file again; any other item is returned as it is", async () => {
    let calls = 0;
    const { config, load } = world(
      [evidence(fileUri("flaky"), 301), evidence("https://example.com/e.json", 300)],
      () => (calls++ === 0 ? new Response("busy", { status: 503 }) : Response.json({ title: "back" })),
    );
    const { items } = await load();
    expect(states(items)).toEqual(["failed", "not-content-addressed"]);
    const again = await reloadEvidenceItem(config, items[0] as EvidenceItem);
    expect(again).toMatchObject({ state: "loaded", evidenceJSON: { title: "back" }, log: items[0]?.log });
    expect(await reloadEvidenceItem(config, items[1] as EvidenceItem)).toBe(items[1]);
    expect(calls).toBe(2);
  });

  it("keeps a reload result only when it loaded, per block:logIndex:uri, submitter and time", async () => {
    const reloads = createEvidenceReloads();
    const log = { blockNumber: 300n, logIndex: 2, transactionHash: topic(300002n) } as const;
    const failed: Extract<EvidenceItem, { state: "failed" }> = {
      state: "failed",
      error: "e",
      uri: fileUri(1),
      submittedAt: "5",
      submittedBy: ALICE,
      hasSubgraphRow: true,
      log,
    };
    const stillFailed: Extract<EvidenceItem, { state: "failed" }> = { ...failed, error: "again" };
    reloads.keep(failed, stillFailed);
    expect(reloads.shown(failed)).toBe(failed);
    const loaded: EvidenceItem = { ...failed, state: "loaded", evidenceJSON: { title: "ok" } } as EvidenceItem;
    reloads.keep(failed, loaded);
    expect(reloads.shown({ ...failed })).toBe(loaded);
    const others: EvidenceItem[] = [
      { ...failed, submittedBy: BOB },
      { ...failed, submittedAt: "6" },
      { ...failed, log: { ...log, blockNumber: 301n } },
      { ...failed, log: { ...log, logIndex: 3 } },
      { ...failed, uri: fileUri(2) },
    ];
    for (const other of others) expect(reloads.shown(other)).toBe(other);
  });
});
