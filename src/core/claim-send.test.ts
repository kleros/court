// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { claimInFlight, planClaim, sendClaim, type ClaimPlan } from "./claim-send.ts";
import {
  CLAIM_HEAD_RETRY_MS,
  CLAIM_HEAD_TRIES,
  CLAIM_MINIMUM,
  createClaimSession,
  readClaims,
  type ClaimView,
} from "./claims.ts";
import { createStakeSession, sendStake, stakeInFlight, type StakePlan } from "./staking-send.ts";
import {
  claimAnswers,
  claimedLog,
  claimsSetup,
  claimWeeksData,
  ZERO_ROOT,
  type ClaimChainSpec,
  type FileAnswer,
} from "./testing/claims-fixture.ts";
import { claimsOracle } from "./testing/claims-oracle.ts";
import { addresses, calldata, words, type Answer } from "./testing/rpc-fixture.ts";
import { gnosisAnswers, gnosisSpec } from "./testing/token-fixture.ts";
import { fakeClock, recordingWallet, rejection } from "./testing/vote-fixture.ts";

const FILES = claimsOracle.files as unknown as Record<string, FileAnswer>;
const E18 = 10n ** 18n;
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
/** weekMerkleRoots(uint256) and claimed(uint256,address) (MerkleRedeem.sol:34, :37). */
const WEEK_ROOT = "0xdd8c9c9d";
const CLAIMED_FLAG = "0x120aa877";

interface Scenario {
  name: string;
  chainId: 1 | 100;
  account: Hex;
  entries: readonly string[];
  failing: readonly string[];
  roots: readonly Hex[];
  status: readonly boolean[];
}
const scenario = (name: string) => claimsOracle.scenarios.find((s) => s.name === name) as unknown as Scenario;

type Receipt = { status: string; blockNumber: string; logs: unknown[] } | null;

/**
 * A MerkleRedeem copy for one scenario whose state the claim changes: a mined claimWeeks (status `status`, default 1)
 * marks the claimed weeks, raises the account's balance by the total and carries one Claimed log, unless `logs` says
 * otherwise; `unmined` leaves it without a receipt. The receipt is in block 0x101, and the chain head (eth_blockNumber,
 * `head`) moves to it. `lag`: a read node one block behind: the head stays 0x100 and every read at 0x100 answers the
 * state before the claim. `head.behind`: that many more eth_blockNumber answers are 0x100.
 */
async function setup(name = "mixed", options: { failReads?: boolean; lag?: boolean } = {}) {
  const s = scenario(name);
  const spec: ClaimChainSpec = { chainId: s.chainId, roots: [...s.roots], status: { [s.account]: [...s.status] } };
  const files: Record<string, FileAnswer> = { ...FILES };
  for (const entry of s.failing) files[entry] = "network error";
  const receipts = new Map<string, Receipt>();
  const flags = { failReads: options.failReads ?? false };
  const balance = { pnk: 100n * E18 };
  const extra: Answer[] = [];
  /** Answers at block 0x100 from before a claim (`lag`). */
  const pinned: Answer[] = [];
  const head = { block: 0x100n, behind: 0 };
  const token = gnosisSpec({ account: s.account.toLowerCase() as Hex, stPnk: 7n * E18 });
  const refreshExtra = () => {
    extra.length = 0;
    extra.push(...pinned);
    if (s.chainId === 1)
      extra.push({
        chainId: 1,
        to: addresses[1].pinakion,
        data: calldata("balanceOf(address)", s.account),
        result: words(balance.pnk),
      });
    else extra.push(...gnosisAnswers(token));
  };
  refreshExtra();
  const t = claimsSetup([spec], files, {
    extra,
    get blockNumber() {
      if (head.behind > 0) {
        head.behind--;
        return 0x100n;
      }
      return head.block;
    },
    handle: ({ method, params }) =>
      method === "eth_getTransactionReceipt" ? (receipts.get(String(params[0])) ?? null) : undefined,
    failAggregate: () => flags.failReads,
  });
  const claims = createClaimSession({ fetch: t.served.fetch, manifest: { [s.chainId]: [...s.entries] } });
  const read = await readClaims(claims, t.config, s.chainId, s.account);
  if (!read.ok) throw new Error(`read failed: ${read.error}`);
  const clock = fakeClock();
  const session = createStakeSession({ clock, timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 } });
  const mined = {
    status: "0x1",
    logs: undefined as unknown[] | undefined,
    unmined: false,
    answer: undefined as unknown,
  };
  let sent = 0;
  const callsAtSend: number[] = [];
  /** The wallet's answer to claimWeeks: apply it when mined with status 1. */
  const send = async (plan: ClaimPlan) => {
    callsAtSend.push(t.calls.length);
    const id = hash(++sent);
    if (mined.answer !== undefined) return mined.answer;
    if (mined.unmined) return id;
    const logs = mined.logs ?? [claimedLog(s.chainId, s.account, plan.total)];
    receipts.set(id, { status: mined.status, blockNumber: "0x101", logs });
    if (options.lag === true && pinned.length === 0) {
      pinned.push(...claimAnswers(spec).map((answer) => ({ ...answer, block: 0x100n })));
      pinned.push(...extra.map((answer) => ({ ...answer, block: 0x100n })));
    } else if (options.lag !== true) head.block = 0x101n;
    if (mined.status === "0x1") {
      for (const { week } of plan.weeks) (spec.status[s.account] as boolean[])[week] = true;
      balance.pnk += plan.total;
      token.stPnk += plan.total;
      refreshExtra();
      t.refresh();
    }
    return id;
  };
  return { s, spec, t, view: read.view, session, clock, receipts, flags, balance, mined, send, callsAtSend, head };
}

function planned(view: ClaimView): ClaimPlan {
  const result = planClaim(view);
  if (!result.ok) throw new Error(result.error);
  return result.plan;
}

const walletFor = (account: string, chainId: number, answer: () => Promise<unknown>) =>
  recordingWallet(account, { chainId: async () => chainId, send: answer });

describe("planClaim (C2, C12)", () => {
  it("plans the unclaimed weeks in week order with their total, and lists the unclaimable ones beside them", async () => {
    const { view } = await setup("entries");
    const cases = (claimsOracle.scenarios.find((s) => s.name === "entries") as unknown as { cases: string[] }).cases;
    const plan = planned(view);
    expect(plan.weeks.map(({ week }) => cases[week])).toEqual(["valid entry", "entry without node"]);
    expect(plan.total).toBe(4n * E18);
    expect(plan.account).toBe(claimsOracle.accounts.alice);
    expect(plan.unclaimable.map(({ week, reason }) => [cases[week], reason])).toEqual(
      view.weeks
        .filter((week) => week.state === "unclaimable" && !week.claimed)
        .map((week) => [cases[week.week], week.reason]),
    );
    expect(plan.unclaimable.length).toBeGreaterThan(5);
    expect(plan.unclaimable.map(({ week, reason, amount }) => [cases[week], reason === "unseeded", amount])).toEqual(
      plan.unclaimable.map(({ week, reason }) => [
        cases[week],
        reason === "unseeded",
        reason === "unseeded" ? 2n * E18 : undefined,
      ]),
    );
    expect(plan.unclaimable.map(({ week }) => cases[week])).not.toContain("claimed week whose proof fails");
    expect(view.weeks.find((week) => cases[week.week] === "claimed week whose proof fails")?.state).toBe("unclaimable");
  });

  it("has no plan when no week is unclaimed, or the unclaimed total is below 0.5 PNK", async () => {
    const { view } = await setup("mixed");
    const allClaimed: ClaimView = {
      ...view,
      weeks: view.weeks.map((week) => (week.state === "unclaimed" ? { ...week, state: "claimed" as const } : week)),
    };
    expect(planClaim(allClaimed)).toEqual({ ok: false, error: "nothing-to-claim" });
    const one = view.weeks.find((week) => week.state === "unclaimed");
    if (one === undefined) throw new Error("no unclaimed week");
    const only = (amount: bigint): ClaimView => ({ ...view, weeks: [{ ...one, amount }] });
    expect(planClaim(only(CLAIM_MINIMUM - 1n))).toEqual({ ok: false, error: "below-minimum" });
    expect(planClaim(only(CLAIM_MINIMUM)).ok).toBe(true);
  });

  it("names an amount beside an unclaimable week only when it is unseeded", async () => {
    const { view } = await setup("mixed");
    const unclaimed = view.weeks.filter((week) => week.state === "unclaimed");
    const besides = (["unseeded", "proof-invalid", "root-mismatch", "invalid-entry"] as const).map((reason, i) => ({
      week: 100 + i,
      entry: `QmBeside${i}/snapshot-2030-0${i + 1}.json`,
      state: "unclaimable" as const,
      reason,
      amount: 7n * E18,
      claimed: false,
    }));
    const result = planClaim({ ...view, weeks: [...unclaimed, ...besides] });
    expect(result.ok && result.plan.unclaimable).toEqual([
      { week: 100, entry: besides[0]?.entry, reason: "unseeded", amount: 7n * E18 },
      { week: 101, entry: besides[1]?.entry, reason: "proof-invalid" },
      { week: 102, entry: besides[2]?.entry, reason: "root-mismatch" },
      { week: 103, entry: besides[3]?.entry, reason: "invalid-entry" },
    ]);
  });

  it("refuses anything that is not a view it can read, and never throws", async () => {
    const { view } = await setup("mixed");
    const unclaimed = view.weeks.filter((week) => week.state === "unclaimed");
    for (const bad of [
      null,
      {},
      { ...view, chainId: 10200 },
      { ...view, account: "0x1234" },
      { ...view, weeks: "nope" },
      { ...view, weeks: [{ ...unclaimed[0], proof: undefined }] },
      { ...view, weeks: [{ ...unclaimed[0], proof: ["0x12"] }] },
      { ...view, weeks: [{ ...unclaimed[0], amount: 0n }] },
      { ...view, weeks: [unclaimed[0], unclaimed[0]] },
      { ...view, weeks: [{ ...unclaimed[0], week: -1 }] },
    ])
      expect(planClaim(bad as ClaimView)).toEqual({ ok: false, error: "invalid-request" });
  });
});

describe("sendClaim (P2, C3, T27#2)", () => {
  it("re-reads and re-checks the planned weeks, checks the chain, sends claimWeeks with exactly the plan, and confirms it", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    expect(plan.weeks.map(({ week }) => week)).toEqual([1, 4, 7]);
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    const result = await sendClaim(t.session, t.t.config, wallet, plan);
    expect(result).toEqual({
      ok: true,
      outcome: "claimed",
      hash: hash(1),
      blockNumber: 0x101n,
      total: plan.total,
      balances: {
        ok: true,
        read: { chainId: 1, account: t.s.account, blockNumber: 0x101n, balances: { PNK: t.balance.pnk } },
      },
    });
    expect(t.balance.pnk).toBe(100n * E18 + plan.total);
    expect(log).toEqual([
      { method: "getChainId" },
      {
        method: "sendTransaction",
        account: t.s.account,
        chainId: 1,
        to: addresses[1].merkleRedeem,
        data: claimWeeksData(t.s.account, plan.weeks),
      },
    ]);
    const before = t.t.calls.slice(0, t.callsAtSend[0]);
    const fresh = before.filter(({ inner }) => inner !== undefined).at(-1);
    expect(fresh?.inner?.map(({ data }) => data.slice(0, 10))).toEqual([
      WEEK_ROOT,
      CLAIMED_FLAG,
      WEEK_ROOT,
      CLAIMED_FLAG,
      WEEK_ROOT,
      CLAIMED_FLAG,
    ]);
    const after = t.t.calls.slice(t.callsAtSend[0]).filter(({ inner }) => inner !== undefined);
    expect(after.map(({ block }) => block)).toEqual(["0x101"]);
    expect(claimInFlight(t.session, 1, t.s.account)).toBeUndefined();
  });

  it("claims on Gnosis the same way and re-reads the Gnosis balances", async () => {
    const t = await setup("gnosis");
    const plan = planned(t.view);
    expect(plan.weeks.map(({ week }) => week)).toEqual([2, 3]);
    const { wallet, log } = walletFor(t.s.account, 100, () => t.send(plan));
    const result = await sendClaim(t.session, t.t.config, wallet, plan);
    expect(result).toMatchObject({ ok: true, outcome: "claimed", total: plan.total });
    if (!result.ok || !result.balances.ok || result.balances.read.chainId !== 100) throw new Error("no balances");
    expect(result.balances.read.balances.stPNK).toBe(7n * E18 + plan.total);
    expect(log[1]).toMatchObject({
      chainId: 100,
      to: addresses[100].merkleRedeem,
      data: claimWeeksData(t.s.account, plan.weeks),
    });
  });

  it("holds the one lock of the chain and account while it runs, also against a stake send, and frees it after", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    let answer: (value: unknown) => void = () => {};
    const { wallet, log } = walletFor(t.s.account, 1, () => new Promise((resolve) => (answer = resolve)));
    const running = sendClaim(t.session, t.t.config, wallet, plan);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(claimInFlight(t.session, 1, t.s.account.toLowerCase())).toMatchObject({ action: "claim", phase: "wallet" });
    expect(stakeInFlight(t.session, 1, t.s.account)?.action).toBe("claim");
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toEqual({ ok: false, error: "in-flight" });
    const stake = {
      chainId: 1,
      account: t.s.account,
      court: 0n,
      value: 0n,
      check: { ok: true },
    } as unknown as StakePlan;
    expect(await sendStake(t.session, t.t.config, wallet, stake)).toEqual({ ok: false, error: "in-flight" });
    answer(await t.send(plan));
    expect(await running).toMatchObject({ ok: true, outcome: "claimed" });
    expect(log.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
    expect(claimInFlight(t.session, 1, t.s.account)).toBeUndefined();
  });

  it("sends nothing when a planned week was claimed since (by anyone): state-changed with the week (C13)", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    (t.spec.status[t.s.account] as boolean[])[4] = true;
    t.t.refresh();
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toEqual({
      ok: false,
      error: "state-changed",
      changed: [{ week: 4, now: "claimed" }],
    });
    expect(log).toEqual([]);
  });

  it("sends nothing when a planned week's root is now zero or its proof no longer reaches the root (C2)", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    t.spec.roots[1] = ZERO_ROOT;
    t.spec.roots[7] = t.spec.roots[0] as Hex;
    t.t.refresh();
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toEqual({
      ok: false,
      error: "state-changed",
      changed: [
        { week: 1, now: "unseeded" },
        { week: 7, now: "proof-invalid" },
      ],
    });
    expect(log).toEqual([]);
  });

  it("sends nothing when the fresh read fails, or the wallet is another account or on another chain", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    t.flags.failReads = true;
    const ok = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, ok.wallet, plan)).toEqual({ ok: false, error: "read-failed" });
    t.flags.failReads = false;
    const other = walletFor(claimsOracle.accounts.bob, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, other.wallet, plan)).toEqual({ ok: false, error: "wrong-account" });
    const elsewhere = walletFor(t.s.account, 100, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, elsewhere.wallet, plan)).toEqual({ ok: false, error: "wrong-chain" });
    expect([...ok.log, ...other.log]).toEqual([]);
    expect(elsewhere.log).toEqual([{ method: "getChainId" }]);
  });

  it("reports a rejection, frees the lock, and the next send goes through", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    const refused = walletFor(t.s.account, 1, async () => {
      throw rejection();
    });
    expect(await sendClaim(t.session, t.t.config, refused.wallet, plan)).toEqual({ ok: false, error: "rejected" });
    const again = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, again.wallet, plan)).toMatchObject({ ok: true, outcome: "claimed" });
  });

  it("reports a receipt with status 0 as reverted, with its block and the balances read again", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    t.mined.status = "0x0";
    const { wallet } = walletFor(t.s.account, 1, () => t.send(plan));
    const result = await sendClaim(t.session, t.t.config, wallet, plan);
    expect(result).toMatchObject({
      ok: false,
      error: "reverted",
      hash: hash(1),
      blockNumber: 0x101n,
      balances: { ok: true },
    });
  });

  it("reports pending when no receipt comes within the time limit, or the wallet answers with no transaction hash", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    t.mined.unmined = true;
    const { wallet } = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toMatchObject({
      ok: false,
      error: "pending",
      hash: hash(1),
    });
    t.mined.unmined = false;
    t.mined.answer = { id: "not a hash" };
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toMatchObject({ ok: false, error: "pending" });
  });

  it("is unknown, with the receipt, without exactly one Claimed log for this account and total, or with a week still open", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    const { chainId, account } = t.s;
    for (const logs of [
      [],
      [claimedLog(chainId, account, plan.total - 1n)],
      [claimedLog(chainId, claimsOracle.accounts.bob as Hex, plan.total)],
      [claimedLog(chainId, account, plan.total), claimedLog(chainId, account, plan.total)],
      [{ ...claimedLog(chainId, account, plan.total), address: addresses[1].klerosLiquid }],
    ]) {
      t.mined.logs = logs;
      t.mined.status = "0x1";
      (t.spec.status[account] as boolean[]).splice(0, 8, ...t.s.status);
      t.t.refresh();
      const { wallet } = walletFor(account, 1, () => t.send(plan));
      const result = await sendClaim(t.session, t.t.config, wallet, plan);
      expect(result).toMatchObject({ ok: true, outcome: "unknown", receipt: { status: "0x1" } });
    }
    t.mined.logs = undefined;
    (t.spec.status[account] as boolean[]).splice(0, 8, ...t.s.status);
    t.t.refresh();
    const stillOpen = walletFor(account, 1, async () => {
      const id = await t.send(plan);
      (t.spec.status[account] as boolean[])[7] = false;
      t.t.refresh();
      return id;
    });
    expect(await sendClaim(t.session, t.t.config, stillOpen.wallet, plan)).toMatchObject({
      ok: true,
      outcome: "unknown",
    });
  });

  it("refuses the same plan again after it was claimed, before the wallet", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toMatchObject({ ok: true, outcome: "claimed" });
    const again = await sendClaim(t.session, t.t.config, wallet, plan);
    expect(again).toEqual({
      ok: false,
      error: "state-changed",
      changed: plan.weeks.map(({ week }) => ({ week, now: "claimed" })),
    });
    expect(log.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });

  it("refuses a plan it cannot read: nothing sent, no lock taken", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    const [a, b] = plan.weeks as [ClaimPlan["weeks"][number], ClaimPlan["weeks"][number]];
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    for (const bad of [
      null,
      { ...plan, chainId: 10200 },
      { ...plan, account: "0x12" },
      { ...plan, weeks: [] },
      { ...plan, weeks: [b, a], total: a.balance + b.balance },
      { ...plan, weeks: [a, a], total: a.balance * 2n },
      { ...plan, weeks: [{ ...a, balance: 0n }], total: 0n },
      { ...plan, weeks: [{ ...a, proof: ["0x12"] }], total: a.balance },
      { ...plan, weeks: [a], total: a.balance + 1n },
      { ...plan, total: undefined },
    ])
      expect(await sendClaim(t.session, t.t.config, wallet, bad as ClaimPlan)).toEqual({
        ok: false,
        error: "invalid-plan",
      });
    expect(log).toEqual([]);
  });
});

/** A snapshot fetch that holds every file until open(). */
function heldFiles(fetch: ReturnType<typeof claimsSetup>["served"]["fetch"]) {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    fetch: async (url: string, init: { readonly signal: AbortSignal }) => {
      await opened;
      return fetch(url, init);
    },
    open: () => open(),
  };
}

/** Head re-asks wait no time; a file's time limit never fires. */
const instant = {
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (ms <= CLAIM_HEAD_RETRY_MS) resolve();
      else signal?.addEventListener("abort", () => resolve(), { once: true });
    }),
};

describe("reads after a claim's receipt (C10, P2)", () => {
  it("does not share a read that started before the receipt: the re-read shows the claimed weeks claimed and no Claim", async () => {
    const t = await setup("mixed");
    const plan = planned(t.view);
    const held = heldFiles(t.t.served.fetch);
    const claims = createClaimSession({ fetch: held.fetch, manifest: { [t.s.chainId]: [...t.s.entries] } });
    const before = readClaims(claims, t.t.config, t.s.chainId, t.s.account);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toMatchObject({ ok: true, outcome: "claimed" });
    const after = readClaims(claims, t.t.config, t.s.chainId, t.s.account);
    held.open();
    const [early, late] = await Promise.all([before, after]);
    if (!late.ok) throw new Error(late.error);
    expect(late.view.blockNumber).toBe(0x101n);
    expect(plan.weeks.map(({ week }) => late.view.weeks[week]?.state)).toEqual(["claimed", "claimed", "claimed"]);
    expect(late.view.unclaimed).toBe(0n);
    expect(late.view.canClaim).toBe(false);
    expect(planClaim(late.view)).toEqual({ ok: false, error: "nothing-to-claim" });
    expect(early).toEqual({ ok: false, error: "superseded", chainId: t.s.chainId, account: t.s.account });
    expect(log.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });

  it("with a read node one block behind the receipt: asks the head again, then read-failed; a second Claim sends nothing", async () => {
    const t = await setup("mixed", { lag: true });
    const plan = planned(t.view);
    const { wallet, log } = walletFor(t.s.account, 1, () => t.send(plan));
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toMatchObject({
      ok: true,
      outcome: "claimed",
      blockNumber: 0x101n,
      balances: { ok: false, error: "read-failed" },
    });
    const heads = () => t.t.calls.filter(({ method }) => method === "eth_blockNumber").length;
    const claims = createClaimSession({
      fetch: t.t.served.fetch,
      manifest: { [t.s.chainId]: [...t.s.entries] },
      clock: instant,
    });
    const asked = heads();
    expect(await readClaims(claims, t.t.config, t.s.chainId, t.s.account)).toEqual({
      ok: false,
      error: "read-failed",
      chainId: t.s.chainId,
      account: t.s.account,
      hasEntries: true,
    });
    expect(heads() - asked).toBe(CLAIM_HEAD_TRIES);
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toEqual({ ok: false, error: "read-failed" });
    expect(log.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);

    // The node catches up on its last ask: the post-claim state.
    t.head.block = 0x101n;
    t.head.behind = CLAIM_HEAD_TRIES - 1;
    const caught = await readClaims(claims, t.t.config, t.s.chainId, t.s.account);
    if (!caught.ok) throw new Error(caught.error);
    expect(caught.view.blockNumber).toBe(0x101n);
    expect(plan.weeks.map(({ week }) => caught.view.weeks[week]?.state)).toEqual(["claimed", "claimed", "claimed"]);
    expect(caught.view.canClaim).toBe(false);
    t.head.behind = CLAIM_HEAD_TRIES - 1;
    expect(await sendClaim(t.session, t.t.config, wallet, plan)).toEqual({
      ok: false,
      error: "state-changed",
      changed: plan.weeks.map(({ week }) => ({ week, now: "claimed" })),
    });
    expect(log.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });
});
