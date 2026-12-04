// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { readStaking } from "./staking-read.ts";
import {
  createStakeSession,
  planStake,
  planUnstakeAll,
  sendStake,
  sendUnstakeAll,
  stakeInFlight,
  type StakePlan,
} from "./staking-send.ts";
import type { StakingRead } from "./staking.ts";
import { addresses, calldata, fixtureConfig, words } from "./testing/rpc-fixture.ts";
import {
  E18,
  JUROR,
  OTHER,
  setStakeData,
  stakeSetLog,
  stakingChain,
  stakingSpec,
  type StakingSpec,
} from "./testing/staking-fixture.ts";
import { fakeClock, recordingWallet, rejection } from "./testing/vote-fixture.ts";

const MIN = 1000n * E18;
const KL = addresses[1].klerosLiquid;
const CHECKSUMMED = "0x00000000000000000000000000000000000A11cE";
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const RECEIPT_BLOCK = 0x101n;
/** A property read that throws. */
const throwOnRead = (): never => {
  throw new Error("read");
};

type Receipt = { status: string; blockNumber: string; logs: ReturnType<typeof stakeSetLog>[] } | null;

/** A chain, its config, and receipts by hash (null = not mined yet). */
function setup(spec: StakingSpec) {
  const chain = stakingChain(spec);
  const receipts = new Map<string, Receipt>();
  const receiptRequests: string[] = [];
  const flags = { failReads: false, failReadsAfterReceipt: false };
  const { config, calls } = fixtureConfig(chain.answers, {
    handle: ({ method, params }) => {
      if (method !== "eth_getTransactionReceipt") return undefined;
      const requested = String(params[0]);
      receiptRequests.push(requested);
      const receipt = receipts.get(requested) ?? null;
      if (receipt !== null && flags.failReadsAfterReceipt) flags.failReads = true;
      return receipt;
    },
    failAggregate: () => flags.failReads,
  });
  const clock = fakeClock();
  const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
  return { chain, config, calls, receipts, receiptRequests, flags, session, clock };
}

const mined = (logs: ReturnType<typeof stakeSetLog>[] = [], status = "0x1"): Receipt => ({
  status,
  blockNumber: `0x${RECEIPT_BLOCK.toString(16)}`,
  logs,
});

async function plan(setupValue: ReturnType<typeof setup>, court: bigint, value: bigint): Promise<StakePlan> {
  const read = await readStaking(setupValue.config, 1, JUROR, court);
  if (!read.ok) throw new Error("read failed");
  const planned = planStake(read.read, court, value);
  if (!planned.ok) throw new Error(`blocked: ${planned.check.blockedBy}`);
  return planned.plan;
}

const threeCourts: [bigint, bigint][] = [
  [2n, MIN],
  [5n, MIN],
  [9n, MIN],
];

describe("sendStake: one setStake with the absolute value, its outcome as a value (P2, C7)", () => {
  it("is applied when the receipt has KlerosLiquid's StakeSet for this account, court and value and stakeOf shows it at that block; then re-reads", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(1), mined([stakeSetLog(KL, JUROR, 7n, MIN, 4n * MIN)]));
    t.chain.add({
      chainId: 1,
      to: KL,
      data: calldata("stakeOf(address,uint96)", JUROR, 7n),
      result: words(MIN),
      block: RECEIPT_BLOCK,
    });
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(1) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: true, outcome: "applied", hash: hash(1), blockNumber: RECEIPT_BLOCK });
    expect(result.ok && result.state.ok).toBe(true);
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(7n, MIN) },
    ]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("is queued when no StakeSet came and the queue holds this account, court and value past the end read before the send", async () => {
    const spec = { ...stakingSpec(1, threeCourts, { phase: 1, courts: [7n] }), next: 1091n, last: 1090n };
    const t = setup(spec);
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(2), mined());
    t.chain.add(
      { chainId: 1, to: KL, data: calldata("lastDelayedSetStake()"), result: words(1092n), block: RECEIPT_BLOCK },
      {
        chainId: 1,
        to: KL,
        data: calldata("delayedSetStakes(uint256)", 1091n),
        result: words(OTHER, 7n, MIN),
        block: RECEIPT_BLOCK,
      },
      {
        chainId: 1,
        to: KL,
        data: calldata("delayedSetStakes(uint256)", 1092n),
        result: words(JUROR, 7n, MIN),
        block: RECEIPT_BLOCK,
      },
    );
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(2) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({
      ok: true,
      outcome: "queued",
      queuedIndex: 1092n,
      hash: hash(2),
    });
  });

  it("is unknown when the receipt succeeded with neither an applied stake nor a matching queued item", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const log = stakeSetLog(OTHER, JUROR, 7n, MIN, 4n * MIN);
    t.receipts.set(hash(3), mined([log]));
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(3) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({
      ok: true,
      outcome: "unknown",
      blockNumber: RECEIPT_BLOCK,
      receipt: { status: "0x1", blockNumber: RECEIPT_BLOCK, logs: [log] },
    });
  });

  for (const [name, log] of [
    ["for another value", stakeSetLog(KL, JUROR, 7n, 2n * MIN, 5n * MIN)],
    ["for another court", stakeSetLog(KL, JUROR, 9n, MIN, 4n * MIN)],
    ["for another account", stakeSetLog(KL, OTHER, 7n, MIN, 4n * MIN)],
    ["from another contract", stakeSetLog(OTHER, JUROR, 7n, MIN, 4n * MIN)],
  ] as const)
    it(`does not count a StakeSet ${name}, though stakeOf at that block shows the value`, async () => {
      const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
      const planned = await plan(t, 7n, MIN);
      t.receipts.set(hash(3), mined([log]));
      t.chain.add({
        chainId: 1,
        to: KL,
        data: calldata("stakeOf(address,uint96)", JUROR, 7n),
        result: words(MIN),
        block: RECEIPT_BLOCK,
      });
      const { wallet } = recordingWallet(JUROR, { send: async () => hash(3) });
      expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: true, outcome: "unknown" });
    });

  it("is unknown when the StakeSet matches but stakeOf at that block shows another value", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(4), mined([stakeSetLog(KL, JUROR, 7n, MIN, 4n * MIN)]));
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(4) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: true, outcome: "unknown" });
  });

  it("returns reverted for a receipt with status 0, and re-reads", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(5), mined([], "0x0"));
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(5) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "reverted", hash: hash(5) });
    expect(!result.ok && result.state?.ok).toBe(true);
  });

  it("returns pending after confirmTimeoutMs with no receipt, and releases the lock", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(6) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "pending",
      hash: hash(6),
    });
    expect(t.receiptRequests.length).toBeGreaterThan(1);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("returns pending with no receipt request when the wallet's answer is not a transaction hash", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet } = recordingWallet(JUROR, { send: async () => "a-wallet-id" });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "pending" });
    expect(!result.ok && result.hash).toBeUndefined();
    expect(t.receiptRequests).toEqual([]);
  });

  it("keeps the outcome when the re-read after it fails", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(7), mined([stakeSetLog(KL, JUROR, 7n, MIN, 4n * MIN)]));
    t.chain.add({
      chainId: 1,
      to: KL,
      data: calldata("stakeOf(address,uint96)", JUROR, 7n),
      result: words(MIN),
      block: RECEIPT_BLOCK,
    });
    t.flags.failReadsAfterReceipt = true;
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(7) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: true, outcome: "applied", state: { ok: false, error: "read-failed" } });
  });
});

describe("sendStake: checks before any wallet request", () => {
  it("returns the wallet's rejection as a value, releases the lock, and the next send works", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const rejecting = recordingWallet(JUROR, {
      send: async () => {
        throw rejection();
      },
    });
    expect(await sendStake(t.session, t.config, rejecting.wallet, planned)).toEqual({ ok: false, error: "rejected" });
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
    t.receipts.set(hash(8), mined([], "0x0"));
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(8) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "reverted" });
  });

  it("sends nothing when the wallet is on another chain (T27#2)", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, { chainId: async () => 100, send: async () => hash(9) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-chain" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("asks the wallet nothing when its account is not the plan's (C9)", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(OTHER, { send: async () => hash(10) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(log).toEqual([]);
  });

  it("blocks with the fresh check and no wallet request when the contract would refuse now (a fourth court applied since the plan)", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n, 13n] }));
    const planned = await plan(t, 7n, MIN);
    t.chain.spec.applied = [...threeCourts, [13n, MIN]];
    t.chain.refresh();
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(11) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "blocked", check: { ok: false, blockedBy: "cap" } });
    expect(log).toEqual([]);
  });

  it("stops with state-changed and the fresh check when the phase moved since the plan", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.chain.spec.phase = 1;
    t.chain.refresh();
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(12) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "state-changed", check: { ok: true, queued: true } });
    expect(log).toEqual([]);
  });

  it("returns read-failed and sends nothing when the fresh read fails", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.flags.failReads = true;
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(13) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "read-failed" });
    expect(log).toEqual([]);
  });

  it("returns a wallet error that is not a rejection as wallet-error", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet } = recordingWallet(JUROR, {
      send: async () => {
        throw new Error("internal JSON-RPC error");
      },
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wallet-error" });
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("returns wallet-timeout when the wallet never answers, and releases the lock", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet } = recordingWallet(JUROR, { send: () => new Promise(() => {}) });
    const sending = sendStake(t.session, t.config, wallet, planned);
    for (let i = 0; i < 50 && stakeInFlight(t.session, 1, JUROR)?.phase !== "wallet"; i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.clock.fireLong();
    expect(await sending).toEqual({ ok: false, error: "wallet-timeout" });
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("sends when only the phase moved from generating to drawing: the check tells the juror the same", async () => {
    const t = setup(stakingSpec(1, threeCourts, { phase: 1, courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.chain.spec.phase = 2;
    t.chain.refresh();
    t.receipts.set(hash(17), mined([], "0x0"));
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(17) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "reverted" });
  });

  it("refuses a second send for the same chain and account while one is in flight, and shows the step", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    let answer: (value: unknown) => void = () => {};
    const { wallet } = recordingWallet(JUROR, { send: () => new Promise((resolve) => (answer = resolve)) });
    const first = sendStake(t.session, t.config, wallet, planned);
    for (let i = 0; i < 50 && stakeInFlight(t.session, 1, JUROR)?.phase !== "wallet"; i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stakeInFlight(t.session, 1, JUROR.toUpperCase().replace("0X", "0x"))).toMatchObject({
      action: "stake",
      courts: [7n],
      phase: "wallet",
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "in-flight" });
    t.receipts.set(hash(14), mined([], "0x0"));
    answer(hash(14));
    expect(await first).toMatchObject({ ok: false, error: "reverted" });
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("refuses anything that is not a plan", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(15) });
    for (const bad of [
      undefined,
      {},
      { ...planned, value: -1n },
      { ...planned, court: 2n ** 96n },
      { ...planned, chainId: 5 },
      { ...planned, check: { ...planned.check, ok: false } },
    ])
      expect(await sendStake(t.session, t.config, wallet, bad as StakePlan)).toEqual({
        ok: false,
        error: "invalid-plan",
      });
    expect(log).toEqual([]);
  });

  it("resolves invalid-plan, never a rejection, for a plan whose property read throws", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(17) });
    const unreadable = [
      ...(["chainId", "account", "court", "value", "check"] as const).map((key) =>
        Object.defineProperty({ ...planned }, key, { get: throwOnRead }),
      ),
      new Proxy({ ...planned }, { get: throwOnRead }),
    ];
    for (const bad of unreadable)
      expect(await sendStake(t.session, t.config, wallet, bad)).toEqual({ ok: false, error: "invalid-plan" });
    expect(log).toEqual([]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("reads each field of the plan once and sends those values", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(18), mined([], "0x0"));
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(18) });
    const reads = { chainId: 0, account: 0 };
    const readOnce = Object.defineProperties(
      { ...planned },
      {
        chainId: { get: () => (reads.chainId++ === 0 ? planned.chainId : throwOnRead()) },
        account: { get: () => (reads.account++ === 0 ? planned.account : throwOnRead()) },
      },
    );
    expect(await sendStake(t.session, t.config, wallet, readOnce)).toMatchObject({
      ok: false,
      error: "reverted",
      hash: hash(18),
    });
    expect(reads).toEqual({ chainId: 1, account: 1 });
    expect(log[1]).toEqual({
      method: "sendTransaction",
      account: CHECKSUMMED,
      chainId: 1,
      to: KL,
      data: setStakeData(7n, MIN),
    });
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });
});

describe("createStakeSession", () => {
  it("falls back to the default timing for values that are not positive numbers", () => {
    const session = createStakeSession({ timing: { confirmTimeoutMs: -1, pollIntervalMs: Number.NaN } });
    expect(session.timing).toEqual({ walletTimeoutMs: 300_000, confirmTimeoutMs: 600_000, pollIntervalMs: 4_000 });
    expect(session.inFlight.size).toBe(0);
  });
});

describe("sendStake: the sender", () => {
  it("sends from the plan's account written in its checksum form, whatever its letter case in the plan", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(16), mined([], "0x0"));
    const { wallet, log } = recordingWallet(JUROR.toUpperCase().replace("0X", "0x"), { send: async () => hash(16) });
    await sendStake(t.session, t.config, wallet, { ...planned, account: JUROR });
    expect(log[1]).toMatchObject({ method: "sendTransaction", account: CHECKSUMMED });
  });
});

describe("planStake", () => {
  it("has no plan for a blocked request, only its check", async () => {
    const t = setup(stakingSpec(1, [...threeCourts, [13n, MIN]], { courts: [7n] }));
    const read = await readStaking(t.config, 1, JUROR, 7n);
    expect(read.ok && planStake(read.read, 7n, MIN)).toMatchObject({ ok: false, check: { blockedBy: "cap" } });
  });
});

describe("Unstake All: setStake(court, 0) for every listed court, each its own outcome", () => {
  it("sends one request per court in list order, each after a chain check; a rejection never stops the next", async () => {
    const t = setup(stakingSpec(1, threeCourts));
    const read = await readStaking(t.config, 1, JUROR);
    const planned = read.ok ? planUnstakeAll(read.read) : undefined;
    if (!planned?.ok) throw new Error("no plan");
    expect(planned.plan.courts).toEqual([2n, 5n, 9n]);
    t.receipts.set(hash(21), mined([stakeSetLog(KL, JUROR, 5n, 0n, 2n * MIN)]));
    t.receipts.set(hash(22), mined([], "0x0"));
    t.chain.add({
      chainId: 1,
      to: KL,
      data: calldata("stakeOf(address,uint96)", JUROR, 5n),
      result: words(0n),
      block: RECEIPT_BLOCK,
    });
    let sends = 0;
    const { wallet, log } = recordingWallet(JUROR, {
      send: async () => {
        sends++;
        if (sends === 1) throw rejection();
        return hash(19 + sends);
      },
    });
    const result = await sendUnstakeAll(t.session, t.config, wallet, planned.plan);
    expect(result).toMatchObject({
      ok: true,
      courts: [
        { court: 2n, outcome: "rejected" },
        { court: 5n, outcome: "applied", hash: hash(21), blockNumber: RECEIPT_BLOCK },
        { court: 9n, outcome: "reverted", hash: hash(22) },
      ],
      state: { ok: true },
    });
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(2n, 0n) },
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(5n, 0n) },
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(9n, 0n) },
    ]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("carries each court's check: leaving a court whose only stake is queued warns the queued stake applies later", async () => {
    const spec = {
      ...stakingSpec(1, [[2n, MIN]], { courts: [5n] }),
      next: 1091n,
      last: 1091n,
      viewSlots: [3n, 6n, 0n, 0n],
      viewStakes: [
        [2n, MIN],
        [5n, 2n * MIN],
      ] as [bigint, bigint][],
      queue: [[1091n, JUROR, 5n, 2n * MIN]] as StakingSpec["queue"],
    };
    const t = setup(spec);
    const read = await readStaking(t.config, 1, JUROR);
    const planned = read.ok ? planUnstakeAll(read.read) : undefined;
    expect(planned).toMatchObject({
      ok: true,
      plan: {
        courts: [2n, 5n],
        checks: [
          { ok: true, warnings: [] },
          { ok: true, warnings: [{ kind: "overwritten-by-queued", index: 1091n, finalStake: 2n * MIN }] },
        ],
      },
    });
  });

  it("detects each queued unstake by its own item past the queue end read for the plan; a wrong chain at one court never stops the next", async () => {
    const t = setup({ ...stakingSpec(1, threeCourts, { phase: 2 }), next: 1091n, last: 1090n });
    const read = await readStaking(t.config, 1, JUROR);
    const planned = read.ok ? planUnstakeAll(read.read) : undefined;
    if (!planned?.ok) throw new Error("no plan");
    expect(planned.plan.queueEnd).toBe(1090n);
    t.receipts.set(hash(41), mined());
    t.receipts.set(hash(43), mined());
    t.chain.add(
      { chainId: 1, to: KL, data: calldata("lastDelayedSetStake()"), result: words(1092n), block: RECEIPT_BLOCK },
      {
        chainId: 1,
        to: KL,
        data: calldata("delayedSetStakes(uint256)", 1091n),
        result: words(JUROR, 2n, 0n),
        block: RECEIPT_BLOCK,
      },
      {
        chainId: 1,
        to: KL,
        data: calldata("delayedSetStakes(uint256)", 1092n),
        result: words(JUROR, 9n, 0n),
        block: RECEIPT_BLOCK,
      },
    );
    let chainAnswers = 0;
    const { wallet, log } = recordingWallet(JUROR, {
      chainId: async () => (++chainAnswers === 2 ? 100 : 1),
      send: async (data) => (data === setStakeData(2n, 0n) ? hash(41) : hash(43)),
    });
    const result = await sendUnstakeAll(t.session, t.config, wallet, planned.plan);
    expect(result).toMatchObject({
      ok: true,
      courts: [
        { court: 2n, outcome: "queued", queuedIndex: 1091n, hash: hash(41) },
        { court: 5n, outcome: "wrong-chain" },
        { court: 9n, outcome: "queued", queuedIndex: 1092n, hash: hash(43) },
      ],
    });
    expect(log.filter((entry) => entry.method === "sendTransaction")).toHaveLength(2);
  });

  it("is invalid-request for a read it cannot use", () => {
    expect(planUnstakeAll({} as StakingRead)).toEqual({ ok: false, error: "invalid-request" });
  });

  it("has nothing to unstake with an empty list, and refuses anything that is not a plan", async () => {
    const t = setup(stakingSpec(1, []));
    const read = await readStaking(t.config, 1, JUROR);
    expect(read.ok && planUnstakeAll(read.read)).toEqual({ ok: false, error: "nothing-to-unstake" });
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(30) });
    expect(
      await sendUnstakeAll(t.session, t.config, wallet, { courts: [] } as unknown as Parameters<
        typeof sendUnstakeAll
      >[3]),
    ).toEqual({ ok: false, error: "invalid-plan" });
    expect(log).toEqual([]);
  });

  it("resolves invalid-plan, never a rejection, for a plan whose property read throws", async () => {
    const t = setup(stakingSpec(1, threeCourts));
    const read = (await readStaking(t.config, 1, JUROR)) as { ok: true; read: StakingRead };
    const planned = planUnstakeAll(read.read);
    if (!planned.ok) throw new Error("no plan");
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(32) });
    const unreadable = [
      ...(["chainId", "account", "courts", "queueEnd"] as const).map((key) =>
        Object.defineProperty({ ...planned.plan }, key, { get: throwOnRead }),
      ),
      new Proxy({ ...planned.plan }, { get: throwOnRead }),
    ];
    for (const bad of unreadable)
      expect(await sendUnstakeAll(t.session, t.config, wallet, bad)).toEqual({ ok: false, error: "invalid-plan" });
    expect(log).toEqual([]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("reads each field of the plan once and sends to those courts", async () => {
    const t = setup(stakingSpec(1, threeCourts));
    const read = (await readStaking(t.config, 1, JUROR)) as { ok: true; read: StakingRead };
    const planned = planUnstakeAll(read.read);
    if (!planned.ok) throw new Error("no plan");
    const reads = { chainId: 0, courts: 0 };
    const readOnce = Object.defineProperties(
      { ...planned.plan },
      {
        chainId: { get: () => (reads.chainId++ === 0 ? planned.plan.chainId : throwOnRead()) },
        courts: { get: () => (reads.courts++ === 0 ? planned.plan.courts : throwOnRead()) },
      },
    );
    const { wallet, log } = recordingWallet(JUROR, {
      send: async () => {
        throw rejection();
      },
    });
    expect(await sendUnstakeAll(t.session, t.config, wallet, readOnce)).toMatchObject({
      ok: true,
      courts: [
        { court: 2n, outcome: "rejected" },
        { court: 5n, outcome: "rejected" },
        { court: 9n, outcome: "rejected" },
      ],
    });
    expect(reads).toEqual({ chainId: 1, courts: 1 });
    expect(log.filter((entry) => entry.method === "sendTransaction")).toHaveLength(3);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("asks the wallet nothing when its account is not the plan's", async () => {
    const t = setup(stakingSpec(1, threeCourts));
    const read = (await readStaking(t.config, 1, JUROR)) as { ok: true; read: StakingRead };
    const planned = planUnstakeAll(read.read);
    if (!planned.ok) throw new Error("no plan");
    const { wallet, log } = recordingWallet(OTHER, { send: async () => hash(31) });
    expect(await sendUnstakeAll(t.session, t.config, wallet, planned.plan)).toEqual({
      ok: false,
      error: "wrong-account",
    });
    expect(log).toEqual([]);
  });
});
