// @vitest-environment node
import { toFunctionSelector, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { MAX_QUEUE_SCAN, readStaking } from "./staking-read.ts";
import { addresses, fixtureConfig, MULTICALL3 } from "./testing/rpc-fixture.ts";
import { E18, JUROR, OTHER, stakingAnswers, stakingSpec, type StakingSpec } from "./testing/staking-fixture.ts";

const MIN = 1000n * E18;
const COURTS = toFunctionSelector("courts(uint256)");
const PHASE = toFunctionSelector("phase()");
const JURORS = toFunctionSelector("jurors(address)");
const DELAYED = toFunctionSelector("delayedSetStakes(uint256)");

function spec(): StakingSpec {
  return {
    ...stakingSpec(
      1,
      [
        [2n, 1500n * E18],
        [5n, MIN],
      ],
      { balance: 9000n * E18, courts: [7n, 9n] },
    ),
    phase: 1,
    next: 1091n,
    last: 1093n,
    // ExtraViews: 9 queued on top of the applied 2 and 5, slot order 5, 2, 9.
    viewSlots: [6n, 3n, 10n, 0n],
    viewStaked: 4500n * E18,
    viewLocked: 200n * E18,
    viewStakes: [
      [2n, 1500n * E18],
      [5n, MIN],
      [9n, 2000n * E18],
    ],
    appliedLocked: 200n * E18,
    queue: [
      [1091n, JUROR, 9n, 2000n * E18],
      [1092n, OTHER, 9n, 5000n * E18],
      // The same account in another letter case.
      [1093n, "0x00000000000000000000000000000000000A11CE", 5n, 0n],
    ],
  };
}

describe("readStaking", () => {
  it("reads phase, both lists and totals, per-court values and this account's pending items, all at one block", async () => {
    const { config, calls } = fixtureConfig(stakingAnswers(spec()), { blockNumber: 0x2a0n });
    const result = await readStaking(config, 1, JUROR, 7n);
    expect(result).toEqual({
      ok: true,
      read: {
        chainId: 1,
        account: "0x00000000000000000000000000000000000A11cE",
        blockNumber: 0x2a0n,
        phase: 1,
        maxStakePaths: 4n,
        balance: 9000n * E18,
        applied: { courtIds: [2n, 5n], stakedTokens: 2500n * E18, lockedTokens: 200n * E18 },
        view: { courtIds: [5n, 2n, 9n], stakedTokens: 4500n * E18, lockedTokens: 200n * E18 },
        courts: [
          { court: 2n, minStake: MIN, applied: 1500n * E18, view: 1500n * E18 },
          { court: 5n, minStake: MIN, applied: MIN, view: MIN },
          { court: 9n, minStake: MIN, applied: 0n, view: 2000n * E18 },
          { court: 7n, minStake: MIN, applied: 0n, view: 0n },
        ],
        missingCourts: [],
        queue: {
          next: 1091n,
          last: 1093n,
          own: [
            { index: 1091n, court: 9n, value: 2000n * E18 },
            { index: 1093n, court: 5n, value: 0n },
          ],
        },
      },
    });
    const ethCalls = calls.filter((call) => call.method === "eth_call");
    expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
    expect(ethCalls.length).toBeGreaterThan(0);
    expect(ethCalls.every((call) => call.block === "0x2a0" && call.to?.toLowerCase() === MULTICALL3)).toBe(true);
  });

  it("probes the requested court in a bundle of its own: phase() then courts(id)", async () => {
    const { config, calls } = fixtureConfig(stakingAnswers(spec()));
    await readStaking(config, 1, JUROR, 7n);
    const probes = calls.filter((call) => call.inner?.length === 2 && call.inner[1]?.data.startsWith(COURTS));
    expect(probes).toHaveLength(1);
    expect(probes[0]?.inner?.[0]?.data).toBe(PHASE);
  });

  it("gives a court KlerosLiquid does not have as missing when courts(id) fails and phase() answers in the same bundle", async () => {
    const { config } = fixtureConfig(stakingAnswers(spec()));
    const result = await readStaking(config, 1, JUROR, 25n);
    expect(result.ok && result.read.missingCourts).toEqual([25n]);
    expect(result.ok && result.read.courts.map((court) => court.court)).toEqual([2n, 5n, 9n]);
  });

  it("is read-failed, never a missing court or a 0, when a request fails", async () => {
    const { config } = fixtureConfig(stakingAnswers(spec()), { failAggregate: () => true });
    expect(await readStaking(config, 1, JUROR, 25n)).toMatchObject({ ok: false, error: "read-failed" });
  });

  it("is read-failed, not a missing court, when only the probe's request fails", async () => {
    const { config, calls } = fixtureConfig(stakingAnswers(spec()), { failAggregate: (index) => index === 1 });
    expect(await readStaking(config, 1, JUROR, 7n)).toMatchObject({ ok: false, error: "read-failed" });
    // The second bundle sent is the probe (phase(), courts(7)).
    const bundles = calls.filter((call) => call.inner !== undefined);
    expect(bundles[1]?.inner?.map((inner) => inner.data.slice(0, 10))).toEqual([PHASE, COURTS]);
  });

  it("is read-failed when any call in a bundle fails (all or nothing)", async () => {
    const answers = stakingAnswers(spec()).filter((answer) => !answer.data.startsWith(JURORS));
    const { config } = fixtureConfig(answers);
    expect(await readStaking(config, 1, JUROR)).toMatchObject({ ok: false, error: "read-failed" });
  });

  it("scans no queue item and leaves `own` absent above MAX_QUEUE_SCAN pending items", async () => {
    const wide = { ...spec(), next: 1n, last: MAX_QUEUE_SCAN + 1n, queue: [] };
    const { config, calls } = fixtureConfig(stakingAnswers(wide));
    const result = await readStaking(config, 1, JUROR);
    expect(result.ok && result.read.queue).toEqual({ next: 1n, last: MAX_QUEUE_SCAN + 1n });
    expect(calls.some((call) => call.inner?.some((inner) => inner.data.startsWith(DELAYED)))).toBe(false);
  });

  it("scans exactly MAX_QUEUE_SCAN pending items", async () => {
    const full = {
      ...spec(),
      next: 1n,
      last: MAX_QUEUE_SCAN,
      queue: Array.from(
        { length: Number(MAX_QUEUE_SCAN) },
        (_, i) => [BigInt(i + 1), i === 2047 ? JUROR : OTHER, 9n, MIN] as [bigint, `0x${string}`, bigint, bigint],
      ),
    };
    const { config } = fixtureConfig(stakingAnswers(full));
    const result = await readStaking(config, 1, JUROR);
    expect(result.ok && result.read.queue.own).toEqual([{ index: MAX_QUEUE_SCAN, court: 9n, value: MIN }]);
  });

  it("reads no queue item when the queue is empty", async () => {
    const empty = { ...spec(), next: 1091n, last: 1090n, queue: [] };
    const { config, calls } = fixtureConfig(stakingAnswers(empty));
    const result = await readStaking(config, 1, JUROR);
    expect(result.ok && result.read.queue).toEqual({ next: 1091n, last: 1090n, own: [] });
    expect(calls.some((call) => call.inner?.some((inner) => inner.data.startsWith(DELAYED)))).toBe(false);
  });

  it("reads the stPNK balance and Gnosis contracts on chain 100", async () => {
    const gnosis = { ...stakingSpec(100, [[19n, 1200n * E18]], { balance: 5000n * E18 }) };
    const { config, calls } = fixtureConfig(stakingAnswers(gnosis));
    const result = await readStaking(config, 100, JUROR, 19n);
    expect(result.ok && result.read.balance).toBe(5000n * E18);
    expect(calls.some((call) => call.inner?.some((inner) => inner.to.toLowerCase() === addresses[100].pinakion))).toBe(
      true,
    );
  });

  it("refuses the zero address, a non-address, another chain and a court id setStake cannot carry", async () => {
    const { config, calls } = fixtureConfig(stakingAnswers(spec()));
    for (const [chainId, account, court] of [
      [1, zeroAddress, undefined],
      [1, "0x1234", undefined],
      [5, JUROR, undefined],
      [1, JUROR, 2n ** 96n],
      [1, JUROR, -1n],
      [1, JUROR, 3],
    ] as const)
      expect(await readStaking(config, chainId, account, court)).toEqual({ ok: false, error: "invalid-request" });
    expect(calls).toHaveLength(0);
  });

  it("is not-configured when a contract or the read RPC is missing", async () => {
    const { config } = fixtureConfig([]);
    expect(await readStaking(config, 11155111, JUROR)).toMatchObject({ ok: false, error: "not-configured" });
    const noRpc = { ...config, rpcUrls: {} };
    expect(await readStaking(noRpc, 1, JUROR)).toMatchObject({ ok: false, error: "not-configured" });
  });
});
