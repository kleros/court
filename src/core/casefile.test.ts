// @vitest-environment node
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOptions, encodeAnswer } from "./answer-format.ts";
import { createCaseFileSession, writeCachedEntry, type CaseFileSession } from "./binding.ts";
import {
  TAMPER_NOTICE_TITLE,
  finishCaseFile,
  isWithinTextCap,
  loadCaseFile,
  type CaseFileProblem,
  type CaseFileRequest,
} from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";
import { fakeClock, memoryStorage, serveHttp, type HttpAnswer } from "./testing/http-fixture.ts";
import {
  ZERO_TOPIC,
  disputeLog,
  logChain,
  metaEvidenceLog,
  providerErrors,
  topic0,
  type ChainOptions,
  type RawLog,
} from "./testing/log-fixture.ts";
import { addresses, fixtureConfig, word } from "./testing/rpc-fixture.ts";
import {
  fakeClock as voteClock,
  memoryStorage as voteStorage,
  recordingWallet,
  voteChain,
} from "./testing/vote-fixture.ts";
import { voteOracle } from "./testing/vote-oracle.ts";
import { commitHash, voteSalt } from "./vote-secrets.ts";
import { readVoteState } from "./vote-state.ts";
import { createVoteSession, recoverCommittedVote } from "./vote.ts";

// Expected values follow the binding rules of core/binding.ts and core/casefile.ts.

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const OTHER = getAddress("0x00000000000000000000000000000000000000ff");
const RPC = "http://rpc.invalid/1";
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const GATEWAY = "http://gateway.invalid";
const SUBGRAPH = "http://subgraph.invalid/1";
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_B = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const CID_C = "QmVkcsYWd22JkG2rq29wQzNeXP5WEZ9vyVrrnhzry5vdHa";
const SCRIPT_CID = "QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj";
const CREATION_URI = `/ipfs/${CID_A}/case.json`;
const CASE = { title: "Case", description: "What happened", rulingOptions: { titles: ["Yes", "No"] } };
const CASE_LOADED = { ...CASE, rulingOptions: { titles: ["Yes", "No"], type: "single-select" } };

const topic = (value: bigint | `0x${string}`) => `0x${word(value)}`;
const gateway = (uri: string) => `${GATEWAY}/ipfs/${uri.replace(/^\/ipfs\/|^ipfs:\/\//, "")}`;

/** The creation-time MetaEvidence at block 100 and the Dispute log at block 200 of dispute `id`. */
function boundLogs(id = 7n, metaEvidenceId = 3n, uri = CREATION_URI, emitter: string = ARBITRABLE): RawLog[] {
  return [
    metaEvidenceLog({ emitter, metaEvidenceId, uri, block: 100, logIndex: 0 }),
    disputeLog({
      emitter,
      arbitrator: KL,
      disputeId: id,
      metaEvidenceId,
      evidenceGroupId: 9n,
      block: 200,
      logIndex: 1,
    }),
  ];
}

interface WorldOptions {
  readonly logs?: readonly RawLog[];
  readonly chain?: ChainOptions;
  readonly pointer?: (n: number) => HttpAnswer;
  readonly files?: Readonly<Record<string, HttpAnswer | ((n: number) => HttpAnswer)>>;
  readonly session?: CaseFileSession;
  readonly storage?: ReturnType<typeof memoryStorage>;
}

function world(options: WorldOptions = {}) {
  const chain = logChain(options.logs ?? boundLogs(), options.chain);
  const config: CourtConfig = {
    rpcUrls: { 1: RPC },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    displaySubgraphUrls: { 1: SUBGRAPH },
    transport: chain.transport,
  };
  const http = serveHttp({
    service: { url: SERVICE, answer: options.pointer ?? (() => ({ body: { metaEvidenceUri: CREATION_URI } })) },
    files: options.files ?? { [gateway(CREATION_URI)]: { body: CASE } },
  });
  const clock = fakeClock();
  const session = options.session ?? createCaseFileSession({ clock, storage: options.storage });
  return { chain, config, http, session, clock, getLogs: () => chain.count("eth_getLogs") };
}

const request = ({
  ruled = false,
  ...overrides
}: Partial<CaseFileRequest> & { ruled?: boolean } = {}): CaseFileRequest => ({
  chainId: 1,
  disputeId: 7n,
  dispute: { arbitrated: ARBITRABLE, ruled },
  context: "page",
  ...overrides,
});

const filters = (chain: ReturnType<typeof logChain>) =>
  chain.requests.filter((r) => r.method === "eth_getLogs").map((r) => r.filter);

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadCaseFile: binding statuses (S-B-bind)", () => {
  it("verified: loads the creation-time file the pointer names, with the load steps and the binding facts", async () => {
    const { chain, config, http, session } = world();
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({
      status: "verified",
      caseFile: CASE_LOADED,
      problems: [],
      pointer: CREATION_URI,
      uri: CREATION_URI,
      fromCache: false,
      ignoredLogs: 0,
      disputeLogs: 1,
    });
    expect(result.reason).toBeUndefined();
    expect(result.fallback).toBeUndefined();
    expect(result.binding).toEqual({
      arbitrated: ARBITRABLE,
      arbitrator: KL,
      disputeLog: {
        blockNumber: 200n,
        logIndex: 1,
        transactionHash: topic(200001n),
        metaEvidenceId: 3n,
        evidenceGroupId: 9n,
      },
      metaEvidence: { blockNumber: 100n, logIndex: 0, transactionHash: topic(100000n), uri: CREATION_URI },
      metaEvidenceCandidates: 1,
    });
    expect(filters(chain)).toEqual([
      { address: ARBITRABLE, topics: [topic0.Dispute, topic(KL), topic(7n)], fromBlock: "0x0", toBlock: "latest" },
      { address: ARBITRABLE, topics: [topic0.MetaEvidence, topic(3n)], fromBlock: "0x0", toBlock: "0xc8" },
    ]);
    expect(http.service).toEqual([`${SERVICE}?chainId=1&disputeId=7`]);
    expect(http.files).toEqual([gateway(CREATION_URI)]);
  });

  it("verified: an http(s) gateway URL of the creation-time CID counts as the same file", async () => {
    const { config, http, session } = world({
      logs: boundLogs(7n, 3n, `ipfs://${CID_B}`),
      pointer: () => ({ body: { metaEvidenceUri: `https://cdn.kleros.link/ipfs/${CID_B}` } }),
      files: { [`${GATEWAY}/ipfs/${CID_B}`]: { body: CASE } },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "verified", caseFile: CASE_LOADED, uri: `ipfs://${CID_B}` });
    expect(http.files).toEqual([`${GATEWAY}/ipfs/${CID_B}`]);
  });

  it("mismatch: loads the creation-time file, returns both URIs and never fetches the pointer's file", async () => {
    const { config, http, session } = world({ pointer: () => ({ body: { metaEvidenceUri: `/ipfs/${CID_C}` } }) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({
      status: "mismatch",
      caseFile: CASE_LOADED,
      pointer: `/ipfs/${CID_C}`,
      uri: CREATION_URI,
    });
    expect(result.binding?.metaEvidence.uri).toBe(CREATION_URI);
    expect(http.files).toEqual([gateway(CREATION_URI)]);
  });

  it("mismatch: an https URL of another file or whose written path is not its parsed path, or a pointer that is not text", async () => {
    for (const metaEvidenceUri of [
      `https://cdn.kleros.link/ipfs/${CID_C}`,
      `https://example.com/${CID_A}/case.json`,
      `https://example.invalid\\other/ipfs/${CID_A}/case.json`,
      `https:///ipfs/${CID_A}/case.json`,
      `https://example.invalid/ipfs/${CID_A}/case.json?format=car`,
      5,
    ]) {
      const { config, session } = world({ pointer: () => ({ body: { metaEvidenceUri } }) });
      expect((await loadCaseFile(config, session, request())).status).toBe("mismatch");
    }
  });

  it("no-pointer: the service answers without a pointer or fails; the creation-time file loads at once", async () => {
    for (const answer of [
      { body: {} },
      { body: { metaEvidenceUri: "" } },
      { status: 500, body: "" },
      "network error",
    ] as const) {
      const { config, http, session, clock } = world({ pointer: () => answer });
      const result = await loadCaseFile(config, session, request());
      expect(result).toMatchObject({ status: "no-pointer", caseFile: CASE_LOADED, uri: CREATION_URI });
      expect(result.pointer).toBeUndefined();
      expect(http.service).toHaveLength(1);
      expect(clock.now()).toBe(0);
    }
  });

  it("unverifiable (dispute-log-count): no Dispute log from the dispute's arbitrable; another contract's log is never read", async () => {
    const { chain, config, http, session } = world({
      logs: boundLogs(7n, 3n, `/ipfs/${CID_C}`, OTHER),
      pointer: () => ({ body: { metaEvidenceUri: `/ipfs/${CID_B}` } }),
      files: { [`${GATEWAY}/ipfs/${CID_B}`]: { body: CASE } },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({
      status: "unverifiable",
      reason: "dispute-log-count",
      disputeLogs: 0,
      caseFile: CASE_LOADED,
      pointer: `/ipfs/${CID_B}`,
      uri: `/ipfs/${CID_B}`,
    });
    expect(result.binding).toBeUndefined();
    expect(filters(chain).every((filter) => filter?.address === ARBITRABLE)).toBe(true);
    expect(http.files).toEqual([`${GATEWAY}/ipfs/${CID_B}`]);
  });

  it("unverifiable (dispute-log-count) when the arbitrable emitted two Dispute logs for the id", async () => {
    const second = disputeLog({
      emitter: ARBITRABLE,
      arbitrator: KL,
      disputeId: 7n,
      metaEvidenceId: 4n,
      evidenceGroupId: 9n,
      block: 300,
      logIndex: 0,
    });
    const { config, getLogs, session } = world({ logs: [...boundLogs(), second] });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "dispute-log-count", disputeLogs: 2 });
    expect(result.caseFile).toEqual(CASE_LOADED);
    expect(getLogs()).toBe(1);
  });

  it("binds the last MetaEvidence at or before the Dispute log; later ones never bind", async () => {
    const at = (uri: string, block: number, logIndex: number) =>
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri, block, logIndex });
    const logs = [
      at(`/ipfs/${CID_C}`, 50, 0),
      at(CREATION_URI, 200, 0),
      disputeLog({
        emitter: ARBITRABLE,
        arbitrator: KL,
        disputeId: 7n,
        metaEvidenceId: 3n,
        evidenceGroupId: 9n,
        block: 200,
        logIndex: 1,
      }),
      at(`/ipfs/${CID_B}`, 200, 2),
      at(`/ipfs/${CID_B}/later.json`, 300, 0),
    ];
    const { config, session } = world({ logs });
    const result = await loadCaseFile(config, session, request());
    expect(result.status).toBe("verified");
    expect(result.binding?.metaEvidence).toEqual({
      blockNumber: 200n,
      logIndex: 0,
      transactionHash: topic(200000n),
      uri: CREATION_URI,
    });
    expect(result.binding?.metaEvidenceCandidates).toBe(2);
  });

  it("unverifiable (no-metaevidence-before) when the MetaEvidence comes only after the Dispute log", async () => {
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
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri: CREATION_URI, block: 200, logIndex: 2 }),
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri: CREATION_URI, block: 250, logIndex: 0 }),
    ];
    const { config, session } = world({ logs });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({
      status: "unverifiable",
      reason: "no-metaevidence-before",
      disputeLogs: 1,
      caseFile: CASE_LOADED,
      uri: CREATION_URI,
    });
  });

  it("binds the case file of id 0", async () => {
    const logs = [
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 0n, uri: CREATION_URI, block: 100, logIndex: 0 }),
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 1n, uri: `/ipfs/${CID_C}`, block: 150, logIndex: 0 }),
      disputeLog({
        emitter: ARBITRABLE,
        arbitrator: KL,
        disputeId: 0n,
        metaEvidenceId: 0n,
        evidenceGroupId: 0n,
        block: 200,
        logIndex: 0,
      }),
    ];
    const { chain, config, session } = world({ logs });
    const result = await loadCaseFile(config, session, request({ disputeId: 0n }));
    expect(result).toMatchObject({ status: "verified", uri: CREATION_URI, caseFile: CASE_LOADED });
    const [disputeFilter, metaFilter] = filters(chain);
    expect(disputeFilter?.topics).toEqual([topic0.Dispute, topic(KL), ZERO_TOPIC]);
    expect(metaFilter?.topics).toEqual([topic0.MetaEvidence, ZERO_TOPIC]);
  });

  it("ignores and counts returned logs that fail the local check (rule 2)", async () => {
    const [meta, good] = boundLogs() as [RawLog, RawLog];
    const disputeExtras = [
      disputeLog({
        emitter: OTHER,
        arbitrator: KL,
        disputeId: 7n,
        metaEvidenceId: 3n,
        evidenceGroupId: 9n,
        block: 10,
        logIndex: 0,
      }),
      disputeLog({
        emitter: ARBITRABLE,
        arbitrator: OTHER,
        disputeId: 7n,
        metaEvidenceId: 3n,
        evidenceGroupId: 9n,
        block: 11,
        logIndex: 0,
      }),
      disputeLog({
        emitter: ARBITRABLE,
        arbitrator: KL,
        disputeId: 8n,
        metaEvidenceId: 3n,
        evidenceGroupId: 9n,
        block: 12,
        logIndex: 0,
      }),
      { ...good, removed: true },
      { ...good, blockNumber: null, logIndex: null },
      good,
      { ...good, topics: [...good.topics, topic(1n)] },
      { ...good, data: "0x1234" },
      { ...good, topics: [topic0.MetaEvidence, ...good.topics.slice(1)] },
      null,
      "not a log",
    ];
    const metaExtras = [
      metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 4n, uri: `/ipfs/${CID_C}`, block: 150, logIndex: 0 }),
      metaEvidenceLog({ emitter: OTHER, metaEvidenceId: 3n, uri: `/ipfs/${CID_C}`, block: 150, logIndex: 1 }),
      { ...meta, data: `0x${word(0x20n)}${word(1000n)}` },
    ];
    const { config, session } = world({
      chain: { extra: (filter) => (filter.topics?.[0] === topic0.Dispute ? disputeExtras : metaExtras) },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "verified", uri: CREATION_URI, ignoredLogs: 14 });
  });
});

describe("loadCaseFile: read caps (requests counted at the transport)", () => {
  it("an always-throttling provider: 2 attempts, 2 eth_getLogs, then unverifiable (throttled) with the pointer's file", async () => {
    const { config, getLogs, http, session } = world({
      chain: { fail: () => providerErrors.throttled() },
      pointer: () => ({ body: { metaEvidenceUri: CREATION_URI } }),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "throttled", caseFile: CASE_LOADED });
    expect(getLogs()).toBe(2);
    expect(http.service).toHaveLength(1);
    expect(
      JSON.stringify(result, (_key, value: unknown) => (typeof value === "bigint" ? `${value}` : value)),
    ).not.toContain("rpc.invalid");
  });

  it("a MetaEvidence read that fails twice: the Dispute read is not sent again; 3 eth_getLogs, then failed", async () => {
    const { chain, config, getLogs, session } = world({
      chain: {
        fail: (_i, filter) => (filter.topics?.[0] === topic0.MetaEvidence ? providerErrors.failed() : undefined),
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "failed" });
    expect(getLogs()).toBe(3);
    expect(filters(chain).map((filter) => filter?.topics?.[0])).toEqual([
      topic0.Dispute,
      topic0.MetaEvidence,
      topic0.MetaEvidence,
    ]);
  });

  it("a range error ends the read at once: 1 eth_getLogs, unverifiable (range-error), no windowed scan", async () => {
    const { config, getLogs, session } = world({ chain: { fail: () => providerErrors.range() } });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "range-error" });
    expect(getLogs()).toBe(1);
  });

  it("a throttled first request, then answers: verified on the second attempt", async () => {
    const { config, getLogs, session } = world({
      chain: { fail: (i) => (i === 0 ? providerErrors.throttled() : undefined) },
    });
    expect((await loadCaseFile(config, session, request())).status).toBe("verified");
    expect(getLogs()).toBe(3);
  });

  it("cap-reached: a later load of the same dispute in the same session sends no eth_getLogs", async () => {
    const { config, getLogs, session } = world({ chain: { fail: () => providerErrors.throttled() } });
    await loadCaseFile(config, session, request());
    const again = await loadCaseFile(config, session, request());
    expect(again).toMatchObject({ status: "unverifiable", reason: "cap-reached" });
    expect(getLogs()).toBe(2);
  });

  it("the case page reads itself after a card's throttled read: its own attempts, then verified for both", async () => {
    let throttle = true;
    const { config, getLogs, session } = world({
      chain: { fail: () => (throttle ? providerErrors.throttled() : undefined) },
    });
    expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe("throttled");
    expect(getLogs()).toBe(2);
    throttle = false;
    expect(await loadCaseFile(config, session, request({ context: "page" }))).toMatchObject({
      status: "verified",
      caseFile: CASE_LOADED,
    });
    expect(getLogs()).toBe(4);
    expect((await loadCaseFile(config, session, request({ context: "card" }))).status).toBe("verified");
    expect(getLogs()).toBe(4);
  });

  it("MetaEvidence reads failing on a card, then the case page: the page's own read, 3 + 3 eth_getLogs", async () => {
    const { config, getLogs, session } = world({
      chain: {
        fail: (_i, filter) => (filter.topics?.[0] === topic0.MetaEvidence ? providerErrors.failed() : undefined),
      },
    });
    expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe("failed");
    expect(getLogs()).toBe(3);
    expect((await loadCaseFile(config, session, request({ context: "page" }))).reason).toBe("failed");
    expect(getLogs()).toBe(6);
  });

  it("an always-throttling provider: cards 2 eth_getLogs, the case page its own 2, then cap-reached for both", async () => {
    const { config, getLogs, session } = world({ chain: { fail: () => providerErrors.throttled() } });
    expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe("throttled");
    expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe("cap-reached");
    expect(getLogs()).toBe(2);
    expect(await loadCaseFile(config, session, request({ context: "page" }))).toMatchObject({
      status: "unverifiable",
      reason: "throttled",
      caseFile: CASE_LOADED,
    });
    expect(getLogs()).toBe(4);
    for (const context of ["page", "card"] as const)
      expect((await loadCaseFile(config, session, request({ context }))).reason).toBe("cap-reached");
    expect(getLogs()).toBe(4);
  });

  it("a card's dispute-log-count or no-metaevidence-before outcome leaves the case page its own read", async () => {
    const [meta, bound] = boundLogs() as [RawLog, RawLog];
    const cases: { readonly first: RawLog[]; readonly reason: string; readonly cardLogs: number }[] = [
      { first: [], reason: "dispute-log-count", cardLogs: 1 },
      { first: [bound], reason: "no-metaevidence-before", cardLogs: 2 },
    ];
    for (const { first, reason, cardLogs } of cases) {
      const logs = [...first];
      const { config, getLogs, session } = world({ logs });
      expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe(reason);
      expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe(reason);
      expect(getLogs()).toBe(cardLogs);
      logs.splice(0, logs.length, meta, bound);
      expect((await loadCaseFile(config, session, request({ context: "page" }))).status).toBe("verified");
      expect(getLogs()).toBe(cardLogs + 2);
      expect((await loadCaseFile(config, session, request({ context: "card" }))).status).toBe("verified");
      expect(getLogs()).toBe(cardLogs + 2);
    }
  });

  it("case page loads wait for a card's read in flight, then share one read of their own after its range error", async () => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { chain, config, getLogs, session } = world({
      chain: { hold: () => held, fail: () => providerErrors.range() },
    });
    const card = loadCaseFile(config, session, request({ context: "card" }));
    const pages = [loadCaseFile(config, session, request()), loadCaseFile(config, session, request())];
    release();
    expect((await card).reason).toBe("range-error");
    expect((await Promise.all(pages)).map((result) => result.reason)).toEqual(["range-error", "range-error"]);
    expect(getLogs()).toBe(2);
    expect(chain.maxInFlight()).toBe(1);
    // Card loads count the case page's attempts too: 1 + 1 spends theirs.
    expect((await loadCaseFile(config, session, request({ context: "card" }))).reason).toBe("cap-reached");
    expect(getLogs()).toBe(2);
  });

  it("concurrent card and case page loads of one dispute share one binding read", async () => {
    const { config, getLogs, session } = world();
    const loaded = await Promise.all([
      loadCaseFile(config, session, request({ context: "card" })),
      loadCaseFile(config, session, request({ context: "page" })),
    ]);
    expect(loaded.map((result) => result.status)).toEqual(["verified", "verified"]);
    expect(getLogs()).toBe(2);
  });

  it("a case page load does not wait for queued card reads; the queued card then uses the page's read", async () => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const session = createCaseFileSession({ clock: fakeClock(), cardConcurrency: 1 });
    const { config, getLogs } = world({
      logs: [...boundLogs(1n, 1n), ...boundLogs(7n)],
      session,
      // Dispute 1's card read holds the only card slot until released.
      chain: { hold: (filter) => (filter.topics?.[2] === topic(1n) ? held : Promise.resolve()) },
    });
    const card1 = loadCaseFile(config, session, request({ disputeId: 1n, context: "card" }));
    const card7 = loadCaseFile(config, session, request({ context: "card" }));
    expect((await loadCaseFile(config, session, request({ context: "page" }))).status).toBe("verified");
    expect(getLogs()).toBe(3);
    release();
    expect((await card7).status).toBe("verified");
    expect((await card1).status).toBe("verified");
    expect(getLogs()).toBe(4);
  });

  it("facts a card read are reused by the case page with no eth_getLogs", async () => {
    const { config, getLogs, session } = world();
    await loadCaseFile(config, session, request({ context: "card" }));
    expect((await loadCaseFile(config, session, request({ context: "page" }))).status).toBe("verified");
    expect(getLogs()).toBe(2);
  });

  it("card binding reads run at most 4 at a time per session; case page reads are not queued", async () => {
    const ids = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n];
    const logs = ids.flatMap((id) => boundLogs(id, id, `/ipfs/${CID_A}/${id}.json`));
    const files = Object.fromEntries(ids.map((id) => [gateway(`/ipfs/${CID_A}/${id}.json`), { body: CASE }]));
    const hold = () => new Promise<void>((resolve) => setTimeout(resolve, 2));
    const cards = world({ logs, files, chain: { hold }, pointer: () => ({ body: {} }) });
    const loaded = await Promise.all(
      ids.map((disputeId) => loadCaseFile(cards.config, cards.session, request({ disputeId, context: "card" }))),
    );
    expect(loaded.map((result) => result.status)).toEqual(ids.map(() => "no-pointer"));
    expect(cards.chain.maxInFlight()).toBe(4);
    expect(cards.getLogs()).toBe(20);

    const pages = world({ logs, files, chain: { hold }, pointer: () => ({ body: {} }) });
    await Promise.all(ids.map((disputeId) => loadCaseFile(pages.config, pages.session, request({ disputeId }))));
    expect(pages.chain.maxInFlight()).toBe(10);
  });

  it("concurrent loads of one dispute in one context share one binding read", async () => {
    const { config, getLogs, session } = world();
    await Promise.all([loadCaseFile(config, session, request()), loadCaseFile(config, session, request())]);
    expect(getLogs()).toBe(2);
  });
});

describe("loadCaseFile on the app's own http transport (no configured transport)", () => {
  const KEYED_RPC = "http://rpc.invalid/v2/key-not-to-print";

  /** Stubs fetch: JSON-RPC POSTs to KEYED_RPC get `rpc(n)`; the service and gateway answer as in world(). */
  function serveRpc(rpc: (n: number) => Response) {
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        if (url === KEYED_RPC) {
          methods.push((JSON.parse(String(init?.body)) as { method: string }).method);
          return rpc(methods.length - 1);
        }
        if (url.startsWith(SERVICE)) return Response.json({ metaEvidenceUri: CREATION_URI });
        if (url === gateway(CREATION_URI)) return Response.json(CASE);
        throw new Error(`unexpected request ${url}`);
      }),
    );
    return methods;
  }

  const config: CourtConfig = {
    rpcUrls: { 1: KEYED_RPC },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
  };

  it("HTTP 429 on every request: 2 eth_getLogs on the wire, unverifiable (throttled), no RPC URL in the result", async () => {
    const methods = serveRpc(() => new Response("Too Many Requests", { status: 429 }));
    const session = createCaseFileSession({ clock: fakeClock() });
    const result = await loadCaseFile({ ...config }, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "throttled", caseFile: CASE_LOADED });
    expect(methods).toEqual(["eth_getLogs", "eth_getLogs"]);
    expect(JSON.stringify(result)).not.toContain("key-not-to-print");
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("key-not-to-print");
  });

  it("a JSON-RPC range error (-32005): 1 eth_getLogs on the wire, unverifiable (range-error)", async () => {
    const methods = serveRpc(() =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32005, message: "query returned more than 10000 results" },
      }),
    );
    const session = createCaseFileSession({ clock: fakeClock() });
    const result = await loadCaseFile({ ...config }, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "range-error" });
    expect(methods).toEqual(["eth_getLogs"]);
  });
});

describe("loadCaseFile: the 5 s / 120 s loop", () => {
  it("unverifiable: repeats the service request every 5 s until a pointer comes, never the binding read", async () => {
    const { clock, config, getLogs, http, session } = world({
      logs: [],
      pointer: (n) => ({ body: n < 3 ? {} : { metaEvidenceUri: CREATION_URI } }),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "dispute-log-count", caseFile: CASE_LOADED });
    expect(http.service).toHaveLength(4);
    expect(getLogs()).toBe(1);
    expect(clock.now()).toBe(15000);
    expect(console.warn).toHaveBeenCalledWith("Failed to get the evidence:", expect.any(Error));
  });

  it("bound: repeats a failed file request every 5 s, never the service request or the binding read", async () => {
    const { clock, config, getLogs, http, session } = world({
      files: { [gateway(CREATION_URI)]: (n) => (n < 2 ? { status: 500, body: "" } : { body: CASE }) },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "verified", caseFile: CASE_LOADED });
    expect(http.files).toHaveLength(3);
    expect(http.service).toHaveLength(1);
    expect(getLogs()).toBe(2);
    expect(clock.now()).toBe(10000);
  });

  it("ends on the tamper notice after the 120 s window, after 24 service requests", async () => {
    const { clock, config, http, session } = world({ logs: [], pointer: () => ({ body: {} }) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", fallback: "retry-window" });
    expect(result.caseFile).toEqual({
      description:
        "In case you have an AdBlock enabled, please disable it and refresh the page. It may be preventing the correct working of the page. If that's not the case, the data for this case is not formatted correctly or has been tampered since the time of its submission. Please refresh the page and refuse to arbitrate if the problem persists.",
      title: "Invalid or tampered case data, refuse to arbitrate.",
      rulingOptions: { type: "single-select", titles: [] },
    });
    expect(TAMPER_NOTICE_TITLE).toBe("Invalid or tampered case data, refuse to arbitrate.");
    expect(http.service).toHaveLength(24);
    expect(clock.now()).toBe(120000);
  });

  it("a URI that is not content-addressed gives the tamper notice at once, unverifiable or bound", async () => {
    const unverifiable = world({
      logs: [],
      pointer: () => ({ body: { metaEvidenceUri: "https://example.com/case.json" } }),
    });
    expect(await loadCaseFile(unverifiable.config, unverifiable.session, request())).toMatchObject({
      status: "unverifiable",
      fallback: "uri-not-content-addressed",
      caseFile: { title: TAMPER_NOTICE_TITLE },
      uri: "https://example.com/case.json",
    });
    expect(unverifiable.http.files).toEqual([]);

    const dotted = `/ipfs/${CID_A}/../${CID_B}`;
    const bound = world({ logs: boundLogs(7n, 3n, dotted), pointer: () => ({ body: { metaEvidenceUri: dotted } }) });
    expect(await loadCaseFile(bound.config, bound.session, request())).toMatchObject({
      status: "verified",
      fallback: "uri-not-content-addressed",
      uri: dotted,
    });
    expect(bound.http.files).toEqual([]);
    expect(bound.clock.now()).toBe(0);
  });
});

describe("loadCaseFile: the load steps", () => {
  it("moves the legacy display keys over any value there and defaults the ruling options type", async () => {
    const body = {
      title: "T",
      evidenceDisplayInterfaceURL: "/ipfs/display/index.html",
      evidenceDisplayInterfaceURI: "replaced",
      evidenceDisplayInterfaceURLHash: "0xhash",
      rulingOptions: { titles: [1, "b"], type: "" },
    };
    const { config, session } = world({ files: { [gateway(CREATION_URI)]: { body } } });
    expect((await loadCaseFile(config, session, request())).caseFile).toEqual({
      title: "T",
      evidenceDisplayInterfaceURI: "/ipfs/display/index.html",
      evidenceDisplayInterfaceHash: "0xhash",
      rulingOptions: { titles: ["1", "b"], type: "single-select" },
    });
  });

  it("a null body or a ruling options value not an object gives the tamper notice after the file and its second download", async () => {
    for (const [body, fallback, files] of [
      [null, "schema", 2],
      [{ title: "T", rulingOptions: "Yes,No" }, "schema", 2],
      [{ title: "T", rulingOptions: 2 }, "schema", 2],
    ] as const) {
      const { config, http, session } = world({ files: { [gateway(CREATION_URI)]: { body } } });
      const result = await loadCaseFile(config, session, request());
      expect(result).toMatchObject({ status: "verified", fallback });
      expect(http.files).toHaveLength(files);
    }
  });

  it("a ruling options value that is truthy and not an object gives the schema fallback after the file and its second download", async () => {
    for (const rulingOptions of ["Yes/No", 5, true]) {
      const body = { title: "T", rulingOptions };
      for (const [logs, context, status, services] of [
        [undefined, "page", "verified", 1],
        [undefined, "card", "verified", 1],
        [[], "page", "unverifiable", 1],
      ] as const) {
        const { clock, config, http, session } = world({ logs, files: { [gateway(CREATION_URI)]: { body } } });
        const result = await loadCaseFile(config, session, request({ context }));
        expect(result).toMatchObject({
          status,
          fallback: "schema",
          problems: [{ field: "rulingOptions", problem: "not an object" }],
          caseFile: { title: TAMPER_NOTICE_TITLE },
          uri: CREATION_URI,
        });
        expect(http.files).toHaveLength(2);
        expect(http.service).toHaveLength(services);
        expect(clock.now()).toBe(0);
      }
    }
  });

  it("a ruling options value that is not an object ends before the script step and is not cached", async () => {
    const storage = memoryStorage();
    const body = { title: "T", rulingOptions: "Yes/No", dynamicScriptURI: `/ipfs/${SCRIPT_CID}` };
    const { clock, config, http, session } = world({ storage, files: { [gateway(CREATION_URI)]: { body } } });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    expect(result).toMatchObject({ status: "verified", fallback: "schema", caseFile: { title: TAMPER_NOTICE_TITLE } });
    expect(result.script).toBeUndefined();
    // The file and its second download (D-58).
    expect(http.files).toHaveLength(2);
    expect(clock.now()).toBe(0);
    expect(storage.items.size).toBe(0);
  });

  it("returns a file with a content-addressed dynamic script as it is, with the script step, and does not cache it", async () => {
    const storage = memoryStorage();
    const body = {
      title: "T",
      dynamicScriptURI: `/ipfs/${SCRIPT_CID}`,
      arbitrableChainID: 100,
      rulingOptions: { titles: [1] },
    };
    const { config, session } = world({ storage, files: { [gateway(CREATION_URI)]: { body } } });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    expect(result).toMatchObject({
      status: "verified",
      caseFile: { ...body, rulingOptions: { titles: [1], type: "single-select" } },
      script: {
        dynamicScriptURI: `/ipfs/${SCRIPT_CID}`,
        fetchURI: `/ipfs/${SCRIPT_CID}`,
        arbitratorChainID: 1,
        arbitrableChainID: 100,
      },
    });
    expect(result.fallback).toBeUndefined();
    expect(storage.items.size).toBe(0);
  });

  it("selects a fixed script for Mainnet dispute 1621, keeping the file's dynamicScriptURI beside it", async () => {
    const body = { title: "T", dynamicScriptURI: `/ipfs/${SCRIPT_CID}` };
    const { config, session } = world({ logs: boundLogs(1621n), files: { [gateway(CREATION_URI)]: { body } } });
    const result = await loadCaseFile(config, session, request({ disputeId: 1621n }));
    expect(result.script).toMatchObject({
      dynamicScriptURI: `/ipfs/${SCRIPT_CID}`,
      fetchURI: "/ipfs/Qmf1k727vP7qZv21MDB8vwL6tfVEKPCUQAiw8CTfHStkjf",
    });
  });

  it("a dynamic script URI that is not content-addressed gives the tamper notice at once", async () => {
    const body = { title: "T", dynamicScriptURI: "https://example.com/script.js" };
    const { config, session } = world({ files: { [gateway(CREATION_URI)]: { body } } });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      fallback: "script-uri-not-content-addressed",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
  });
});

describe("loadCaseFile and finishCaseFile: boundary schema (T01#0)", () => {
  it("gives the flagged fallback for a body that fails the schema", async () => {
    const cases: [HttpAnswer, unknown][] = [
      [{ body: "<html>gateway error</html>", text: true }, [{ problem: "not an object" }]],
      [{ status: 204, body: "" }, [{ problem: "not an object" }]],
      [{ body: {} }, [{ problem: "no title or ruling options" }]],
      [{ body: { title: { text: "T" } } }, [{ field: "title", problem: "not a string" }]],
      [{ body: { title: "T", fileURI: 5 } }, [{ field: "fileURI", problem: "not a string" }]],
    ];
    for (const [answer, problems] of cases) {
      const { config, session } = world({ files: { [gateway(CREATION_URI)]: answer } });
      const result = await loadCaseFile(config, session, request());
      expect(result).toMatchObject({
        status: "verified",
        fallback: "schema",
        problems,
        caseFile: { title: TAMPER_NOTICE_TITLE },
      });
    }
  });

  it("passes fields no consumer reads and absent or null fields", () => {
    const file = {
      title: "T",
      question: null,
      aliases: { "0xabc": "Alice", "0xdef": null },
      arbitrableChainID: "100",
      arbitratorChainID: 1,
      _v: 1,
      extra: { anything: [1, 2] },
      realityQuestion: { status: "verified", title: "Q?" },
    };
    expect(finishCaseFile(file)).toEqual({
      caseFile: { ...file, rulingOptions: { type: "single-select", titles: [] } },
      problems: [],
    });
  });

  it("reports each field consumers read with the wrong type, on a merged result", () => {
    const merged = {
      title: "T",
      category: 1,
      description: ["d"],
      arbitrableChainID: "0x64",
      arbitratorChainID: -1,
      aliases: { "0xabc": { name: "Alice" } },
      realityQuestion: { title: 5 },
    };
    expect(finishCaseFile(merged)).toEqual({
      caseFile: expect.objectContaining({ title: TAMPER_NOTICE_TITLE }),
      fallback: "schema",
      problems: [
        { field: "category", problem: "not a string" },
        { field: "description", problem: "not a string" },
        { field: "arbitratorChainID", problem: "not a chain id" },
        { field: "arbitrableChainID", problem: "not a chain id" },
        { field: "aliases", problem: "not a string" },
        { field: "realityQuestion.title", problem: "not a string" },
      ],
    });
    expect(finishCaseFile({ title: "T", aliases: "x", realityQuestion: [] }).problems).toEqual([
      { field: "aliases", problem: "not an object" },
      { field: "realityQuestion", problem: "not an object" },
    ]);
  });

  it("applies sanitizeRulingOptions to a valid file", () => {
    const options = (rulingOptions: unknown) =>
      (finishCaseFile({ title: "T", rulingOptions }).caseFile as { rulingOptions: unknown }).rulingOptions;
    expect(options(undefined)).toEqual({ type: "single-select", titles: [] });
    expect(options("x")).toEqual({ type: "single-select", titles: [] });
    expect(options({ titles: ["a"] })).toEqual({ type: "single-select", titles: ["a"] });
    expect((options({ type: "single-select", titles: "a,b" }) as { titles: unknown }).titles).toEqual([]);
    expect((options({ type: "single-select", titles: [1, { a: 1 }] }) as { titles: unknown }).titles).toEqual([
      "1",
      "[object Object]",
    ]);
    expect(options({ type: "single-select", reserved: [1] })).not.toHaveProperty("reserved");
    expect((options({ type: "single-select", reserved: { "0x1": 2 } }) as { reserved: unknown }).reserved).toEqual({
      "0x1": "2",
    });
    expect(options({ type: "uint", precision: "x" })).toHaveProperty("precision", "x");
    expect((options({ type: "uint", precision: 18 }) as { precision: unknown }).precision).toBe(18);
  });

  it("an invalid file is not sanitized and gives the flagged fallback; never throws", () => {
    for (const file of [undefined, null, 0, "", "text", [], [{ title: "T" }], { title: "" }, { rulingOptions: 0 }])
      expect(finishCaseFile(file)).toMatchObject({ fallback: "schema", caseFile: { title: TAMPER_NOTICE_TITLE } });
  });

  it("gives the flagged fallback for ruling options holding a value with no text or number form; never throws", () => {
    const cases: [Record<string, unknown>, CaseFileProblem][] = [
      [{ titles: ["Yes", { toString: 1 }] }, { field: "rulingOptions.titles", problem: "not a list of strings" }],
      [{ reserved: { "0x1": { toString: 1 } } }, { field: "rulingOptions.reserved", problem: "not a string" }],
    ];
    for (const [options, problem] of cases) {
      const file: unknown = JSON.parse(JSON.stringify({ title: "T", rulingOptions: { type: "uint", ...options } }));
      expect(finishCaseFile(file)).toEqual({
        caseFile: expect.objectContaining({ title: TAMPER_NOTICE_TITLE }),
        fallback: "schema",
        problems: [problem],
      });
    }
  });

  it("never throws on structured-clone data: a Map, a Date or a BigInt among the ruling options", () => {
    const file: unknown = structuredClone({
      title: "T",
      rulingOptions: { type: "uint", titles: [new Map(), 1n], reserved: { "0x1": new Date(0) }, precision: 2n },
    });
    const finished = finishCaseFile(file);
    expect(finished.problems).toEqual([]);
    expect(finished.caseFile).toMatchObject({ rulingOptions: { titles: ["[object Map]", "1"], precision: 2n } });
    const cloned: unknown = structuredClone({ title: "T", rulingOptions: { titles: [{ toString: 1 }] } });
    expect(finishCaseFile(cloned)).toMatchObject({ fallback: "schema", caseFile: { title: TAMPER_NOTICE_TITLE } });
  });

  it("loads a file whose ruling options hold such a value as the flagged fallback at once: the file and its second download", async () => {
    const body = { title: "T", rulingOptions: { titles: [{ toString: 1 }] } };
    const { clock, config, http, session } = world({ files: { [gateway(CREATION_URI)]: { body } } });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      status: "verified",
      fallback: "schema",
      problems: [{ field: "rulingOptions.titles", problem: "not a list of strings" }],
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(http.files).toHaveLength(2);
    expect(clock.now()).toBe(0);
  });
});

describe("loadCaseFile: cache (T10#0, T16#5)", () => {
  const KEY = `@@kleros/court/case-file/v1/1/${KL.toLowerCase()}/7`;

  async function cachedOnce(options: WorldOptions = {}) {
    const storage = options.storage ?? memoryStorage();
    const first = world({ ...options, storage });
    const result = await loadCaseFile(first.config, first.session, request({ ruled: true }));
    return { storage, result };
  }

  it("caches a ruled verified file with its status and facts, and serves it with no request", async () => {
    const { storage, result } = await cachedOnce();
    expect([...storage.items.keys()]).toEqual([KEY]);
    const second = world({ storage });
    const cached = await loadCaseFile(second.config, second.session, request({ ruled: true }));
    expect(cached).toEqual({ ...result, fromCache: true });
    expect(second.getLogs()).toBe(0);
    expect(second.http.service).toEqual([]);
    expect(second.http.files).toEqual([]);
  });

  it("caches mismatch and no-pointer files with their status", async () => {
    for (const [pointer, status] of [
      [() => ({ body: { metaEvidenceUri: `/ipfs/${CID_C}` } }), "mismatch"],
      [() => ({ body: {} }), "no-pointer"],
    ] as const) {
      const { storage } = await cachedOnce({ pointer });
      const second = world({ storage });
      expect(await loadCaseFile(second.config, second.session, request({ ruled: true }))).toMatchObject({
        status,
        fromCache: true,
        caseFile: CASE_LOADED,
      });
    }
  });

  it("never caches an unruled dispute, an unverifiable, throttled or fallback result", async () => {
    const storage = memoryStorage();
    const unruled = world({ storage });
    await loadCaseFile(unruled.config, unruled.session, request({ ruled: false }));
    await cachedOnce({ storage, logs: [] });
    await cachedOnce({ storage, chain: { fail: () => providerErrors.throttled() } });
    await cachedOnce({ storage, files: { [gateway(CREATION_URI)]: { body: {} } } });
    await cachedOnce({ storage, files: { [gateway(CREATION_URI)]: { status: 500, body: "" } } });
    expect(storage.items.size).toBe(0);
  });

  it("reads the cache only for ruled disputes and never the previous app's entries", async () => {
    const OLD = `@@kleros/court/metaevidence/v2/1/${KL}/7`;
    const { storage } = await cachedOnce({ storage: memoryStorage({ [OLD]: JSON.stringify({ title: "Old" }) }) });
    const unruled = world({ storage });
    const result = await loadCaseFile(unruled.config, unruled.session, request({ ruled: false }));
    expect(result.fromCache).toBe(false);
    expect(unruled.getLogs()).toBe(2);
    expect(storage.reads.every((key) => key === KEY)).toBe(true);
    expect(storage.items.get(OLD)).toBe(JSON.stringify({ title: "Old" }));
  });

  it("removes an entry whose facts name another arbitrable, or that fails a check, and loads fresh", async () => {
    const { storage } = await cachedOnce();
    const entry = JSON.parse(storage.items.get(KEY) as string) as Record<string, unknown>;
    const variants = [
      { ...entry, arbitrated: OTHER },
      { ...entry, file: { title: { text: "T" } } },
      { ...entry, file: null },
      { ...entry, file: { title: "T", dynamicScriptURI: `/ipfs/${SCRIPT_CID}` } },
      { ...entry, status: "mismatch" },
      { ...entry, metaEvidence: { ...(entry.metaEvidence as object), blockNumber: "999" } },
      { ...entry, v: 2 },
      "not json",
    ];
    for (const variant of variants) {
      storage.items.set(KEY, typeof variant === "string" ? variant : JSON.stringify(variant));
      const next = world({ storage: memoryStorage(Object.fromEntries(storage.items)) });
      const result = await loadCaseFile(next.config, next.session, request({ ruled: true }));
      expect(result).toMatchObject({ status: "verified", fromCache: false, caseFile: CASE_LOADED });
      expect(next.getLogs()).toBe(2);
    }
  });

  it("ignores storage that throws", async () => {
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const { config, http } = world();
    const session = createCaseFileSession({ storage: throwing, clock: fakeClock() });
    expect((await loadCaseFile(config, session, request({ ruled: true }))).status).toBe("verified");
    expect(http.files).toHaveLength(1);
  });
});

describe("loadCaseFile: configuration", () => {
  it("rejects without a service URL, a gateway or the KlerosLiquid address, before any request", async () => {
    const { chain, config, http, session } = world();
    await expect(loadCaseFile({ ...config, metaEvidenceUrl: undefined }, session, request())).rejects.toThrow(
      "No case file service configured",
    );
    await expect(loadCaseFile({ ...config, ipfsGateway: undefined }, session, request())).rejects.toThrow(
      "No IPFS gateway configured",
    );
    await expect(loadCaseFile({ ...config, contracts: {} }, session, request())).rejects.toThrow(
      "No klerosLiquid address configured for chain 1",
    );
    await expect(loadCaseFile({ ...config, rpcUrls: {} }, session, request())).rejects.toThrow(
      "Unsupported chain ID: 1",
    );
    expect(chain.requests).toEqual([]);
    expect(http.service).toEqual([]);
  });
});

describe("isWithinTextCap (S-A6)", () => {
  it("compares the length with the limit it is given", () => {
    expect(isWithinTextCap("", 0)).toBe(true);
    expect(isWithinTextCap("abc", 3)).toBe(true);
    expect(isWithinTextCap("abcd", 3)).toBe(false);
    expect(isWithinTextCap("*a* ".repeat(2500), 10000)).toBe(true);
    expect(isWithinTextCap("*a* ".repeat(2501), 10000)).toBe(false);
  });

  it("refuses a limit that is not a non-negative integer", () => {
    for (const limit of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => isWithinTextCap("a", limit)).toThrow(RangeError);
  });
});

describe("the vote panel on a load whose file lists fewer options than the committed one (D-13, D-05)", () => {
  it("unverifiable after a second Dispute log: the pointer's shorter file; recovery in a fresh browser still finds the committed ruling", async () => {
    const juror = voteOracle.account as `0x${string}`;
    const shorterUri = `/ipfs/${CID_C}/case.json`;
    const committedFile = { ...CASE, rulingOptions: { titles: ["Yes", "No", "Partly"] } };
    const second = disputeLog({
      emitter: ARBITRABLE,
      arbitrator: KL,
      disputeId: 7n,
      metaEvidenceId: 4n,
      evidenceGroupId: 9n,
      block: 300,
      logIndex: 0,
    });
    const { config, session } = world({
      logs: [...boundLogs(), second],
      pointer: () => ({ body: { metaEvidenceUri: shorterUri } }),
      files: {
        [gateway(CREATION_URI)]: { body: committedFile },
        [gateway(shorterUri)]: { body: { ...CASE, rulingOptions: { titles: ["Yes"] } } },
      },
    });
    const loaded = await loadCaseFile(config, session, request());
    expect(loaded).toMatchObject({
      status: "unverifiable",
      reason: "dispute-log-count",
      uri: shorterUri,
      caseFile: { rulingOptions: { type: "single-select", titles: ["Yes"] } },
    });

    // The juror committed "Partly" (ruling 3) against the creation-time file; this browser stores nothing.
    const signature = voteOracle.saltSignature as `0x${string}`;
    const salt = voteSalt(signature, 7n, 0n);
    const commit = salt.ok ? commitHash(3n, salt.salt) : undefined;
    if (!commit?.ok) throw new Error("commit");
    const fixture = voteChain({
      chainId: 1,
      disputeId: 7n,
      period: Period.vote,
      subcourtID: 0n,
      hiddenVotes: true,
      numberOfChoices: 3n,
      votesLengths: [3n],
      seats: [
        { voteID: 0, account: juror, commit: commit.commit },
        { voteID: 2, account: juror, commit: commit.commit },
      ],
      other: "0x0000000000000000000000000000000000000b0b",
    });
    const read = await readVoteState(fixtureConfig(fixture.answers).config, 1, 7n, juror);
    if (!read.ok) throw new Error(`state: ${read.error}`);
    const voteSession = createVoteSession({ storage: voteStorage(), clock: voteClock(), pause: async () => {} });
    const { wallet } = recordingWallet(juror, { sign: async () => signature });
    const rulingOptions = (loaded.caseFile as { rulingOptions?: unknown }).rulingOptions;
    expect(await recoverCommittedVote(voteSession, wallet, { state: read.state, rulingOptions })).toMatchObject({
      ok: true,
      stored: 3n,
      groups: [{ voteIDs: [0n, 2n], value: { ruling: 3n, source: "search" } }],
    });
  });
});

describe("finishCaseFile: a stated precision reaches answerOptions, which judges it (M-A3, D-07)", () => {
  const MAX = (1n << 256n) - 1n;
  const finishedOptions = (precision: unknown) => {
    const file: unknown = JSON.parse(JSON.stringify({ title: "T", rulingOptions: { type: "uint", precision } }));
    const finished = finishCaseFile(file);
    expect(finished.fallback).toBeUndefined();
    return (finished.caseFile as { rulingOptions: Record<string, unknown> }).rulingOptions;
  };

  it("keeps a precision answerOptions cannot read; the vote form then offers only Refuse", () => {
    const unreadable: unknown[] = [
      "banana",
      "N/A",
      "Infinity",
      "1e999",
      "",
      {},
      [1, 2],
      [5],
      { valueOf: 1, toString: 1 },
      -1,
      78,
    ];
    for (const precision of unreadable) {
      const rulingOptions = finishedOptions(precision);
      expect(rulingOptions.precision).toEqual(precision);
      const options = answerOptions(rulingOptions, { reality: false });
      expect([precision, options]).toMatchObject([
        precision,
        { input: null, problem: "invalid-precision", options: [], reserved: [] },
      ]);
      expect(encodeAnswer(options, { kind: "number", text: "1" }, MAX)).toEqual({ ok: false, error: "not-offered" });
    }
  });

  it("keeps a readable precision as stated; absent and null stay 18 decimals (A2)", () => {
    expect(answerOptions(finishedOptions(6), { reality: false })).toMatchObject({ input: "uint", precision: 6 });
    expect(answerOptions(finishedOptions("6"), { reality: false })).toMatchObject({ input: "uint", precision: 6 });
    expect(answerOptions(finishedOptions(null), { reality: false })).toMatchObject({ input: "uint", precision: 18 });
    expect(answerOptions(finishedOptions(undefined), { reality: false })).toMatchObject({
      input: "uint",
      precision: 18,
    });
  });

  it("on the load path: a case file stating an unreadable precision loads, and offers only Refuse", async () => {
    const body = { title: "T", rulingOptions: { type: "uint", precision: "banana" } };
    const { config, session } = world({ files: { [gateway(CREATION_URI)]: { body } } });
    const loaded = await loadCaseFile(config, session, request());
    expect(loaded).toMatchObject({ status: "verified", problems: [] });
    expect(loaded.fallback).toBeUndefined();
    const { rulingOptions } = loaded.caseFile as { rulingOptions: unknown };
    expect(answerOptions(rulingOptions, { reality: false })).toMatchObject({
      input: null,
      problem: "invalid-precision",
    });
  });

  it("loads a ruled dispute stating a precision beyond number range the same way, fresh and cached", async () => {
    for (const precision of ["1e999", "-1e999"]) {
      const text = `{"title":"T","rulingOptions":{"type":"uint","precision":${precision}}}`;
      const storage = memoryStorage();
      for (const load of [1, 2]) {
        const { config, session } = world({ storage, files: { [gateway(CREATION_URI)]: { body: text, text: true } } });
        const loaded = await loadCaseFile(config, session, request({ ruled: true }));
        const { rulingOptions } = loaded.caseFile as { rulingOptions: unknown };
        expect([precision, load, loaded.status, loaded.fromCache, loaded.fallback, loaded.problems]).toEqual([
          precision,
          load,
          "verified",
          load === 2,
          undefined,
          [],
        ]);
        expect([precision, load, answerOptions(rulingOptions, { reality: false })]).toMatchObject([
          precision,
          load,
          { input: null, problem: "invalid-precision", options: [], reserved: [] },
        ]);
      }
    }
  });
});

describe("finishCaseFile: ruling options holding lists, one result at every depth (T01#0)", () => {
  /** `inner` wrapped in `depth` lists, built in a loop (never handed to a printer). */
  const nested = (depth: number, inner: unknown) => {
    let value = inner;
    for (let level = 0; level < depth; level++) value = [value];
    return value;
  };
  const outcome = (rulingOptions: unknown) => {
    const { fallback, problems } = finishCaseFile({ title: "T", rulingOptions });
    return { fallback, problems };
  };

  it("gives the flagged fallback for a title or a reserved label that is a list, shallow or deep", () => {
    for (const depth of [1, 3, 100_000]) {
      expect([depth, outcome({ type: "single-select", titles: [nested(depth, "Yes"), "No"] })]).toEqual([
        depth,
        { fallback: "schema", problems: [{ field: "rulingOptions.titles", problem: "not a list of strings" }] },
      ]);
      expect([
        depth,
        outcome({ type: "single-select", titles: ["Yes"], reserved: { "3": nested(depth, "x") } }),
      ]).toEqual([
        depth,
        { fallback: "schema", problems: [{ field: "rulingOptions.reserved", problem: "not a string" }] },
      ]);
    }
  });

  it("keeps a precision that is a list, shallow or deep, and answerOptions offers only Refuse", () => {
    for (const depth of [1, 3, 100_000]) {
      const finished = finishCaseFile({ title: "T", rulingOptions: { type: "uint", precision: nested(depth, 5) } });
      expect([depth, finished.fallback]).toEqual([depth, undefined]);
      const { rulingOptions } = finished.caseFile as { rulingOptions: unknown };
      expect([depth, answerOptions(rulingOptions, { reality: false }).problem]).toEqual([depth, "invalid-precision"]);
    }
  });

  it("loads a ruled dispute whose precision is a list the same way at every depth, cached or not", async () => {
    for (const depth of [1, 3, 100_000]) {
      const text = `{"title":"T","rulingOptions":{"type":"uint","precision":${"[".repeat(depth)}5${"]".repeat(depth)}}}`;
      const storage = memoryStorage();
      for (const load of [1, 2]) {
        const { config, session } = world({ storage, files: { [gateway(CREATION_URI)]: { body: text, text: true } } });
        const loaded = await loadCaseFile(config, session, request({ ruled: true }));
        const { rulingOptions } = loaded.caseFile as { rulingOptions: unknown };
        expect([depth, load, loaded.status, loaded.fallback, loaded.problems]).toEqual([
          depth,
          load,
          "verified",
          undefined,
          [],
        ]);
        expect([depth, load, answerOptions(rulingOptions, { reality: false }).problem]).toEqual([
          depth,
          load,
          "invalid-precision",
        ]);
      }
    }
  });
});

describe("loadCaseFile: realityQuestion comes only from the Reality derivation (T15#2)", () => {
  const KEY = `@@kleros/court/case-file/v1/1/${KL.toLowerCase()}/7`;
  const OWN = {
    status: "unresolvable",
    reason: "missing-outcomes",
    divergent: false,
    title: "From the file",
  };
  const files = { [gateway(CREATION_URI)]: { body: { ...CASE, realityQuestion: OWN } } };

  it("drops a non-registry file's own realityQuestion, fresh, cached, and from a cache entry that holds one", async () => {
    const fresh = world({ files });
    const loaded = await loadCaseFile(fresh.config, fresh.session, request());
    expect(loaded).toMatchObject({ status: "verified", caseFile: CASE_LOADED, problems: [] });
    expect(loaded.reality).toBeUndefined();
    expect(loaded.caseFile).not.toHaveProperty("realityQuestion");

    const storage = memoryStorage();
    const first = world({ files, storage });
    expect((await loadCaseFile(first.config, first.session, request({ ruled: true }))).caseFile).not.toHaveProperty(
      "realityQuestion",
    );
    const entry = JSON.parse(storage.items.get(KEY) as string) as { file: Record<string, unknown> };
    expect(entry.file).not.toHaveProperty("realityQuestion");
    storage.items.set(KEY, JSON.stringify({ ...entry, file: { ...entry.file, realityQuestion: OWN } }));
    const second = world({ storage });
    const cached = await loadCaseFile(second.config, second.session, request({ ruled: true }));
    expect(cached).toMatchObject({ fromCache: true, caseFile: CASE_LOADED });
    expect(cached.caseFile).not.toHaveProperty("realityQuestion");
  });

  it("drops it from a non-registry file returned with a script step and from a card load", async () => {
    const body = { ...CASE, realityQuestion: OWN, dynamicScriptURI: `/ipfs/${SCRIPT_CID}` };
    const scripted = world({ files: { [gateway(CREATION_URI)]: { body } } });
    const withScript = await loadCaseFile(scripted.config, scripted.session, request());
    expect(withScript.script).toBeDefined();
    expect(withScript.caseFile).not.toHaveProperty("realityQuestion");
    const card = world({ files });
    expect((await loadCaseFile(card.config, card.session, request({ context: "card" }))).caseFile).not.toHaveProperty(
      "realityQuestion",
    );
  });
});

describe("loadCaseFile: per-file byte cap (T22#2)", () => {
  const CAP = 24 * 1024 * 1024;
  const KEY = `@@kleros/court/case-file/v1/1/${KL.toLowerCase()}/7`;

  /** A case file padded with spaces to one byte above the cap; `status` is the gateway's for the first `failing`
   * GETs. */
  function oversizeFile(inner: typeof globalThis.fetch, { status = 200, failing = Infinity } = {}) {
    const body = new Uint8Array(CAP + 1).fill(0x20);
    body.set(new TextEncoder().encode(JSON.stringify(CASE)));
    const seen = { gets: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        if (String(input) !== gateway(CREATION_URI)) return inner(input, init);
        seen.gets++;
        return seen.gets <= failing ? new Response(body, { status }) : Response.json(CASE);
      }),
    );
    return seen;
  }

  for (const context of ["page", "card"] as const)
    it(`flags a case file above 24 MiB at once (file-too-large) on a ${context} load: one GET, no wait, no cache`, async () => {
      const storage = memoryStorage();
      const { clock, config, session } = world({ storage });
      const seen = oversizeFile(globalThis.fetch);
      const result = await loadCaseFile(config, session, request({ ruled: true, context }));
      expect(result).toMatchObject({
        status: "verified",
        fallback: "file-too-large",
        uri: CREATION_URI,
        fromCache: false,
      });
      expect((result.caseFile as { title: string }).title).toBe(TAMPER_NOTICE_TITLE);
      expect(seen.gets).toBe(1);
      expect(clock.now()).toBe(0);
      expect(storage.items.size).toBe(0);
    });

  it("repeats a failed file GET whose error body is above 24 MiB, as any failed GET", async () => {
    const { clock, config, session } = world();
    const seen = oversizeFile(globalThis.fetch, { status: 503, failing: 1 });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "verified", caseFile: CASE_LOADED });
    expect(result.fallback).toBeUndefined();
    expect(seen.gets).toBe(2);
    expect(clock.now()).toBe(5000);
  });

  it("repeats a service answer above 24 MiB while unverifiable, as any failed service GET", async () => {
    const { clock, config, http, session } = world({ logs: [] });
    const inner = globalThis.fetch;
    let serviceGets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        if (!String(input).startsWith(SERVICE) || serviceGets++ > 0) return inner(input, init);
        return new Response(new Uint8Array(CAP + 1).fill(0x20));
      }),
    );
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", caseFile: CASE_LOADED, pointer: CREATION_URI });
    expect(result.fallback).toBeUndefined();
    expect(serviceGets).toBe(2);
    expect(http.files).toEqual([gateway(CREATION_URI)]);
    expect(clock.now()).toBe(5000);
  });

  it("writes no cache entry whose text is above 24 MiB", () => {
    const storage = memoryStorage();
    const session = createCaseFileSession({ clock: fakeClock(), storage });
    const position = { blockNumber: 100n, logIndex: 0, transactionHash: topic(100000n) as `0x${string}` };
    writeCachedEntry(session, 1, 7n, {
      status: "verified",
      pointer: CREATION_URI,
      facts: {
        arbitrated: ARBITRABLE,
        arbitrator: KL,
        disputeLog: { ...position, blockNumber: 200n, metaEvidenceId: 3n, evidenceGroupId: 9n },
        metaEvidence: { ...position, uri: CREATION_URI },
        metaEvidenceCandidates: 1,
      },
      file: { ...CASE_LOADED, description: "a".repeat(CAP) },
    });
    expect(storage.items.has(KEY)).toBe(false);
  });

  it("counts the 24 MiB cache cap in UTF-8 bytes, not in characters", () => {
    const position = { blockNumber: 100n, logIndex: 0, transactionHash: topic(100000n) as `0x${string}` };
    const write = (description: string) => {
      const storage = memoryStorage();
      writeCachedEntry(createCaseFileSession({ clock: fakeClock(), storage }), 1, 7n, {
        status: "verified",
        pointer: CREATION_URI,
        facts: {
          arbitrated: ARBITRABLE,
          arbitrator: KL,
          disputeLog: { ...position, blockNumber: 200n, metaEvidenceId: 3n, evidenceGroupId: 9n },
          metaEvidence: { ...position, uri: CREATION_URI },
          metaEvidenceCandidates: 1,
        },
        file: { ...CASE_LOADED, description },
      });
      return storage.items.has(KEY);
    };
    // Under the cap in UTF-16 code units, over it in bytes: 2 bytes per "é", 4 per emoji (a surrogate pair).
    expect(write("é".repeat(CAP / 2))).toBe(false);
    expect(write("😀".repeat(CAP / 4))).toBe(false);
    expect(write("é".repeat(CAP / 4))).toBe(true);
  });
});

describe("loadCaseFile: MetaEvidence log data (rule 2), one result in every engine", () => {
  const OTHER_URI = `/ipfs/${CID_C}/other.json`;
  const logs = (other: RawLog) => [
    metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri: CREATION_URI, block: 50, logIndex: 0 }),
    other,
    ...boundLogs().slice(1),
  ];
  const later = (uri: string) =>
    metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 3n, uri, block: 150, logIndex: 0 });

  it("ends the read unverifiable (invalid-log) for string data with bytes past its padded string; no earlier log binds", async () => {
    const padded = later(OTHER_URI);
    const { config, session } = world({ logs: logs({ ...padded, data: `${padded.data}${"00".repeat(32)}` }) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log", caseFile: CASE_LOADED });
    expect(result.binding).toBeUndefined();
  });

  it("ends the read unverifiable (invalid-log) for log data longer than 64 KiB, whatever it holds", async () => {
    // A canonical string whose data is 64 KiB + 32 bytes: one word past the bound.
    const long = later(`/ipfs/${CID_C}/${"a".repeat(65_472 + 32 - OTHER_URI.length + "other.json".length)}`);
    expect((long.data.length - 2) / 2).toBe(65_536 + 32);
    const { config, session } = world({ logs: logs(long) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log", caseFile: CASE_LOADED });
    expect(result.binding).toBeUndefined();
  });

  it("binds log data of exactly 64 KiB", async () => {
    const uri = `/ipfs/${CID_C}/${"a".repeat(65_472 - OTHER_URI.length + "other.json".length)}`;
    const exact = later(uri);
    expect((exact.data.length - 2) / 2).toBe(65_536);
    const { config, session } = world({ logs: logs(exact) });
    const result = await loadCaseFile(config, session, request());
    expect(result.status).toBe("mismatch");
    expect(result.binding?.metaEvidence.uri).toBe(uri);
    expect(result.ignoredLogs).toBe(0);
  });

  it("binds unpadded string data, as real arbitrables emit it", async () => {
    const unpadded = later(`/ipfs/${CID_C}/x`);
    const bytes = new TextEncoder().encode(`/ipfs/${CID_C}/x`).length;
    const data = unpadded.data.slice(0, 2 + 2 * (64 + bytes));
    expect(bytes % 32).not.toBe(0);
    const { config, session } = world({ logs: logs({ ...unpadded, data }) });
    const result = await loadCaseFile(config, session, request());
    expect(result.binding?.metaEvidence.uri).toBe(`/ipfs/${CID_C}/x`);
    expect(result.ignoredLogs).toBe(0);
  });

  it("ends the read unverifiable (invalid-log) for string data holding a character that is not hex", async () => {
    const bad = later(OTHER_URI);
    const { config, session } = world({ logs: logs({ ...bad, data: `${bad.data.slice(0, -1)}g` }) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log" });
    expect(result.binding).toBeUndefined();
  });

  it("ends the read unverifiable (invalid-log) for a MetaEvidence log whose string length runs past its data", async () => {
    const [meta] = boundLogs() as [RawLog, RawLog];
    const { config, session } = world({
      chain: {
        extra: (filter) =>
          filter.topics?.[0] === topic0.MetaEvidence
            ? [{ ...meta, logIndex: "0x5", data: `0x${word(0x20n)}${word(1000n)}` }]
            : [],
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log" });
    expect(result.binding).toBeUndefined();
  });
});

describe("loadCaseFile: Dispute log data and topics (rule 2)", () => {
  it("ends the read unverifiable (invalid-log) at once for a requested Dispute log whose data does not decode", async () => {
    const [, good] = boundLogs() as [RawLog, RawLog];
    const { config, session, getLogs } = world({
      chain: {
        extra: (filter) =>
          filter.topics?.[0] === topic0.Dispute ? [{ ...good, logIndex: "0x2", data: "0x1234" }] : [],
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log", caseFile: CASE_LOADED });
    expect(getLogs()).toBe(1);
    expect((await loadCaseFile(config, session, request())).reason).toBe("invalid-log");
    expect(getLogs()).toBe(1);
  });

  it("ends the read unverifiable (invalid-log) for a Dispute log with the requested topics and one topic more", async () => {
    const [, good] = boundLogs() as [RawLog, RawLog];
    const { config, session } = world({
      chain: {
        extra: (filter) =>
          filter.topics?.[0] === topic0.Dispute
            ? [{ ...good, topics: [...good.topics, topic(1n)], logIndex: "0x2" }]
            : [],
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reason: "invalid-log" });
  });
});
