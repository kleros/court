// @vitest-environment node
import { getAddress, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCaseFileSession, type CaseFileSession } from "./binding.ts";
import { TAMPER_NOTICE_TITLE, loadCaseFile, type CaseFileLoad, type CaseFileRequest } from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";
import { fakeClock, memoryStorage, serveHttp, type HttpAnswer } from "./testing/http-fixture.ts";
import {
  disputeLog,
  logChain,
  metaEvidenceLog,
  providerErrors,
  type ChainOptions,
  type RawLog,
} from "./testing/log-fixture.ts";
import {
  D,
  callData,
  questionLog,
  realityTopics,
  selectors,
  templateLog,
  uintResult,
} from "./testing/reality-fixture.ts";
import { addresses, fixtureConfig } from "./testing/rpc-fixture.ts";
import {
  fakeClock as voteClock,
  memoryStorage as voteStorage,
  recordingWallet,
  voteChain,
} from "./testing/vote-fixture.ts";
import { voteOracle } from "./testing/vote-oracle.ts";
import { commitHash, committedCaseFile, readCommitRecord, voteSalt, writeCommitRecord } from "./vote-secrets.ts";
import { readVoteState } from "./vote-state.ts";
import { createVoteSession, planVote, recoverCommittedVote } from "./vote.ts";

// The Reality step of the case file load for registry disputes: expected values follow core/casefile.ts's registry
// rules.

const KL = addresses[1].klerosLiquid;
const RPC = "http://rpc.invalid/1";
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const GATEWAY = "http://gateway.invalid";
const CREATION_URI = "/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/case.json";
const SCRIPT_URI = "/ipfs/QmWWsDmvjhR9UVRgkcG75vAKzfK3vB85EkZzudnaxwfAWr/bundle.js";
const gateway = (uri: string) => `${GATEWAY}${uri}`;

// Registry entry "1:0xf72c…" (single-chain, Reality.eth v3 on chain 1, Answered Too Soon offered) and its known
// dispute 929 (core/reality-known-questions.ts).
const PROXY = getAddress("0xf72cfd1b34a91a64f9a98537fe63fbab7530adca");
const REALITY = "0x5b7dd1e86623548af054a4985f7fc8ccbb554e2c";
const DISPUTE = 929n;
const QUESTION_ID: Hex = "0xc586f8529d1de6c1f468aef06ba992c2e4e947fb69a73da12cd2b63ad192ee29";
const QUESTION_BLOCK = 13381702;
const TEMPLATE_ID = 10;
const TEMPLATE_BLOCK = 13200000;
const TEMPLATE = '{"title": "%s", "type": "bool", "category": "%s", "lang": "%s"}';
const QUESTION = `Did it happen?${D}misc${D}en`;
const ATS = "0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF";

// A Reality case file as real ones are: generic title, a content-addressed script link, no ruling options.
const FILE = { title: "A reality.eth question", category: "Oracle", dynamicScriptURI: SCRIPT_URI };
const DERIVED_OPTIONS = { type: "single-select", titles: ["No", "Yes"], reserved: { [ATS]: "Answered Too Soon" } };
const DERIVED_QUESTION = {
  status: "verified",
  divergent: false,
  questionId: QUESTION_ID,
  templateId: "10",
  title: "Did it happen?",
  source: "question",
};

function realityLogs(templateId: number = TEMPLATE_ID): RawLog[] {
  return [
    questionLog({ reality: REALITY, block: QUESTION_BLOCK, questionId: QUESTION_ID, templateId, question: QUESTION }),
    templateLog({ reality: REALITY, block: TEMPLATE_BLOCK, templateId: TEMPLATE_ID, template: TEMPLATE }),
  ];
}

function boundLogs(arbitrable: string = PROXY, disputeId: bigint = DISPUTE): RawLog[] {
  return [
    metaEvidenceLog({ emitter: arbitrable, metaEvidenceId: 0n, uri: CREATION_URI, block: 100, logIndex: 0 }),
    disputeLog({
      emitter: arbitrable,
      arbitrator: KL,
      disputeId,
      metaEvidenceId: 0n,
      evidenceGroupId: 5n,
      block: 200,
      logIndex: 1,
    }),
  ];
}

const TEMPLATES_ANSWER = {
  chainId: 1,
  to: REALITY as Hex,
  data: callData(selectors.templates, TEMPLATE_ID),
  result: uintResult(TEMPLATE_BLOCK),
};

interface WorldOptions {
  readonly logs?: readonly RawLog[];
  readonly chain?: ChainOptions;
  readonly file?: HttpAnswer | ((n: number) => HttpAnswer);
  readonly storage?: ReturnType<typeof memoryStorage>;
  readonly session?: CaseFileSession;
  readonly rpcUrls?: CourtConfig["rpcUrls"];
}

function world(options: WorldOptions = {}) {
  const chain = logChain(options.logs ?? [...boundLogs(), ...realityLogs()], {
    answers: [TEMPLATES_ANSWER],
    ...options.chain,
  });
  const config: CourtConfig = {
    rpcUrls: options.rpcUrls ?? { 1: RPC },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    transport: chain.transport,
  };
  const http = serveHttp({
    service: { url: SERVICE, answer: () => ({ body: { metaEvidenceUri: CREATION_URI } }) },
    files: { [gateway(CREATION_URI)]: options.file ?? { body: FILE } },
  });
  const clock = fakeClock();
  const session = options.session ?? createCaseFileSession({ clock, storage: options.storage });
  const topics = () =>
    chain.requests.filter((r) => r.method === "eth_getLogs").map((r) => String(r.filter?.topics?.[0]));
  return {
    chain,
    config,
    http,
    session,
    clock,
    /** eth_getLogs sent for the Reality question and template (not the binding reads). */
    realityGetLogs: () => topics().filter(isReality).length,
    questionGetLogs: () => topics().filter((t) => t === realityTopics.question).length,
    bindingGetLogs: () => topics().filter((t) => !isReality(t)).length,
    calls: () => chain.count("eth_call"),
  };
}

const isReality = (topic: string) =>
  topic === realityTopics.question || topic === realityTopics.template || topic === realityTopics.mapping;

const request = ({
  ruled = false,
  arbitrated = PROXY,
  ...overrides
}: Partial<CaseFileRequest> & { ruled?: boolean; arbitrated?: `0x${string}` } = {}): CaseFileRequest => ({
  chainId: 1,
  disputeId: DISPUTE,
  dispute: { arbitrated, ruled },
  context: "page",
  ...overrides,
});

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadCaseFile: registry Reality disputes on the case page", () => {
  it("never returns a script step; the options, notice inputs and question come from the chain, then finishCaseFile", async () => {
    const { config, session, http, calls, realityGetLogs, bindingGetLogs } = world();
    const result = await loadCaseFile(config, session, request());
    expect(result.script).toBeUndefined();
    expect(result.fallback).toBeUndefined();
    expect(result).toMatchObject({ status: "verified", fromCache: false, reality: { outcome: "derived" } });
    expect(result.caseFile).toEqual({ ...FILE, rulingOptions: DERIVED_OPTIONS, realityQuestion: DERIVED_QUESTION });
    // Known path: LogNewQuestion and LogNewTemplate at their blocks and templates(10): 3 requests.
    expect(realityGetLogs()).toBe(2);
    expect(calls()).toBe(1);
    expect(bindingGetLogs()).toBe(2);
    expect(http.service).toHaveLength(1);
    expect(http.files).toEqual([gateway(CREATION_URI)]);
  });

  it("replaces the file's own ruling options and realityQuestion (T15#2)", async () => {
    const file = {
      ...FILE,
      rulingOptions: { type: "single-select", titles: ["Yes", "No"], reserved: { "0": "Refuse" } },
      realityQuestion: { status: "verified", title: "From the file" },
    };
    const { config, session } = world({ file: { body: file } });
    const result = await loadCaseFile(config, session, request());
    expect(result.caseFile).toMatchObject({ rulingOptions: DERIVED_OPTIONS, realityQuestion: DERIVED_QUESTION });
    expect((result.caseFile as { rulingOptions: object }).rulingOptions).toEqual(DERIVED_OPTIONS);
  });

  it("derives for a file without a script link, and for one whose script link is not content-addressed (P12)", async () => {
    for (const file of [
      { title: "T" },
      { title: "T", dynamicScriptURI: "https://example.com/script.js" },
      { title: "T", dynamicScriptURI: 5 },
    ]) {
      const { config, session, http } = world({ file: { body: file } });
      const result = await loadCaseFile(config, session, request());
      expect(result).toMatchObject({ reality: { outcome: "derived" }, caseFile: { rulingOptions: DERIVED_OPTIONS } });
      expect(result.fallback).toBeUndefined();
      expect(http.files).toEqual([gateway(CREATION_URI)]);
    }
  });

  it("derives in any binding status: unverifiable (the service's file) derives too, and is never cached", async () => {
    const storage = memoryStorage();
    const { config, session } = world({ storage, logs: realityLogs() });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    expect(result).toMatchObject({
      status: "unverifiable",
      reason: "dispute-log-count",
      reality: { outcome: "derived" },
      caseFile: { rulingOptions: DERIVED_OPTIONS, realityQuestion: DERIVED_QUESTION },
    });
    expect(storage.items.size).toBe(0);
  });

  it("runs finishCaseFile on the derived file (T13#3): outcomes that are not text become text", async () => {
    const template = '{"title": "%s", "type": "single-select", "outcomes": [1, 2]}';
    const { config, session } = world({
      logs: [
        ...boundLogs(),
        questionLog({
          reality: REALITY,
          block: QUESTION_BLOCK,
          questionId: QUESTION_ID,
          templateId: TEMPLATE_ID,
          question: "Pick",
        }),
        templateLog({ reality: REALITY, block: TEMPLATE_BLOCK, templateId: TEMPLATE_ID, template }),
      ],
    });
    const result = await loadCaseFile(config, session, request());
    expect(result.caseFile).toMatchObject({
      rulingOptions: { type: "single-select", titles: ["1", "2"], reserved: { [ATS]: "Answered Too Soon" } },
      realityQuestion: { status: "verified", title: "Pick" },
    });
  });

  it("runs no lookup for a file with no title and no ruling options: the tamper notice (schema)", async () => {
    const { config, session, calls, realityGetLogs } = world({ file: { body: { description: "only" } } });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ fallback: "schema", caseFile: { title: TAMPER_NOTICE_TITLE } });
    expect(realityGetLogs()).toBe(0);
    expect(calls()).toBe(0);
  });

  it("runs no lookup for a ruling options value that is not an object: the schema fallback after the file and its second download", async () => {
    for (const context of ["page", "card"] as const) {
      const { config, session, http, clock, calls, realityGetLogs } = world({
        file: { body: { ...FILE, rulingOptions: "Yes/No" } },
      });
      const result = await loadCaseFile(config, session, request({ context }));
      expect(result).toMatchObject({
        fallback: "schema",
        problems: [{ field: "rulingOptions", problem: "not an object" }],
        caseFile: { title: TAMPER_NOTICE_TITLE },
      });
      expect(result.reality).toBeUndefined();
      // The file and its second download (D-58), the same bytes.
      expect(http.files).toHaveLength(2);
      expect(clock.now()).toBe(0);
      expect(realityGetLogs()).toBe(0);
      expect(calls()).toBe(0);
    }
  });

  it("caches a ruled, bound, derived file; a later page or card load serves it with no request", async () => {
    const storage = memoryStorage();
    const first = world({ storage });
    const fresh = await loadCaseFile(first.config, first.session, request({ ruled: true }));
    expect([...storage.items.keys()]).toEqual([`@@kleros/court/case-file/v1/1/${KL.toLowerCase()}/929`]);
    for (const context of ["page", "card"] as const) {
      const next = world({ storage });
      const cached = await loadCaseFile(next.config, next.session, request({ ruled: true, context }));
      expect(cached).toMatchObject({ fromCache: true, status: "verified", reality: { outcome: "derived" } });
      expect(cached.caseFile).toEqual(fresh.caseFile);
      expect(next.chain.requests).toEqual([]);
      expect(next.http.service).toEqual([]);
      expect(next.http.files).toEqual([]);
    }
  });

  it("drops a cached registry entry whose file was not derived, and loads fresh", async () => {
    const storage = memoryStorage();
    const first = world({ storage });
    await loadCaseFile(first.config, first.session, request({ ruled: true }));
    const [key, text] = [...storage.items.entries()][0] as [string, string];
    const entry = JSON.parse(text) as { file: Record<string, unknown> };
    for (const file of [{ ...FILE }, { ...entry.file, realityQuestion: { status: "unverified" } }]) {
      storage.items.set(key, JSON.stringify({ ...entry, file }));
      const next = world({ storage });
      const result = await loadCaseFile(next.config, next.session, request({ ruled: true }));
      expect(result).toMatchObject({ fromCache: false, reality: { outcome: "derived" } });
      expect(next.realityGetLogs()).toBe(2);
    }
  });

  it("serves a cached registry file only from an entry the derivation wrote; any other entry loads fresh (T15#2)", async () => {
    const storage = memoryStorage();
    const first = world({ storage });
    await loadCaseFile(first.config, first.session, request({ ruled: true }));
    const [key, text] = [...storage.items.entries()][0] as [string, string];
    const entry = JSON.parse(text) as Record<string, unknown>;
    delete entry.realityDerived;
    entry.file = {
      ...FILE,
      rulingOptions: { type: "single-select", titles: ["Yes", "No"] },
      realityQuestion: { status: "verified", title: "From the file" },
    };
    storage.items.set(key, JSON.stringify(entry));
    const next = world({ storage });
    const result = await loadCaseFile(next.config, next.session, request({ ruled: true }));
    expect(result).toMatchObject({ fromCache: false, reality: { outcome: "derived" } });
    expect(result.caseFile).toMatchObject({ rulingOptions: DERIVED_OPTIONS, realityQuestion: DERIVED_QUESTION });
    expect(next.realityGetLogs()).toBe(2);
  });

  it("drops a cached registry entry whose status is not text and loads fresh, never a rejection", async () => {
    const storage = memoryStorage();
    const first = world({ storage });
    await loadCaseFile(first.config, first.session, request({ ruled: true }));
    const [key, text] = [...storage.items.entries()][0] as [string, string];
    const entry = JSON.parse(text) as { realityDerived?: unknown; file: { realityQuestion: object } };
    expect(entry.realityDerived).toBe(true);
    entry.file.realityQuestion = { ...entry.file.realityQuestion, status: { toString: null } };
    storage.items.set(key, JSON.stringify(entry));
    const next = world({ storage });
    const result = await loadCaseFile(next.config, next.session, request({ ruled: true }));
    expect(result).toMatchObject({ fromCache: false, reality: { outcome: "derived" } });
    expect(next.realityGetLogs()).toBe(2);
  });

  it("retries only the lookup after a transport failure, every 5 s inside the window, then derives", async () => {
    let failures = 3;
    const { config, session, clock, http, questionGetLogs, bindingGetLogs } = world({
      chain: {
        answers: [TEMPLATES_ANSWER],
        fail: (_index, filter) =>
          filter.topics?.[0] === realityTopics.question && failures-- > 0 ? providerErrors.failed() : undefined,
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ reality: { outcome: "derived" }, caseFile: { rulingOptions: DERIVED_OPTIONS } });
    // First attempt: 1 + 2 retries (500 ms, 2000 ms); then 5 s; second attempt answers.
    expect(questionGetLogs()).toBe(4);
    expect(clock.now()).toBe(7500);
    expect(bindingGetLogs()).toBe(2);
    expect(http.service).toHaveLength(1);
    expect(http.files).toHaveLength(1);
  });

  it("while unverifiable, each lookup retry repeats the service GET first, never the file GET", async () => {
    let failures = 3;
    const { config, session, clock, http, questionGetLogs } = world({
      logs: realityLogs(),
      chain: {
        answers: [TEMPLATES_ANSWER],
        fail: (_index, filter) =>
          filter.topics?.[0] === realityTopics.question && failures-- > 0 ? providerErrors.failed() : undefined,
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ status: "unverifiable", reality: { outcome: "derived" } });
    expect(questionGetLogs()).toBe(4);
    expect(clock.now()).toBe(7500);
    expect(http.service).toHaveLength(2);
    expect(http.files).toHaveLength(1);
  });

  it("an attempt that spends its 90 s deadline is tried again inside the window, then derives", async () => {
    const clock = fakeClock();
    let slow = true;
    const { config, session, http, questionGetLogs } = world({
      session: createCaseFileSession({ clock }),
      chain: {
        answers: [TEMPLATES_ANSWER],
        hold: async (filter) => {
          if (filter.topics?.[0] !== realityTopics.question || !slow) return;
          slow = false;
          await clock.sleep(91000);
        },
      },
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ reality: { outcome: "derived" }, caseFile: { rulingOptions: DERIVED_OPTIONS } });
    // The first attempt's next request comes after its deadline; 5 s later a second attempt answers.
    expect(questionGetLogs()).toBe(2);
    expect(clock.now()).toBe(96000);
    expect(http.service).toHaveLength(1);
    expect(http.files).toHaveLength(1);
  });

  it("after the 120 s window: unavailable, the file with no options, never the tamper notice, never cached", async () => {
    const storage = memoryStorage();
    const { config, session, clock, questionGetLogs } = world({
      storage,
      chain: {
        answers: [TEMPLATES_ANSWER],
        fail: (_index, filter) => (filter.topics?.[0] === realityTopics.question ? providerErrors.failed() : undefined),
      },
    });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    expect(result).toMatchObject({ status: "verified", reality: { outcome: "unavailable", reason: "rpc-error" } });
    expect(result.fallback).toBeUndefined();
    expect(result.caseFile).toEqual({
      ...FILE,
      rulingOptions: { type: "single-select", titles: [] },
      realityQuestion: { status: "unavailable", reason: "rpc-error", divergent: false },
    });
    // Attempts end at 2.5 s + 7.5 s * (k - 1); the next starts only while less than 120 s have passed. Attempts that
    // start after 90 s still send: each attempt has its own 90 s deadline; the load's attempts share one request
    // budget.
    expect(questionGetLogs()).toBe(16 * 3);
    expect(clock.now()).toBe(120000);
    expect(storage.items.size).toBe(0);
  });

  it("a deterministic failure flags at once: invalid, no retry, no options, not cached", async () => {
    const storage = memoryStorage();
    const { config, session, clock, questionGetLogs } = world({
      storage,
      logs: [...boundLogs(), ...realityLogs(TEMPLATE_ID + 1)],
    });
    const result = await loadCaseFile(config, session, request({ ruled: true }));
    expect(result).toMatchObject({ reality: { outcome: "invalid", reason: "template-mismatch" } });
    expect(result.caseFile).toMatchObject({
      rulingOptions: { type: "single-select", titles: [] },
      realityQuestion: { status: "invalid", reason: "template-mismatch", divergent: false },
    });
    expect(questionGetLogs()).toBe(1);
    expect(clock.now()).toBe(0);
    expect(storage.items.size).toBe(0);
  });

  it("derives at once when the comparison render nests deeper than the runtime can compare: options kept, divergent", async () => {
    const deep = `${"[".repeat(100000)}${"]".repeat(100000)}`;
    const question = `Did it happen?${D}misc","type":"single-select","outcomes":["a",${deep}],"z":"${D}en`;
    const { config, session, clock } = world({
      logs: [
        ...boundLogs(),
        questionLog({
          reality: REALITY,
          block: QUESTION_BLOCK,
          questionId: QUESTION_ID,
          templateId: TEMPLATE_ID,
          question,
        }),
        templateLog({ reality: REALITY, block: TEMPLATE_BLOCK, templateId: TEMPLATE_ID, template: TEMPLATE }),
      ],
    });
    const result = await loadCaseFile(config, session, request());
    expect(result.fallback).toBeUndefined();
    expect(result).toMatchObject({
      reality: { outcome: "derived" },
      caseFile: {
        rulingOptions: DERIVED_OPTIONS,
        realityQuestion: { status: "verified", divergent: true, title: "Did it happen?" },
      },
    });
    expect(clock.now()).toBe(0);
  });

  it("no read RPC for the Reality chain: unavailable at once, no lookup request, never a rejection", async () => {
    const proxy = getAddress("0x776e5853e3d61b2dfb22bcf872a43bf9a1231e52");
    const { config, session, clock, chain } = world({ logs: boundLogs(proxy, 1322n) });
    const result = await loadCaseFile(config, session, request({ arbitrated: proxy, disputeId: 1322n }));
    expect(result).toMatchObject({ reality: { outcome: "unavailable", reason: "no-rpc" } });
    expect(result.caseFile).toMatchObject({ rulingOptions: { type: "single-select", titles: [] } });
    expect(chain.count("eth_call")).toBe(0);
    expect(chain.count("eth_getLogs")).toBe(2);
    expect(clock.now()).toBe(0);
  });

  it("a second case page load in the session reuses the question with no lookup request", async () => {
    const first = world();
    await loadCaseFile(first.config, first.session, request());
    const again = await loadCaseFile(first.config, first.session, request());
    expect(again).toMatchObject({ reality: { outcome: "derived" }, caseFile: { rulingOptions: DERIVED_OPTIONS } });
    expect(first.realityGetLogs()).toBe(2);
    expect(first.calls()).toBe(1);
  });
});

describe("loadCaseFile: registry Reality disputes on cards", () => {
  it("runs no lookup, returns no script step, drops the file's own realityQuestion and never caches", async () => {
    const storage = memoryStorage();
    const file = { ...FILE, realityQuestion: { status: "verified", title: "From the file" } };
    const { config, session, calls, realityGetLogs, bindingGetLogs } = world({ storage, file: { body: file } });
    const result = await loadCaseFile(config, session, request({ ruled: true, context: "card" }));
    expect(result.script).toBeUndefined();
    expect(result).toMatchObject({ status: "verified", reality: { outcome: "not-looked-up" } });
    expect(result.caseFile).toEqual({ ...FILE, rulingOptions: { type: "single-select", titles: [] } });
    expect(realityGetLogs()).toBe(0);
    expect(calls()).toBe(0);
    expect(bindingGetLogs()).toBe(2);
    expect(storage.items.size).toBe(0);
  });
});

describe("loadCaseFile: other arbitrables get no Reality lookup", () => {
  it("a non-registry file with a script link: no lookup, its script not run, not cached", async () => {
    const other = getAddress("0x00000000000000000000000000000000000ab1e0");
    const storage = memoryStorage();
    const { config, session, calls, realityGetLogs } = world({ storage, logs: boundLogs(other) });
    const result = await loadCaseFile(config, session, request({ arbitrated: other, ruled: true }));
    expect(result.script).toBe("not-run");
    expect(result.reality).toBeUndefined();
    expect(result.caseFile).toEqual({ ...FILE, rulingOptions: { type: "single-select", titles: [] } });
    expect(realityGetLogs()).toBe(0);
    expect(calls()).toBe(0);
    expect(storage.items.size).toBe(0);
  });

  it("a registry address on another chain is not a registry dispute", async () => {
    const { config, session, calls } = world({ logs: boundLogs() });
    const result = await loadCaseFile(
      { ...config, rpcUrls: { 1: RPC, 100: RPC }, contracts: { ...addresses, 100: addresses[1] } },
      session,
      request({ chainId: 100 }),
    );
    expect(result.reality).toBeUndefined();
    expect(result.script).toBe("not-run");
    expect(calls()).toBe(0);
  });
});

describe("the vote panel on a registry Reality load whose question could not be read (S-B-freeze, C2, D-13)", () => {
  const juror = voteOracle.account as Hex;
  const questionFails: ChainOptions = {
    answers: [TEMPLATES_ANSWER],
    fail: (_index, filter) => (filter.topics?.[0] === realityTopics.question ? providerErrors.failed() : undefined),
  };
  const load = async (options: WorldOptions = {}) => {
    const { config, session } = world(options);
    return loadCaseFile(config, session, request());
  };
  const questionIdOf = (loaded: CaseFileLoad) =>
    (loaded.caseFile as { realityQuestion?: { questionId?: unknown } }).realityQuestion?.questionId;
  const rulingOptionsOf = (loaded: CaseFileLoad) => (loaded.caseFile as { rulingOptions?: unknown }).rulingOptions;

  it("compares question ids only when the reveal-time load read one: unavailable or invalid is the current load, marked not read", async () => {
    const atCommit = await load();
    const storage = voteStorage();
    writeCommitRecord(storage, 1, juror, DISPUTE, 0n, {
      uri: atCommit.uri as string,
      status: atCommit.status,
      realityQuestionId: questionIdOf(atCommit) as string,
    });
    const record = readCommitRecord(storage, 1, juror, DISPUTE, 0n);
    expect(record).toEqual({ caseFileUri: CREATION_URI, bindingStatus: "verified", realityQuestionId: QUESTION_ID });
    const unavailable = await load({ chain: questionFails });
    const invalid = await load({ logs: [...boundLogs(), ...realityLogs(TEMPLATE_ID + 1)] });
    expect(unavailable.reality).toEqual({ outcome: "unavailable", reason: "rpc-error" });
    expect(invalid.reality).toEqual({ outcome: "invalid", reason: "template-mismatch" });
    for (const atReveal of [unavailable, invalid])
      expect(committedCaseFile(record, { uri: atReveal.uri, realityQuestionId: questionIdOf(atReveal) })).toEqual({
        source: "current",
        question: "not-read",
      });
    const derived = await load();
    expect(committedCaseFile(record, { uri: derived.uri, realityQuestionId: questionIdOf(derived) })).toEqual({
      source: "current",
    });
  });

  it("recovery on that load answers no-case-file for a commit past the rulings tried, never not-recoverable, and finds a ruling up to the bound; once the question reads, re-entry for the other", async () => {
    const signature = voteOracle.saltSignature as Hex;
    const salt = voteSalt(signature, DISPUTE, 0n);
    const commit = salt.ok ? commitHash(2n, salt.salt) : undefined;
    // Ruling 65,537 is past the bound and not an answer of the question: only re-entry reaches it.
    const past = salt.ok ? commitHash(65_537n, salt.salt) : undefined;
    if (!commit?.ok || !past?.ok) throw new Error("commit");
    const fixture = voteChain({
      chainId: 1,
      disputeId: DISPUTE,
      period: Period.vote,
      subcourtID: 0n,
      hiddenVotes: true,
      numberOfChoices: (1n << 256n) - 2n,
      votesLengths: [3n],
      seats: [
        { voteID: 0, account: juror, commit: commit.commit },
        { voteID: 1, account: juror, commit: past.commit },
      ],
      other: "0x0000000000000000000000000000000000000b0b",
    });
    const read = await readVoteState(fixtureConfig(fixture.answers).config, 1, DISPUTE, juror);
    if (!read.ok) throw new Error(`state: ${read.error}`);
    const session = createVoteSession({ storage: voteStorage(), clock: voteClock(), pause: async () => {} });
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature });
    const unread = await load({ chain: questionFails });
    const asLoaded = { state: read.state, rulingOptions: rulingOptionsOf(unread), reality: true };
    expect(await recoverCommittedVote(session, wallet, asLoaded)).toEqual({
      ok: true,
      groups: [
        { commit: commit.commit, voteIDs: [0n], value: { ruling: 2n, shape: "decimal", source: "search" } },
        { commit: past.commit, voteIDs: [1n], reason: "no-case-file" },
      ],
      stored: 2n,
      warnings: [],
    });
    expect(await planVote(session, { ...asLoaded, answer: { kind: "committed" } })).toMatchObject({
      ok: true,
      plan: { groups: [{ voteIDs: [0n], ruling: 2n }], notSent: [{ voteIDs: [1n], reason: "no-case-file" }] },
    });
    const derived = await load();
    const found = await recoverCommittedVote(session, wallet, { ...asLoaded, rulingOptions: rulingOptionsOf(derived) });
    expect(found).toMatchObject({
      ok: true,
      groups: [{ value: { ruling: 2n, source: "stored" } }, { voteIDs: [1n], reason: "re-entry-needed" }],
    });
    expect(log).toHaveLength(1);
  });
});

describe("loadCaseFile: a registry file flagged from its bytes is downloaded once more (D-58)", () => {
  /** Each GET of the case file's URL: its init's cache mode (undefined: no `cache` key). */
  const fileModes = () =>
    vi
      .mocked(globalThis.fetch)
      .mock.calls.filter(([url]) => String(url) === gateway(CREATION_URI))
      .map(([, init]) => init?.cache);
  const cut = { body: JSON.stringify(FILE).slice(0, 20), text: true } as const;

  it("case page: a cut, then the full file: derived from one lookup, 2 file GETs, no wait", async () => {
    const { config, session, clock, realityGetLogs, calls } = world({ file: (n) => (n === 0 ? cut : { body: FILE }) });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ reality: { outcome: "derived" } });
    expect(result.caseFile).toEqual({ ...FILE, rulingOptions: DERIVED_OPTIONS, realityQuestion: DERIVED_QUESTION });
    expect(fileModes()).toEqual([undefined, "reload"]);
    expect(realityGetLogs()).toBe(2);
    expect(calls()).toBe(1);
    expect(clock.now()).toBe(0);
  });

  it("case page: the same derived file failing the schema twice: the schema fallback, one Reality step", async () => {
    const { config, session, clock, realityGetLogs, calls } = world({ file: { body: { ...FILE, description: 5 } } });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      fallback: "schema",
      problems: [{ field: "description", problem: "not a string" }],
    });
    expect(fileModes()).toEqual([undefined, "reload"]);
    expect(realityGetLogs()).toBe(2);
    expect(calls()).toBe(1);
    expect(clock.now()).toBe(0);
  });

  it("card and case page: a body that is JSON null twice: the schema fallback, 2 file GETs, no lookup, no wait", async () => {
    for (const context of ["card", "page"] as const) {
      const { config, session, clock, realityGetLogs } = world({ file: { body: null } });
      expect(await loadCaseFile(config, session, request({ context }))).toMatchObject({
        fallback: "schema",
        problems: [{ problem: "not an object" }],
      });
      expect(fileModes()).toEqual([undefined, "reload"]);
      expect(realityGetLogs()).toBe(0);
      expect(clock.now()).toBe(0);
    }
  });

  it("case page: the same file failing the schema twice after a lookup settled as invalid: the schema fallback, the lookup's requests once", async () => {
    // A lookup settled as invalid is never kept in the session, so a second lookup would repeat its requests.
    const { config, session, clock, questionGetLogs, realityGetLogs } = world({
      logs: [...boundLogs(), ...realityLogs(TEMPLATE_ID + 1)],
      file: { body: { ...FILE, description: 5 } },
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      fallback: "schema",
      problems: [{ field: "description", problem: "not a string" }],
    });
    expect(fileModes()).toEqual([undefined, "reload"]);
    expect(questionGetLogs()).toBe(1);
    expect(realityGetLogs()).toBe(2);
    expect(clock.now()).toBe(0);
  });

  it("case page: two different flagged bodies, then a passing one in the next attempt: the lookup's requests once for the load", async () => {
    const bodies = [{ ...FILE, description: 5 }, { ...FILE, category: 7 }, FILE];
    const { config, session, clock, questionGetLogs, realityGetLogs } = world({
      logs: [...boundLogs(), ...realityLogs(TEMPLATE_ID + 1)],
      file: (n) => ({ body: bodies[Math.min(n, 2)] }),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ reality: { outcome: "invalid", reason: "template-mismatch" } });
    expect(result.fallback).toBeUndefined();
    expect(fileModes()).toEqual([undefined, "reload", "reload"]);
    expect(questionGetLogs()).toBe(1);
    expect(realityGetLogs()).toBe(2);
    expect(clock.now()).toBe(5000);
  });

  it("case page: a flagged body in the loop's next attempt gets its second download there, which passes: derived at 5 s, 4 file GETs", async () => {
    const bodies = [{ ...FILE, description: 5 }, { ...FILE, category: 7 }, { ...FILE, description: 6 }, FILE];
    const { config, session, clock, realityGetLogs, calls } = world({
      file: (n) => ({ body: bodies[Math.min(n, 3)] }),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ reality: { outcome: "derived" } });
    expect(result.caseFile).toEqual({ ...FILE, rulingOptions: DERIVED_OPTIONS, realityQuestion: DERIVED_QUESTION });
    expect(fileModes()).toEqual([undefined, "reload", "reload", "reload"]);
    expect(realityGetLogs()).toBe(2);
    expect(calls()).toBe(1);
    expect(clock.now()).toBe(5000);
  });

  it("case page: two different flagged bodies every time: each attempt's GET and second download, retry-window at 120 s, one Reality step", async () => {
    const { config, session, clock, realityGetLogs } = world({
      file: (n) => ({ body: n % 2 === 0 ? { ...FILE, description: 5 } : { ...FILE, category: 7 } }),
    });
    expect(await loadCaseFile(config, session, request())).toMatchObject({
      fallback: "retry-window",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(fileModes()).toEqual([undefined, ...Array.from({ length: 47 }, () => "reload")]);
    expect(realityGetLogs()).toBe(2);
    expect(clock.now()).toBe(120000);
  });

  it.each([120_000, 121_000])(
    "case page: a body flagged at %i ms, the window spent by the lookups: no second download, retry-window, never the schema fallback",
    async (flaggedAt) => {
      const clock = fakeClock();
      // The failing lookups end at 120 s on their own; the first question read is held for the rest.
      let late = flaggedAt - 120_000;
      const { config, session } = world({
        session: createCaseFileSession({ clock }),
        file: { body: { ...FILE, description: 5 } },
        chain: {
          hold: async ({ topics }) => {
            if (topics?.[0] !== realityTopics.question) return;
            await clock.sleep(late);
            late = 0;
          },
          fail: (_index, { topics }) => (topics?.[0] === realityTopics.question ? providerErrors.failed() : undefined),
        },
      });
      expect(await loadCaseFile(config, session, request())).toMatchObject({
        fallback: "retry-window",
        caseFile: { title: TAMPER_NOTICE_TITLE },
      });
      expect(fileModes()).toEqual([undefined]);
      expect(clock.now()).toBe(flaggedAt + 5_000);
    },
  );

  it("case page: a derived file failing the schema, then a passing one: the same result as a load of the passing file", async () => {
    const direct = world();
    const expected = await loadCaseFile(direct.config, direct.session, request());
    const confirmed = world({ file: (n) => ({ body: n === 0 ? { ...FILE, description: 5 } : FILE }) });
    expect(await loadCaseFile(confirmed.config, confirmed.session, request())).toEqual(expected);
    expect(fileModes()).toEqual([undefined, "reload"]);
  });

  it("case page: a lookup settled as invalid is reused for the second download: its outcome, the lookup's requests once", async () => {
    const { config, session, questionGetLogs, realityGetLogs } = world({
      logs: [...boundLogs(), ...realityLogs(TEMPLATE_ID + 1)],
      file: (n) => ({ body: n === 0 ? { ...FILE, description: 5 } : FILE }),
    });
    const result = await loadCaseFile(config, session, request());
    expect(result).toMatchObject({ reality: { outcome: "invalid", reason: "template-mismatch" } });
    expect(result.fallback).toBeUndefined();
    expect(result.caseFile).toEqual({
      ...FILE,
      rulingOptions: { type: "single-select", titles: [] },
      realityQuestion: { status: "invalid", reason: "template-mismatch", divergent: false },
    });
    expect(fileModes()).toEqual([undefined, "reload"]);
    expect(questionGetLogs()).toBe(1);
    expect(realityGetLogs()).toBe(2);
  });

  it("card: a cut, then the full file: not looked up, 2 file GETs; the same flagged bytes twice: the schema fallback", async () => {
    const { config, session, realityGetLogs } = world({ file: (n) => (n === 0 ? cut : { body: FILE }) });
    expect(await loadCaseFile(config, session, request({ context: "card" }))).toMatchObject({
      reality: { outcome: "not-looked-up" },
      caseFile: { title: FILE.title },
    });
    expect(fileModes()).toEqual([undefined, "reload"]);
    expect(realityGetLogs()).toBe(0);
    const flagged = world({ file: { body: { ...FILE, description: 5 } } });
    expect(await loadCaseFile(flagged.config, flagged.session, request({ context: "card" }))).toMatchObject({
      fallback: "schema",
    });
    expect(fileModes()).toEqual([undefined, "reload"]);
  });

  it("card: two different flagged bodies, then a passing one: the loop's next attempt, its GET with 'reload', not looked up", async () => {
    const bodies = [{ ...FILE, description: 5 }, { ...FILE, category: 7 }, FILE];
    const { config, session, clock, realityGetLogs } = world({ file: (n) => ({ body: bodies[Math.min(n, 2)] }) });
    expect(await loadCaseFile(config, session, request({ context: "card" }))).toMatchObject({
      reality: { outcome: "not-looked-up" },
      caseFile: { title: FILE.title },
    });
    expect(fileModes()).toEqual([undefined, "reload", "reload"]);
    expect(realityGetLogs()).toBe(0);
    expect(clock.now()).toBe(5000);
  });

  it("card: a flagged body in the loop's next attempt gets its second download there, which passes: at 5 s, 4 file GETs, not looked up", async () => {
    const bodies = [{ ...FILE, description: 5 }, { ...FILE, category: 7 }, { ...FILE, description: 6 }, FILE];
    const { config, session, clock, realityGetLogs } = world({ file: (n) => ({ body: bodies[Math.min(n, 3)] }) });
    expect(await loadCaseFile(config, session, request({ context: "card" }))).toMatchObject({
      reality: { outcome: "not-looked-up" },
      caseFile: { title: FILE.title },
    });
    expect(fileModes()).toEqual([undefined, "reload", "reload", "reload"]);
    expect(realityGetLogs()).toBe(0);
    expect(clock.now()).toBe(5000);
  });

  it("card: two different flagged bodies every time: each attempt's GET and second download, retry-window at 120 s, not looked up", async () => {
    const { config, session, clock, realityGetLogs } = world({
      file: (n) => ({ body: n % 2 === 0 ? { ...FILE, description: 5 } : { ...FILE, category: 7 } }),
    });
    expect(await loadCaseFile(config, session, request({ context: "card" }))).toMatchObject({
      fallback: "retry-window",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(fileModes()).toEqual([undefined, ...Array.from({ length: 47 }, () => "reload")]);
    expect(realityGetLogs()).toBe(0);
    expect(clock.now()).toBe(120000);
  });
});
