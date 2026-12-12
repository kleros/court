// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  availableToStake,
  checkStake,
  meetsMinStake,
  newStakeFrom,
  parsePnkAmount,
  withinAvailable,
  type StakingRead,
} from "./staking.ts";
import { JUROR } from "./testing/staking-fixture.ts";
import { stakingOracle } from "./testing/staking-oracle.ts";

// The oracle: the previous app's stake form rules (copied verbatim into the oracle script) and web3 1.5.2's toWei, run
// on the form's strings, against ours. Outside the staking phase checkStake decides with the form's two rules, and a
// resulting court stake of exactly 0 passes (D-42).

const COURT = 2n;

/** A generating-phase read with the form's numbers: ExtraViews total and court stake, balance, minStake. */
function formRead(c: { balance: string; stakedTokens: string; stake: string; minStake: string }): StakingRead {
  return {
    chainId: 1,
    account: JUROR,
    blockNumber: 1n,
    phase: 1,
    maxStakePaths: 4n,
    balance: BigInt(c.balance),
    applied: { courtIds: [], stakedTokens: 0n, lockedTokens: 0n },
    view: { courtIds: [COURT], stakedTokens: BigInt(c.stakedTokens), lockedTokens: 0n },
    courts: [{ court: COURT, minStake: BigInt(c.minStake), applied: 0n, view: BigInt(c.stake) }],
    missingCourts: [],
    queue: { next: 1n, last: 0n, own: [] },
  };
}

describe("stake form rules against the previous app's (outside the staking phase)", () => {
  const rows = stakingOracle.rules.flatMap((c) => c.rows.map((row) => ({ c, row })));

  it("covers every form state and typed string the oracle ran", () => {
    expect(stakingOracle.rules).toHaveLength(66);
    expect(rows).toHaveLength(1354);
  });

  it("C6: computes the oracle's available amount and minimum change", () => {
    for (const c of stakingOracle.rules) {
      expect(availableToStake(BigInt(c.balance), BigInt(c.stakedTokens))).toBe(BigInt(c.max));
      expect(BigInt(c.minStake) - BigInt(c.stake)).toBe(BigInt(c.min));
    }
  });

  it("C4: sends the oracle's value for every string toWei accepts and refuses every string it refuses", () => {
    for (const { c, row } of rows) {
      const [input, , , sent] = row;
      const ours = newStakeFrom(BigInt(c.stake), input);
      if (sent === null) expect(ours.ok, input).toBe(false);
      else if (BigInt(sent) < 0n) expect(ours, input).toEqual({ ok: false, error: "negative-stake" });
      else expect(ours, input).toEqual({ ok: true, value: BigInt(sent) });
    }
  });

  it("passes a resulting stake of exactly 0 (D-42) and decides every other row with the oracle's two rules", () => {
    let d42Rule1 = 0;
    let d42Rule2 = 0;
    for (const { c, row } of rows) {
      const [input, rule1, rule2] = row;
      const value = newStakeFrom(BigInt(c.stake), input);
      const masterPasses = rule1 === true && rule2 === true;
      if (!value.ok) {
        // No value to send: the oracle's rules refuse it too (toWei throws, or the result is below 0 and fails rule 1).
        expect(masterPasses, `${input} on ${c.stake}`).toBe(false);
        continue;
      }
      const check = checkStake(formRead(c), COURT, value.value);
      if (value.value === 0n) {
        expect(check.ok, `${input} on ${c.stake}`).toBe(true);
        if (rule1 === false) d42Rule1++;
        if (rule2 === false) d42Rule2++;
        continue;
      }
      expect(check.ok, `${input} on ${c.stake}`).toBe(masterPasses);
      if (!masterPasses) expect(check.blockedBy).toBe(rule1 === false ? "below-min" : "available");
    }
    // Both rules have rows with a resulting 0 (D-42): rule 1 with a minStake above 0, rule 2 with a negative available
    // amount.
    expect(d42Rule1).toBeGreaterThan(0);
    expect(d42Rule2).toBeGreaterThan(0);
  });

  it("rule functions: rule 1 passes a resulting 0 (D-42) and agrees with the oracle on every other row; rule 2 agrees on the change", () => {
    for (const { c, row } of rows) {
      const [input, rule1, rule2, sent] = row;
      if (sent === null) continue;
      const newStake = BigInt(sent);
      const change = newStake - BigInt(c.stake);
      expect(meetsMinStake(newStake, BigInt(c.minStake)), input).toBe(rule1 === true || newStake === 0n);
      expect(withinAvailable(change, availableToStake(BigInt(c.balance), BigInt(c.stakedTokens))), input).toBe(
        rule2 === true,
      );
    }
  });
});

describe("parsePnkAmount against web3 1.5.2 toWei", () => {
  /** uint128's largest value: the largest amount parsePnkAmount reads (in both signs). */
  const MAX_STAKE = (1n << 128n) - 1n;
  const fits = (wei: bigint): boolean => wei <= MAX_STAKE && wei >= -MAX_STAKE;
  /** Ours for a toWei result: refused when toWei throws, toWei's wei when it fits uint128, too-large above. */
  const oursFor = (wei: string | null) =>
    wei === null
      ? { ok: false, error: expect.stringMatching(/^(invalid-amount|too-many-decimals)$/) }
      : fits(BigInt(wei))
        ? { ok: true, value: BigInt(wei) }
        : { ok: false, error: "too-large" };

  it("accepts the strings toWei accepts with the same wei up to uint128's largest value, refuses larger ones as too-large and every string toWei refuses", () => {
    expect(stakingOracle.toWei.length).toBeGreaterThan(300);
    expect(stakingOracle.toWei.filter(([, wei]) => wei !== null && !fits(BigInt(wei))).length).toBeGreaterThan(0);
    for (const [input, wei] of stakingOracle.toWei)
      expect(parsePnkAmount(input), JSON.stringify(input)).toEqual(oursFor(wei));
  });

  it("agrees with toWei on every string the previous app's input parser hands over", () => {
    for (const [typed, parsed, wei] of stakingOracle.parser)
      expect(parsePnkAmount(parsed), JSON.stringify(typed)).toEqual(oursFor(wei));
  });
});
