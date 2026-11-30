// @vitest-environment node
import { TimeoutError, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCaseFileSession, type CaseFileSession } from "./binding.ts";
import type { CourtConfig } from "./config.ts";
import {
  LOOKUP_LIMITS,
  createLookupBudget,
  fetchRealityQuestion,
  type LookupBudget,
  type RealityRequest,
} from "./reality-question.ts";
import type { RealityProxy } from "./reality-proxies.ts";
import { fakeClock, memoryStorage } from "./testing/http-fixture.ts";
import {
  createdLog,
  errors,
  fakeChains,
  filterOf,
  mappingLog,
  questionLog,
  realityTopics as T,
  templateLog,
  timestampOf,
  type FakeChain,
  type RpcCall,
} from "./testing/reality-fixture.ts";
import { addresses } from "./testing/rpc-fixture.ts";

// Vectors ported from master's src/temp/reality-question.test.js (origin/master 6df637a), with this piece's rules
// (P13 search from the proxy's deployment block, P15, D-57, S-B2, T10#1 locator, results instead of throws).

const KNOWN = vi.hoisted(() => ({
  "1:0x1111111111111111111111111111111111111111:7": {
    questionId: `0x${"01".repeat(32)}`,
    questionBlock: 400000,
    templateId: 2,
  },
  "1:0x2222222222222222222222222222222222222222:8": {
    questionId: `0x${"02".repeat(32)}`,
    questionBlock: 700000,
    templateId: 3,
  },
}));

vi.mock("./reality-known-questions.ts", () => ({
  knownQuestion: (chainId: number, proxy: string, disputeId: bigint) =>
    (KNOWN as Record<string, unknown>)[`${chainId}:${proxy}:${disputeId}`],
}));

const SINGLE = "0x1111111111111111111111111111111111111111";
const CROSS = "0x2222222222222222222222222222222222222222";
const CROSS_WITH_BLOCK = "0x3333333333333333333333333333333333333333";
const REALITY_1 = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const REALITY_100 = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const entry = (proxy: string, overrides: Partial<RealityProxy> = {}): RealityProxy => ({
  proxy,
  kind: "single-chain",
  realityChainId: 1,
  reality: REALITY_1,
  proxyDeployBlock: 1000,
  realityDeployBlock: 100,
  hasArbitrationCreatedBlock: false,
  answeredTooSoon: true,
  localizedLang: null,
  questionOverride: null,
  ...overrides,
});
const ENTRIES = {
  single: entry(SINGLE),
  cross: entry(CROSS, { kind: "cross-chain", realityChainId: 100, reality: REALITY_100 }),
  crossWithBlock: entry(CROSS_WITH_BLOCK, {
    kind: "cross-chain",
    realityChainId: 100,
    reality: REALITY_100,
    hasArbitrationCreatedBlock: true,
  }),
};

const Q_KNOWN_SINGLE: Hex = `0x${"01".repeat(32)}`;
const Q_KNOWN_CROSS: Hex = `0x${"02".repeat(32)}`;
const Q_NEW_SINGLE: Hex = `0x${"03".repeat(32)}`;
const Q_NEW_CROSS: Hex = `0x${"04".repeat(32)}`;

let chains: Record<number, FakeChain>;
function resetChains() {
  chains = {
    1: {
      latest: 900000,
      maxRange: Infinity,
      secondsPerBlock: 12,
      logs: [
        questionLog({
          reality: REALITY_1,
          block: 400000,
          questionId: Q_KNOWN_SINGLE,
          templateId: 2,
          question: "known single",
        }),
        templateLog({ reality: REALITY_1, block: 100, templateId: 2, template: "template 2 on 1" }),
        mappingLog({ proxy: SINGLE, block: 850000, disputeId: 9n, questionId: Q_NEW_SINGLE }),
        questionLog({
          reality: REALITY_1,
          block: 849990,
          questionId: Q_NEW_SINGLE,
          templateId: 2,
          question: "new single",
        }),
        createdLog({ proxy: CROSS, block: 860000, disputeId: 10n, questionId: Q_NEW_CROSS }),
        createdLog({ proxy: CROSS_WITH_BLOCK, block: 870000, disputeId: 11n, questionId: Q_NEW_CROSS }),
      ],
      templates: { "2": 100 },
      createdBlocks: { "11": 870000 },
      createdBlockProxy: CROSS_WITH_BLOCK,
    },
    100: {
      latest: 3000000,
      maxRange: Infinity,
      secondsPerBlock: 5,
      logs: [
        questionLog({
          reality: REALITY_100,
          block: 700000,
          questionId: Q_KNOWN_CROSS,
          templateId: 3,
          question: "known cross",
        }),
        questionLog({
          reality: REALITY_100,
          block: 1990000,
          questionId: Q_NEW_CROSS,
          templateId: 3,
          question: "new cross",
        }),
        templateLog({ reality: REALITY_100, block: 150, templateId: 3, template: "template 3 on 100" }),
      ],
      templates: { "3": 150 },
      createdBlocks: {},
    },
  };
}

// Dispute 10 is created at block 860000 of chain 1: its question lies at or before the first chain 100 block one hour
// (clock skew margin) after it.
const crossBound = () => Math.ceil((timestampOf(chains[1] as FakeChain, 860000) + 3600 - 1e9) / 5);

let fake: ReturnType<typeof fakeChains>;
let config: CourtConfig;
let session: CaseFileSession;
let storage: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  resetChains();
  fake = fakeChains(chains);
  config = {
    rpcUrls: { 1: "http://rpc.invalid/1", 100: "http://rpc.invalid/100" },
    contracts: addresses,
    transport: fake.transport,
  };
  storage = memoryStorage();
  session = createCaseFileSession({ clock: fakeClock(), storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const req = (e: RealityProxy, disputeId: bigint, chainId: 1 | 100 = 1): RealityRequest => ({
  chainId,
  disputeId,
  entry: e,
});
const lookup = (
  e: RealityProxy,
  disputeId: bigint,
  options: { budget?: LookupBudget; deadlineMs?: number; on?: CaseFileSession } = {},
) =>
  fetchRealityQuestion(config, options.on ?? session, req(e, disputeId), options.budget ?? createLookupBudget(), {
    deadlineMs: options.deadlineMs,
  });
const question = async (e: RealityProxy, disputeId: bigint) => {
  const result = await lookup(e, disputeId);
  if (!result.ok) throw new Error(`lookup failed: ${JSON.stringify(result)}`);
  return result.question;
};
const block = (value: string) => Number(value);
const range = (call: RpcCall) => {
  const f = filterOf(call);
  return [block(f.fromBlock), block(f.toBlock)];
};
const topic0 = (call: RpcCall) => filterOf(call).topics[0];

describe("fetchRealityQuestion: known disputes", () => {
  it("looks up a known single-chain dispute with single-block requests only (3 requests)", async () => {
    expect(await question(ENTRIES.single, 7n)).toEqual({
      questionId: Q_KNOWN_SINGLE,
      templateId: "2",
      templateText: "template 2 on 1",
      questionText: "known single",
      reality: REALITY_1,
      realityChainId: 1,
      invalidText: false,
    });
    expect(fake.calls).toHaveLength(3);
    expect(fake.count((c) => c.method === "eth_blockNumber")).toBe(0);
    fake.getLogs().forEach((call) => expect(filterOf(call).fromBlock).toBe(filterOf(call).toBlock));
  });

  it("looks up a known cross-chain dispute on the Reality.eth chain only", async () => {
    expect(await question(ENTRIES.cross, 8n)).toMatchObject({
      questionId: Q_KNOWN_CROSS,
      templateId: "3",
      templateText: "template 3 on 100",
      questionText: "known cross",
      realityChainId: 100,
    });
    expect(fake.calls).toHaveLength(3);
    expect(fake.count((c) => c.chainId !== 100)).toBe(0);
  });

  it("is invalid at once when the known question's log names another template", async () => {
    (chains[1] as FakeChain).logs[0] = questionLog({
      reality: REALITY_1,
      block: 400000,
      questionId: Q_KNOWN_SINGLE,
      templateId: 5,
      question: "known single",
    });
    expect(await lookup(ENTRIES.single, 7n)).toEqual({ ok: false, failure: "invalid", reason: "template-mismatch" });
  });

  it("writes no locator for a known dispute", async () => {
    await question(ENTRIES.single, 7n);
    expect(storage.items.size).toBe(0);
  });
});

describe("fetchRealityQuestion: disputes found by a search", () => {
  it("searches an unknown single-chain dispute from the proxy's deployment block (P13), in windows when refused", async () => {
    (chains[1] as FakeChain).maxRange = 10000;
    expect(await question(ENTRIES.single, 9n)).toMatchObject({
      questionId: Q_NEW_SINGLE,
      templateId: "2",
      questionText: "new single",
    });
    const [mappingWhole, ...rest] = fake.getLogs();
    expect(range(mappingWhole as RpcCall)).toEqual([1000, 900000]);
    // The mapping search stops at the batch holding the log: [890001, 900000] ... [820001, 830000].
    const mappingWindows = rest.filter((c) => topic0(c) === T.mapping);
    expect(mappingWindows).toHaveLength(8);
    expect(range(mappingWindows[0] as RpcCall)).toEqual([890001, 900000]);
    // The question search starts from the mapping log's block and goes straight to windows on this provider.
    const questionCalls = rest.filter((c) => topic0(c) === T.question);
    expect(range(questionCalls[0] as RpcCall)).toEqual([840001, 850000]);
  });

  it("tries the whole range first on a provider that has not refused a range yet", async () => {
    (chains[100] as FakeChain).maxRange = 100000;
    await question(ENTRIES.cross, 10n);
    const questionCalls = fake.getLogs(100).filter((c) => topic0(c) === T.question);
    expect(range(questionCalls[0] as RpcCall)).toEqual([100, crossBound()]);
    expect(range(questionCalls[1] as RpcCall)).toEqual([crossBound() - 9999, crossBound()]);
  });

  it("shrinks the windows while the provider still refuses them", async () => {
    (chains[1] as FakeChain).maxRange = 500;
    expect((await question(ENTRIES.single, 9n)).questionId).toBe(Q_NEW_SINGLE);
    const sizes = fake.getLogs().map((call) => range(call)[1]! - range(call)[0]! + 1);
    expect(sizes).toEqual(expect.arrayContaining([10000, 2000, 400]));
    expect(Math.max(...sizes.slice(sizes.indexOf(400)))).toBeLessThanOrEqual(400);
  });

  it("is unavailable (range-error) when the provider refuses even the smallest window", async () => {
    (chains[1] as FakeChain).maxRange = 50;
    expect(await lookup(ENTRIES.single, 9n)).toEqual({
      ok: false,
      failure: "unavailable",
      reason: "range-error",
      retry: true,
    });
  });

  it("retries other errors twice (500 ms, 2000 ms) and never splits the range for them", async () => {
    (chains[1] as FakeChain).onRequest = (method) =>
      method === "eth_getLogs" ? { error: errors.internal() } : undefined;
    expect(await lookup(ENTRIES.single, 9n)).toEqual({
      ok: false,
      failure: "unavailable",
      reason: "rpc-error",
      retry: true,
    });
    const calls = fake.getLogs();
    expect(calls).toHaveLength(3);
    calls.forEach((call) => expect(range(call)[0]).toBe(1000));
    expect(session.clock.now()).toBe(2500);
  });

  it("does not mistake rate limiting for a range limit", async () => {
    let limited = 2;
    (chains[1] as FakeChain).onRequest = (method) =>
      method === "eth_getLogs" && limited-- > 0 ? { error: errors.rateLimited() } : undefined;
    expect((await question(ENTRIES.single, 9n)).questionId).toBe(Q_NEW_SINGLE);
    // 2 rate-limited + mapping + question (both over their whole range) + template.
    expect(fake.getLogs()).toHaveLength(5);
  });

  it("a provider that throttles every request: unavailable (throttled), retried later", async () => {
    (chains[1] as FakeChain).onRequest = () => ({ error: errors.rateLimited() });
    expect(await lookup(ENTRIES.single, 9n)).toMatchObject({
      failure: "unavailable",
      reason: "throttled",
      retry: true,
    });
  });

  it("is unavailable (budget) once the load's request budget is spent, and never sends past it", async () => {
    (chains[1] as FakeChain).maxRange = 100;
    (chains[1] as FakeChain).logs = (chains[1] as FakeChain).logs.filter((log) => log.topics[0] !== T.mapping);
    const budget = createLookupBudget(40);
    expect(await lookup(ENTRIES.single, 9n, { budget })).toEqual({
      ok: false,
      failure: "unavailable",
      reason: "budget",
      retry: false,
    });
    expect(fake.calls.length).toBe(40);
    expect(await lookup(ENTRIES.single, 9n, { budget })).toMatchObject({ reason: "budget" });
    expect(fake.calls.length).toBe(40);
  });

  it("is unavailable (deadline) once the attempt's deadline passed, before any request; another attempt may run", async () => {
    (chains[1] as FakeChain).maxRange = 100;
    expect(await lookup(ENTRIES.single, 9n, { deadlineMs: -1 })).toEqual({
      ok: false,
      failure: "unavailable",
      reason: "deadline",
      retry: true,
    });
    expect(fake.calls).toHaveLength(0);
  });

  it("searches the question of an unknown cross-chain dispute back from the arbitration creation time", async () => {
    (chains[100] as FakeChain).maxRange = 100000;
    expect(await question(ENTRIES.cross, 10n)).toMatchObject({
      questionId: Q_NEW_CROSS,
      templateText: "template 3 on 100",
      realityChainId: 100,
    });
    const questionCalls = fake.getLogs(100).filter((c) => topic0(c) === T.question);
    expect(range(questionCalls[questionCalls.length - 1] as RpcCall)[1]).toBe(crossBound() - 7 * 10000);
    expect(questionCalls).toHaveLength(9); // The whole range, then a batch of 8 windows.
    expect(fake.count((c) => c.method === "eth_getBlockByNumber")).toBeLessThanOrEqual(3 + 8);
  });

  it("searches the question of an unknown cross-chain dispute back from the Reality.eth chain head as a fallback", async () => {
    (chains[1] as FakeChain).onRequest = (method) =>
      method === "eth_getBlockByNumber" ? { error: errors.internal() } : undefined;
    expect((await question(ENTRIES.cross, 10n)).questionId).toBe(Q_NEW_CROSS);
    const [questionCall] = fake.getLogs(100).filter((c) => topic0(c) === T.question);
    expect(range(questionCall as RpcCall)).toEqual([100, 3000000]);
  });

  it("uses arbitrationCreatedBlock when the proxy has it", async () => {
    expect((await question(ENTRIES.crossWithBlock, 11n)).questionId).toBe(Q_NEW_CROSS);
    expect(fake.getLogs(1)).toHaveLength(1);
    expect(range(fake.getLogs(1)[0] as RpcCall)).toEqual([870000, 870000]);
  });

  it("falls back to the search when arbitrationCreatedBlock fails (that call is not retried)", async () => {
    (chains[1] as FakeChain).onRequest = (method) => (method === "eth_call" ? { error: errors.internal() } : undefined);
    expect((await question(ENTRIES.crossWithBlock, 11n)).questionId).toBe(Q_NEW_CROSS);
    expect(fake.count((c) => c.chainId === 1 && c.method === "eth_call")).toBe(1);
    expect(range(fake.getLogs(1)[0] as RpcCall)[0]).toBe(1000);
  });

  it("falls back to the search when the arbitrationCreatedBlock log read fails", async () => {
    (chains[1] as FakeChain).onRequest = (method, [filter]) =>
      method === "eth_getLogs" &&
      (filter as { fromBlock: string; toBlock: string }).fromBlock === (filter as { toBlock: string }).toBlock
        ? { error: errors.internal() }
        : undefined;
    expect((await question(ENTRIES.crossWithBlock, 11n)).questionId).toBe(Q_NEW_CROSS);
  });

  it("deduplicates logs returned twice", async () => {
    (chains[1] as FakeChain).duplicateLogs = true;
    expect((await question(ENTRIES.single, 9n)).questionId).toBe(Q_NEW_SINGLE);
  });

  it("is unavailable (log-count) for two distinct mapping logs, or none", async () => {
    (chains[1] as FakeChain).logs.push(
      mappingLog({ proxy: SINGLE, block: 860000, disputeId: 9n, questionId: `0x${"05".repeat(32)}` }),
    );
    expect(await lookup(ENTRIES.single, 9n)).toMatchObject({
      failure: "unavailable",
      reason: "log-count",
      retry: true,
    });
    expect(await lookup(ENTRIES.single, 12n)).toMatchObject({ failure: "unavailable", reason: "log-count" });
  });

  it("ignores returned logs from another address, with other topics, outside the range or removed", async () => {
    const chain = chains[1] as FakeChain;
    const real = chain.logs[2] as (typeof chain.logs)[number];
    chain.onRequest = (method, params) => {
      if (method !== "eth_getLogs" || (params[0] as { topics: string[] }).topics[0] !== T.mapping) return undefined;
      return {
        result: [
          { ...real, address: CROSS },
          { ...real, topics: [T.mapping, `0x${"00".repeat(31)}0a`] },
          { ...real, blockNumber: "0x1" },
          { ...real, removed: true },
          { ...real, data: "0xzz" },
          real,
        ],
      };
    };
    expect((await question(ENTRIES.single, 9n)).questionId).toBe(Q_NEW_SINGLE);
  });

  it("request counts per path: single-chain search 5; cross-chain 11 (2 interpolation steps), fast path or search", async () => {
    await question(ENTRIES.single, 9n);
    expect(fake.calls.map((c) => c.method)).toEqual([
      "eth_blockNumber",
      "eth_getLogs",
      "eth_getLogs",
      "eth_call",
      "eth_getLogs",
    ]);
    for (const [e, id, expected] of [
      [ENTRIES.crossWithBlock, 11n, 11],
      [ENTRIES.cross, 10n, 11],
    ] as const) {
      resetChains();
      fake = fakeChains(chains);
      config = { ...config, transport: fake.transport };
      session = createCaseFileSession({ clock: fakeClock() });
      await question(e, id);
      expect(fake.calls).toHaveLength(expected);
    }
  });
});

describe("fetchRealityQuestion: answers and request failures", () => {
  it("D-57: an answer with no result is an RPC error, retried and counted; then the lookup goes on", async () => {
    let missing = 2;
    (chains[1] as FakeChain).onRequest = (method, [filter]) =>
      method === "eth_getLogs" && (filter as { topics: string[] }).topics[0] === T.question && missing-- > 0
        ? { noResult: true }
        : undefined;
    expect((await question(ENTRIES.single, 7n)).questionText).toBe("known single");
    expect(fake.calls).toHaveLength(5);
  });

  it("D-57: an answer with no result three times in a row is unavailable (rpc-error)", async () => {
    (chains[1] as FakeChain).onRequest = (method) => (method === "eth_call" ? { noResult: true } : undefined);
    expect(await lookup(ENTRIES.single, 7n)).toMatchObject({ failure: "unavailable", reason: "rpc-error" });
    expect(fake.count((c) => c.method === "eth_call")).toBe(3);
  });

  it("D-57: `result: null` stays an answer: a log read answering null has no logs", async () => {
    (chains[1] as FakeChain).onRequest = (method) => (method === "eth_getLogs" ? { result: null } : undefined);
    expect(await lookup(ENTRIES.single, 7n)).toMatchObject({ failure: "unavailable", reason: "log-count" });
    expect(fake.getLogs()).toHaveLength(2);
  });

  it("D-57 on the app's own http transport: a 2xx JSON-RPC answer without `result` is retried", async () => {
    const methods: string[] = [];
    let missing = 1;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        expect(String(input)).toBe("http://rpc.invalid/key-not-to-print");
        const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
        methods.push(body.method);
        if (body.method === "eth_call")
          return Response.json({ jsonrpc: "2.0", id: body.id, result: `0x${"0".repeat(62)}64` });
        const filter = body.params[0] as { topics: string[] };
        if (filter.topics[0] === T.question && missing-- > 0) return Response.json({ jsonrpc: "2.0", id: body.id });
        const logs = (chains[1] as FakeChain).logs.filter(
          (log) => log.topics[0] === filter.topics[0] && log.topics[1] === filter.topics[1],
        );
        return Response.json({ jsonrpc: "2.0", id: body.id, result: logs });
      }),
    );
    const own: CourtConfig = { rpcUrls: { 1: "http://rpc.invalid/key-not-to-print" }, contracts: addresses };
    const result = await fetchRealityQuestion(own, session, req(ENTRIES.single, 7n), createLookupBudget());
    expect(result).toMatchObject({ ok: true, question: { questionText: "known single" } });
    expect(methods.sort()).toEqual(["eth_call", "eth_getLogs", "eth_getLogs", "eth_getLogs"]);
    expect(JSON.stringify(result)).not.toContain("key-not-to-print");
  });

  it("P15: a whole-range search that timed out is sent once more before windows", async () => {
    let timeouts = 1;
    (chains[1] as FakeChain).onRequest = (method, [filter]) =>
      method === "eth_getLogs" && (filter as { topics: string[] }).topics[0] === T.mapping && timeouts-- > 0
        ? { error: new TimeoutError({ body: {}, url: "http://rpc.invalid/1" }) }
        : undefined;
    expect((await question(ENTRIES.single, 9n)).questionId).toBe(Q_NEW_SINGLE);
    const mapping = fake.getLogs().filter((c) => topic0(c) === T.mapping);
    expect(mapping.map(range)).toEqual([
      [1000, 900000],
      [1000, 900000],
    ]);
  });

  it("P15: a whole-range search that timed out twice switches to windows", async () => {
    (chains[1] as FakeChain).onRequest = (method, [filter]) => {
      const f = filter as { topics: string[]; fromBlock: string; toBlock: string };
      return method === "eth_getLogs" && f.topics[0] === T.mapping && Number(f.toBlock) - Number(f.fromBlock) > 10000
        ? { error: Object.assign(new Error("request timed out"), { code: -32000 }) }
        : undefined;
    };
    expect((await question(ENTRIES.single, 9n)).questionId).toBe(Q_NEW_SINGLE);
    const mapping = fake.getLogs().filter((c) => topic0(c) === T.mapping);
    expect(mapping.slice(0, 3).map(range)).toEqual([
      [1000, 900000],
      [1000, 900000],
      [890001, 900000],
    ]);
  });

  it("no read RPC for the Reality.eth chain: unavailable (no-rpc), not retried, no request", async () => {
    const polygon = entry(CROSS, { kind: "cross-chain", realityChainId: 137, reality: REALITY_100 });
    expect(await lookup(polygon, 8n)).toEqual({ ok: false, failure: "unavailable", reason: "no-rpc", retry: false });
    expect(fake.calls).toHaveLength(0);
  });
});

describe("fetchRealityQuestion: text (S-B2)", () => {
  it("decodes question and template text that is not valid UTF-8 with U+FFFD and flags it", async () => {
    const chain = chains[1] as FakeChain;
    chain.logs[0] = questionLog({
      reality: REALITY_1,
      block: 400000,
      questionId: Q_KNOWN_SINGLE,
      templateId: 2,
      question: { hex: "41ff42" },
    });
    expect(await question(ENTRIES.single, 7n)).toMatchObject({ questionText: "A\ufffdB", invalidText: true });
    chain.logs[0] = questionLog({
      reality: REALITY_1,
      block: 400000,
      questionId: Q_KNOWN_SINGLE,
      templateId: 2,
      question: "ok",
    });
    chain.logs[1] = templateLog({ reality: REALITY_1, block: 100, templateId: 2, template: { hex: "7bc0807d" } });
    const next = await lookup(ENTRIES.single, 7n, { on: createCaseFileSession({ clock: fakeClock() }) });
    expect(next).toMatchObject({ ok: true, question: { templateText: "{\ufffd\ufffd}", invalidText: true } });
  });

  it("keeps valid UTF-8 as is, a leading byte order mark included", async () => {
    (chains[1] as FakeChain).logs[0] = questionLog({
      reality: REALITY_1,
      block: 400000,
      questionId: Q_KNOWN_SINGLE,
      templateId: 2,
      question: { hex: "efbbbf53c3ad" },
    });
    expect(await question(ENTRIES.single, 7n)).toMatchObject({ questionText: "\ufeffS\u00ed", invalidText: false });
  });

  it("is invalid (undecodable-log) for a question log whose data does not decode", async () => {
    const chain = chains[1] as FakeChain;
    chain.logs[0] = { ...(chain.logs[0] as (typeof chain.logs)[number]), data: "0x1234" };
    expect(await lookup(ENTRIES.single, 7n)).toEqual({ ok: false, failure: "invalid", reason: "undecodable-log" });
  });
});

describe("fetchRealityQuestion: log data check, the same in every engine", () => {
  it("reads a long question log by a length check and one loop, never one pattern match over the whole data", async () => {
    // Our code checks the log data with a length check and one loop, so the result does not depend on pattern matching
    // over long text: the stub below answers "no match" for any text over 100,000 characters; the question still loads.
    const exec = RegExp.prototype.exec;
    vi.spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
      return typeof text === "string" && text.length > 100_000 ? null : exec.call(this, text);
    });
    const text = "a".repeat(60_000);
    (chains[1] as FakeChain).logs[0] = questionLog({
      reality: REALITY_1,
      block: 400000,
      questionId: Q_KNOWN_SINGLE,
      templateId: 2,
      question: text,
    });
    expect(await question(ENTRIES.single, 7n)).toMatchObject({ questionText: text, invalidText: false });
  });
});

describe("fetchRealityQuestion: locator (T10#1)", () => {
  const LOCATOR = `@@kleros/court/reality-locator/v1/1/${SINGLE}/9`;

  it("a search writes a locator; a later session re-verifies it with 4 single-block requests", async () => {
    const found = await question(ENTRIES.single, 9n);
    expect(JSON.parse(storage.items.get(LOCATOR) as string)).toEqual({
      v: 1,
      questionId: Q_NEW_SINGLE,
      questionBlock: 849990,
      templateId: "2",
      mappingBlock: 850000,
      realityChainId: 1,
      reality: REALITY_1,
    });
    fake.calls.length = 0;
    const later = createCaseFileSession({ clock: fakeClock(), storage });
    expect(await lookup(ENTRIES.single, 9n, { on: later })).toEqual({ ok: true, question: found });
    expect(fake.calls.map((c) => c.method).sort()).toEqual(["eth_call", "eth_getLogs", "eth_getLogs", "eth_getLogs"]);
    fake.getLogs().forEach((call) => expect(range(call)[0]).toBe(range(call)[1]));
    expect(fake.getLogs().map(topic0).sort()).toEqual([T.mapping, T.question, T.template].sort());
  });

  it("re-verifies a cross-chain locator through the ArbitrationCreated log", async () => {
    const found = await question(ENTRIES.cross, 10n);
    fake.calls.length = 0;
    const later = createCaseFileSession({ clock: fakeClock(), storage });
    expect(await lookup(ENTRIES.cross, 10n, { on: later })).toEqual({ ok: true, question: found });
    expect(fake.calls).toHaveLength(4);
    expect(fake.getLogs(1).map(range)).toEqual([[860000, 860000]]);
  });

  it("a locator naming another question is removed and the dispute searched again", async () => {
    await question(ENTRIES.single, 9n);
    const stored = JSON.parse(storage.items.get(LOCATOR) as string) as Record<string, unknown>;
    for (const variant of [
      { ...stored, questionId: Q_KNOWN_SINGLE, questionBlock: 400000 },
      { ...stored, mappingBlock: 850001 },
      { ...stored, templateId: "3" },
    ]) {
      storage.items.set(LOCATOR, JSON.stringify(variant));
      const later = createCaseFileSession({ clock: fakeClock(), storage });
      expect(await lookup(ENTRIES.single, 9n, { on: later })).toMatchObject({
        ok: true,
        question: { questionId: Q_NEW_SINGLE, questionText: "new single" },
      });
      expect(JSON.parse(storage.items.get(LOCATOR) as string)).toEqual(stored);
    }
  });

  it("a locator that does not parse or names another Reality.eth contract is removed unread", async () => {
    for (const text of [
      "{",
      JSON.stringify({ v: 1, questionId: Q_NEW_SINGLE }),
      JSON.stringify({ reality: REALITY_100 }),
    ]) {
      storage.items.set(LOCATOR, text);
      const later = createCaseFileSession({ clock: fakeClock(), storage });
      fake.calls.length = 0;
      expect((await lookup(ENTRIES.single, 9n, { on: later })).ok).toBe(true);
      expect(fake.calls[0]?.method).toBe("eth_blockNumber");
    }
  });

  it("never reads the old app's reality-question/v1 entries and writes nothing after a failure", async () => {
    const OLD = `@@kleros/court/reality-question/v1/1/${SINGLE}/9`;
    storage.items.set(OLD, JSON.stringify({ questionId: Q_KNOWN_SINGLE }));
    (chains[1] as FakeChain).onRequest = () => ({ error: errors.internal() });
    await lookup(ENTRIES.single, 9n);
    expect(storage.reads).not.toContain(OLD);
    expect([...storage.items.keys()]).toEqual([OLD]);
  });

  it("works when storage throws", async () => {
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
    const on = createCaseFileSession({ clock: fakeClock(), storage: throwing });
    expect((await lookup(ENTRIES.single, 9n, { on })).ok).toBe(true);
  });
});

describe("fetchRealityQuestion: sharing per session", () => {
  it("shares concurrent lookups of the same dispute", async () => {
    const [a, b, c] = await Promise.all([
      lookup(ENTRIES.single, 7n),
      lookup(ENTRIES.single, 7n),
      lookup(ENTRIES.cross, 8n),
    ]);
    expect(a).toBe(b);
    expect(c).toMatchObject({ ok: true, question: { questionId: Q_KNOWN_CROSS } });
    expect(fake.calls).toHaveLength(6);
  });

  it("keeps a found question for the session: no request on the next call; another session reads again", async () => {
    await lookup(ENTRIES.single, 7n);
    await lookup(ENTRIES.single, 7n);
    expect(fake.calls).toHaveLength(3);
    await lookup(ENTRIES.single, 7n, { on: createCaseFileSession({ clock: fakeClock() }) });
    expect(fake.calls).toHaveLength(6);
  });

  it("never inherits a failure: a call that shared a failed attempt starts its own", async () => {
    let failures = 3;
    (chains[1] as FakeChain).onRequest = (method) =>
      method === "eth_call" && failures-- > 0 ? { error: errors.internal() } : undefined;
    const [first, second] = await Promise.all([lookup(ENTRIES.single, 7n), lookup(ENTRIES.single, 7n)]);
    expect(first).toMatchObject({ ok: false, reason: "rpc-error" });
    expect(second).toMatchObject({ ok: true, question: { questionText: "known single" } });
  });

  it("uses master's limits", () => {
    expect(LOOKUP_LIMITS).toEqual({
      deadlineMs: 90000,
      requestBudget: 1500,
      retryDelaysMs: [500, 2000],
      windowSize: 10000,
      minWindowSize: 100,
      windowShrinkFactor: 5,
      concurrency: 8,
    });
  });
});
