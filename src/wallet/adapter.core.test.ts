import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAtlasSession, signInToAtlas } from "../core/atlas.ts";
import { Period } from "../core/dispute.ts";
import { derivedAccount, postJustification, SENDER_MISMATCH } from "../core/justification.ts";
import { readStaking } from "../core/staking-read.ts";
import { createStakeSession, planStake, planUnstakeAll, sendStake, sendUnstakeAll } from "../core/staking-send.ts";
import { ATLAS_CONFIG, data, scriptedAtlas } from "../core/testing/atlas-fixture.ts";
import { fixtureConfig } from "../core/testing/rpc-fixture.ts";
import { E18, JUROR, stakingChain, stakingSpec } from "../core/testing/staking-fixture.ts";
import { fakeClock, memoryStorage, voteChain } from "../core/testing/vote-fixture.ts";
import { voteOracle } from "../core/testing/vote-oracle.ts";
import { readVoteState } from "../core/vote-state.ts";
import { createVoteSession, obtainDerivedSecret, obtainSaltSecret, planVote, sendVote } from "../core/vote.ts";
import { holdableReads } from "../test/data/heldReads.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import {
  createConnectedTestWallet,
  OTHER_ACCOUNT,
  TEST_ACCOUNT,
  TEST_HASH,
  TEST_SIGNATURE,
} from "../test/wallet/testWallet.ts";
import { createCoreWallet, type SettledRequest } from "./adapter.ts";

// Core's own sends and signatures, run with the adapter over a wagmi mock wallet: what reaches the wallet when the user
// switches account or chain in the wallet while core works.

const MIN = 1000n * E18;
const SITE = { host: "court.invalid", origin: "https://court.invalid" };

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A juror staked in three courts on chain 1, read through a transport the test can hold; no receipt ever arrives. */
function stakingSetup() {
  const chain = stakingChain(
    stakingSpec(
      1,
      [
        [2n, MIN],
        [5n, MIN],
        [9n, MIN],
      ],
      { courts: [7n] },
    ),
  );
  const { config } = fixtureConfig(chain.answers, {
    handle: ({ method }) => (method === "eth_getTransactionReceipt" ? null : undefined),
  });
  const reads = holdableReads(config);
  const session = createStakeSession({
    clock: fakeClock(),
    timing: { confirmTimeoutMs: 3_000, pollIntervalMs: 1_000 },
  });
  return { reads, session };
}

async function stakePlan(reads: ReturnType<typeof holdableReads>) {
  const read = await readStaking(reads.config, 1, JUROR, 7n);
  const planned = read.ok ? planStake(read.read, 7n, MIN) : undefined;
  if (!planned?.ok) throw new Error("No stake plan.");
  return planned.plan;
}

/** The methods of the wallet requests made after the first `from`. */
const methodsAfter = (wallet: { readonly requests: readonly { readonly method: string }[] }, from: number) =>
  wallet.requests.slice(from).map((request) => request.method);

describe("a stake send through the adapter", () => {
  it("with the wallet on another chain than the plan's answers wrong-chain and sends nothing", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const result = await sendStake(session, reads.config, createCoreWallet(wallet.config), await stakePlan(reads));
    expect(result).toEqual({ ok: false, error: "wrong-chain" });
    expect(wallet.count("eth_sendTransaction")).toBe(0);
  });

  it("with the account switched in the wallet during core's own read asks the wallet nothing and answers wrong-account, though the wallet still lists the planned account", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet();
    const plan = await stakePlan(reads);
    reads.hold();
    const asked = wallet.requests.length;
    const sent = sendStake(session, reads.config, createCoreWallet(wallet.config), plan);
    await vi.waitFor(() => {
      expect(reads.waiting()).toBeGreaterThan(0);
    });
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    reads.release();
    expect(await sent).toEqual({ ok: false, error: "wrong-account" });
    expect(wallet.requests.slice(asked)).toEqual([]);
  });

  it("with the wallet disconnected during core's own read sends nothing and answers wrong-account", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet();
    const plan = await stakePlan(reads);
    reads.hold();
    const sent = sendStake(session, reads.config, createCoreWallet(wallet.config), plan);
    await vi.waitFor(() => {
      expect(reads.waiting()).toBeGreaterThan(0);
    });
    await wallet.disconnect();
    reads.release();
    expect(await sent).toEqual({ ok: false, error: "wrong-account" });
    expect(wallet.count("eth_sendTransaction")).toBe(0);
  });

  it("with the account switched while the wallet answers core's chain read sends nothing and answers wrong-account", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet();
    const plan = await stakePlan(reads);
    const chainRead = wallet.holdNext("eth_chainId");
    // Connecting already asked eth_chainId: only the requests after the press show the press's own chain read.
    const asked = wallet.requests.length;
    const sent = sendStake(session, reads.config, createCoreWallet(wallet.config), plan);
    await vi.waitFor(() => {
      expect(methodsAfter(wallet, asked)).toEqual(["eth_chainId"]);
    });
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    chainRead.release();
    expect(await sent).toEqual({ ok: false, error: "wrong-account" });
    expect(methodsAfter(wallet, asked)).toEqual(["eth_chainId"]);
  });

  it("with the wallet disconnected while it answers core's chain read, which then fails, sends nothing and answers wrong-account", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet();
    const plan = await stakePlan(reads);
    const chainRead = wallet.holdNext("eth_chainId");
    const asked = wallet.requests.length;
    const sent = sendStake(session, reads.config, createCoreWallet(wallet.config), plan);
    await vi.waitFor(() => {
      expect(methodsAfter(wallet, asked)).toEqual(["eth_chainId"]);
    });
    await wallet.disconnect();
    // The open read fails with EIP-1193's Disconnected error, so the failed chain read and the disconnect meet.
    chainRead.reject(Object.assign(new Error("Disconnected."), { code: 4900 }));
    expect(await sent).toEqual({ ok: false, error: "wrong-account" });
    expect(methodsAfter(wallet, asked)).toEqual(["eth_chainId"]);
  });

  it("answers wrong-account when the adapter refuses a transaction for an account the wallet no longer shows, after core's account check passed", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet();
    const plan = await stakePlan(reads);
    const adapter = createCoreWallet(wallet.config);
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    // Core reads the planned account, so only the adapter's own check sees the switch.
    const stale = {
      account: TEST_ACCOUNT,
      getChainId: () => adapter.getChainId(),
      signMessage: (request: Parameters<typeof adapter.signMessage>[0]) => adapter.signMessage(request),
      sendTransaction: (request: Parameters<typeof adapter.sendTransaction>[0]) => adapter.sendTransaction(request),
    };
    expect(await sendStake(session, reads.config, stale, plan)).toEqual({ ok: false, error: "wrong-account" });
    expect(wallet.count("eth_sendTransaction")).toBe(0);
  });

  it("Unstake All with the account switched while its first request waits in the wallet sends nothing more and answers wrong-account for the courts after it", async () => {
    const { reads, session } = stakingSetup();
    const wallet = await createConnectedTestWallet();
    const read = await readStaking(reads.config, 1, JUROR);
    const planned = read.ok ? planUnstakeAll(read.read) : undefined;
    if (!planned?.ok) throw new Error("No Unstake All plan.");
    const first = wallet.holdNext("eth_sendTransaction");
    const sent = sendUnstakeAll(session, reads.config, createCoreWallet(wallet.config), planned.plan);
    await vi.waitFor(() => {
      expect(wallet.count("eth_sendTransaction")).toBe(1);
    });
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    first.release();
    const result = await sent;
    expect(result).toMatchObject({
      ok: true,
      courts: [
        { court: 2n, hash: TEST_HASH },
        { court: 5n, outcome: "wrong-account" },
        { court: 9n, outcome: "wrong-account" },
      ],
    });
    expect(wallet.count("eth_sendTransaction")).toBe(1);
  });

  it("keeps a request the wallet never answers open after core stopped waiting for it, and reports its late answer", async () => {
    const { reads } = stakingSetup();
    const session = createStakeSession({ timing: { walletTimeoutMs: 50 } });
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const settled: SettledRequest[] = [];
    core.onSettled((request) => settled.push(request));
    const held = wallet.holdNext("eth_sendTransaction");
    // The request reached the wallet, so the result carries the queue end of the send's fresh read.
    expect(await sendStake(session, reads.config, core, await stakePlan(reads))).toEqual({
      ok: false,
      error: "wallet-timeout",
      queueEnd: 1090n,
    });
    expect(core.hasOpenRequest(1, JUROR)).toBe(true);
    held.release();
    await vi.waitFor(() => {
      expect(settled).toHaveLength(1);
    });
    expect(settled[0]).toMatchObject({ kind: "transaction", chainId: 1, ok: true, value: TEST_HASH });
    expect(core.hasOpenRequest(1, JUROR)).toBe(false);
  });
});

describe("core's signatures for an account the wallet no longer shows, though it still lists it", () => {
  async function switchedWallet() {
    const wallet = await createConnectedTestWallet();
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    return { wallet, core: createCoreWallet(wallet.config) };
  }

  it("the salt and the derived key answer invalid-wallet with no personal_sign", async () => {
    const { wallet, core } = await switchedWallet();
    const session = createVoteSession();
    expect(await obtainSaltSecret(session, core, TEST_ACCOUNT)).toEqual({ ok: false, error: "invalid-wallet" });
    expect(await obtainDerivedSecret(session, core, TEST_ACCOUNT)).toEqual({ ok: false, error: "invalid-wallet" });
    expect(wallet.count("personal_sign")).toBe(0);
  });

  it("the justification key registration answers invalid-wallet with no personal_sign", async () => {
    const { wallet, core } = await switchedWallet();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: SENDER_MISMATCH }), { status: 400 })),
    );
    const key = derivedAccount(TEST_SIGNATURE);
    if (key === undefined) throw new Error("No derived key.");
    const posted = await postJustification(
      createVoteSession(),
      { rpcUrls: {}, contracts: {}, justificationsUrl: "https://justifications.invalid" },
      core,
      {
        chainId: 100,
        disputeId: 1678n,
        round: 0n,
        account: TEST_ACCOUNT,
        voteIDs: [0n],
        text: "Reasons.",
        key,
        mayRegister: true,
      },
    );
    expect(posted.result).toEqual({ ok: false, step: "registration-signature", error: "invalid-wallet" });
    expect(wallet.count("personal_sign")).toBe(0);
  });

  it("an Atlas sign-in whose account the user switches during the nonce request answers wrong-account with no personal_sign", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const atlas = scriptedAtlas([
      () => {
        wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
        return data({ nonce: "nonce" });
      },
    ]);
    const result = await signInToAtlas(createAtlasSession({ fetch: atlas.fetch }), ATLAS_CONFIG, core, SITE);
    expect(result).toEqual({ ok: false, error: "wrong-account" });
    expect(atlas.sent).toHaveLength(1);
    expect(wallet.count("personal_sign")).toBe(0);
  });

  it("a hidden-court commit whose salt cannot be stored, with the account switched while the first salt prompt is open, answers wrong-account and asks no second signature", async () => {
    const juror = voteOracle.account as Hex;
    const fixture = voteChain({
      chainId: 100,
      disputeId: 1678n,
      period: Period.commit,
      subcourtID: 19n,
      hiddenVotes: true,
      numberOfChoices: 3n,
      votesLengths: [3n],
      seats: [
        { voteID: 0, account: juror },
        { voteID: 2, account: juror },
      ],
      other: OTHER_ACCOUNT as Hex,
    });
    const { config } = fixtureConfig(fixture.answers);
    const session = createVoteSession({
      storage: memoryStorage({}, { failWrites: true }),
      clock: fakeClock(),
      pause: async () => {},
    });
    const state = await readVoteState(config, 100, 1678n, juror);
    if (!state.ok) throw new Error("No vote state.");
    const planned = await planVote(session, {
      state: state.state,
      answer: { kind: "option", position: 0 },
      rulingOptions: { type: "single-select", titles: ["Yes", "No", "Maybe"] },
      caseFile: { uri: "/ipfs/QmCase/file.json", status: "verified" },
    });
    if (!planned.ok || planned.plan.salt !== "sign") throw new Error("No commit plan that signs the salt.");
    const wallet = await createConnectedTestWallet({
      accounts: [juror],
      chainId: 100,
      sign: () => voteOracle.saltSignature,
    });
    const firstPrompt = wallet.holdNext("personal_sign");
    const sent = sendVote(session, config, createCoreWallet(wallet.config), planned.plan);
    await vi.waitFor(() => {
      expect(wallet.count("personal_sign")).toBe(1);
    });
    wallet.changeAccount([OTHER_ACCOUNT, juror]);
    firstPrompt.release();
    expect(await sent).toMatchObject({ ok: false, error: "wrong-account" });
    expect(wallet.count("personal_sign")).toBe(1);
    expect(wallet.count("eth_sendTransaction")).toBe(0);
  });
});
