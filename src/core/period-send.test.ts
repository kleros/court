// @vitest-environment node
import { http, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takenAnswers } from "../test/data/takenAnswers.ts";
import { Period } from "./dispute.ts";
import { planPeriodAction, sendPeriodAction, type PeriodPlan, type PeriodPlanRequest } from "./period-send.ts";
import { createStakeSession, locked, sendStake, stakeInFlight, type StakePlan } from "./staking-send.ts";
import { sendConvert, type ConvertPlan } from "./token-send.ts";
import {
  disputesAnswer,
  executeRulingData,
  passPeriodData,
  subcourtAnswer,
  type DisputeSpec,
} from "./testing/decision-fixture.ts";
import { addresses, calldata, fixtureConfig, stringResult, word, words, type Answer } from "./testing/rpc-fixture.ts";
import { fakeClock, recordingWallet, rejection } from "./testing/vote-fixture.ts";

// Pass Period and Execute Ruling (P2): plan rules, the fresh read, re-check and trial call right before the wallet
// request, the chain check, the receipt, the outcome at the receipt's block, and the one lock per chain and account
// shared with the staking and token sends.

const ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const CHECKSUMMED = "0x00000000000000000000000000000000000A11cE";
const KL = addresses[1].klerosLiquid;
const NOW_S = 1_800_000_000n;
const TIMES = [100n, 200n, 300n, 400n] as const;
const HOUR = 3600n;
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

type Receipt = { status: string; blockNumber: string; logs: [] } | null;

/**
 * Mainnet dispute 1685 in court 23 whose state the sends change: passPeriod moves it to the next period and
 * executeRuling marks it ruled, each mined at block 0x101 with `status` (default 1) unless `unmined`; `effect: false`
 * mines with no change. The clock starts at NOW_S.
 */
function setup(spec: Partial<DisputeSpec> = {}) {
  const dispute: DisputeSpec = {
    chainId: 1,
    disputeId: 1685n,
    subcourtID: 23n,
    numberOfChoices: 2n,
    period: 3,
    lastPeriodChange: NOW_S - TIMES[3] - HOUR - 1n,
    drawsInRound: 3n,
    commitsInRound: 0n,
    ruled: false,
    ...spec,
  };
  const times: { value: readonly [bigint, bigint, bigint, bigint] } = { value: TIMES };
  const extra: Answer[] = [];
  const answers: Answer[] = [];
  const refresh = () => {
    answers.length = 0;
    answers.push(
      ...extra,
      disputesAnswer(dispute),
      subcourtAnswer(1, dispute.subcourtID, times.value),
      ...takenAnswers(1, dispute.disputeId),
    );
  };
  refresh();
  const receipts = new Map<string, Receipt>();
  const flags = { status: "0x1", unmined: false, effect: true };
  const { config, calls } = fixtureConfig(answers, {
    handle: ({ method, params }) =>
      method === "eth_getTransactionReceipt" ? (receipts.get(String(params[0])) ?? null) : undefined,
  });
  const clock = fakeClock(Number(NOW_S) * 1000);
  const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
  let sent = 0;
  const send = async (data: Hex) => {
    const id = hash(++sent);
    if (flags.unmined) return id;
    receipts.set(id, { status: flags.status, blockNumber: "0x101", logs: [] });
    if (flags.status === "0x1" && flags.effect) {
      if (data === passPeriodData(dispute.disputeId)) {
        dispute.period += 1;
        dispute.lastPeriodChange = NOW_S;
      }
      if (data === executeRulingData(dispute.disputeId)) dispute.ruled = true;
      refresh();
    }
    return id;
  };
  return { dispute, times, extra, refresh, config, calls, flags, clock, session, send };
}

type Setup = ReturnType<typeof setup>;

function plan(t: Setup): PeriodPlan {
  const planned = planPeriodAction({
    chainId: 1,
    account: ACCOUNT,
    disputeId: t.dispute.disputeId,
    dispute: { ...t.dispute },
    timesPerPeriod: t.times.value,
    nowMs: t.clock.now(),
  });
  if (!planned.ok) throw new Error(planned.error);
  return planned.plan;
}

const sends = (log: ReturnType<typeof recordingWallet>["log"]) => log.filter((entry) => entry.method !== "getChainId");
const disputeCalls = (t: Setup) =>
  t.calls.filter((call) => call.data === calldata("disputes(uint256)", t.dispute.disputeId));
/** The requests that try the transaction itself on the chain. */
const trials = (t: Pick<Setup, "calls">) =>
  t.calls.filter(({ data }) => data === passPeriodData(1685n) || data === executeRulingData(1685n));
const subcourtCalls = (t: Setup) =>
  t.calls.filter((call) => call.data === calldata("getSubcourt(uint96)", t.dispute.subcourtID));

describe("planPeriodAction: the send due by the period, the ruled flag and the time", () => {
  const request = (dispute: Partial<PeriodPlanRequest["dispute"]>, nowS: bigint): PeriodPlanRequest => ({
    chainId: 1,
    account: ACCOUNT,
    disputeId: 7n,
    dispute: { period: 3, lastPeriodChange: 1_000_000n, ruled: false, ...dispute },
    timesPerPeriod: TIMES,
    nowMs: Number(nowS) * 1000,
  });
  it("plans Pass Period in periods 0-3 only once more than an hour has passed since the period's end", () => {
    for (const period of [0, 1, 2, 3]) {
      const end = 1_000_000n + (TIMES[period] as bigint);
      expect(planPeriodAction(request({ period }, end + HOUR))).toEqual({ ok: false, error: "not-due" });
      expect(planPeriodAction(request({ period }, end + HOUR + 1n))).toEqual({
        ok: true,
        plan: {
          chainId: 1,
          account: CHECKSUMMED,
          disputeId: 7n,
          action: "pass-period",
          period,
          lastPeriodChange: 1_000_000n,
        },
      });
    }
  });
  it("counts whole seconds of the clock: 1 ms before the due second is not due", () => {
    const due = request({}, 1_000_000n + TIMES[3] + HOUR + 1n);
    expect(planPeriodAction({ ...due, nowMs: due.nowMs - 1 })).toEqual({ ok: false, error: "not-due" });
    expect(planPeriodAction(due)).toMatchObject({ ok: true, plan: { action: "pass-period" } });
  });
  it("plans Execute Ruling in the execution period while not ruled, at any time", () => {
    expect(planPeriodAction(request({ period: 4 }, 1_000_000n))).toEqual({
      ok: true,
      plan: {
        chainId: 1,
        account: CHECKSUMMED,
        disputeId: 7n,
        action: "execute-ruling",
        period: 4,
        lastPeriodChange: 1_000_000n,
      },
    });
  });
  it("plans nothing once ruled", () => {
    expect(planPeriodAction(request({ period: 4, ruled: true }, NOW_S))).toEqual({ ok: false, error: "ruled" });
  });
  it("is invalid-request for anything it cannot read", () => {
    const good = request({}, NOW_S);
    const throwing = {
      ...good,
      get dispute(): PeriodPlanRequest["dispute"] {
        throw new Error("getter");
      },
    };
    const bad: unknown[] = [
      undefined,
      null,
      { ...good, chainId: 5 },
      { ...good, account: "0x1234" },
      { ...good, disputeId: 7 },
      { ...good, disputeId: -1n },
      { ...good, nowMs: Number.NaN },
      { ...good, dispute: { ...good.dispute, period: 5 } },
      { ...good, dispute: { ...good.dispute, period: 2.5 } },
      { ...good, dispute: { ...good.dispute, lastPeriodChange: 1_000_000 } },
      { ...good, dispute: { ...good.dispute, ruled: "no" } },
      { ...good, timesPerPeriod: [100n, 200n, 300n] },
      { ...good, timesPerPeriod: [100, 200, 300, 400] },
      throwing,
    ];
    for (const value of bad)
      expect(planPeriodAction(value as PeriodPlanRequest)).toEqual({ ok: false, error: "invalid-request" });
  });
});

describe("sendPeriodAction: Pass Period", () => {
  it("re-reads the dispute and its court, checks the wallet's chain, sends passPeriod(id), and reads the outcome at the receipt's block", async () => {
    const t = setup();
    const planned = plan(t);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    const result = await sendPeriodAction(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({
      ok: true,
      outcome: "advanced",
      hash: hash(1),
      blockNumber: 0x101n,
      after: { period: 4, lastPeriodChange: NOW_S, ruled: false },
      state: { ok: true, dispute: { period: 4 } },
    });
    expect(result).not.toHaveProperty("receipt");
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: passPeriodData(1685n) },
    ]);
    // Before the send at the latest block, then at the receipt's block, then at the latest one again.
    expect(disputeCalls(t).map((call) => call.block)).toEqual(["latest", "0x101", "latest"]);
    expect(subcourtCalls(t)).toHaveLength(1);
    expect(stakeInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
  });

  it("is unknown, with the receipt, when the receipt has status 1 but the period at its block is not later", async () => {
    const t = setup();
    t.flags.effect = false;
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toMatchObject({
      ok: true,
      outcome: "unknown",
      hash: hash(1),
      blockNumber: 0x101n,
      after: { period: 3 },
      receipt: { status: "0x1", blockNumber: 0x101n },
    });
  });

  it("takes the outcome from the receipt's block, not the latest one", async () => {
    const t = setup();
    t.flags.effect = false;
    t.extra.push(disputesAnswer({ ...t.dispute, period: 4, lastPeriodChange: NOW_S }, 0x101n));
    t.refresh();
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toMatchObject({
      ok: true,
      outcome: "advanced",
      after: { period: 4 },
      state: { ok: true, dispute: { period: 3 } },
    });
  });

  it("is reverted for a receipt with status 0, with its block and the dispute re-read", async () => {
    const t = setup();
    t.flags.status = "0x0";
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toEqual({
      ok: false,
      error: "reverted",
      hash: hash(1),
      blockNumber: 0x101n,
      state: { ok: true, dispute: expect.objectContaining({ period: 3 }) },
    });
  });

  it("is unknown with the receipt, and reads no outcome, for a status that is neither 0 nor 1", async () => {
    const t = setup();
    t.flags.status = "0x2";
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    const result = await sendPeriodAction(t.session, t.config, wallet, plan(t));
    expect(result).toMatchObject({ ok: true, outcome: "unknown", receipt: { status: "0x2" } });
    expect(result).not.toHaveProperty("after");
    expect(disputeCalls(t).map((call) => call.block)).toEqual(["latest", "latest"]);
  });

  it("is pending when no receipt comes within confirmTimeoutMs, or the wallet's answer is not a transaction hash", async () => {
    const t = setup();
    t.flags.unmined = true;
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toMatchObject({
      ok: false,
      error: "pending",
      hash: hash(1),
      state: { ok: true },
    });
    const u = setup();
    const { wallet: odd } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: async () => "id-42" });
    const result = await sendPeriodAction(u.session, u.config, odd, plan(u));
    expect(result).toMatchObject({ ok: false, error: "pending", state: { ok: true } });
    expect(result).not.toHaveProperty("hash");
    expect(u.calls.some((call) => call.method === "eth_getTransactionReceipt")).toBe(false);
  });

  it("is unknown with the receipt when the dispute cannot be read at the receipt's block", async () => {
    const t = setup();
    const planned = plan(t);
    // Once the wallet has answered, the chain gives the receipt and nothing else.
    const answers = [disputesAnswer(t.dispute), subcourtAnswer(1, 23n, TIMES), ...takenAnswers(1, 1685n)];
    const { config } = fixtureConfig(answers, {
      handle: ({ method }) =>
        method === "eth_getTransactionReceipt" ? { status: "0x1", blockNumber: "0x101", logs: [] } : undefined,
    });
    const { wallet } = recordingWallet(ACCOUNT, {
      chainId: async () => 1,
      send: async () => {
        answers.length = 0;
        return hash(9);
      },
    });
    expect(await sendPeriodAction(t.session, config, wallet, planned)).toEqual({
      ok: true,
      outcome: "unknown",
      hash: hash(9),
      blockNumber: 0x101n,
      receipt: { status: "0x1", blockNumber: 0x101n, logs: [] },
      state: { ok: false },
    });
  });
});

describe("sendPeriodAction: Execute Ruling", () => {
  it("sends executeRuling(id) and reads ruled at the receipt's block", async () => {
    const t = setup({ period: 4, lastPeriodChange: NOW_S - 10n });
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toMatchObject({
      ok: true,
      outcome: "ruled",
      hash: hash(1),
      after: { period: 4, ruled: true },
      state: { ok: true, dispute: { ruled: true } },
    });
    expect(sends(log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: executeRulingData(1685n) },
    ]);
    // No period lengths are needed for Execute Ruling.
    expect(subcourtCalls(t)).toHaveLength(0);
  });
  it("is unknown when not ruled at the receipt's block", async () => {
    const t = setup({ period: 4 });
    t.flags.effect = false;
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toMatchObject({
      ok: true,
      outcome: "unknown",
      after: { ruled: false },
      receipt: { status: "0x1" },
    });
  });
});

describe("sendPeriodAction: nothing is sent", () => {
  it("when the wallet's account is not the plan's, with no read", async () => {
    const t = setup();
    const planned = plan(t);
    const { wallet, log } = recordingWallet("0x0000000000000000000000000000000000000b0b", { send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(log).toEqual([]);
    expect(t.calls).toEqual([]);
  });
  it("when the fresh read shows another period, period start or a ruled dispute (state-changed)", async () => {
    for (const change of [
      (d: DisputeSpec) => (d.period = 4),
      (d: DisputeSpec) => (d.lastPeriodChange -= 1n),
      (d: DisputeSpec) => (d.ruled = true),
    ]) {
      const t = setup();
      const planned = plan(t);
      change(t.dispute);
      t.refresh();
      const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
      expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toMatchObject({
        ok: false,
        error: "state-changed",
        state: { ok: true },
      });
      expect([log, trials(t)]).toEqual([[], []]);
    }
    const e = setup({ period: 4 });
    const planned = plan(e);
    e.dispute.ruled = true;
    e.refresh();
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: e.send });
    expect(await sendPeriodAction(e.session, e.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "state-changed",
      state: { ok: true, dispute: { ruled: true } },
    });
    expect([log, trials(e)]).toEqual([[], []]);
  });
  it("when the court's appeal period got longer since the plan (not-due)", async () => {
    const t = setup();
    const planned = plan(t);
    t.times.value = [TIMES[0], TIMES[1], TIMES[2], TIMES[3] + 2n];
    t.refresh();
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "not-due",
      state: { ok: true },
    });
    expect([log, trials(t)]).toEqual([[], []]);
  });
  it("when the fresh read of the dispute or of its court fails (read-failed)", async () => {
    const t = setup();
    const planned = plan(t);
    const noDispute = fixtureConfig([]);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, noDispute.config, wallet, planned)).toEqual({
      ok: false,
      error: "read-failed",
      state: { ok: false },
    });
    const noCourt = fixtureConfig([disputesAnswer(t.dispute)]);
    expect(await sendPeriodAction(t.session, noCourt.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "read-failed",
      state: { ok: true },
    });
    expect([log, trials(noDispute), trials(noCourt)]).toEqual([[], [], []]);
  });
  it("when the wallet is on another chain or its chain cannot be read", async () => {
    const t = setup();
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toEqual({ ok: false, error: "wrong-chain" });
    expect(sends(log)).toEqual([]);
    const { wallet: broken } = recordingWallet(ACCOUNT, {
      chainId: async () => {
        throw new Error("disconnected");
      },
      send: t.send,
    });
    expect(await sendPeriodAction(t.session, t.config, broken, plan(t))).toEqual({ ok: false, error: "wallet-error" });
  });
  it("for a plan it cannot read (invalid-plan)", async () => {
    const t = setup();
    const good = plan(t);
    const throwing = {
      ...good,
      get disputeId(): bigint {
        throw new Error("getter");
      },
    };
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    for (const value of [
      undefined,
      null,
      {},
      { ...good, action: "appeal" },
      { ...good, action: "execute-ruling" },
      { ...good, period: 4 },
      { ...good, chainId: 137 },
      { ...good, account: "alice" },
      { ...good, lastPeriodChange: 5 },
      throwing,
    ])
      expect(await sendPeriodAction(t.session, t.config, wallet, value as PeriodPlan)).toEqual({
        ok: false,
        error: "invalid-plan",
      });
    expect(log).toEqual([]);
    expect(t.calls).toEqual([]);
  });
});

describe("sendPeriodAction: the trial call", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const disputes = [{ to: KL, data: calldata("disputes(uint256)", 1685n) }, "latest"];
  const subcourt = [{ to: KL, data: calldata("getSubcourt(uint96)", 23n) }, "latest"];
  /** What each action checks before its trial, and what a refusal of it is called. */
  const ACTIONS = [
    {
      name: "Pass Period",
      start: {},
      data: passPeriodData(1685n),
      checks: [disputes, subcourt],
      refused: "pass-refused",
    },
    {
      name: "Execute Ruling",
      start: { period: 4 },
      data: executeRulingData(1685n),
      checks: [disputes],
      refused: "ruling-refused",
    },
  ] as const;
  type Action = (typeof ACTIONS)[number];
  const trialOf = ({ data }: Action) => [{ from: CHECKSUMMED, to: KL, data }, "latest"];

  /** One JSON-RPC answer of a node. */
  const answered = (body: object) => Response.json({ jsonrpc: "2.0", id: 1, ...body });
  const failed = (code: number, message: string, data?: Hex) => answered({ error: { code, message, data } });

  /** A press on the chain of `setup`, read through viem's own HTTP client; `node` answers each trial. */
  async function press(
    { start, data }: Pick<Action, "data"> & { readonly start: Partial<DisputeSpec> },
    node: (signal: AbortSignal) => Response | Promise<Response>,
  ) {
    const t = setup(start);
    const planned = plan(t);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    const chain = (t.config.transport as NonNullable<typeof t.config.transport>)("", 1)({});
    /** What the node is asked before the wallet is, and what the press waits for at each trial. */
    const asked: unknown[] = [];
    const phases: unknown[] = [];
    const fetchFn = async (_url: unknown, init?: RequestInit) => {
      const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: { data?: string }[] };
      if (log.length === 0) asked.push(params);
      if (params[0]?.data !== data) return answered({ result: await chain.request({ method, params } as never) });
      phases.push(stakeInFlight(t.session, 1, ACCOUNT)?.phase);
      return node(init?.signal as AbortSignal);
    };
    const config = { ...t.config, transport: () => http("https://rpc.invalid/1", { fetchFn }) };
    const sending = sendPeriodAction(t.session, config, wallet, planned);
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await sending;
    expect(stakeInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
    return { result, asked, phases, log };
  }

  /** revert("<reason>"): Error(string). */
  const reasonData = (reason: string): Hex => `0x08c379a0${stringResult(reason).slice(2)}`;
  /** A revert with OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes
   * extraData) of ERC-3668 in the court's name: the caller is to ask `url` and call again. */
  const lookupData = (url: string): Hex => {
    const urls = words(1, 0x20).slice(2) + stringResult(url).slice(66);
    const empty = 0xa0 + urls.length / 2;
    return `0x556f1830${words(KL, 0xa0, empty, 0, empty).slice(2)}${urls}${word(0)}`;
  };

  const REVERTS: readonly [name: string, node: () => Response][] = [
    ["without data", () => failed(3, "execution reverted", "0x")],
    ["with data", () => failed(3, "execution reverted", "0x12345678")],
    ["with a reason", () => failed(3, "execution reverted: Not drawn yet.", reasonData("Not drawn yet."))],
    ["in other words", () => failed(3, "VM Exception while processing transaction: revert")],
    ["with the code of an invalid input", () => failed(-32000, "execution reverted")],
    ["that asks for another server", () => failed(3, "execution reverted", lookupData("https://outside.invalid"))],
  ];

  /** Failures that say nothing of the transaction, and how often the read client asks before it gives up. */
  const FAILURES: readonly [
    name: string,
    node: (signal: AbortSignal) => Response | Promise<Response>,
    times: number,
  ][] = [
    ["a limit", () => failed(-32005, "limit exceeded"), 4],
    ["too many requests", () => new Response("", { status: 429 }), 4],
    ["an error inside the node", () => failed(-32603, "internal error"), 4],
    ["a block that the node lacks", () => failed(-32000, "header not found"), 1],
    [
      "an error whose words viem does not take for a revert",
      () => failed(-32000, "VM Exception while processing transaction: revert"),
      1,
    ],
    [
      "no answer in time",
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            reject(signal.reason as Error);
          });
        }),
      4,
    ],
    ["a cut answer", () => new Response('{"jsonrpc":"2.0","id":1,"resu'), 4],
    ["an answer without a result", () => answered({}), 1],
    ["a result that is no data", () => answered({ result: null }), 1],
    ["a result cut within a byte", () => answered({ result: "0x0" }), 1],
    ["a result of one zero byte", () => answered({ result: "0x00" }), 1],
    ["a result of a function that returns something", () => answered({ result: words(1) }), 1],
    ["the data of a revert as a result", () => answered({ result: reasonData("Not drawn yet.") }), 1],
  ];

  describe.each(ACTIONS)("$name", (action) => {
    it("asks the chain last before the wallet for the very request that the wallet then gets", async () => {
      const { result, asked, phases, log } = await press(action, () => answered({ result: "0x" }));
      expect(result.ok).toBe(true);
      expect([asked, phases]).toEqual([[...action.checks, trialOf(action)], ["checking"]]);
      expect(log).toEqual([
        { method: "getChainId" },
        { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: action.data },
      ]);
    });

    it.each(REVERTS)("asks nothing of the wallet after a revert %s", async (_name, node) => {
      const outside = vi.fn(() => Promise.reject(new Error("offline")));
      vi.stubGlobal("fetch", outside);
      const { result, asked, log } = await press(action, node);
      expect([log, outside.mock.calls]).toEqual([[], []]);
      expect(result).toEqual({
        ok: false,
        error: action.refused,
        state: { ok: true, dispute: expect.objectContaining({ ruled: false }) },
      });
      expect(asked).toEqual([...action.checks, trialOf(action)]);
    });

    it.each(FAILURES)("asks nothing of the wallet, as after any failed read, after %s", async (_name, node, times) => {
      const { result, asked, log } = await press(action, node);
      expect(result).toEqual({
        ok: false,
        error: "read-failed",
        state: { ok: true, dispute: expect.objectContaining({ ruled: false }) },
      });
      expect(asked).toEqual([...action.checks, ...Array.from({ length: times }, () => trialOf(action))]);
      expect(log).toEqual([]);
    });
  });

  it.each(["evidence", "commit", "vote", "appeal"] as const)(
    "asks nothing of the wallet when the contract refuses Pass Period in the %s period",
    async (period) => {
      const { result, log } = await press({ ...ACTIONS[0], start: { period: Period[period] } }, () =>
        failed(3, "execution reverted"),
      );
      expect(result).toMatchObject({ ok: false, error: "pass-refused" });
      expect(log).toEqual([]);
    },
  );
});

describe("sendPeriodAction: wallet answers (P2)", () => {
  it("is rejected when the wallet answers 4001, and the lock is released", async () => {
    const t = setup();
    const { wallet } = recordingWallet(ACCOUNT, {
      chainId: async () => 1,
      send: async () => {
        throw rejection();
      },
    });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toEqual({ ok: false, error: "rejected" });
    expect(stakeInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
  });
  it("is wallet-error for another wallet failure", async () => {
    const t = setup();
    const { wallet } = recordingWallet(ACCOUNT, {
      chainId: async () => 1,
      send: async () => {
        throw new Error("internal JSON-RPC error");
      },
    });
    expect(await sendPeriodAction(t.session, t.config, wallet, plan(t))).toEqual({ ok: false, error: "wallet-error" });
  });
  it("is wallet-timeout when the wallet never answers, and the lock is released", async () => {
    const t = setup();
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: () => new Promise(() => {}) });
    const sending = sendPeriodAction(t.session, t.config, wallet, plan(t));
    for (let i = 0; i < 50 && stakeInFlight(t.session, 1, ACCOUNT)?.phase !== "wallet"; i++) await tick();
    await tick();
    t.clock.fireLong();
    expect(await sending).toEqual({ ok: false, error: "wallet-timeout" });
    expect(stakeInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
  });
});

describe("one lock per chain and account, shared with the staking and token sends", () => {
  it("while a Pass Period waits for the wallet, a second one, an Execute Ruling and a stake on the same chain and account are in-flight, with no wallet call or read, and a Convert on another chain is not", async () => {
    const t = setup();
    const planned = plan(t);
    let answer: (value: Hex) => void = () => {};
    const { wallet, log } = recordingWallet(ACCOUNT, {
      chainId: async () => 1,
      send: (data) =>
        new Promise<Hex>((resolve) => {
          answer = (value) => resolve(value);
          void data;
        }),
    });
    const first = sendPeriodAction(t.session, t.config, wallet, planned);
    for (let i = 0; i < 50 && stakeInFlight(t.session, 1, ACCOUNT)?.phase !== "wallet"; i++) await tick();
    await tick();
    const held = { log: log.length, calls: t.calls.length };
    expect(stakeInFlight(t.session, 1, CHECKSUMMED)).toMatchObject({
      action: "pass-period",
      disputeId: 1685n,
      courts: [],
      phase: "wallet",
    });
    const execute: PeriodPlan = { ...planned, disputeId: 1686n, action: "execute-ruling", period: 4 };
    const stake = { chainId: 1, account: ACCOUNT, court: 7n, value: 0n, check: { ok: true } };
    const convert = { chainId: 100, account: ACCOUNT, amount: 1n };
    expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "in-flight" });
    expect(await sendPeriodAction(t.session, t.config, wallet, execute)).toEqual({ ok: false, error: "in-flight" });
    expect(await sendStake(t.session, t.config, wallet, stake as unknown as StakePlan)).toEqual({
      ok: false,
      error: "in-flight",
    });
    expect({ log: log.length, calls: t.calls.length }).toEqual(held);
    // Another chain's lock is free: the Convert on Gnosis is not held by this send (it fails later, on its own read).
    expect(await sendConvert(t.session, t.config, wallet, convert as unknown as ConvertPlan)).not.toEqual({
      ok: false,
      error: "in-flight",
      steps: [],
    });
    answer(await t.send(passPeriodData(1685n)));
    expect(await first).toMatchObject({ ok: true, outcome: "advanced" });
    expect(stakeInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
  });

  it("a Pass Period while another send of the same chain and account holds the lock is in-flight, with no wallet call or read", async () => {
    const t = setup();
    const planned = plan(t);
    let release: () => void = () => {};
    const holding = locked(
      t.session,
      { chainId: 1, account: CHECKSUMMED, action: "stake", courts: [7n] },
      () => new Promise<string>((resolve) => (release = () => resolve("done"))),
      () => "busy",
      () => "failed",
    );
    expect(stakeInFlight(t.session, 1, ACCOUNT)).toMatchObject({ action: "stake", courts: [7n] });
    expect(stakeInFlight(t.session, 1, ACCOUNT)).not.toHaveProperty("disputeId");
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "in-flight" });
    expect(log).toEqual([]);
    expect(t.calls).toEqual([]);
    release();
    expect(await holding).toBe("done");
    expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toMatchObject({
      ok: true,
      outcome: "advanced",
    });
  });

  it("another account on the same chain is not held", async () => {
    const t = setup();
    const planned = plan(t);
    const other = "0x0000000000000000000000000000000000000b0b";
    const holding = locked(
      t.session,
      { chainId: 1, account: other, action: "pass-period", courts: [], disputeId: 9n },
      async () => "x",
      () => "busy",
      () => "failed",
    );
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendPeriodAction(t.session, t.config, wallet, planned)).toMatchObject({ ok: true });
    expect(await holding).toBe("x");
  });
});
