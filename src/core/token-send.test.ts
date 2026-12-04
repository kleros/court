// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { planBuyPnk, readBuyPnkQuote, sendBuyPnk } from "./buy-pnk.ts";
import { readStaking } from "./staking-read.ts";
import {
  createStakeSession,
  planStake,
  sendStake,
  sendUnstakeAll,
  stakeInFlight,
  type StakePlan,
  type UnstakeAllPlan,
} from "./staking-send.ts";
import {
  planConvert,
  planDeposit,
  sendConvert,
  sendDeposit,
  tokenInFlight,
  type ConvertPlan,
  type DepositPlan,
} from "./token-send.ts";
import { readTokens, type GnosisTokens } from "./tokens.ts";
import { addresses, fixtureConfig } from "./testing/rpc-fixture.ts";
import { stakingChain, stakingSpec } from "./testing/staking-fixture.ts";
import {
  approveData,
  buyAnswers,
  depositData,
  E18,
  gnosisAnswers,
  gnosisChain,
  gnosisSpec,
  MAX_UINT256,
  swapData,
  WETH,
  withdrawData,
  type GnosisSpec,
} from "./testing/token-fixture.ts";
import { fakeClock, recordingWallet, rejection } from "./testing/vote-fixture.ts";

const ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const CHECKSUMMED = "0x00000000000000000000000000000000000A11cE";
const XPNK = addresses[100].rawPinakion;
const STPNK = addresses[100].pinakion;
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const APPROVE = "0x095ea7b3";
const DEPOSIT = "0xb6b55f25";
const WITHDRAW = "0x2e1a7d4d";

type Receipt = { status: string; blockNumber: string; logs: [] } | null;

/**
 * A Gnosis chain whose state the sends change: an approve sets the allowance, a deposit moves xPNK to stPNK, a withdraw
 * moves stPNK back; each mined with `status` (default 1) unless `unmined` holds the selector.
 */
function setup(spec: GnosisSpec) {
  const chain = gnosisChain(spec);
  const receipts = new Map<string, Receipt>();
  const flags = { failReads: false };
  const { config, calls } = fixtureConfig(chain.answers, {
    handle: ({ method, params }) =>
      method === "eth_getTransactionReceipt" ? (receipts.get(String(params[0])) ?? null) : undefined,
    failAggregate: () => flags.failReads,
  });
  const clock = fakeClock();
  const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
  let sent = 0;
  const status: Record<string, string> = {};
  const unmined = new Set<string>();
  /** The wallet's answer to a transaction: apply its effect when it is mined with status 1. */
  const send = async (data: Hex) => {
    const id = hash(++sent);
    const selector = data.slice(0, 10);
    const amount = BigInt(`0x${data.slice(-64)}`);
    if (unmined.has(selector)) return id;
    const result = status[selector] ?? "0x1";
    receipts.set(id, { status: result, blockNumber: "0x101", logs: [] });
    if (result === "0x1") {
      if (selector === APPROVE) spec.allowance = amount;
      if (selector === DEPOSIT) {
        spec.xPnk -= amount;
        spec.stPnk += amount;
        spec.allowance -= amount;
      }
      if (selector === WITHDRAW) {
        spec.stPnk -= amount;
        spec.xPnk += amount;
      }
      chain.refresh();
    }
    return id;
  };
  return { chain, config, calls, receipts, flags, session, clock, send, status, unmined };
}

async function read(t: ReturnType<typeof setup>): Promise<GnosisTokens> {
  const result = await readTokens(t.config, 100, ACCOUNT);
  if (!result.ok || result.read.chainId !== 100) throw new Error("read failed");
  return result.read;
}

async function depositPlan(t: ReturnType<typeof setup>): Promise<DepositPlan> {
  const planned = planDeposit(await read(t));
  if (!planned.ok) throw new Error(planned.error);
  return planned.plan;
}

const sends = (log: ReturnType<typeof recordingWallet>["log"]) => log.filter((entry) => entry.method !== "getChainId");

describe("planDeposit (C13, D-49)", () => {
  it("plans the whole xPNK balance, 1 wei included, with an approve when the allowance is below it", async () => {
    const t = setup(gnosisSpec({ xPnk: 1n }));
    expect(planDeposit(await read(t))).toEqual({
      ok: true,
      plan: { chainId: 100, account: CHECKSUMMED, amount: 1n, approve: true },
    });
  });
  it("plans no approve when the allowance covers the balance", async () => {
    const t = setup(gnosisSpec({ xPnk: 6216n * E18, allowance: 6216n * E18 }));
    expect(planDeposit(await read(t))).toMatchObject({ ok: true, plan: { amount: 6216n * E18, approve: false } });
  });
  it("has nothing to deposit with no xPNK", async () => {
    const t = setup(gnosisSpec({ stPnk: E18 }));
    expect(planDeposit(await read(t))).toEqual({ ok: false, error: "nothing-to-deposit" });
  });
  it("is invalid-request for anything that is not a Gnosis read", () => {
    for (const value of [undefined, {}, { chainId: 1, account: CHECKSUMMED, balances: { PNK: 1n } }])
      expect(planDeposit(value as unknown as GnosisTokens)).toEqual({ ok: false, error: "invalid-request" });
  });
});

describe("sendDeposit: exact approve, then deposit, each request after a chain check (C13, T27#2)", () => {
  it("approves exactly the amount to stPNK, waits for its receipt, then deposits the amount; then re-reads", async () => {
    const amount = 1344n * E18;
    const t = setup(gnosisSpec({ xPnk: amount }));
    const planned = await depositPlan(t);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    const result = await sendDeposit(t.session, t.config, wallet, planned);
    expect(result).toMatchObject({
      ok: true,
      steps: [
        { step: "approve", outcome: "confirmed", hash: hash(1), blockNumber: 0x101n },
        { step: "deposit", outcome: "confirmed", hash: hash(2), blockNumber: 0x101n },
      ],
      state: { ok: true, read: { balances: { xPNK: 0n, stPNK: amount }, allowance: 0n } },
    });
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: XPNK, data: approveData(STPNK, amount) },
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: STPNK, data: depositData(amount) },
    ]);
    expect(tokenInFlight(t.session, 100, ACCOUNT)).toBeUndefined();
  });

  it("skips the approve when the fresh allowance covers the amount, even an unlimited one", async () => {
    for (const allowance of [5n, MAX_UINT256]) {
      const t = setup(gnosisSpec({ xPnk: 5n, allowance }));
      const planned = await depositPlan(t);
      const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
      expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
        ok: true,
        steps: [
          { step: "approve", outcome: "skipped" },
          { step: "deposit", outcome: "confirmed" },
        ],
      });
      expect(sends(log)).toEqual([
        { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: STPNK, data: depositData(5n) },
      ]);
    }
  });

  it("after a refused deposit, the retry sends only the deposit (the approve already landed)", async () => {
    const t = setup(gnosisSpec({ xPnk: 9n }));
    const planned = await depositPlan(t);
    let refuse = true;
    const { wallet, log } = recordingWallet(ACCOUNT, {
      chainId: async () => 100,
      send: async (data) => {
        if (data.startsWith(DEPOSIT) && refuse) throw rejection();
        return t.send(data);
      },
    });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "rejected",
      steps: [
        { step: "approve", outcome: "confirmed" },
        { step: "deposit", outcome: "rejected" },
      ],
      state: { ok: true, read: { allowance: 9n, balances: { xPNK: 9n } } },
    });
    refuse = false;
    log.length = 0;
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: true,
      steps: [
        { step: "approve", outcome: "skipped" },
        { step: "deposit", outcome: "confirmed" },
      ],
    });
    expect(sends(log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: STPNK, data: depositData(9n) },
    ]);
  });

  it("sends nothing when the fresh xPNK balance is below the planned amount (state-changed)", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    t.chain.spec.xPnk = 9n;
    t.chain.refresh();
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "state-changed",
      steps: [],
      state: { ok: true, read: { balances: { xPNK: 9n } } },
    });
    expect(log).toEqual([]);
  });

  it("deposits the planned amount when the fresh balance grew above it", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    t.chain.spec.xPnk = 15n;
    t.chain.refresh();
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({ ok: true });
    expect(sends(log).map((entry) => entry.method === "sendTransaction" && entry.data)).toEqual([
      approveData(STPNK, 10n),
      depositData(10n),
    ]);
  });

  it("sends nothing when the wallet is on another chain", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 1, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "wrong-chain",
      steps: [{ step: "approve", outcome: "wrong-chain" }],
    });
    expect(sends(log)).toEqual([]);
  });

  it("checks the chain again right before the deposit request: a wallet that left Gnosis after the approve gets no deposit request", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    let chainId = 100;
    const { wallet, log } = recordingWallet(ACCOUNT, {
      chainId: async () => chainId,
      send: async (data) => {
        const id = await t.send(data);
        chainId = 1;
        return id;
      },
    });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "wrong-chain",
      steps: [
        { step: "approve", outcome: "confirmed" },
        { step: "deposit", outcome: "wrong-chain" },
      ],
    });
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: XPNK, data: approveData(STPNK, 10n) },
      { method: "getChainId" },
    ]);
  });

  it("stops after an approve with status 0 (reverted): no deposit request", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    t.status[APPROVE] = "0x0";
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "reverted",
      steps: [{ step: "approve", outcome: "reverted", hash: hash(1) }],
    });
    expect(sends(log)).toHaveLength(1);
  });

  it("stops at pending when the approve has no receipt within confirmTimeoutMs: no deposit request", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    t.unmined.add(APPROVE);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "pending",
      steps: [{ step: "approve", outcome: "pending", hash: hash(1) }],
    });
    expect(sends(log)).toHaveLength(1);
    expect(tokenInFlight(t.session, 100, ACCOUNT)).toBeUndefined();
  });

  it("re-reads right before the deposit request: a balance or allowance below the amount after the approve sends no deposit", async () => {
    for (const change of ["balance", "allowance"] as const) {
      const t = setup(gnosisSpec({ xPnk: 10n }));
      const planned = await depositPlan(t);
      const { wallet, log } = recordingWallet(ACCOUNT, {
        chainId: async () => 100,
        send: async (data) => {
          const id = await t.send(data);
          if (change === "balance") t.chain.spec.xPnk = 9n;
          else t.chain.spec.allowance = 9n;
          t.chain.refresh();
          return id;
        },
      });
      expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
        ok: false,
        error: "state-changed",
        steps: [{ step: "approve", outcome: "confirmed" }],
      });
      expect(sends(log)).toEqual([
        { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: XPNK, data: approveData(STPNK, 10n) },
      ]);
    }
  });

  it("returns a deposit with status 0 as reverted, with the re-read", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n, allowance: 10n }));
    const planned = await depositPlan(t);
    t.status[DEPOSIT] = "0x0";
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "reverted",
      steps: [{ outcome: "skipped" }, { step: "deposit", outcome: "reverted" }],
      state: { ok: true, read: { balances: { xPNK: 10n } } },
    });
  });

  it("returns an odd receipt status as unknown with the receipt", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n, allowance: 10n }));
    const planned = await depositPlan(t);
    t.status[DEPOSIT] = "0x2";
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "unknown",
      steps: [{ outcome: "skipped" }, { step: "deposit", outcome: "unknown", receipt: { status: "0x2" } }],
    });
  });

  it("is wrong-account when the wallet's account is not the plan's, with no request", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    const { wallet, log } = recordingWallet("0x00000000000000000000000000000000000b0b00", { send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toEqual({
      ok: false,
      error: "wrong-account",
      steps: [],
    });
    expect(log).toEqual([]);
  });

  it("is read-failed when the fresh read fails, with no request", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const planned = await depositPlan(t);
    t.flags.failReads = true;
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toMatchObject({ ok: false, error: "read-failed" });
    expect(log).toEqual([]);
  });

  it("is invalid-plan for anything that is not a deposit plan, or a plan whose fields throw", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n }));
    const { wallet } = recordingWallet(ACCOUNT, { send: t.send });
    const throwing = {
      get chainId(): never {
        throw new Error("read");
      },
    };
    for (const value of [
      undefined,
      throwing,
      { chainId: 1, account: CHECKSUMMED, amount: 1n, approve: true },
      { chainId: 100, account: CHECKSUMMED, amount: 0n, approve: true },
      { chainId: 100, account: CHECKSUMMED, amount: MAX_UINT256 + 1n, approve: true },
    ])
      expect(await sendDeposit(t.session, t.config, wallet, value as unknown as DepositPlan)).toEqual({
        ok: false,
        error: "invalid-plan",
        steps: [],
      });
  });
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("C14: one lock per chain and account for every staking and token send", () => {
  it("while a deposit waits for the wallet, a second deposit, a Convert, a stake and Unstake All on the same chain and account are in-flight, with no wallet call; then the Convert sends", async () => {
    const t = setup(gnosisSpec({ xPnk: 10n, stPnk: 5n }));
    const planned = await depositPlan(t);
    let answer: (value: Hex) => void = () => {};
    const { wallet, log } = recordingWallet(ACCOUNT, {
      chainId: async () => 100,
      send: (data) =>
        data.startsWith(APPROVE)
          ? new Promise<Hex>((resolve) => {
              answer = (value) => resolve(value);
            })
          : t.send(data),
    });
    const first = sendDeposit(t.session, t.config, wallet, planned);
    for (let i = 0; i < 50 && stakeInFlight(t.session, 100, ACCOUNT)?.phase !== "wallet"; i++) await tick();
    const held = log.length;
    const convert = planConvert(await read(t), 5n);
    if (!convert.ok) throw new Error("plan");
    // Plans with the account in lowercase: the lock is the account's, whatever its casing.
    const stake = { chainId: 100, account: ACCOUNT, court: 7n, value: 1000n * E18, check: { ok: true } };
    const unstakeAll = { chainId: 100, account: ACCOUNT, courts: [2n], checks: [], queueEnd: 0n };
    expect(await sendDeposit(t.session, t.config, wallet, planned)).toEqual({
      ok: false,
      error: "in-flight",
      steps: [],
    });
    expect(await sendConvert(t.session, t.config, wallet, convert.plan)).toEqual({
      ok: false,
      error: "in-flight",
      steps: [],
    });
    expect(await sendStake(t.session, t.config, wallet, stake as unknown as StakePlan)).toEqual({
      ok: false,
      error: "in-flight",
    });
    expect(await sendUnstakeAll(t.session, t.config, wallet, unstakeAll as unknown as UnstakeAllPlan)).toEqual({
      ok: false,
      error: "in-flight",
    });
    expect(log).toHaveLength(held);
    expect(stakeInFlight(t.session, 100, CHECKSUMMED)).toMatchObject({ action: "deposit", phase: "wallet" });
    expect(tokenInFlight(t.session, 100, ACCOUNT)).toMatchObject({ action: "deposit", phase: "wallet" });
    answer(await t.send(approveData(STPNK, 10n)));
    expect(await first).toMatchObject({ ok: true });
    expect(stakeInFlight(t.session, 100, ACCOUNT)).toBeUndefined();
    log.length = 0;
    expect(await sendConvert(t.session, t.config, wallet, convert.plan)).toMatchObject({ ok: true });
    expect(sends(log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: STPNK, data: withdrawData(5n) },
    ]);
  });

  it("a Convert while a setStake waits for its receipt is in-flight, with no wallet call; once the setStake finishes, the Convert sends", async () => {
    // Gnosis with the staking reads and the token reads of one account: both answer KlerosLiquid.jurors(account) and
    // stPNK.balanceOf(account) with the same values.
    const staked = 1000n * E18;
    const balance = 3000n * E18;
    const answers = [
      ...gnosisAnswers(gnosisSpec({ stPnk: balance, staked })),
      ...stakingChain(stakingSpec(100, [[2n, staked]], { courts: [7n], balance })).answers,
    ];
    let releaseReceipt: () => void = () => {};
    const stakeReceipt = new Promise((resolve) => {
      releaseReceipt = () => resolve({ status: "0x1", blockNumber: "0x101", logs: [] });
    });
    const { config } = fixtureConfig(answers, {
      handle: ({ method, params }) => {
        if (method !== "eth_getTransactionReceipt") return undefined;
        return params[0] === hash(1) ? stakeReceipt : { status: "0x1", blockNumber: "0x102", logs: [] };
      },
    });
    const session = createStakeSession({
      clock: fakeClock(),
      timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 },
    });
    const staking = await readStaking(config, 100, ACCOUNT, 7n);
    if (!staking.ok) throw new Error("read");
    const stake = planStake(staking.read, 7n, staked);
    if (!stake.ok) throw new Error("plan");
    const { wallet, log } = recordingWallet(ACCOUNT, {
      chainId: async () => 100,
      send: async (data) => (data.startsWith(WITHDRAW) ? hash(2) : hash(1)),
    });
    const first = sendStake(session, config, wallet, stake.plan);
    for (let i = 0; i < 50 && stakeInFlight(session, 100, ACCOUNT)?.phase !== "confirming"; i++) await tick();
    expect(stakeInFlight(session, 100, ACCOUNT)).toMatchObject({ action: "stake", courts: [7n], phase: "confirming" });
    const held = log.length;
    const convert: ConvertPlan = { chainId: 100, account: CHECKSUMMED, amount: 5n };
    expect(await sendConvert(session, config, wallet, convert)).toEqual({ ok: false, error: "in-flight", steps: [] });
    expect(log).toHaveLength(held);
    releaseReceipt();
    expect(await first).toMatchObject({ ok: true, hash: hash(1) });
    log.length = 0;
    expect(await sendConvert(session, config, wallet, convert)).toMatchObject({
      ok: true,
      steps: [{ step: "withdraw", outcome: "confirmed", hash: hash(2) }],
    });
    expect(sends(log)).toEqual([
      { method: "sendTransaction", account: CHECKSUMMED, chainId: 100, to: STPNK, data: withdrawData(5n) },
    ]);
  });

  it("a Buy PNK on Ethereum while a deposit on Gnosis waits for the wallet is not locked: the swap is sent", async () => {
    const pnk = addresses[1].pinakion;
    const answers = [
      ...gnosisAnswers(gnosisSpec({ xPnk: 10n, allowance: 10n })),
      ...buyAnswers({
        liquidity: 1000n * E18,
        costs: [[E18, 50_200_652_006_068_255n]],
        account: ACCOUNT,
        pnkBalance: 0n,
      }),
    ];
    const { config } = fixtureConfig(answers, {
      handle: ({ method }) => {
        if (method === "eth_getBalance") return `0x${(10n * E18).toString(16)}`;
        if (method === "eth_getTransactionReceipt") return { status: "0x1", blockNumber: "0x101", logs: [] };
        return undefined;
      },
    });
    const clock = fakeClock(1_763_456_789_123);
    const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
    const tokens = await readTokens(config, 100, ACCOUNT);
    if (!tokens.ok || tokens.read.chainId !== 100) throw new Error("read");
    const deposit = planDeposit(tokens.read);
    if (!deposit.ok) throw new Error("plan");
    const quote = await readBuyPnkQuote(config, 1, E18, ACCOUNT);
    if (!quote.ok) throw new Error(quote.error);
    const buy = planBuyPnk(quote.quote);
    if (!buy.ok) throw new Error("plan");
    let walletChain = 100;
    let answer: (value: Hex) => void = () => {};
    const { wallet, log } = recordingWallet(ACCOUNT, {
      chainId: async () => walletChain,
      send: async (data) =>
        data.startsWith(DEPOSIT)
          ? new Promise<Hex>((resolve) => {
              answer = (value) => resolve(value);
            })
          : hash(2),
    });
    const first = sendDeposit(session, config, wallet, deposit.plan);
    for (let i = 0; i < 50 && stakeInFlight(session, 100, ACCOUNT)?.phase !== "wallet"; i++) await tick();
    expect(stakeInFlight(session, 100, ACCOUNT)).toMatchObject({ action: "deposit", phase: "wallet" });
    expect(stakeInFlight(session, 1, ACCOUNT)).toBeUndefined();
    walletChain = 1;
    log.length = 0;
    expect(await sendBuyPnk(session, config, wallet, buy.plan)).toMatchObject({
      ok: true,
      steps: [{ step: "swap", outcome: "confirmed", hash: hash(2) }],
    });
    const deadline = BigInt(Math.floor(1_763_456_789_123 / 1000) + 3600);
    expect(sends(log)).toEqual([
      {
        method: "sendTransaction",
        account: CHECKSUMMED,
        chainId: 1,
        to: addresses[1].uniswapV2Router02,
        data: swapData(E18, [WETH, pnk], ACCOUNT, deadline),
        value: 50_451_655_266_098_596n,
      },
    ]);
    walletChain = 100;
    answer(hash(1));
    expect(await first).toMatchObject({
      ok: true,
      steps: [{ step: "approve", outcome: "skipped" }, { step: "deposit" }],
    });
    expect(stakeInFlight(session, 100, ACCOUNT)).toBeUndefined();
  });
});

async function convertPlan(t: ReturnType<typeof setup>, amount: bigint): Promise<ConvertPlan> {
  const planned = planConvert(await read(t), amount);
  if (!planned.ok) throw new Error("blocked");
  return planned.plan;
}

describe("planConvert and sendConvert (P18, T27#0)", () => {
  it("plans an amount up to the available amount, and refuses 0 and 1 wei above it", async () => {
    const t = setup(gnosisSpec({ stPnk: 3000n * E18, staked: 1000n * E18, locked: 2000n * E18 }));
    const tokens = await read(t);
    expect(tokens.convertAvailable).toBe(1000n * E18);
    expect(planConvert(tokens, 1000n * E18)).toEqual({
      ok: true,
      plan: { chainId: 100, account: CHECKSUMMED, amount: 1000n * E18 },
    });
    expect(planConvert(tokens, 0n)).toEqual({ ok: false, check: { ok: false, error: "not-positive" } });
    expect(planConvert(tokens, 1000n * E18 + 1n)).toEqual({
      ok: false,
      check: { ok: false, error: "above-available" },
    });
  });

  it("sends stPNK.withdraw(amount) on Gnosis, then re-reads", async () => {
    const t = setup(gnosisSpec({ stPnk: 3000n * E18, staked: 1000n * E18 }));
    const planned = await convertPlan(t, 2000n * E18);
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendConvert(t.session, t.config, wallet, planned)).toMatchObject({
      ok: true,
      steps: [{ step: "withdraw", outcome: "confirmed", hash: hash(1) }],
      state: { ok: true, read: { balances: { stPNK: 1000n * E18, xPNK: 2000n * E18 }, convertAvailable: 0n } },
    });
    expect(log).toEqual([
      { method: "getChainId" },
      {
        method: "sendTransaction",
        account: CHECKSUMMED,
        chainId: 100,
        to: STPNK,
        data: withdrawData(2000n * E18),
      },
    ]);
  });

  for (const chainId of [1, 10200, "0x1"])
    it(`sends nothing with the wallet on ${JSON.stringify(chainId)}: wrong-chain (T27#0)`, async () => {
      const t = setup(gnosisSpec({ stPnk: 10n }));
      const planned = await convertPlan(t, 10n);
      const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => chainId, send: t.send });
      expect(await sendConvert(t.session, t.config, wallet, planned)).toMatchObject({
        ok: false,
        error: "wrong-chain",
        steps: [{ step: "withdraw", outcome: "wrong-chain" }],
      });
      expect(sends(log)).toEqual([]);
    });

  it("sends nothing when the fresh available amount fell below the amount (blocked, with the fresh check)", async () => {
    const t = setup(gnosisSpec({ stPnk: 10n }));
    const planned = await convertPlan(t, 10n);
    t.chain.spec.locked = 1n;
    t.chain.refresh();
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendConvert(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "blocked",
      steps: [],
      check: { ok: false, error: "above-available" },
      state: { ok: true, read: { convertAvailable: 9n } },
    });
    expect(log).toEqual([]);
  });

  it("returns the wallet's rejection, then reverted for a status-0 receipt; the next send works", async () => {
    const t = setup(gnosisSpec({ stPnk: 10n }));
    const planned = await convertPlan(t, 4n);
    const rejecting = recordingWallet(ACCOUNT, {
      chainId: async () => 100,
      send: async () => {
        throw rejection();
      },
    });
    expect(await sendConvert(t.session, t.config, rejecting.wallet, planned)).toMatchObject({
      ok: false,
      error: "rejected",
      steps: [{ step: "withdraw", outcome: "rejected" }],
    });
    t.status[WITHDRAW] = "0x0";
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: t.send });
    expect(await sendConvert(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "reverted",
      steps: [{ step: "withdraw", outcome: "reverted" }],
    });
    delete t.status[WITHDRAW];
    expect(await sendConvert(t.session, t.config, wallet, planned)).toMatchObject({ ok: true });
  });

  it("returns pending when the wallet's answer is not a transaction hash", async () => {
    const t = setup(gnosisSpec({ stPnk: 10n }));
    const planned = await convertPlan(t, 4n);
    const { wallet } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: async () => "a-wallet-id" });
    expect(await sendConvert(t.session, t.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "pending",
      steps: [{ step: "withdraw", outcome: "pending" }],
    });
  });

  it("is invalid-plan for a plan on another chain or with a non-positive amount", async () => {
    const t = setup(gnosisSpec({ stPnk: 10n }));
    const { wallet } = recordingWallet(ACCOUNT, { send: t.send });
    for (const value of [
      { chainId: 1, account: CHECKSUMMED, amount: 1n },
      { chainId: 100, account: CHECKSUMMED, amount: 0n },
      { chainId: 100, account: CHECKSUMMED, amount: -1n },
      { chainId: 100, account: "0x12", amount: 1n },
    ])
      expect(await sendConvert(t.session, t.config, wallet, value as unknown as ConvertPlan)).toEqual({
        ok: false,
        error: "invalid-plan",
        steps: [],
      });
  });
});
