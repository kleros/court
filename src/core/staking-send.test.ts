// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { readStaking } from "./staking-read.ts";
import {
  baseMoved,
  createStakeSession,
  planStake,
  planUnstakeAll,
  sendStake,
  sendUnstakeAll,
  stakeInFlight,
  watchStakeReceipt,
  WrongAccountError,
  type StakePlan,
  type StakeWatch,
} from "./staking-send.ts";
import type { StakingRead } from "./staking.ts";
import { addresses, calldata, fixtureConfig, words } from "./testing/rpc-fixture.ts";
import {
  E18,
  JUROR,
  OTHER,
  setStakeData,
  stakeSetLog,
  stakingAnswers,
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
  const receiptChains: number[] = [];
  /** eth_blockNumber's answers in order; the last one stays. */
  const flags = { failReads: false, failReadsAfterReceipt: false, blocks: [0x100n] };
  const { config, calls } = fixtureConfig(chain.answers, {
    get blockNumber() {
      return flags.blocks.length > 1 ? flags.blocks.shift() : flags.blocks[0];
    },
    handle: ({ chainId, method, params }) => {
      if (method !== "eth_getTransactionReceipt") return undefined;
      const requested = String(params[0]);
      receiptRequests.push(requested);
      receiptChains.push(chainId);
      const receipt = receipts.get(requested) ?? null;
      if (receipt !== null && flags.failReadsAfterReceipt) flags.failReads = true;
      return receipt;
    },
    failAggregate: () => flags.failReads,
  });
  const clock = fakeClock();
  const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
  return { chain, config, calls, receipts, receiptRequests, receiptChains, flags, session, clock };
}

/** recordingWallet on JUROR that shows OTHER once `moved()` says the user switched accounts in the wallet. */
function walletMovingTo(moved: () => boolean, answers: Parameters<typeof recordingWallet>[1]) {
  const { wallet, log } = recordingWallet(JUROR, answers);
  return {
    wallet: {
      ...wallet,
      get account() {
        return moved() ? OTHER : JUROR;
      },
    },
    log,
  };
}

/** The wallet layer's refusal of a transaction for an account the wallet no longer shows, as the adapter makes it. */
const notShown = () => new WrongAccountError("The wallet does not show the account this transaction is for.");

const mined = (logs: ReturnType<typeof stakeSetLog>[] = [], status = "0x1"): Receipt => ({
  status,
  blockNumber: `0x${RECEIPT_BLOCK.toString(16)}`,
  logs,
});

async function plan(
  setupValue: ReturnType<typeof setup>,
  court: bigint,
  value: bigint,
  options: { base?: boolean } = {},
): Promise<StakePlan> {
  const read = await readStaking(setupValue.config, setupValue.chain.spec.chainId, JUROR, court);
  if (!read.ok) throw new Error("read failed");
  const planned = planStake(read.read, court, value, options);
  if (!planned.ok) throw new Error(`blocked: ${planned.check.blockedBy}`);
  return planned.plan;
}

const threeCourts: [bigint, bigint][] = [
  [2n, MIN],
  [5n, MIN],
  [9n, MIN],
];

describe("sendStake: one setStake with the absolute value, its outcome as a value", () => {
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

  it("returns reverted with the receipt's block, also when the read after it answers from an older block", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    t.receipts.set(hash(5), mined([], "0x0"));
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(5) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "reverted", blockNumber: RECEIPT_BLOCK });
    expect(!result.ok && result.state?.ok && result.state.read.blockNumber).toBe(0x100n);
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

  it("sends nothing when the wallet is on another chain", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, { chainId: async () => 100, send: async () => hash(9) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-chain" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("asks the wallet nothing when its account is not the plan's", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(OTHER, { send: async () => hash(10) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(log).toEqual([]);
  });

  it("sends nothing and answers wrong-account when the wallet's account changes during the fresh read", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const before = t.calls.length;
    // The account moves as soon as the send's own read reaches the node.
    const { wallet, log } = walletMovingTo(() => t.calls.length > before, { send: async () => hash(10) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(t.calls.length).toBeGreaterThan(before);
    expect(log).toEqual([]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it.each([
    [
      "fails",
      "read-failed",
      (t: ReturnType<typeof setup>) => {
        t.flags.failReads = true;
      },
    ],
    [
      "shows a fourth court applied",
      "blocked",
      (t: ReturnType<typeof setup>) => {
        t.chain.spec.applied = [...threeCourts, [13n, MIN]];
        t.chain.refresh();
      },
    ],
    [
      "shows the phase moved",
      "state-changed",
      (t: ReturnType<typeof setup>) => {
        t.chain.spec.phase = 1;
        t.chain.refresh();
      },
    ],
  ])(
    "answers wrong-account, not the read's own answer, when the account changes during a fresh read that %s (alone: %s)",
    async (_, alone, change) => {
      const t = setup(stakingSpec(1, threeCourts, { courts: [7n, 13n] }));
      const planned = await plan(t, 7n, MIN);
      change(t);
      const still = recordingWallet(JUROR, { send: async () => hash(10) });
      expect(await sendStake(t.session, t.config, still.wallet, planned)).toMatchObject({ ok: false, error: alone });
      const before = t.calls.length;
      const { wallet, log } = walletMovingTo(() => t.calls.length > before, { send: async () => hash(10) });
      expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
      expect(log).toEqual([]);
      expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
    },
  );

  it("sends nothing and answers wrong-account when the wallet's account changes while the wallet answers the chain read", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    let moved = false;
    const { wallet, log } = walletMovingTo(() => moved, {
      chainId: async () => {
        moved = true;
        return 1;
      },
      send: async () => hash(10),
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("answers wrong-account, not wrong-chain, when the account changes while the wallet answers on another chain", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    let moved = false;
    const { wallet, log } = walletMovingTo(() => moved, {
      chainId: async () => {
        moved = true;
        return 100;
      },
      send: async () => hash(10),
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("answers wrong-account, not wallet-timeout, when the account changes while the chain read goes unanswered", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    let moved = false;
    const { wallet, log } = walletMovingTo(() => moved, {
      chainId: () => {
        moved = true;
        return new Promise(() => {});
      },
      send: async () => hash(10),
    });
    const sending = sendStake(t.session, t.config, wallet, planned);
    for (let i = 0; i < 50 && !moved; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.clock.fireLong();
    expect(await sending).toEqual({ ok: false, error: "wrong-account" });
    expect(log).toEqual([{ method: "getChainId" }]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
  });

  it("returns an unanswered chain read as wallet-timeout when the wallet's account did not change", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    let asked = false;
    const { wallet, log } = recordingWallet(JUROR, {
      chainId: () => {
        asked = true;
        return new Promise(() => {});
      },
      send: async () => hash(10),
    });
    const sending = sendStake(t.session, t.config, wallet, planned);
    for (let i = 0; i < 50 && !asked; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    t.clock.fireLong();
    expect(await sending).toEqual({ ok: false, error: "wallet-timeout" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("returns a chain read that ends in a wallet error as read-failed, with nothing sent, when the wallet's account did not change", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, {
      chainId: async () => {
        throw new Error("internal JSON-RPC error");
      },
      send: async () => hash(10),
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "read-failed" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("returns a rejected chain read as rejected, with nothing sent, when the wallet's account did not change", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, {
      chainId: async () => {
        throw rejection();
      },
      send: async () => hash(10),
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "rejected" });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("answers wrong-account when the wallet layer refuses the transaction because the wallet does not show its account", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, {
      send: async () => {
        throw notShown();
      },
    });
    expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({ ok: false, error: "wrong-account" });
    expect(log.map(({ method }) => method)).toEqual(["getChainId", "sendTransaction"]);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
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
    expect(await sending).toEqual({ ok: false, error: "wallet-timeout", queueEnd: 1090n });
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

  it("answers wrong-account for every court after the wallet's account changes, with no request for them", async () => {
    const t = setup(stakingSpec(1, threeCourts));
    const read = await readStaking(t.config, 1, JUROR);
    const planned = read.ok ? planUnstakeAll(read.read) : undefined;
    if (!planned?.ok) throw new Error("no plan");
    let moved = false;
    const { wallet, log } = walletMovingTo(() => moved, {
      send: async () => {
        // The user switches accounts while the first request waits, then rejects it.
        moved = true;
        throw rejection();
      },
    });
    const result = await sendUnstakeAll(t.session, t.config, wallet, planned.plan);
    expect(result).toMatchObject({
      ok: true,
      courts: [
        { court: 2n, outcome: "rejected" },
        { court: 5n, outcome: "wrong-account" },
        { court: 9n, outcome: "wrong-account" },
      ],
    });
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(2n, 0n) },
      { method: "getChainId" },
      { method: "getChainId" },
    ]);
  });

  it("answers wrong-account for a court whose transaction the wallet layer refuses because the wallet does not show its account", async () => {
    const t = setup(stakingSpec(1, threeCourts));
    const read = await readStaking(t.config, 1, JUROR);
    const planned = read.ok ? planUnstakeAll(read.read) : undefined;
    if (!planned?.ok) throw new Error("no plan");
    let sends = 0;
    const { wallet } = recordingWallet(JUROR, {
      send: async () => {
        sends++;
        if (sends === 1) throw notShown();
        throw new Error("internal JSON-RPC error");
      },
    });
    const result = await sendUnstakeAll(t.session, t.config, wallet, planned.plan);
    expect(result).toMatchObject({
      ok: true,
      courts: [
        { court: 2n, outcome: "wrong-account" },
        { court: 5n, outcome: "wallet-error" },
        { court: 9n, outcome: "wallet-error" },
      ],
    });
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

/** Lets pending promise work run until `done` holds (at most 200 macrotasks). */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** An unrelated request queued for another account and court: the queue end moves, the juror's check does not. */
function queueOther(t: ReturnType<typeof setup>): void {
  t.chain.spec.last += 1n;
  t.chain.spec.queue = [...t.chain.spec.queue, [t.chain.spec.last, OTHER, 3n, MIN]];
  t.chain.refresh();
}

/** The court's stake moved to `stake` (applied and ExtraViews alike, totals kept in step). */
function moveStake(t: ReturnType<typeof setup>, court: bigint, stake: bigint): void {
  const set = (list: [bigint, bigint][]) =>
    list.map(([id, value]): [bigint, bigint] => [id, id === court ? stake : value]);
  t.chain.spec.applied = set(t.chain.spec.applied);
  t.chain.spec.viewStakes = set(t.chain.spec.viewStakes);
  t.chain.spec.viewStaked = t.chain.spec.viewStakes.reduce((sum, [, value]) => sum + value, 0n);
  t.chain.refresh();
}

const sends = (log: { method: string }[]) => log.filter((entry) => entry.method === "sendTransaction");

describe("sendStake: the queue end on the results a late outcome is read from (the press's fresh read)", () => {
  it("carries the fresh read's queue end on the wallet-timeout of a transaction request, not the plan's", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    queueOther(t);
    const { wallet, log } = recordingWallet(JUROR, { send: () => new Promise(() => {}) });
    const sending = sendStake(t.session, t.config, wallet, planned);
    await until(() => sends(log).length === 1);
    t.clock.fireLong();
    expect(await sending).toEqual({ ok: false, error: "wallet-timeout", queueEnd: 1091n });
  });

  it("carries no queue end when the wallet left the chain read unanswered: no transaction was asked for", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    const { wallet, log } = recordingWallet(JUROR, { chainId: () => new Promise(() => {}) });
    const sending = sendStake(t.session, t.config, wallet, planned);
    await until(() => log.length === 1);
    t.clock.fireLong();
    expect(await sending).toEqual({ ok: false, error: "wallet-timeout" });
    expect(sends(log)).toEqual([]);
  });

  it("carries the fresh read's queue end on a pending with a hash, and none on a pending without one", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const planned = await plan(t, 7n, MIN);
    queueOther(t);
    const { wallet } = recordingWallet(JUROR, { send: async () => hash(41) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "pending",
      hash: hash(41),
      queueEnd: 1091n,
      state: { ok: true },
    });
    const hashless = recordingWallet(JUROR, { send: async () => "a-wallet-id" });
    const result = await sendStake(t.session, t.config, hashless.wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "pending" });
    expect(!result.ok && result.queueEnd).toBeUndefined();
  });
});

describe("watchStakeReceipt: a stake send's outcome after the send returned, without the lock", () => {
  const watchOf = (overrides: Partial<StakeWatch> = {}): StakeWatch => ({
    chainId: 1,
    hash: hash(50),
    account: JUROR,
    court: 7n,
    value: MIN,
    queueEnd: 1090n,
    after: "wallet-timeout",
    ...overrides,
  });

  it("reads the outcome as the send does: applied, queued past the queue end, unknown with the receipt, reverted", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    t.receipts.set(hash(51), mined([stakeSetLog(KL, JUROR, 7n, MIN, 4n * MIN)]));
    t.receipts.set(hash(52), mined());
    t.receipts.set(hash(53), mined());
    t.receipts.set(hash(54), mined([], "0x0"));
    t.chain.add(
      {
        chainId: 1,
        to: KL,
        data: calldata("stakeOf(address,uint96)", JUROR, 7n),
        result: words(MIN),
        block: RECEIPT_BLOCK,
      },
      { chainId: 1, to: KL, data: calldata("lastDelayedSetStake()"), result: words(1092n), block: RECEIPT_BLOCK },
      {
        chainId: 1,
        to: KL,
        data: calldata("delayedSetStakes(uint256)", 1091n),
        result: words(JUROR, 7n, MIN),
        block: RECEIPT_BLOCK,
      },
      {
        chainId: 1,
        to: KL,
        data: calldata("delayedSetStakes(uint256)", 1092n),
        result: words(OTHER, 7n, MIN),
        block: RECEIPT_BLOCK,
      },
    );
    expect(await watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(51) }))).toEqual({
      ok: true,
      outcome: "applied",
      blockNumber: RECEIPT_BLOCK,
    });
    expect(await watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(52) }))).toEqual({
      ok: true,
      outcome: "queued",
      blockNumber: RECEIPT_BLOCK,
      queuedIndex: 1091n,
    });
    // The juror's own item at 1091 is at the queue end this time: an earlier request, not this one.
    expect(await watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(53), queueEnd: 1091n }))).toMatchObject({
      ok: true,
      outcome: "unknown",
      receipt: { blockNumber: RECEIPT_BLOCK },
    });
    expect(await watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(54) }))).toEqual({
      ok: false,
      error: "reverted",
      blockNumber: RECEIPT_BLOCK,
    });
  });

  it("after a wallet-timeout, polls as the send does and ends pending after confirmTimeoutMs", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    expect(await watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(55) }))).toEqual({
      ok: false,
      error: "pending",
    });
    expect(t.clock.elapsed()).toBe(20_000);
  });

  it("reads the receipt on the send's chain only, after a wallet-timeout and after a pending", async () => {
    const t = setup(stakingSpec(100, threeCourts, { courts: [7n] }));
    const kl100 = addresses[100].klerosLiquid;
    t.receipts.set(hash(56), mined([stakeSetLog(kl100, JUROR, 7n, MIN, 4n * MIN)]));
    t.chain.add({
      chainId: 100,
      to: kl100,
      data: calldata("stakeOf(address,uint96)", JUROR, 7n),
      result: words(MIN),
      block: RECEIPT_BLOCK,
    });
    expect(await watchStakeReceipt(t.session, t.config, watchOf({ chainId: 100, hash: hash(56) }))).toMatchObject({
      ok: true,
      outcome: "applied",
    });
    const late = watchStakeReceipt(t.session, t.config, watchOf({ chainId: 100, hash: hash(56), after: "pending" }));
    t.clock.fireLong();
    expect(await late).toMatchObject({ ok: true, outcome: "applied" });
    expect(t.receiptChains).toEqual([100, 100]);
    expect(t.calls.every((call) => call.chainId === 100)).toBe(true);
  });

  it("after a pending, asks at most once a minute with no deadline: 60 requests in an hour, still watching, then the late success", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    t.chain.add({
      chainId: 1,
      to: KL,
      data: calldata("stakeOf(address,uint96)", JUROR, 7n),
      result: words(MIN),
      block: RECEIPT_BLOCK,
    });
    let settled = false;
    const watching = watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(57), after: "pending" })).finally(
      () => (settled = true),
    );
    await until(() => false);
    expect(t.receiptRequests).toEqual([]);
    for (let minute = 1; minute <= 60; minute++) {
      t.clock.fireLong();
      await until(() => t.receiptRequests.length === minute);
      expect(t.receiptRequests).toHaveLength(minute);
    }
    expect(t.clock.elapsed()).toBe(3_600_000);
    expect(settled).toBe(false);
    t.receipts.set(hash(57), mined([stakeSetLog(KL, JUROR, 7n, MIN, 4n * MIN)]));
    t.clock.fireLong();
    expect(await watching).toEqual({ ok: true, outcome: "applied", blockNumber: RECEIPT_BLOCK });
    expect(t.receiptRequests).toHaveLength(61);
  });

  it("after a pending, gives the late revert when it lands", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const watching = watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(58), after: "pending" }));
    for (let minute = 1; minute <= 3; minute++) {
      t.clock.fireLong();
      await until(() => t.receiptRequests.length === minute);
    }
    t.receipts.set(hash(58), mined([], "0x0"));
    t.clock.fireLong();
    expect(await watching).toEqual({ ok: false, error: "reverted", blockNumber: RECEIPT_BLOCK });
  });

  it("holds no lock: a new send for the chain and account goes out while an old one is watched, and the old one still gets its receipt", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    const watching = watchStakeReceipt(t.session, t.config, watchOf({ hash: hash(59), after: "pending" }));
    await until(() => false);
    expect(stakeInFlight(t.session, 1, JUROR)).toBeUndefined();
    const planned = await plan(t, 7n, 2n * MIN);
    t.receipts.set(hash(60), mined([], "0x0"));
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(60) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "reverted" });
    expect(sends(log)).toHaveLength(1);
    t.receipts.set(hash(59), mined([], "0x0"));
    t.clock.fireLong();
    expect(await watching).toEqual({ ok: false, error: "reverted", blockNumber: RECEIPT_BLOCK });
  });

  it("refuses anything that is not a watch, and never rejects", async () => {
    const t = setup(stakingSpec(1, threeCourts, { courts: [7n] }));
    for (const bad of [
      null,
      {},
      watchOf({ hash: "0x12" as Hex }),
      watchOf({ queueEnd: -1n }),
      { ...watchOf(), after: "later" },
    ])
      expect(await watchStakeReceipt(t.session, t.config, bad as StakeWatch)).toEqual({
        ok: false,
        error: "invalid-watch",
      });
    expect(t.receiptRequests).toEqual([]);
  });
});

/** The first two of threeCourts, and court 7 applied at MIN. */
const withSeven = (): [bigint, bigint][] => [...threeCourts.slice(0, 2), [7n, MIN]];

describe("sendStake: a plan with a base is refused when the court's stake moved since its read (state-changed)", () => {
  it("refuses a moved stake with the check otherwise equal: zero requests, the fresh read as its state", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const planned = await plan(t, 7n, 3n * MIN, { base: true });
    expect([planned.base, planned.block]).toEqual([MIN, 0x100n]);
    moveStake(t, 7n, 2n * MIN);
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(61) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "state-changed", check: planned.check });
    expect(!result.ok && result.state?.ok && result.state.read.courts.find((c) => c.court === 7n)?.view).toBe(2n * MIN);
    expect(log).toEqual([]);
  });

  it("sends setStake(court, value) once when the stake and the check are equal, also when another court's stake moved", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const planned = await plan(t, 7n, 3n * MIN, { base: true });
    moveStake(t, 2n, 2n * MIN);
    t.receipts.set(hash(62), mined([], "0x0"));
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(62) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "reverted" });
    expect(sends(log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(7n, 3n * MIN) },
    ]);
  });

  it("refuses a moved stake whose fresh check changed but passes (state-changed), and one now blocked (blocked)", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const planned = await plan(t, 7n, 3n * MIN, { base: true });
    moveStake(t, 7n, 2n * MIN);
    t.chain.spec.phase = 1;
    t.chain.refresh();
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(63) });
    const changed = await sendStake(t.session, t.config, wallet, planned);
    expect(changed).toMatchObject({ ok: false, error: "state-changed", check: { ok: true, queued: true } });
    expect(!changed.ok && changed.state?.ok).toBe(true);
    t.chain.spec.phase = 0;
    t.chain.spec.balance = 0n;
    t.chain.refresh();
    const blocked = await sendStake(t.session, t.config, wallet, planned);
    expect(blocked).toMatchObject({ ok: false, error: "blocked", check: { ok: false } });
    expect(!blocked.ok && blocked.state?.ok).toBe(true);
    expect(log).toEqual([]);
  });

  it("never refuses Unstake All's 0 for a moved stake, while a typed exit to 0 on the old stake is refused", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const unstakeAll = await plan(t, 7n, 0n);
    const typedExit = await plan(t, 7n, 0n, { base: true });
    expect(unstakeAll.base).toBeUndefined();
    moveStake(t, 7n, 2n * MIN);
    const exit = recordingWallet(JUROR, { send: async () => hash(64) });
    expect(await sendStake(t.session, t.config, exit.wallet, typedExit)).toMatchObject({
      ok: false,
      error: "state-changed",
    });
    expect(exit.log).toEqual([]);
    t.receipts.set(hash(65), mined([], "0x0"));
    const all = recordingWallet(JUROR, { send: async () => hash(65) });
    expect(await sendStake(t.session, t.config, all.wallet, unstakeAll)).toMatchObject({
      ok: false,
      error: "reverted",
    });
    expect(sends(all.log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(7n, 0n) },
    ]);
  });

  it("reads again while the fresh read is older than the plan's, so a node behind never refuses a right press", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    t.flags.blocks = [0x105n];
    const planned = await plan(t, 7n, 3n * MIN, { base: true });
    // A node one block behind, before the stake the window shows was set: 2 MIN there.
    const views = addresses[1].klerosLiquidExtraViews;
    t.chain.add(
      {
        chainId: 1,
        to: views,
        data: calldata("stakeOf(address,uint96)", JUROR, 7n),
        result: words(2n * MIN),
        block: 0x104n,
      },
      {
        chainId: 1,
        to: KL,
        data: calldata("stakeOf(address,uint96)", JUROR, 7n),
        result: words(2n * MIN),
        block: 0x104n,
      },
    );
    t.flags.blocks = [0x104n, 0x104n, 0x105n];
    t.receipts.set(hash(66), mined([], "0x0"));
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(66) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "reverted" });
    expect(sends(log)).toHaveLength(1);
  });

  /** Court 7's queued raise to 3 MIN, not run yet: its applied stake stays MIN. */
  function queuedRaise(t: ReturnType<typeof setup>) {
    t.chain.spec.viewStakes = t.chain.spec.viewStakes.map(([court, stake]) => [court, court === 7n ? 3n * MIN : stake]);
    t.chain.spec.viewStaked += 2n * MIN;
    t.chain.spec.last = 1091n;
    t.chain.spec.queue = [[1091n, JUROR, 7n, 3n * MIN]];
    t.chain.refresh();
  }

  it("carries the applied stake while staking is open and the queue-inclusive one while it is paused", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    queuedRaise(t);
    expect((await plan(t, 7n, 2n * MIN, { base: true })).base).toBe(MIN);
    t.chain.spec.phase = 1;
    t.chain.refresh();
    expect((await plan(t, 7n, 2n * MIN, { base: true })).base).toBe(3n * MIN);
  });

  it("refuses a plan made while staking is open when the applied stake moved and the queue-inclusive one did not", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    queuedRaise(t);
    const planned = await plan(t, 7n, 2n * MIN, { base: true });
    t.chain.spec.applied = t.chain.spec.applied.map(([court, stake]) => [court, court === 7n ? 2n * MIN : stake]);
    t.chain.refresh();
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(69) });
    expect(await sendStake(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "state-changed",
      check: planned.check,
    });
    expect(log).toEqual([]);
  });

  it("refuses a plan made while paused when staking opened and the queue ran: the stake it counts from is equal", async () => {
    const t = setup(stakingSpec(1, withSeven(), { phase: 2 }));
    queuedRaise(t);
    const planned = await plan(t, 7n, 2n * MIN, { base: true });
    expect(planned.base).toBe(3n * MIN);
    // Staking opens and the queue runs: the applied stake is now the 3 MIN the plan counted from.
    t.chain.spec.phase = 0;
    t.chain.spec.applied = t.chain.spec.applied.map(([court, stake]) => [court, court === 7n ? 3n * MIN : stake]);
    t.chain.spec.next = 1092n;
    t.chain.spec.queue = [];
    t.chain.refresh();
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(70) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "state-changed", check: { ok: true, queued: false } });
    // The stake it counts from did not move; the check's queued flag refuses the press.
    expect(!result.ok && result.state?.ok && baseMoved(planned, result.state.read)).toBe(false);
    expect(log).toEqual([]);
  });

  it("refuses a plan made while staking is open when staking paused with nothing queued: the stake it counts from is equal", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const planned = await plan(t, 7n, 2n * MIN, { base: true });
    t.chain.spec.phase = 1;
    t.chain.refresh();
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(71) });
    const result = await sendStake(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({ ok: false, error: "state-changed", check: { ok: true, queued: true } });
    expect(!result.ok && result.state?.ok && baseMoved(planned, result.state.read)).toBe(false);
    expect(log).toEqual([]);
  });

  it("is no plan when the base or the block it carries is not one", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const planned = await plan(t, 7n, 3n * MIN, { base: true });
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(68) });
    const carried = [
      { base: null },
      { base: {} },
      { base: -1n },
      { base: "1" },
      { base: { stake: MIN, block: 1n } },
      { block: null },
      { block: -1n },
      { block: "1" },
    ];
    for (const fields of carried)
      expect(await sendStake(t.session, t.config, wallet, { ...planned, ...fields } as unknown as StakePlan)).toEqual({
        ok: false,
        error: "invalid-plan",
      });
    expect(log).toEqual([]);
  });
});

describe("baseMoved: whether the stake a typed change counts from moved", () => {
  async function readNow(t: ReturnType<typeof setup>): Promise<StakingRead> {
    const read = await readStaking(t.config, 1, JUROR, 7n);
    if (!read.ok) throw new Error("read failed");
    return read.read;
  }

  it("holds when the stake it counts from moved, and not when only staking opened or paused", async () => {
    const t = setup(stakingSpec(1, withSeven()));
    const open = await plan(t, 7n, 2n * MIN, { base: true });
    expect(baseMoved(open, await readNow(t))).toBe(false);
    // Paused with nothing queued: the queue-inclusive stake is the same MIN.
    t.chain.spec.phase = 1;
    t.chain.refresh();
    expect(baseMoved(open, await readNow(t))).toBe(false);
    const paused = await plan(t, 7n, 2n * MIN, { base: true });
    t.chain.spec.phase = 0;
    t.chain.refresh();
    expect(baseMoved(paused, await readNow(t))).toBe(false);
    moveStake(t, 7n, 2n * MIN);
    expect(baseMoved(open, await readNow(t))).toBe(true);
    t.chain.spec.phase = 1;
    t.chain.refresh();
    expect(baseMoved(paused, await readNow(t))).toBe(true);
  });

  it("does not hold from generating to drawing, for a plan without a base, or for a read without the court", async () => {
    const t = setup(stakingSpec(1, withSeven(), { phase: 1 }));
    const generating = await plan(t, 7n, 2n * MIN, { base: true });
    t.chain.spec.phase = 2;
    t.chain.refresh();
    const drawing = await readNow(t);
    expect(baseMoved(generating, drawing)).toBe(false);
    moveStake(t, 7n, 2n * MIN);
    expect(baseMoved(await plan(t, 7n, 0n), await readNow(t))).toBe(false);
    expect(baseMoved(generating, { ...drawing, courts: drawing.courts.filter((entry) => entry.court !== 7n) })).toBe(
      false,
    );
  });
});

describe("sendStake: every plan is compared only on a read at least as new as the one it was made from", () => {
  it("reads again for Unstake All's 0 too, so an older phase on a node behind never refuses it", async () => {
    // The plan is made at 0x105 in a paused phase; the node one block behind still answers the staking phase.
    const t = setup(stakingSpec(1, threeCourts, { phase: 1 }));
    t.flags.blocks = [0x105n];
    const unstakeAll = await plan(t, 5n, 0n);
    expect(unstakeAll.base).toBeUndefined();
    t.chain.add(...stakingAnswers({ ...t.chain.spec, phase: 0 }).map((answer) => ({ ...answer, block: 0x104n })));
    t.flags.blocks = [0x104n, 0x105n];
    t.receipts.set(hash(69), mined([], "0x0"));
    const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(69) });
    expect(await sendStake(t.session, t.config, wallet, unstakeAll)).toMatchObject({ ok: false, error: "reverted" });
    expect(sends(log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 1, to: KL, data: setStakeData(5n, 0n) },
    ]);
  });

  it("sends nothing for a typed stake or Unstake All's 0 when every read stays older than the plan's (read-failed)", async () => {
    const presses = [
      { spec: stakingSpec(1, withSeven()), court: 7n, value: 3n * MIN, options: { base: true } },
      { spec: stakingSpec(1, threeCourts), court: 5n, value: 0n, options: {} },
    ];
    for (const { spec, court, value, options } of presses) {
      const t = setup(spec);
      t.flags.blocks = [0x105n];
      const planned = await plan(t, court, value, options);
      t.flags.blocks = [0x104n];
      const { wallet, log } = recordingWallet(JUROR, { send: async () => hash(67) });
      expect(await sendStake(t.session, t.config, wallet, planned)).toEqual({
        ok: false,
        error: "read-failed",
        state: { ok: false, error: "read-failed" },
      });
      expect(log).toEqual([]);
    }
  });
});
