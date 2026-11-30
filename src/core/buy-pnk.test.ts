// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { checkBuyPnk, planBuyPnk, readBuyPnkQuote, sendBuyPnk, type BuyPnkPlan, type BuyPnkQuote } from "./buy-pnk.ts";
import { createStakeSession } from "./staking-send.ts";
import { tokenInFlight } from "./token-send.ts";
import { addresses, calldata, fixtureConfig, MULTICALL3, words } from "./testing/rpc-fixture.ts";
import { buyAnswers, E18, PAIR, swapData, WETH, type BuySpec } from "./testing/token-fixture.ts";
import { fakeClock, recordingWallet, rejection } from "./testing/vote-fixture.ts";

const ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const CHECKSUMMED = "0x00000000000000000000000000000000000A11cE";
const PNK = addresses[1].pinakion;
const ROUTER = addresses[1].uniswapV2Router02;
/** A made-up token on chain 1 that is neither WETH nor PNK. */
const OTHER_TOKEN = "0x1000000000000000000000000000000000000009";
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const PATH = [WETH, PNK] as const;

function setup(spec: BuySpec, ethBalance = 10n * E18, options: { blockNumber?: bigint } = {}) {
  const receipts = new Map<string, unknown>();
  const balances: { eth: bigint } = { eth: ethBalance };
  const balanceRequests: unknown[][] = [];
  const answers = buyAnswers(spec);
  const { config, calls } = fixtureConfig(answers, {
    blockNumber: options.blockNumber,
    handle: ({ method, params }) => {
      if (method === "eth_getBalance") {
        balanceRequests.push([...params]);
        return `0x${balances.eth.toString(16)}`;
      }
      if (method === "eth_getTransactionReceipt") return receipts.get(String(params[0])) ?? null;
      return undefined;
    },
  });
  const clock = fakeClock(1_763_456_789_123);
  const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
  return { config, calls, receipts, balances, balanceRequests, session, clock, answers, spec };
}

const liquid: BuySpec = { liquidity: 1000n * E18, costs: [[E18, 50_200_652_006_068_255n]] };

/** The quote for `amount`, read for ACCOUNT unless `account` is null (no wallet). */
async function quoteFor(t: ReturnType<typeof setup>, amount: bigint, account: string | null = ACCOUNT) {
  const result = await readBuyPnkQuote(t.config, 1, amount, account ?? undefined);
  if (!result.ok) throw new Error(result.error);
  return result.quote;
}

describe("readBuyPnkQuote: WETH, the pair, its PNK liquidity and the cost at one block (C10)", () => {
  it("reads WETH, getPair(WETH, PNK), PNK.balanceOf(pair) and getAmountsIn(amount, [WETH, PNK]) at one block, with the ETH balance", async () => {
    const t = setup(liquid, 3n * E18, { blockNumber: 0x77n });
    expect(await readBuyPnkQuote(t.config, 1, E18, ACCOUNT)).toEqual({
      ok: true,
      quote: {
        chainId: 1,
        blockNumber: 0x77n,
        amount: E18,
        path: [WETH, PNK],
        pair: PAIR,
        liquidity: 1000n * E18,
        cost: 50_200_652_006_068_255n,
        // cost × 1005 / 1000, rounded down.
        maxCost: 50_451_655_266_098_596n,
        account: CHECKSUMMED,
        ethBalance: 3n * E18,
      },
    });
    const ethCalls = t.calls.filter((call) => call.method === "eth_call");
    expect(ethCalls.map((call) => call.block)).toEqual(["0x77", "0x77", "0x77"]);
    expect(ethCalls[2]?.to).toBe(MULTICALL3);
    expect(ethCalls[2]?.inner?.map((inner) => inner.to)).toEqual([PNK, ROUTER]);
    expect(t.balanceRequests).toEqual([[CHECKSUMMED, "0x77"]]);
  });

  it("quotes without an account: no ETH balance read", async () => {
    const t = setup(liquid);
    const quote = await quoteFor(t, E18, null);
    expect(quote).not.toHaveProperty("account");
    expect(quote).not.toHaveProperty("ethBalance");
    expect(t.balanceRequests).toEqual([]);
  });

  it("asks no cost for an amount of 0 or below", async () => {
    const t = setup(liquid);
    for (const amount of [0n, -E18]) {
      const quote = await quoteFor(t, amount);
      expect(quote).not.toHaveProperty("cost");
      expect(quote.liquidity).toBe(1000n * E18);
    }
    expect(t.calls.flatMap((call) => call.inner ?? []).map((inner) => inner.to)).toEqual([PNK, PNK]);
  });

  it("has no cost, as a value, when the router refuses to quote while the balance read succeeds", async () => {
    const t = setup({ liquidity: 1000n * E18, costs: [] });
    const quote = await quoteFor(t, 2000n * E18);
    expect(quote).not.toHaveProperty("cost");
    expect(quote).not.toHaveProperty("maxCost");
    expect(checkBuyPnk(quote)).toEqual({ ok: false, errors: ["insufficient-liquidity"] });
  });

  it("is read-failed when the pair's balance read fails, when WETH or the pair fails, or when the ETH balance fails", async () => {
    const noBalance = setup({ liquidity: 1n, costs: [[E18, 1n]] });
    noBalance.answers.splice(2, 1);
    expect(await readBuyPnkQuote(noBalance.config, 1, E18, ACCOUNT)).toMatchObject({ ok: false, error: "read-failed" });
    const noWeth = setup(liquid);
    noWeth.answers.splice(0, 1);
    expect(await readBuyPnkQuote(noWeth.config, 1, E18)).toMatchObject({ ok: false, error: "read-failed" });
    const { config } = fixtureConfig(buyAnswers(liquid), {
      handle: ({ method }) => (method === "eth_getBalance" ? null : undefined),
    });
    expect(await readBuyPnkQuote(config, 1, E18, ACCOUNT)).toMatchObject({ ok: false, error: "read-failed" });
  });

  it("is unsupported-chain anywhere but Ethereum (C16), with no request", async () => {
    const t = setup(liquid);
    for (const chainId of [100, 10200, 11155111])
      expect(await readBuyPnkQuote(t.config, chainId, E18, ACCOUNT)).toEqual({ ok: false, error: "unsupported-chain" });
    expect(t.calls).toEqual([]);
  });

  it("is invalid-request for the zero address, a non-bigint amount, an amount above uint256 or a non-number chain", async () => {
    const t = setup(liquid);
    for (const [chainId, amount, account] of [
      [1, E18, "0x0000000000000000000000000000000000000000"],
      [1, 1, ACCOUNT],
      [1, 1n << 256n, ACCOUNT],
      ["1", E18, ACCOUNT],
      [1, E18, "0x1234"],
    ] as const)
      expect(await readBuyPnkQuote(t.config, chainId, amount, account)).toEqual({
        ok: false,
        error: "invalid-request",
      });
    expect(t.calls).toEqual([]);
  });

  it("is not-configured without the router or the factory", async () => {
    const t = setup(liquid);
    for (const name of ["uniswapV2Router02", "uniswapV2Factory"] as const) {
      const config = { ...t.config, contracts: { ...t.config.contracts, 1: { ...addresses[1], [name]: undefined } } };
      expect(await readBuyPnkQuote(config, 1, E18)).toMatchObject({ ok: false, error: "not-configured" });
    }
  });
});

const quote = (fields: Partial<BuyPnkQuote>): BuyPnkQuote => ({
  chainId: 1,
  blockNumber: 1n,
  amount: E18,
  path: PATH,
  pair: PAIR,
  liquidity: 1000n * E18,
  cost: 1000n,
  maxCost: 1005n,
  account: CHECKSUMMED,
  ethBalance: 2000n,
  ...fields,
});

describe("checkBuyPnk: master's three rules, strict, in its order", () => {
  it("passes an amount above 0, below the liquidity, whose maximum ETH is below the balance", () => {
    expect(checkBuyPnk(quote({}))).toEqual({ ok: true });
  });
  it("refuses a maximum ETH equal to the balance (strictly below, as today)", () => {
    expect(checkBuyPnk(quote({ ethBalance: 1005n }))).toEqual({ ok: false, errors: ["insufficient-eth"] });
    expect(checkBuyPnk(quote({ ethBalance: 1006n }))).toEqual({ ok: true });
  });
  it("refuses an amount equal to the liquidity (strictly below, as today)", () => {
    expect(checkBuyPnk(quote({ amount: 1000n * E18 }))).toEqual({ ok: false, errors: ["insufficient-liquidity"] });
  });
  it("lists every failing rule in order", () => {
    expect(checkBuyPnk(quote({ amount: 0n, cost: undefined, maxCost: undefined, account: undefined }))).toEqual({
      ok: false,
      errors: ["not-positive", "no-account"],
    });
    expect(checkBuyPnk(quote({ amount: 2000n * E18, ethBalance: 0n }))).toEqual({
      ok: false,
      errors: ["insufficient-eth", "insufficient-liquidity"],
    });
  });
  it("is no-quote when the rules pass but the router gave no cost", () => {
    expect(checkBuyPnk(quote({ cost: undefined, maxCost: undefined }))).toEqual({ ok: false, errors: ["no-quote"] });
  });
  it("is invalid-request, never ok, for anything that is not a quote", () => {
    const throwing = {
      get amount(): never {
        throw new Error("read");
      },
    };
    for (const value of [
      undefined,
      {},
      throwing,
      quote({ amount: 1 as unknown as bigint }),
      quote({ maxCost: 1 as unknown as bigint }),
    ])
      expect(checkBuyPnk(value as unknown as BuyPnkQuote)).toEqual({ ok: false, errors: ["invalid-request"] });
    expect(planBuyPnk(undefined as unknown as BuyPnkQuote)).toEqual({ ok: false, errors: ["invalid-request"] });
  });
  it("needs an account: no-account without a wallet", () => {
    expect(checkBuyPnk(quote({ account: undefined, ethBalance: undefined }))).toEqual({
      ok: false,
      errors: ["no-account"],
    });
  });
});

describe("planBuyPnk and sendBuyPnk (C10, P2, T27#2)", () => {
  it("plans the swap with the quote's maximum ETH as value", async () => {
    const t = setup(liquid);
    expect(planBuyPnk(await quoteFor(t, E18))).toEqual({
      ok: true,
      plan: { chainId: 1, account: CHECKSUMMED, amount: E18, path: [WETH, PNK], value: 50_451_655_266_098_596n },
    });
    expect(planBuyPnk(await quoteFor(t, 0n))).toEqual({ ok: false, errors: ["not-positive"] });
  });

  it("sends swapETHForExactTokens(amount, [WETH, PNK], own account, now + 3600 s) with the value, then re-reads", async () => {
    const t = setup({ ...liquid, account: ACCOUNT, pnkBalance: 0n });
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    t.receipts.set(hash(1), { status: "0x1", blockNumber: "0x101", logs: [] });
    const { wallet, log } = recordingWallet(ACCOUNT, { send: async () => hash(1) });
    const result = await sendBuyPnk(t.session, t.config, wallet, planned.plan);
    expect(result).toMatchObject({
      ok: true,
      steps: [{ step: "swap", outcome: "confirmed", hash: hash(1), blockNumber: 0x101n }],
      state: { ok: true, read: { chainId: 1, balances: { PNK: 0n } } },
      quote: { ok: true },
    });
    const deadline = BigInt(Math.floor(1_763_456_789_123 / 1000) + 3600);
    expect(log).toEqual([
      { method: "getChainId" },
      {
        method: "sendTransaction",
        account: CHECKSUMMED,
        chainId: 1,
        to: ROUTER,
        data: swapData(E18, PATH, ACCOUNT, deadline),
        value: 50_451_655_266_098_596n,
      },
    ]);
    expect(tokenInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
  });

  it("sends nothing with the wallet on Gnosis: wrong-chain", async () => {
    const t = setup(liquid);
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: async () => hash(1) });
    expect(await sendBuyPnk(t.session, t.config, wallet, planned.plan)).toMatchObject({
      ok: false,
      error: "wrong-chain",
      steps: [{ step: "swap", outcome: "wrong-chain" }],
    });
    expect(log).toEqual([{ method: "getChainId" }]);
  });

  it("returns the wallet's rejection and a status-0 receipt as values", async () => {
    const t = setup(liquid);
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    const rejecting = recordingWallet(ACCOUNT, {
      send: async () => {
        throw rejection();
      },
    });
    expect(await sendBuyPnk(t.session, t.config, rejecting.wallet, planned.plan)).toMatchObject({
      ok: false,
      error: "rejected",
    });
    t.receipts.set(hash(2), { status: "0x0", blockNumber: "0x102", logs: [] });
    const { wallet } = recordingWallet(ACCOUNT, { send: async () => hash(2) });
    expect(await sendBuyPnk(t.session, t.config, wallet, planned.plan)).toMatchObject({
      ok: false,
      error: "reverted",
      steps: [{ step: "swap", outcome: "reverted", hash: hash(2) }],
    });
  });

  it("C9: sends nothing when the wallet's account changes during the WETH read at send: wrong-account", async () => {
    const t = setup(liquid);
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    const { wallet: inner, log } = recordingWallet(ACCOUNT, { send: async () => hash(1) });
    let reads = 0;
    const wallet = {
      ...inner,
      get account() {
        reads += 1;
        return reads === 1 ? ACCOUNT : "0x00000000000000000000000000000000000b0b00";
      },
    };
    expect(await sendBuyPnk(t.session, t.config, wallet, planned.plan)).toEqual({
      ok: false,
      error: "wrong-account",
      steps: [],
    });
    expect(log).toEqual([]);
    expect(tokenInFlight(t.session, 1, ACCOUNT)).toBeUndefined();
  });

  it("is wrong-account for another wallet account and invalid-plan for anything that is not a plan", async () => {
    const t = setup(liquid);
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    const other = recordingWallet("0x00000000000000000000000000000000000b0b00", { send: async () => hash(1) });
    expect(await sendBuyPnk(t.session, t.config, other.wallet, planned.plan)).toEqual({
      ok: false,
      error: "wrong-account",
      steps: [],
    });
    expect(other.log).toEqual([]);
    const { wallet } = recordingWallet(ACCOUNT, { send: async () => hash(1) });
    for (const value of [
      undefined,
      { ...planned.plan, chainId: 100 },
      { ...planned.plan, chainId: 11155111 },
      { ...planned.plan, chainId: "1" },
      { ...planned.plan, amount: 0n },
      { ...planned.plan, value: 0n },
      { ...planned.plan, path: [WETH] },
    ])
      expect(await sendBuyPnk(t.session, t.config, wallet, value as unknown as BuyPnkPlan)).toEqual({
        ok: false,
        error: "invalid-plan",
        steps: [],
      });
  });

  it("C10: sends nothing for a plan whose path is not [the router's WETH read at send, PNK]: invalid-plan, no wallet call", async () => {
    const t = setup(liquid);
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    const { wallet, log } = recordingWallet(ACCOUNT, { send: async () => hash(1) });
    for (const path of [
      [PNK, WETH],
      [WETH, OTHER_TOKEN],
      [OTHER_TOKEN, PNK],
      [WETH, WETH],
      [PNK, PNK],
    ]) {
      const plan = { ...planned.plan, path } as unknown as BuyPnkPlan;
      expect(await sendBuyPnk(t.session, t.config, wallet, plan)).toEqual({
        ok: false,
        error: "invalid-plan",
        steps: [],
      });
    }
    // The router's WETH changed after the quote: the quote's path is no longer the router's.
    const at = t.answers.findIndex((answer) => answer.to === ROUTER && answer.data === calldata("WETH()"));
    const weth = t.answers[at];
    if (weth === undefined) throw new Error("fixture");
    t.answers[at] = { ...weth, result: words(OTHER_TOKEN) };
    expect(await sendBuyPnk(t.session, t.config, wallet, planned.plan)).toEqual({
      ok: false,
      error: "invalid-plan",
      steps: [],
    });
    expect(log).toEqual([]);
  });

  it("sends nothing when the router's WETH cannot be read at send: read-failed", async () => {
    const t = setup(liquid);
    const planned = planBuyPnk(await quoteFor(t, E18));
    if (!planned.ok) throw new Error("plan");
    t.answers.splice(
      t.answers.findIndex((answer) => answer.to === ROUTER && answer.data === calldata("WETH()")),
      1,
    );
    const { wallet, log } = recordingWallet(ACCOUNT, { send: async () => hash(1) });
    expect(await sendBuyPnk(t.session, t.config, wallet, planned.plan)).toEqual({
      ok: false,
      error: "read-failed",
      steps: [],
    });
    expect(log).toEqual([]);
  });
});
