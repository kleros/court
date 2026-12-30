// @vitest-environment node
import { HttpRequestError, RpcRequestError, TimeoutError, getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCaseFileSession, readBinding, type CaseFileSession } from "./binding.ts";
import { loadCaseFile } from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import { readDispute } from "./dispute.ts";
import { loadBoundEvidence, loadEvidencePage, readBoundEvidence } from "./evidence.ts";
import { fakeClock, memoryStorage, serveHttp, type HttpAnswer } from "./testing/http-fixture.ts";
import {
  ZERO_TOPIC,
  disputeLog,
  evidenceLog,
  logChain,
  metaEvidenceLog,
  providerErrors,
  topic0,
  type ChainOptions,
  type RawLog,
} from "./testing/log-fixture.ts";
import { addresses, calldata, word, words } from "./testing/rpc-fixture.ts";

// Expected values follow rule 7 of core/binding.ts.

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const OTHER = getAddress("0x00000000000000000000000000000000000000ff");
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const CAROL = "0x3333333333333333333333333333333333333333";
const RPC = "http://rpc.invalid/1";
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const GATEWAY = "http://gateway.invalid";
const SUBGRAPH = "http://subgraph.invalid/1";
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_B = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const CID_C = "QmVkcsYWd22JkG2rq29wQzNeXP5WEZ9vyVrrnhzry5vdHa";
const CREATION_URI = `/ipfs/${CID_A}/case.json`;
const CASE = { title: "Case", rulingOptions: { titles: ["Yes", "No"] } };

const topic = (value: bigint | `0x${string}`) => `0x${word(value)}`;
const url = (uri: string) => `${GATEWAY}/ipfs/${uri.replace(/^\/ipfs\//, "")}`;
const row = (URI: string, sender: string, creationTime: string) => ({ URI, sender, creationTime });

function binding(id = 7n, group = 9n): RawLog[] {
  return [
    metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri: CREATION_URI, block: 100, logIndex: 0 }),
    disputeLog({
      emitter: ARBITRABLE,
      arbitrator: KL,
      disputeId: id,
      metaEvidenceId: 3n,
      evidenceGroupId: group,
      block: 200,
      logIndex: 1,
    }),
  ];
}

const evidence = (uri: string, party: string, block: number, group = 9n, emitter: string = ARBITRABLE) =>
  evidenceLog({ emitter, arbitrator: KL, evidenceGroupId: group, party, uri, block, logIndex: 0 });

const E1 = `/ipfs/${CID_A}/e1.json`;
const E2 = `/ipfs/${CID_B}`;
const E3 = `/ipfs/${CID_C}/e3.json`;
const FILES: Record<string, HttpAnswer> = {
  [url(E1)]: { body: { title: "one" } },
  [url(E2)]: { body: { title: "two", evidence: "/ipfs/x/file.pdf" } },
  [url(E3)]: { body: { title: "three" } },
  [url(CREATION_URI)]: { body: CASE },
};

interface WorldOptions {
  readonly logs?: readonly RawLog[];
  readonly chain?: ChainOptions;
  readonly rows?: readonly unknown[] | "error";
  readonly storage?: ReturnType<typeof memoryStorage>;
  readonly ruled?: boolean;
}

function world(options: WorldOptions = {}) {
  const chain = logChain(options.logs ?? binding(), {
    answers: [
      {
        chainId: 1,
        to: KL,
        data: calldata("disputes(uint256)", 7n),
        result: words(0, ARBITRABLE, 2, 4, 1700000000, 3, 0, options.ruled ?? false),
      },
    ],
    ...options.chain,
  });
  const config: CourtConfig = {
    rpcUrls: { 1: RPC },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    displaySubgraphUrls: { 1: SUBGRAPH },
    transport: chain.transport,
  };
  const subgraph = { url: SUBGRAPH, rows: options.rows ?? [] };
  const http = serveHttp({
    service: { url: SERVICE, answer: () => ({ body: { metaEvidenceUri: CREATION_URI } }) },
    files: FILES,
    subgraph,
  });
  const session: CaseFileSession = createCaseFileSession({ clock: fakeClock(), storage: options.storage });
  return {
    chain,
    config,
    http,
    /** Its rows can change between two reads. */
    subgraph,
    session,
    getLogs: () => chain.count("eth_getLogs"),
    calls: () => chain.count("eth_call"),
  };
}

const dispute = (ruled = false) => ({ arbitrated: ARBITRABLE, ruled });

/** The list entry an item of the bound list comes from: the item without its state and file outcome. */
const entryOf = (item: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !["state", "evidenceJSON", "error"].includes(key)));

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadBoundEvidence (rule 7)", () => {
  it("lists the bound group's Evidence logs newest first; matching rows add their time and sender", async () => {
    const logs = [
      ...binding(),
      evidence(E1, ALICE, 50),
      evidence(E2, BOB, 300),
      evidence(E3, ALICE, 301),
      evidence(E3, ALICE, 302, 10n),
      evidence(E3, ALICE, 303, 9n, OTHER),
    ];
    const rows = [
      row(E2, BOB.toUpperCase().replace("0X", "0x"), "1700000300"),
      row(E1, ALICE, "1700000050"),
      row(`/ipfs/${CID_C}/gone.json`, CAROL, "1700000400"),
    ];
    const { chain, config, getLogs, http, session } = world({ logs, rows });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    const items = [
      {
        state: "loaded",
        evidenceJSON: { title: "three" },
        uri: E3,
        submittedAt: undefined,
        submittedBy: ALICE,
        hasSubgraphRow: false,
        log: { blockNumber: 301n, logIndex: 0, transactionHash: topic(301000n) },
      },
      {
        state: "loaded",
        evidenceJSON: { title: "two", fileURI: "/ipfs/x/file.pdf" },
        uri: E2,
        submittedAt: "1700000300",
        submittedBy: rows[0]?.sender,
        hasSubgraphRow: true,
        log: { blockNumber: 300n, logIndex: 0, transactionHash: topic(300000n) },
      },
      {
        state: "loaded",
        evidenceJSON: { title: "one" },
        uri: E1,
        submittedAt: "1700000050",
        submittedBy: ALICE,
        hasSubgraphRow: true,
        log: { blockNumber: 50n, logIndex: 0, transactionHash: topic(50000n) },
      },
    ];
    expect(result).toEqual({
      status: "bound",
      evidenceGroupId: 9n,
      entries: items.map(entryOf),
      sinceDispute: 2,
      pageCount: 1,
      page: 1,
      items,
      rowsWithoutLog: [rows[2]],
      logsWithoutRow: 1,
      ignoredLogs: 0,
    });
    expect(chain.requests.filter((r) => r.method === "eth_getLogs").at(-1)?.filter).toEqual({
      address: ARBITRABLE,
      topics: [topic0.Evidence, topic(KL), topic(9n)],
      fromBlock: "0x0",
      toBlock: "latest",
    });
    expect(getLogs()).toBe(3);
    expect(http.subgraph).toBe(1);
  });

  it.each([
    ["each its own date, whatever the order of the rows", ["1700000400", "1700000300"], ["1700000400", "1700000300"]],
    // The missing row may be of either, and one more may be of a log the node does not have yet.
    ["no date when a row is missing", ["1700000400"], [undefined, undefined]],
    ["no date when a row is left", ["1700000500", "1700000400", "1700000300"], [undefined, undefined]],
  ])("gives two submissions of one file by one sender %s", async (_, times, dates) => {
    const logs = [...binding(), evidence(E1, ALICE, 300), evidence(E1, ALICE, 400), evidence(E1, BOB, 350)];
    const rows = [...times.map((time) => row(E1, ALICE, time)), row(E1, BOB, "1700000350")];
    const { config, session } = world({ logs, rows });
    const { entries } = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(entries.map(({ submittedAt }) => submittedAt)).toEqual([dates[0], "1700000350", dates[1]]);
  });

  it("tells how many entries came after the Dispute log, whose block it divides; in any other block the chain's order stays", async () => {
    const [meta, creation] = binding() as [RawLog, RawLog];
    const at = Number(creation.blockNumber);
    const place = (uri: string, block: number, logIndex: number) => ({
      ...evidence(uri, ALICE, block),
      logIndex: `0x${logIndex.toString(16)}`,
      transactionHash: topic(BigInt(block * 1000 + logIndex)),
    });
    const logs = [
      meta,
      { ...creation, logIndex: "0x2" },
      ...[place("a", at, 0), place("b", at, 1), place("c", at, 3), place("d", at, 4)],
      ...[place("e", at + 1, 0), place("f", at + 1, 1), place("g", at - 1, 0)],
    ];
    const { config, session } = world({ logs });
    const list = await readBoundEvidence(config, session, 1, 7n, dispute());
    expect(list.entries.map(({ uri }) => uri)).toEqual(["e", "f", "c", "d", "a", "b", "g"]);
    expect(list.sinceDispute).toBe(4);
  });

  it("reads the evidence of evidence group 0", async () => {
    const logs = [...binding(7n, 0n), evidence(E1, ALICE, 300, 0n)];
    const { chain, config, session } = world({ logs, rows: [row(E1, ALICE, "1")] });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(result).toMatchObject({ status: "bound", evidenceGroupId: 0n, logsWithoutRow: 0 });
    expect(result.items).toHaveLength(1);
    expect(chain.requests.at(-1)?.filter?.topics).toEqual([topic0.Evidence, topic(KL), ZERO_TOPIC]);
  });

  it("a subgraph error leaves the bound list whole: an empty group is an empty list", async () => {
    const { config, session } = world({ rows: "error" });
    expect(await loadBoundEvidence(config, session, 1, 7n, dispute())).toMatchObject({
      status: "bound",
      items: [],
      rowsWithoutLog: [],
      logsWithoutRow: 0,
      subgraphError: "The display subgraph of chain 1 answered without data: evidenceGroup is null",
    });
  });

  it("keeps a chain URI that is not content-addressed as a not-content-addressed item in its place, unfetched", async () => {
    const { config, http, session } = world({
      logs: [...binding(), evidence(E1, ALICE, 301), evidence("https://example.com/e.json", ALICE, 300)],
    });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(result).toMatchObject({
      status: "bound",
      items: [
        { state: "loaded", uri: E1 },
        { state: "not-content-addressed", uri: "https://example.com/e.json", submittedBy: ALICE },
      ],
      logsWithoutRow: 2,
    });
    expect(result.items).toHaveLength(2);
    expect(http.files).toEqual([url(E1)]);
  });

  it("an evidence read throttled twice: unverifiable, the subgraph list; 2 eth_getLogs for the evidence", async () => {
    const { config, getLogs, http, session } = world({
      logs: [...binding(), evidence(E1, ALICE, 300)],
      rows: [row(E2, BOB, "2")],
      chain: {
        fail: (_i, filter) => (filter.topics?.[0] === topic0.Evidence ? providerErrors.throttled() : undefined),
      },
    });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    const items = [
      {
        state: "loaded",
        evidenceJSON: { title: "two", fileURI: "/ipfs/x/file.pdf" },
        uri: E2,
        submittedAt: "2",
        submittedBy: BOB,
        hasSubgraphRow: true,
      },
    ];
    expect(result).toEqual({
      status: "unverifiable",
      reason: "throttled",
      evidenceGroupId: 9n,
      entries: items.map(entryOf),
      pageCount: 1,
      page: 1,
      items,
      rowsWithoutLog: [],
      logsWithoutRow: 0,
      ignoredLogs: 0,
    });
    expect(getLogs()).toBe(4);
    expect(http.subgraph).toBe(1);
    expect((await loadBoundEvidence(config, session, 1, 7n, dispute())).reason).toBe("cap-reached");
    expect(getLogs()).toBe(4);
  });

  it("keeps at most 6 evidence file GETs in flight; page 1 holds the 100 newest of 150 logs, page 2 the other 50", async () => {
    const uris = Array.from({ length: 150 }, (_, n) => `/ipfs/${CID_C}/${n}.json`);
    const logs = [
      ...binding(),
      ...uris.map((uri, n) =>
        evidenceLog({
          emitter: ARBITRABLE,
          arbitrator: KL,
          evidenceGroupId: 9n,
          party: ALICE,
          uri,
          block: 300 + n,
          logIndex: 0,
        }),
      ),
    ];
    const { config, session } = world({ logs });
    const inner = globalThis.fetch;
    const inflight = { open: 0, peak: 0, gets: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const n = /\/(\d+)\.json$/.exec(String(input))?.[1];
        if (init?.method === "POST" || n === undefined) return inner(input, init);
        inflight.gets++;
        inflight.peak = Math.max(inflight.peak, ++inflight.open);
        await new Promise((resolve) => setTimeout(resolve, 0));
        inflight.open--;
        return Response.json({ title: Number(n) });
      }),
    );
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(result).toMatchObject({ status: "bound", page: 1, pageCount: 2 });
    expect(inflight).toEqual({ open: 0, peak: 6, gets: 100 });
    expect(result.items.map((item) => (item.state === "loaded" ? item.evidenceJSON : item))).toEqual(
      Array.from({ length: 100 }, (_, i) => ({ title: 149 - i })),
    );
    const second = await loadEvidencePage(config, result, 2);
    expect(inflight).toEqual({ open: 0, peak: 6, gets: 150 });
    expect(second.map((item) => (item.state === "loaded" ? item.evidenceJSON : item))).toEqual(
      Array.from({ length: 50 }, (_, i) => ({ title: 49 - i })),
    );
  });

  describe("unbound list marked possibly incomplete: a range error, or a full first page of 100 subgraph rows", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => row(E1, ALICE, String(i)));
    const failOn = (topic: string, error: () => Error) => ({
      fail: (_i: number, filter: { topics?: readonly (string | null)[] }) =>
        filter.topics?.[0] === topic ? error() : undefined,
    });

    it("marks the list when the evidence read hits the provider's range limit", async () => {
      const { config, session } = world({ rows: rows(1), chain: failOn(topic0.Evidence, providerErrors.range) });
      const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
      expect(result).toMatchObject({
        status: "unverifiable",
        reason: "range-error",
        possiblyIncomplete: true,
        items: [{ submittedAt: "0" }],
      });
    });

    it("marks the list when the binding read hits the provider's range limit", async () => {
      const { config, session } = world({ rows: rows(1), chain: failOn(topic0.Dispute, providerErrors.range) });
      const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
      expect(result).toMatchObject({ status: "unverifiable", reason: "range-error", possiblyIncomplete: true });
    });

    it("marks a list of 100 rows; a URI that is not content-addressed is an item of it", async () => {
      const { config, session } = world({
        rows: [...rows(99), row("https://example.com/e.json", BOB, "99")],
        chain: failOn(topic0.Evidence, providerErrors.throttled),
      });
      const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
      expect(result).toMatchObject({ status: "unverifiable", reason: "throttled", possiblyIncomplete: true });
      expect(result.items).toHaveLength(100);
      expect(result.items.filter((item) => item.state === "not-content-addressed")).toEqual([
        {
          state: "not-content-addressed",
          uri: "https://example.com/e.json",
          submittedAt: "99",
          submittedBy: BOB,
          hasSubgraphRow: true,
        },
      ]);
    });

    it("leaves a list of 99 rows unmarked when the read failed for another reason", async () => {
      const { config, session } = world({ rows: rows(99), chain: failOn(topic0.Evidence, providerErrors.throttled) });
      const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
      expect(result).toMatchObject({ status: "unverifiable", reason: "throttled" });
      expect(result).not.toHaveProperty("possiblyIncomplete");
      expect(result.items).toHaveLength(99);
    });

    it("keeps the mark on every later load of the session once the evidence read hit the range limit", async () => {
      const { config, getLogs, session } = world({
        rows: rows(1),
        chain: failOn(topic0.Evidence, providerErrors.range),
      });
      const loads = [];
      for (let i = 0; i < 3; i++) loads.push(await loadBoundEvidence(config, session, 1, 7n, dispute()));
      expect(loads.map((load) => [load.reason, load.possiblyIncomplete])).toEqual([
        ["range-error", true],
        ["range-error", true],
        ["cap-reached", true],
      ]);
      expect(getLogs()).toBe(4);
    });

    it("keeps the mark on every later load of the session once the binding read hit the range limit", async () => {
      const { config, getLogs, session } = world({
        rows: rows(1),
        chain: failOn(topic0.Dispute, providerErrors.range),
      });
      const loads = [];
      for (let i = 0; i < 3; i++) loads.push(await loadBoundEvidence(config, session, 1, 7n, dispute()));
      expect(loads.map((load) => [load.reason, load.possiblyIncomplete])).toEqual([
        ["range-error", true],
        ["range-error", true],
        ["cap-reached", true],
      ]);
      expect(getLogs()).toBe(2);
    });

    it("keeps the mark when a later attempt of the session fails for another reason", async () => {
      let evidenceReads = 0;
      const { config, session } = world({
        rows: rows(1),
        chain: {
          fail: (_i, filter) => {
            if (filter.topics?.[0] !== topic0.Evidence) return undefined;
            evidenceReads++;
            return evidenceReads === 1 ? providerErrors.range() : providerErrors.throttled();
          },
        },
      });
      expect(await loadBoundEvidence(config, session, 1, 7n, dispute())).toMatchObject({
        reason: "range-error",
        possiblyIncomplete: true,
      });
      expect(await loadBoundEvidence(config, session, 1, 7n, dispute())).toMatchObject({
        reason: "throttled",
        possiblyIncomplete: true,
      });
    });
  });

  it("drops and counts an Evidence log whose data fails the check; the list stays bound, marked possibly incomplete", async () => {
    const good = evidence(E1, ALICE, 300);
    const bad = { ...evidence(E3, BOB, 301), data: `${evidence(E3, BOB, 301).data}${"00".repeat(32)}` };
    const { config, session } = world({ logs: [...binding(), good, bad], rows: [row(E1, ALICE, "1")] });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(result).toMatchObject({
      status: "bound",
      possiblyIncomplete: true,
      ignoredLogs: 1,
      items: [{ evidenceJSON: { title: "one" } }],
    });
    expect(result.items).toHaveLength(1);
    const again = await readBoundEvidence(config, session, 1, 7n, dispute(), { again: true });
    expect(again).toMatchObject({ status: "bound", possiblyIncomplete: true });
  });

  it("counts the logs the binding read ignored", async () => {
    const { config, session } = world({
      chain: { extra: ({ topics }) => (topics?.[0] === topic0.Dispute ? [null] : []) },
    });
    const read = (again: boolean) => readBoundEvidence(config, session, 1, 7n, dispute(), { again });
    expect([(await read(false)).ignoredLogs, (await read(true)).ignoredLogs]).toEqual([1, 1]);
  });

  it.each([null, "undefined"])("a log whose URI is not held takes no row without a readable one (%s)", async (URI) => {
    const logs = [...binding(), evidence(`/ipfs/${"a".repeat(9_000)}`, ALICE, 300)];
    const { config, session } = world({ logs, rows: [{ URI, sender: ALICE, creationTime: "5" }] });
    const { entries } = await readBoundEvidence(config, session, 1, 7n, dispute());
    expect(entries).toMatchObject([{ uri: undefined, hasSubgraphRow: false }]);
  });

  it("a MetaEvidence log whose data fails the check: binding unverifiable (invalid-log), the subgraph list", async () => {
    const [meta, disputeLogOnly] = binding() as [RawLog, RawLog];
    const bad = { ...meta, logIndex: "0x5", data: `${meta.data}${"00".repeat(32)}` };
    const { config, session } = world({
      logs: [meta, bad, disputeLogOnly, evidence(E1, ALICE, 300)],
      rows: [row(E2, BOB, "2")],
    });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log", items: [{ submittedAt: "2" }] });
    expect(result.items).toHaveLength(1);
  });

  it("unverifiable binding: the subgraph list with the binding's reason", async () => {
    const { config, getLogs, session } = world({ logs: [evidence(E1, ALICE, 300)], rows: [row(E1, ALICE, "1")] });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect(result).toMatchObject({
      status: "unverifiable",
      reason: "dispute-log-count",
      items: [{ submittedAt: "1" }],
    });
    expect(result.evidenceGroupId).toBeUndefined();
    expect(getLogs()).toBe(1);
  });

  it("rule 4 (no MetaEvidence at or before the Dispute log): the chain list of the group the Dispute log binds; the case file stays unverifiable and uncached", async () => {
    const logs = [
      disputeLog({
        emitter: ARBITRABLE,
        arbitrator: KL,
        disputeId: 7n,
        metaEvidenceId: 3n,
        evidenceGroupId: 9n,
        block: 200,
        logIndex: 1,
      }),
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri: CREATION_URI, block: 250, logIndex: 0 }),
      evidence(E1, ALICE, 50),
      evidence(E3, ALICE, 301),
      evidence(E3, ALICE, 302, 10n),
      evidence(E3, ALICE, 303, 9n, OTHER),
    ];
    const rows = [row(E1, ALICE, "1700000050"), row(E2, BOB, "1700000300")];
    const storage = memoryStorage();
    const { chain, config, getLogs, http, session } = world({ logs, rows, storage, ruled: true });
    const result = await loadBoundEvidence(config, session, 1, 7n, dispute(true));
    const items = [
      {
        state: "loaded",
        evidenceJSON: { title: "three" },
        uri: E3,
        submittedAt: undefined,
        submittedBy: ALICE,
        hasSubgraphRow: false,
        log: { blockNumber: 301n, logIndex: 0, transactionHash: topic(301000n) },
      },
      {
        state: "loaded",
        evidenceJSON: { title: "one" },
        uri: E1,
        submittedAt: "1700000050",
        submittedBy: ALICE,
        hasSubgraphRow: true,
        log: { blockNumber: 50n, logIndex: 0, transactionHash: topic(50000n) },
      },
    ];
    expect(result).toEqual({
      status: "bound",
      evidenceGroupId: 9n,
      entries: items.map(entryOf),
      sinceDispute: 1,
      pageCount: 1,
      page: 1,
      items,
      rowsWithoutLog: [rows[1]],
      logsWithoutRow: 1,
      ignoredLogs: 0,
    });
    expect(chain.requests.filter((r) => r.method === "eth_getLogs").at(-1)?.filter).toEqual({
      address: ARBITRABLE,
      topics: [topic0.Evidence, topic(KL), topic(9n)],
      fromBlock: "0x0",
      toBlock: "latest",
    });
    expect(getLogs()).toBe(3);
    expect(http.subgraph).toBe(1);
    const caseFile = await loadCaseFile(config, session, {
      chainId: 1,
      disputeId: 7n,
      dispute: dispute(true),
      context: "page",
    });
    expect(caseFile).toMatchObject({
      status: "unverifiable",
      reason: "no-metaevidence-before",
      uri: CREATION_URI,
      caseFile: { title: "Case" },
      fromCache: false,
    });
    expect(caseFile.binding).toBeUndefined();
    expect(getLogs()).toBe(3);
    expect(storage.items.size).toBe(0);
  });

  it("rejects as loadEvidence does when neither the chain nor the subgraph list can be read", async () => {
    const { config, session } = world({
      rows: "error",
      chain: { fail: (_i, filter) => (filter.topics?.[0] === topic0.Evidence ? providerErrors.failed() : undefined) },
    });
    await expect(loadBoundEvidence(config, session, 1, 7n, dispute())).rejects.toThrow(
      "The display subgraph of chain 1 answered without data",
    );
  });

  it("reads the chain evidence once per page session", async () => {
    const { config, getLogs, session } = world({ logs: [...binding(), evidence(E1, ALICE, 300)] });
    await loadBoundEvidence(config, session, 1, 7n, dispute());
    expect((await loadBoundEvidence(config, session, 1, 7n, dispute())).status).toBe("bound");
    expect(getLogs()).toBe(3);
  });

  it("a ruled dispute with a case-file cache entry takes its facts from the entry: one eth_getLogs", async () => {
    const storage = memoryStorage();
    const first = world({ storage, ruled: true });
    await loadCaseFile(first.config, first.session, {
      chainId: 1,
      disputeId: 7n,
      dispute: dispute(true),
      context: "page",
    });
    const second = world({ storage, ruled: true, logs: [...binding(), evidence(E1, ALICE, 300)] });
    const result = await loadBoundEvidence(second.config, second.session, 1, 7n, dispute(true));
    expect(result).toMatchObject({ status: "bound", evidenceGroupId: 9n });
    expect(result.items).toHaveLength(1);
    expect(second.getLogs()).toBe(1);
  });
});

describe("readBoundEvidence, reading the logs again", () => {
  const AGAIN = { again: true } as const;

  /** A chain whose logs and failures change between two reads, and the list read with and without `again`. */
  function changing(options: Omit<WorldOptions, "logs" | "chain"> & { readonly evidence?: readonly RawLog[] } = {}) {
    const logs = [...binding(), ...(options.evidence ?? [evidence(E1, ALICE, 300)])];
    const failing: { topic?: string; error: () => Error } = { error: providerErrors.throttled };
    const hold: { until?: Promise<void> } = {};
    const w = world({
      ...options,
      logs,
      chain: {
        fail: (_i, filter) => (filter.topics?.[0] === failing.topic ? failing.error() : undefined),
        hold: () => hold.until ?? Promise.resolve(),
      },
    });
    const read = (settings?: { readonly again?: boolean }) =>
      readBoundEvidence(w.config, w.session, 1, 7n, dispute(options.ruled), settings);
    const requests = (event: string) =>
      w.chain.requests.filter((request) => request.filter?.topics?.[0] === event).length;
    return { ...w, failing, hold, logs, read, requests };
  }
  const uris = (list: { readonly entries: readonly { readonly uri: string | undefined }[] }) =>
    list.entries.map((entry) => entry.uri);

  const timeout = () => new TimeoutError({ body: {}, url: RPC });

  it("a later log appears, with its time; the list read next without the option is that newer list, with no log read", async () => {
    const w = changing({ rows: [row(E1, ALICE, "1")] });
    expect(uris(await w.read())).toEqual([E1]);
    w.logs.push(evidence(E2, BOB, 301));
    w.subgraph.rows = [row(E1, ALICE, "1"), row(E2, BOB, "2")];
    expect(uris(await w.read())).toEqual([E1]);
    expect(w.requests(topic0.Evidence)).toBe(1);
    const list = await w.read(AGAIN);
    expect(list).toEqual({
      status: "bound",
      evidenceGroupId: 9n,
      entries: [
        {
          uri: E2,
          submittedAt: "2",
          submittedBy: BOB,
          hasSubgraphRow: true,
          log: { blockNumber: 301n, logIndex: 0, transactionHash: topic(301000n) },
        },
        {
          uri: E1,
          submittedAt: "1",
          submittedBy: ALICE,
          hasSubgraphRow: true,
          log: { blockNumber: 300n, logIndex: 0, transactionHash: topic(300000n) },
        },
      ],
      sinceDispute: 2,
      pageCount: 1,
      rowsWithoutLog: [],
      logsWithoutRow: 0,
      ignoredLogs: 0,
    });
    expect(await w.read()).toEqual(list);
    expect([w.requests(topic0.Dispute), w.requests(topic0.MetaEvidence), w.requests(topic0.Evidence)]).toEqual([
      1, 1, 2,
    ]);
    expect(w.http.files).toEqual([]);
  });

  it.each([
    ["throttled", providerErrors.throttled],
    ["failed", providerErrors.failed],
  ])(
    "a log read that fails (%s) under an empty index that answers rejects after one request; the kept list stays",
    async (cause, error) => {
      const w = changing({ rows: [] });
      const first = await w.read();
      w.failing.topic = topic0.Evidence;
      w.failing.error = error;
      await expect(w.read(AGAIN)).rejects.toMatchObject({ cause });
      expect(w.requests(topic0.Evidence)).toBe(2);
      expect(await w.read()).toEqual(first);
    },
  );

  it("an index read that fails rejects with its error; the newer logs are not kept", async () => {
    const w = changing({ rows: [row(E1, ALICE, "1")] });
    const first = await w.read();
    w.logs.push(evidence(E2, BOB, 301));
    w.subgraph.rows = "error";
    await expect(w.read(AGAIN)).rejects.toThrow("The display subgraph of chain 1 answered without data");
    w.subgraph.rows = [row(E1, ALICE, "1")];
    expect(await w.read()).toEqual(first);
    expect(uris(await w.read(AGAIN))).toEqual([E2, E1]);
  });

  it("a refused range ends the reads of the session: the next one rejects with no request, index included", async () => {
    const w = changing();
    const first = await w.read();
    w.failing.topic = topic0.Evidence;
    w.failing.error = providerErrors.range;
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "range-error" });
    w.failing.topic = undefined;
    const sent = [w.getLogs(), w.http.subgraph];
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "range-error" });
    expect([w.getLogs(), w.http.subgraph]).toEqual(sent);
    expect(await w.read()).toEqual(first);
  });

  it("a timeout after a refused range does not undo the refusal", async () => {
    const w = changing();
    w.failing.topic = topic0.Evidence;
    w.failing.error = providerErrors.range;
    await w.read();
    w.failing.error = timeout;
    await w.read();
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "range-error" });
    expect(w.requests(topic0.Evidence)).toBe(2);
  });

  it("a refusal does not outlast the same read answered: later ones are sent", async () => {
    const w = changing();
    w.failing.topic = topic0.Evidence;
    w.failing.error = providerErrors.range;
    await w.read();
    w.failing.topic = undefined;
    expect(uris(await w.read())).toEqual([E1]);
    w.logs.push(evidence(E2, BOB, 301));
    expect(uris(await w.read(AGAIN))).toEqual([E2, E1]);
  });

  it("a refused range marks a list that is still unverifiable as possibly incomplete", async () => {
    const w = changing();
    w.failing.topic = topic0.Evidence;
    expect(await w.read()).not.toHaveProperty("possiblyIncomplete");
    w.failing.error = providerErrors.range;
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "range-error" });
    expect(await w.read()).toMatchObject({ reason: "cap-reached", possiblyIncomplete: true });
  });

  it.each([
    ["the transport's own", timeout],
    ["a gateway's", () => new HttpRequestError({ url: RPC, status: 504, details: "Gateway Timeout" })],
    [
      "the node's",
      () => new RpcRequestError({ body: {}, url: RPC, error: { code: -32002, message: "request timed out" } }),
    ],
  ])("a request that timed out (%s) is a failed read, not a refused range: the next one is sent", async (_, error) => {
    const w = changing();
    await w.read();
    w.failing.topic = topic0.Evidence;
    w.failing.error = error;
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "failed" });
    w.failing.topic = undefined;
    w.logs.push(evidence(E2, BOB, 301));
    expect(uris(await w.read(AGAIN))).toEqual([E2, E1]);
  });

  it.each([
    ["a card's binding read", topic0.Dispute, "card"],
    ["the case page's binding read", topic0.Dispute, "page"],
    ["the first evidence read", topic0.Evidence, "page"],
  ] as const)("a timeout of %s ends no later read", async (_, event, context) => {
    const w = changing();
    w.failing.topic = event;
    w.failing.error = timeout;
    if (context === "card") await readBinding(w.config, w.session, 1, 7n, ARBITRABLE, "card");
    else expect((await w.read()).reason).toBe("range-error");
    w.failing.topic = undefined;
    // The first evidence read needs no second default read: its binding is kept.
    if (event === topic0.Dispute) expect(uris(await w.read())).toEqual([E1]);
    w.logs.push(evidence(E2, BOB, 301));
    expect(uris(await w.read(AGAIN))).toEqual([E2, E1]);
  });

  it.each([
    ["the newer one", 1],
    ["both", 0],
  ])(
    "an answer without logs read before (%s) rejects: the kept list stays, and the next read is sent",
    async (_, left) => {
      const w = changing({ evidence: [evidence(E1, ALICE, 300), evidence(E2, BOB, 301)] });
      const first = await w.read();
      const missing = w.logs.splice(binding().length + left);
      await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "failed" });
      expect(await w.read()).toEqual(first);
      w.logs.push(...missing, evidence(E3, CAROL, 302));
      expect(uris(await w.read(AGAIN))).toEqual([E3, E2, E1]);
    },
  );

  it("a log read before that now stands in a later block is the same one", async () => {
    const w = changing();
    await w.read();
    const [log] = w.logs.splice(-1) as [RawLog];
    w.logs.push({ ...log, blockNumber: "0x12d", logIndex: "0x4" });
    expect((await w.read(AGAIN)).entries).toMatchObject([{ uri: E1, log: { blockNumber: 301n, logIndex: 4 } }]);
  });

  it("spends none of the first read's attempts: after three failures it still has both", async () => {
    const w = changing();
    // The case file's load binds the dispute; no evidence was read yet.
    await loadCaseFile(w.config, w.session, { chainId: 1, disputeId: 7n, dispute: dispute(), context: "page" });
    w.failing.topic = topic0.Evidence;
    for (let i = 0; i < 3; i++) await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "throttled" });
    expect(w.requests(topic0.Evidence)).toBe(3);
    expect((await w.read()).reason).toBe("throttled");
    expect(w.requests(topic0.Evidence)).toBe(5);
  });

  it("a first evidence read whose attempts are spent is made good, and the good list is kept", async () => {
    const w = changing({ rows: [row(E2, BOB, "2")] });
    w.failing.topic = topic0.Evidence;
    expect((await w.read()).status).toBe("unverifiable");
    expect((await w.read()).reason).toBe("cap-reached");
    w.failing.topic = undefined;
    const list = await w.read(AGAIN);
    expect(list).toMatchObject({ status: "bound", rowsWithoutLog: [row(E2, BOB, "2")] });
    expect(uris(list)).toEqual([E1]);
    expect(await w.read()).toEqual(list);
  });

  it("without a kept binding it rejects with no request at all, so the binding keeps its attempts", async () => {
    const w = changing();
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "cap-reached" });
    expect([w.getLogs(), w.http.subgraph]).toEqual([0, 0]);
    w.failing.topic = topic0.Dispute;
    expect((await w.read()).reason).toBe("throttled");
    expect(w.requests(topic0.Dispute)).toBe(2);
  });

  it("a kept binding outcome with no evidence group rejects with its reason and no request", async () => {
    const w = changing();
    w.logs.splice(0, w.logs.length, evidence(E1, ALICE, 300));
    expect((await w.read()).reason).toBe("dispute-log-count");
    const sent = [w.getLogs(), w.http.subgraph];
    await expect(w.read(AGAIN)).rejects.toMatchObject({ cause: "dispute-log-count" });
    expect([w.getLogs(), w.http.subgraph]).toEqual(sent);
  });

  it("reads the group of a Dispute log no MetaEvidence precedes (rule 4)", async () => {
    const w = changing();
    w.logs.splice(0, 1);
    expect(uris(await w.read())).toEqual([E1]);
    w.logs.push(evidence(E2, BOB, 301));
    expect(uris(await w.read(AGAIN))).toEqual([E2, E1]);
  });

  it("a ruled dispute's cache entry binds the group: no Dispute or MetaEvidence read", async () => {
    const storage = memoryStorage();
    const first = world({ storage, ruled: true });
    await loadCaseFile(first.config, first.session, {
      chainId: 1,
      disputeId: 7n,
      dispute: dispute(true),
      context: "page",
    });
    const w = changing({ storage, ruled: true });
    expect(uris(await w.read(AGAIN))).toEqual([E1]);
    expect(w.getLogs()).toBe(1);
  });

  it("reads asked for together share one log and one index request; the one after them sends its own", async () => {
    const w = changing();
    await w.read();
    let release = () => undefined as void;
    w.hold.until = new Promise((resolve) => (release = resolve));
    const together = [w.read(AGAIN), w.read(AGAIN), w.read(AGAIN)];
    await vi.waitFor(() => expect(w.requests(topic0.Evidence)).toBe(2));
    w.logs.push(evidence(E2, BOB, 301));
    release();
    expect((await Promise.all(together)).map(uris)).toEqual([
      [E2, E1],
      [E2, E1],
      [E2, E1],
    ]);
    expect([w.requests(topic0.Evidence), w.http.subgraph]).toEqual([2, 2]);
    await w.read(AGAIN);
    expect([w.requests(topic0.Evidence), w.http.subgraph]).toEqual([3, 3]);
  });
});

describe("cost per dispute (eth_getLogs and eth_call on the wire)", () => {
  async function casePage(w: ReturnType<typeof world>, ruled: boolean) {
    const read = await readDispute(w.config, 1, 7n);
    expect(read.ruled).toBe(ruled);
    await Promise.all([
      loadCaseFile(w.config, w.session, { chainId: 1, disputeId: 7n, dispute: read, context: "page" }),
      loadBoundEvidence(w.config, w.session, 1, 7n, read),
    ]);
  }

  async function caseCard(w: ReturnType<typeof world>) {
    const read = await readDispute(w.config, 1, 7n);
    await loadCaseFile(w.config, w.session, { chainId: 1, disputeId: 7n, dispute: read, context: "card" });
  }

  it("case page, not cached: 1 eth_call (disputes), 3 eth_getLogs (Dispute, MetaEvidence, Evidence)", async () => {
    const w = world();
    await casePage(w, false);
    expect([w.calls(), w.getLogs()]).toEqual([1, 3]);
  });

  it("case card: 1 eth_call, 2 eth_getLogs", async () => {
    const w = world();
    await caseCard(w);
    expect([w.calls(), w.getLogs()]).toEqual([1, 2]);
  });

  it("ruled and cached: case page 1 eth_call and 1 eth_getLogs (Evidence); card 1 eth_call and none", async () => {
    const storage = memoryStorage();
    await casePage(world({ storage, ruled: true }), true);
    const page = world({ storage, ruled: true });
    await casePage(page, true);
    expect([page.calls(), page.getLogs()]).toEqual([1, 1]);
    const card = world({ storage, ruled: true });
    await caseCard(card);
    expect([card.calls(), card.getLogs()]).toEqual([1, 0]);
  });

  it("a card, then the case page in the same session: the page adds 1 eth_getLogs (Evidence)", async () => {
    const w = world();
    await caseCard(w);
    await casePage(w, false);
    expect([w.calls(), w.getLogs()]).toEqual([2, 3]);
  });

  it("a throttled card list, then the case page: cards 2 eth_getLogs, then the page's own 2 + 1 (Evidence)", async () => {
    const w = world({ chain: { fail: (i) => (i < 2 ? providerErrors.throttled() : undefined) } });
    await caseCard(w);
    await caseCard(w);
    expect(w.getLogs()).toBe(2);
    await casePage(w, false);
    expect([w.calls(), w.getLogs()]).toEqual([3, 5]);
  });

  it("caps: an always-throttling provider costs a card list 2 eth_getLogs and the case page 2 more, then none", async () => {
    const w = world({ chain: { fail: () => providerErrors.throttled() } });
    await caseCard(w);
    await caseCard(w);
    await casePage(w, false);
    await casePage(w, false);
    expect([w.calls(), w.getLogs()]).toEqual([4, 4]);
  });

  it("rule 4 dispute, case page: 1 eth_call, 3 eth_getLogs (Dispute, MetaEvidence, Evidence of the bound group)", async () => {
    const w = world({ logs: [binding()[1] as RawLog, evidence(E1, ALICE, 300)] });
    await casePage(w, false);
    expect([w.calls(), w.getLogs()]).toEqual([1, 3]);
  });

  it("caps: an always-throttling provider costs the case page 2 eth_getLogs; failing MetaEvidence reads 3", async () => {
    const throttled = world({ chain: { fail: () => providerErrors.throttled() } });
    await casePage(throttled, false);
    expect(throttled.getLogs()).toBe(2);
    const failing = world({
      chain: {
        fail: (_i, filter) => (filter.topics?.[0] === topic0.MetaEvidence ? providerErrors.failed() : undefined),
      },
    });
    await casePage(failing, false);
    expect(failing.getLogs()).toBe(3);
  });

  it("caps: bound case file, evidence read failing: 2 + 2 eth_getLogs", async () => {
    const w = world({
      chain: { fail: (_i, filter) => (filter.topics?.[0] === topic0.Evidence ? providerErrors.failed() : undefined) },
    });
    await casePage(w, false);
    expect(w.getLogs()).toBe(4);
  });
});
