// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  availableToStake,
  checkStake,
  meetsMinStake,
  newStakeFrom,
  parsePnkAmount,
  stakePathCapReached,
  STAKING_PHASE,
  unstakeChangesNothing,
  withinAvailable,
  type StakeCheck,
  type StakingRead,
} from "./staking.ts";
import { E18, stakingRead } from "./testing/staking-fixture.ts";

const MIN = 1000n * E18;
/** uint128's largest value: the largest stake setStake(uint96, uint128) can carry. */
const MAX_STAKE = (1n << 128n) - 1n;

describe("availableToStake", () => {
  it("is balance minus total staked, negative when the balance fell below the stake", () => {
    expect(availableToStake(5000n * E18, 3000n * E18)).toBe(2000n * E18);
    expect(availableToStake(1000n * E18, 3000n * E18)).toBe(-2000n * E18);
  });
});

describe("unstakeChangesNothing", () => {
  it("is true while staking is open only for a court with no applied stake, and while it is paused only for a court with nothing left after the queue", () => {
    const stake = 5000n * E18;
    expect(unstakeChangesNothing(STAKING_PHASE, 0n, 0n)).toBe(true);
    expect(unstakeChangesNothing(STAKING_PHASE, 0n, stake)).toBe(true);
    expect(unstakeChangesNothing(STAKING_PHASE, stake, 0n)).toBe(false);
    expect(unstakeChangesNothing(STAKING_PHASE, stake, stake)).toBe(false);
    for (const phase of [1, 2]) {
      expect(unstakeChangesNothing(phase, 0n, 0n)).toBe(true);
      expect(unstakeChangesNothing(phase, stake, 0n)).toBe(true);
      expect(unstakeChangesNothing(phase, 0n, stake)).toBe(false);
      expect(unstakeChangesNothing(phase, stake, stake)).toBe(false);
    }
  });

  it("agrees with a passing exit check: no applied stake when it is not queued, nothing after the queue when it is", () => {
    for (const phase of [0, 1, 2])
      for (const [applied, view] of [
        [0n, 0n],
        [0n, 80_000n * E18],
        [5000n * E18, 5000n * E18],
        [5000n * E18, 0n],
        [5000n * E18, 80_000n * E18],
      ] as const) {
        const read = stakingRead({
          phase,
          balance: 0n,
          applied: applied === 0n ? [] : [[7n, applied]],
          view: [[7n, view]],
        });
        const check = checkStake(read, 7n, 0n);
        const entry = read.courts.find((each) => each.court === 7n);
        expect(check.ok && entry !== undefined).toBe(true);
        expect(unstakeChangesNothing(check.phase, entry?.applied ?? -1n, entry?.view ?? -1n)).toBe(
          check.queued ? entry?.view === 0n : entry?.applied === 0n,
        );
      }
  });

  it("is true exactly when unstaking leaves both the applied stake now and the stake after the queue as they are, in every phase, for queues whose requests all apply", () => {
    const [x, y] = [5000n * E18, 7000n * E18];
    // One court's stake once `values` have run in order from `start`: each request sets it. setStake(court, 0) is never
    // refused, and these values pass every check, so no request is dropped.
    const after = (start: bigint, values: readonly bigint[]) => values.reduce((_, value) => value, start);
    const pairs = new Set<string>();
    for (const phase of [0, 1, 2])
      for (const applied of [0n, x])
        for (const queue of [[], [0n], [x], [y], [0n, y], [y, 0n]] as const) {
          // Without the exit: the applied stake stays, and the queue runs on it.
          const view = after(applied, queue);
          // With it: while staking is open it applies now, before the queue; while paused it is queued after it.
          const open = phase === STAKING_PHASE;
          const appliedNow = open ? after(applied, [0n]) : applied;
          const end = open ? after(applied, [0n, ...queue]) : after(applied, [...queue, 0n]);
          pairs.add(`${String(applied)} ${String(view)}`);
          expect(
            unstakeChangesNothing(phase, applied, view),
            `phase ${String(phase)}, applied ${String(applied)}, queue ${queue.join(", ")}`,
          ).toBe(appliedNow === applied && end === view);
        }
    // The table's pairs: (0, 0), (0, x), (x, x), (x, 0), (x, y).
    for (const [applied, view] of [
      [0n, 0n],
      [0n, x],
      [x, x],
      [x, 0n],
      [x, y],
    ])
      expect(pairs.has(`${String(applied)} ${String(view)}`)).toBe(true);
  });
});

describe("meetsMinStake (rule 1)", () => {
  const minStake = 500n * E18;
  it("passes at or above the court minimum", () => {
    expect(meetsMinStake(500n * E18, minStake)).toBe(true);
    expect(meetsMinStake(501n * E18, minStake)).toBe(true);
  });
  it("passes a resulting 0: leaving the court from the form", () => {
    expect(meetsMinStake(0n, minStake)).toBe(true);
  });
  it("refuses between 0 and the minimum", () => {
    expect(meetsMinStake(500n * E18 - 1n, minStake)).toBe(false);
    expect(meetsMinStake(1n, minStake)).toBe(false);
  });
  it("is the form's change rule (change >= minStake - current) for every non-zero result", () => {
    const current = 1000n * E18;
    for (const change of [-999n * E18, -500n * E18, -500n * E18 - 1n, 0n, 7n * E18])
      expect(meetsMinStake(current + change, minStake)).toBe(change >= minStake - current);
  });
});

describe("withinAvailable (rule 2)", () => {
  it("caps the change at what is available", () => {
    expect(withinAvailable(100n, 100n)).toBe(true);
    expect(withinAvailable(101n, 100n)).toBe(false);
    expect(withinAvailable(-5000n, 100n)).toBe(true);
  });
  it("flips with a negative available, so any increase passes", () => {
    expect(withinAvailable(10_000n, -100n)).toBe(true);
    expect(withinAvailable(-100n, -100n)).toBe(true);
    expect(withinAvailable(-101n, -100n)).toBe(false);
  });
});

describe("stakePathCapReached (four-court condition over a list)", () => {
  const four = [0n, 2n, 5n, 9n];
  it("is reached for a fifth court", () => {
    expect(stakePathCapReached(four, 4n, 7n, 1n)).toBe(true);
  });
  it("is not reached for a court already in the list", () => {
    expect(stakePathCapReached(four, 4n, 5n, 1n)).toBe(false);
  });
  it("is not reached with three courts", () => {
    expect(stakePathCapReached([0n, 2n, 5n], 4n, 7n, 1n)).toBe(false);
  });
  it("is never reached for a stake of 0", () => {
    expect(stakePathCapReached(four, 4n, 7n, 0n)).toBe(false);
  });
});

describe("parsePnkAmount (exact; web3 toWei's accepted strings, up to uint128's largest value)", () => {
  it("reads whole and decimal amounts to the wei", () => {
    expect(parsePnkAmount("1")).toEqual({ ok: true, value: E18 });
    expect(parsePnkAmount("1.5")).toEqual({ ok: true, value: 15n * 10n ** 17n });
    expect(parsePnkAmount("0.000000000000000001")).toEqual({ ok: true, value: 1n });
    expect(parsePnkAmount("-5000000")).toEqual({ ok: true, value: -5_000_000n * E18 });
    expect(parsePnkAmount("123456.789012345678901234")).toEqual({ ok: true, value: 123456789012345678901234n });
  });
  it("reads '1.', '.5', '-.5' and '-0' as toWei does", () => {
    expect(parsePnkAmount("1.")).toEqual({ ok: true, value: E18 });
    expect(parsePnkAmount(".5")).toEqual({ ok: true, value: 5n * 10n ** 17n });
    expect(parsePnkAmount("-.5")).toEqual({ ok: true, value: -5n * 10n ** 17n });
    expect(parsePnkAmount("-0")).toEqual({ ok: true, value: 0n });
  });
  it("refuses a 19th decimal without rounding", () => {
    expect(parsePnkAmount("0.0000000000000000001")).toEqual({ ok: false, error: "too-many-decimals" });
    expect(parsePnkAmount("1.0000000000000000000")).toEqual({ ok: false, error: "too-many-decimals" });
  });
  it("refuses text that is not a decimal number", () => {
    for (const text of [
      "",
      "-",
      ".",
      "-.",
      "+1",
      " 1",
      "1 ",
      "1e3",
      "1,000",
      "1.2.3",
      "0x10",
      "1_000",
      "１",
      "--1",
      "1/2",
      "9:",
      "/",
      ":",
    ])
      expect(parsePnkAmount(text)).toEqual({ ok: false, error: "invalid-amount" });
    expect(parsePnkAmount(1)).toEqual({ ok: false, error: "invalid-amount" });
    expect(parsePnkAmount(undefined)).toEqual({ ok: false, error: "invalid-amount" });
  });
  it("reads leading zeros at any length (1,001, 1,002, 2,000 and 1,000,000 characters)", () => {
    for (const length of [1001, 1002, 2000, 1_000_000]) {
      const forms: [string, bigint][] = [
        [`${"0".repeat(length - 1)}1`, E18],
        [`${"0".repeat(length - 3)}1.5`, 15n * 10n ** 17n],
        [`-${"0".repeat(length - 2)}1`, -E18],
        [`-${"0".repeat(length - 4)}1.5`, -15n * 10n ** 17n],
        [`${"0".repeat(length - 1)}.`, 0n],
        [`-${"0".repeat(length - 1)}`, 0n],
      ];
      for (const [text, value] of forms) {
        expect(text).toHaveLength(length);
        expect(parsePnkAmount(text)).toEqual({ ok: true, value });
      }
    }
  });
  it("reads up to uint128's largest value in wei, in both signs, and refuses one wei more as too-large", () => {
    expect(MAX_STAKE).toBe(340282366920938463463374607431768211455n);
    const largest = "340282366920938463463.374607431768211455";
    const above = "340282366920938463463.374607431768211456";
    for (const zeros of ["", "0".repeat(1_000_000)]) {
      expect(parsePnkAmount(`${zeros}${largest}`)).toEqual({ ok: true, value: MAX_STAKE });
      expect(parsePnkAmount(`-${zeros}${largest}`)).toEqual({ ok: true, value: -MAX_STAKE });
      expect(parsePnkAmount(`${zeros}${above}`)).toEqual({ ok: false, error: "too-large" });
      expect(parsePnkAmount(`-${zeros}${above}`)).toEqual({ ok: false, error: "too-large" });
    }
    expect(parsePnkAmount("340282366920938463463")).toEqual({ ok: true, value: 340282366920938463463n * E18 });
    expect(parsePnkAmount("340282366920938463464")).toEqual({ ok: false, error: "too-large" });
    expect(parsePnkAmount("999999999999999999999")).toEqual({ ok: false, error: "too-large" });
    expect(parsePnkAmount("1000000000000000000000")).toEqual({ ok: false, error: "too-large" });
  });
  it("refuses a larger value as too-large at any length (1,001, 1,002, 2,000 and 1,000,000 digits)", () => {
    for (const length of [1001, 1002, 2000, 1_000_000]) {
      expect(parsePnkAmount(`1${"0".repeat(length - 1)}`)).toEqual({ ok: false, error: "too-large" });
      expect(parsePnkAmount("9".repeat(length))).toEqual({ ok: false, error: "too-large" });
      expect(parsePnkAmount(`-${"9".repeat(length - 1)}`)).toEqual({ ok: false, error: "too-large" });
      expect(parsePnkAmount(`${"9".repeat(length - 3)}.25`)).toEqual({ ok: false, error: "too-large" });
    }
  });
  it("checks the form first, then the decimals, then the size, on texts of any length", () => {
    const digits = "9".repeat(1_000_000);
    expect(parsePnkAmount(`${digits}x`)).toEqual({ ok: false, error: "invalid-amount" });
    expect(parsePnkAmount(`${digits}.1.0000000000000000001`)).toEqual({ ok: false, error: "invalid-amount" });
    expect(parsePnkAmount(`+${digits}`)).toEqual({ ok: false, error: "invalid-amount" });
    expect(parsePnkAmount(`${digits}.0000000000000000001`)).toEqual({ ok: false, error: "too-many-decimals" });
    expect(parsePnkAmount(`-${"0".repeat(1_000_000)}.0000000000000000001`)).toEqual({
      ok: false,
      error: "too-many-decimals",
    });
  });
  it("hands BigInt at most 21 integer digits or 18 decimals, whatever the length of the text", () => {
    const bigInt = vi.spyOn(globalThis, "BigInt");
    try {
      for (const text of [
        "9".repeat(1_000_000),
        `-${"9".repeat(999_996)}.25`,
        `${"0".repeat(1_000_000)}1.5`,
        `1${"0".repeat(1000)}`,
        "1000000000000000000000",
        "340282366920938463463.374607431768211455",
      ])
        parsePnkAmount(text);
      const lengths = bigInt.mock.calls.map(([value]) => String(value).length);
      expect(lengths.length).toBeGreaterThan(0);
      expect(Math.max(...lengths)).toBeLessThanOrEqual(21);
    } finally {
      bigInt.mockRestore();
    }
  });
});

describe("newStakeFrom (shown stake + typed change)", () => {
  const base = 1500n * E18 + 123n;
  it("adds the change exactly", () => {
    expect(newStakeFrom(base, "250.5")).toEqual({ ok: true, value: base + 2505n * 10n ** 17n });
    expect(newStakeFrom(base, "-500")).toEqual({ ok: true, value: base - 500n * E18 });
  });
  it("reaches exactly 0 with minus the shown stake, fractional stakes included", () => {
    expect(newStakeFrom(base, "-1500.000000000000000123")).toEqual({ ok: true, value: 0n });
  });
  it("refuses a result below 0 or above uint128", () => {
    expect(newStakeFrom(base, "-1500.000000000000000124")).toEqual({ ok: false, error: "negative-stake" });
    expect(newStakeFrom(0n, (2n ** 128n).toString())).toEqual({ ok: false, error: "too-large" });
  });
  it("passes the parser's errors on", () => {
    expect(newStakeFrom(base, "1.0000000000000000001")).toEqual({ ok: false, error: "too-many-decimals" });
    expect(newStakeFrom(base, "abc")).toEqual({ ok: false, error: "invalid-amount" });
    expect(newStakeFrom(-1n, "1")).toEqual({ ok: false, error: "invalid-amount" });
  });
  it("reads a typed change of any length", () => {
    expect(newStakeFrom(base, `${"0".repeat(999_999)}1`)).toEqual({ ok: true, value: base + E18 });
    expect(newStakeFrom(base, `-${"0".repeat(999_996)}1.5`)).toEqual({ ok: true, value: base - 15n * 10n ** 17n });
  });
  it("refuses a change above uint128 as too-large and one below minus uint128 as negative-stake, at any length", () => {
    expect(newStakeFrom(0n, "340282366920938463463.374607431768211455")).toEqual({ ok: true, value: MAX_STAKE });
    expect(newStakeFrom(MAX_STAKE, "-340282366920938463463.374607431768211455")).toEqual({ ok: true, value: 0n });
    for (const stake of [0n, base, MAX_STAKE]) {
      expect(newStakeFrom(stake, "340282366920938463463.374607431768211456")).toEqual({
        ok: false,
        error: "too-large",
      });
      expect(newStakeFrom(stake, "-340282366920938463463.374607431768211456")).toEqual({
        ok: false,
        error: "negative-stake",
      });
      expect(newStakeFrom(stake, `1${"0".repeat(1000)}`)).toEqual({ ok: false, error: "too-large" });
      expect(newStakeFrom(stake, "9".repeat(1_000_000))).toEqual({ ok: false, error: "too-large" });
      expect(newStakeFrom(stake, `-${"9".repeat(40)}`)).toEqual({ ok: false, error: "negative-stake" });
      expect(newStakeFrom(stake, `-${"9".repeat(1_000_000)}`)).toEqual({ ok: false, error: "negative-stake" });
    }
  });
  it("takes a base from 0 to uint128's largest value (a stake setStake can carry)", () => {
    expect(newStakeFrom(MAX_STAKE, "0")).toEqual({ ok: true, value: MAX_STAKE });
    expect(newStakeFrom(MAX_STAKE + 1n, "-1")).toEqual({ ok: false, error: "invalid-amount" });
  });
});

const ok = (
  phase: number,
  prediction: StakeCheck["prediction"],
  warnings: StakeCheck["warnings"] = [],
): StakeCheck => ({
  ok: true,
  phase,
  queued: phase !== 0,
  prediction,
  warnings,
});
const blocked = (phase: number, blockedBy: StakeCheck["blockedBy"]): StakeCheck => ({
  ok: false,
  blockedBy,
  phase,
  queued: phase !== 0,
  warnings: [],
});

const fourCourts: [bigint, bigint][] = [
  [2n, MIN],
  [5n, MIN],
  [9n, MIN],
  [13n, MIN],
];
const threeCourts = fourCourts.slice(0, 3);
const plenty = 100_000n * E18;

describe("checkStake in the staking phase: KlerosLiquid's own checks on the applied state", () => {
  it("blocks a fifth court when four are applied", () => {
    const read = stakingRead({ balance: plenty, applied: fourCourts, courts: [7n] });
    expect(checkStake(read, 7n, MIN)).toEqual(blocked(0, "cap"));
  });
  it("allows the fifth court once one of the four is unstaked, and the unstake itself", () => {
    expect(checkStake(stakingRead({ balance: plenty, applied: fourCourts, courts: [7n] }), 13n, 0n)).toEqual(
      ok(0, "applies"),
    );
    expect(checkStake(stakingRead({ balance: plenty, applied: threeCourts, courts: [7n] }), 7n, MIN)).toEqual(
      ok(0, "applies"),
    );
  });
  it("allows a change in a court with an applied stake at four courts (the contract's exemption)", () => {
    expect(checkStake(stakingRead({ balance: plenty, applied: fourCourts }), 5n, 2n * MIN)).toEqual(ok(0, "applies"));
  });
  it("exempts a court whose applied stake is 1 wei", () => {
    const read = stakingRead({
      balance: plenty,
      applied: [...threeCourts, [13n, 1n]],
      minStakes: [[13n, 0n]],
    });
    expect(checkStake(read, 13n, MIN)).toEqual(ok(0, "applies"));
  });
  it("counts the applied list as returned: a court listed twice counts twice", () => {
    const read = stakingRead({ balance: plenty, applied: [...threeCourts], courts: [7n] });
    const twice = { ...read, applied: { ...read.applied, courtIds: [2n, 5n, 9n, 9n] } } as StakingRead;
    expect(checkStake(twice, 7n, MIN)).toEqual(blocked(0, "cap"));
  });
  it("allows a court the contract accepts though a queued new court fills the fourth path, and warns the queued one will be dropped", () => {
    const read = stakingRead({
      balance: plenty,
      applied: threeCourts,
      own: [[1091n, 13n, MIN]],
      view: fourCourts,
      courts: [7n],
    });
    expect(checkStake(read, 7n, MIN)).toEqual(
      ok(0, "applies", [
        { kind: "queued-dropped", index: 1091n, court: 13n, value: MIN, by: "cap", becauseOfThis: true },
      ]),
    );
  });
  it("blocks a fifth court though a queued unstake will free a path later", () => {
    const read = stakingRead({
      balance: plenty,
      applied: fourCourts,
      own: [[1091n, 13n, 0n]],
      view: threeCourts,
      courts: [7n],
    });
    expect(checkStake(read, 7n, MIN)).toEqual(blocked(0, "cap"));
  });
  it("allows a change and warns that an older queued value for the court replaces it when executed", () => {
    const read = stakingRead({
      balance: plenty,
      applied: [
        [2n, MIN],
        [5n, MIN],
      ],
      own: [[1091n, 5n, 3n * MIN]],
    });
    expect(checkStake(read, 5n, 2n * MIN)).toEqual(
      ok(0, "applies", [{ kind: "overwritten-by-queued", index: 1091n, finalStake: 3n * MIN }]),
    );
  });
  it("warns no replacement when the older queued value equals the one sent", () => {
    const read = stakingRead({ balance: plenty, applied: [[5n, MIN]], own: [[1091n, 5n, 3n * MIN]] });
    expect(checkStake(read, 5n, 3n * MIN)).toEqual(ok(0, "applies"));
  });
  it("leaving a court whose only stake is queued changes nothing now and warns the queued stake applies later", () => {
    const read = stakingRead({ balance: plenty, applied: [[2n, MIN]], own: [[1091n, 5n, 2n * MIN]] });
    expect(checkStake(read, 5n, 0n)).toEqual(
      ok(0, "applies", [{ kind: "overwritten-by-queued", index: 1091n, finalStake: 2n * MIN }]),
    );
  });
  it("names the last queued value for the court when several are pending", () => {
    const read = stakingRead({
      balance: plenty,
      applied: [[5n, MIN]],
      own: [
        [1091n, 5n, 3n * MIN],
        [1092n, 5n, 4n * MIN],
      ],
    });
    expect(checkStake(read, 5n, 2n * MIN)).toEqual(
      ok(0, "applies", [{ kind: "overwritten-by-queued", index: 1092n, finalStake: 4n * MIN }]),
    );
  });
  it("warns a queued increase this stake leaves without balance, and one dropped anyway", () => {
    const read = stakingRead({
      balance: 3000n * E18,
      applied: [[2n, MIN]],
      own: [
        [1091n, 5n, 1500n * E18],
        [1092n, 9n, 500n * E18],
      ],
      courts: [13n],
    });
    expect(checkStake(read, 13n, MIN)).toEqual(
      ok(0, "applies", [
        { kind: "queued-dropped", index: 1091n, court: 5n, value: 1500n * E18, by: "balance", becauseOfThis: true },
        { kind: "queued-dropped", index: 1092n, court: 9n, value: 500n * E18, by: "min", becauseOfThis: false },
      ]),
    );
  });
  it("allows exactly 0 and the minimum, blocks the minimum minus 1 wei", () => {
    const read = stakingRead({ balance: plenty, applied: [[2n, 5n * MIN]] });
    expect(checkStake(read, 2n, 0n)).toEqual(ok(0, "applies"));
    expect(checkStake(read, 2n, MIN)).toEqual(ok(0, "applies"));
    expect(checkStake(read, 2n, MIN - 1n)).toEqual(blocked(0, "below-min"));
  });
  it("checks the balance against the applied total: equal passes, 1 wei more is blocked", () => {
    const read = stakingRead({ balance: 3000n * E18, applied: [[2n, MIN]], courts: [5n] });
    expect(checkStake(read, 5n, 2000n * E18)).toEqual(ok(0, "applies"));
    expect(checkStake(read, 5n, 2000n * E18 + 1n)).toEqual(blocked(0, "balance"));
    expect(checkStake(read, 2n, 3000n * E18)).toEqual(ok(0, "applies"));
  });
  it("with the balance below the stake: allows the full exit and a decrease to the balance, blocks a smaller decrease", () => {
    const read = stakingRead({ balance: 78_000n * E18, applied: [[4n, 80_000n * E18]] });
    expect(checkStake(read, 4n, 0n)).toEqual(ok(0, "applies"));
    expect(checkStake(read, 4n, 78_000n * E18)).toEqual(ok(0, "applies"));
    expect(checkStake(read, 4n, 79_000n * E18)).toEqual(blocked(0, "balance"));
  });
  it("ignores the ExtraViews totals in the staking phase", () => {
    const read = stakingRead({
      balance: 3000n * E18,
      applied: [[2n, MIN]],
      view: [[2n, 2900n * E18]],
      courts: [5n],
    });
    expect(checkStake(read, 5n, 2000n * E18)).toEqual(ok(0, "applies"));
  });
  it("checks in the contract's order: below-min before cap before balance", () => {
    const read = stakingRead({ balance: 0n, applied: fourCourts, courts: [7n] });
    expect(checkStake(read, 7n, MIN - 1n)).toEqual(blocked(0, "below-min"));
    expect(checkStake(read, 7n, MIN)).toEqual(blocked(0, "cap"));
    expect(checkStake(read, 2n, 2n * MIN)).toEqual(blocked(0, "balance"));
  });
  it("keeps the decision when the queue was not scanned, with a queue-unknown warning", () => {
    const read = stakingRead({ balance: plenty, applied: threeCourts, own: undefined, courts: [7n] });
    expect(checkStake(read, 7n, MIN)).toEqual(ok(0, "applies", [{ kind: "queue-unknown" }]));
    expect(
      checkStake(stakingRead({ balance: plenty, applied: fourCourts, own: undefined, courts: [7n] }), 7n, MIN),
    ).toEqual(blocked(0, "cap"));
  });
});

describe("checkStake outside the staking phase: the form's rules, the cap only predicted", () => {
  it("allows a new court while a queued new court fills the fourth path, predicting it is dropped by the cap", () => {
    const read = stakingRead({
      phase: 1,
      balance: plenty,
      applied: threeCourts,
      own: [[1091n, 13n, MIN]],
      courts: [7n],
    });
    expect(checkStake(read, 7n, MIN)).toEqual(ok(1, "dropped-by-cap"));
  });
  it("predicts a new court applies after a queued unstake frees a path", () => {
    const read = stakingRead({ phase: 2, balance: plenty, applied: fourCourts, own: [[1091n, 13n, 0n]], courts: [7n] });
    expect(checkStake(read, 7n, MIN)).toEqual(ok(2, "applies"));
  });
  it("never blocks a fifth court; predicts the cap drops it", () => {
    const read = stakingRead({ phase: 1, balance: plenty, applied: fourCourts, own: [], courts: [7n] });
    expect(checkStake(read, 7n, MIN)).toEqual(ok(1, "dropped-by-cap"));
  });
  it("allows exactly 0, blocks between 0 and the minimum", () => {
    const read = stakingRead({ phase: 1, balance: plenty, applied: [[2n, 5n * MIN]] });
    expect(checkStake(read, 2n, 0n)).toEqual(ok(1, "applies"));
    expect(checkStake(read, 2n, MIN - 1n)).toEqual(blocked(1, "below-min"));
    expect(checkStake(read, 2n, MIN)).toEqual(ok(1, "applies"));
  });
  it("rule 2: blocks a change above the available amount; equal passes", () => {
    const read = stakingRead({ phase: 1, balance: 3000n * E18, applied: [[2n, MIN]], courts: [5n] });
    expect(checkStake(read, 5n, 2000n * E18)).toEqual(ok(1, "applies"));
    expect(checkStake(read, 5n, 2000n * E18 + 1n)).toEqual(blocked(1, "available"));
  });
  it("rule 2 uses the shown (ExtraViews) stake and total", () => {
    const read = stakingRead({
      phase: 1,
      balance: 3000n * E18,
      applied: [[2n, MIN]],
      view: [[2n, 2500n * E18]],
      own: [[1091n, 2n, 2500n * E18]],
    });
    expect(checkStake(read, 2n, 3000n * E18)).toEqual(ok(1, "applies"));
    expect(checkStake(read, 2n, 3000n * E18 + 1n)).toEqual(blocked(1, "available"));
  });
  it("rule 2 with the balance below the stake: allows 0, any increase and a decrease down to the shortfall; blocks a larger decrease", () => {
    const read = stakingRead({ phase: 1, balance: 78_000n * E18, applied: [[4n, 80_000n * E18]] });
    expect(checkStake(read, 4n, 0n)).toEqual(ok(1, "applies"));
    expect(checkStake(read, 4n, 81_000n * E18)).toEqual(ok(1, "dropped-by-balance"));
    expect(checkStake(read, 4n, 78_000n * E18)).toEqual(ok(1, "applies"));
    expect(checkStake(read, 4n, 78_000n * E18 - 1n)).toEqual(blocked(1, "available"));
  });
  it("warns about this account's pending items the simulation drops (they run before this one)", () => {
    const read = stakingRead({
      phase: 1,
      balance: plenty,
      applied: fourCourts,
      own: [[1091n, 7n, MIN]],
      courts: [7n],
    });
    expect(checkStake(read, 2n, 0n)).toEqual(
      ok(1, "applies", [
        { kind: "queued-dropped", index: 1091n, court: 7n, value: MIN, by: "cap", becauseOfThis: false },
      ]),
    );
  });
  it("removes the unstaked court itself from the simulated list (swap with the last), not the last one", () => {
    // [2, 5, 9] -> unstake 2 -> [9, 5] -> unstake 9 -> [5] -> 13 -> [5, 13] -> 7 -> [5, 13, 7]: 7 applies, then the
    // request finds three paths in use.
    const read = stakingRead({
      phase: 1,
      balance: plenty,
      maxStakePaths: 3n,
      applied: threeCourts,
      own: [
        [1091n, 2n, 0n],
        [1092n, 9n, 0n],
        [1093n, 13n, MIN],
        [1094n, 7n, MIN],
      ],
      courts: [1n],
    });
    expect(checkStake(read, 1n, MIN)).toEqual(ok(1, "dropped-by-cap"));
  });
  it("predicts unknown when the queue was not scanned", () => {
    const read = stakingRead({ phase: 1, balance: plenty, applied: threeCourts, own: undefined, courts: [7n] });
    expect(checkStake(read, 7n, MIN)).toEqual(ok(1, "unknown", [{ kind: "queue-unknown" }]));
  });
});

describe("checkStake: requests it cannot evaluate are blocked values", () => {
  it("blocks a court KlerosLiquid does not have, in every phase", () => {
    for (const phase of [0, 1, 2])
      expect(checkStake(stakingRead({ phase, balance: plenty, applied: [], missing: [25n] }), 25n, MIN)).toEqual(
        blocked(phase, "unknown-court"),
      );
  });
  it("blocks a court the read has no values for", () => {
    expect(checkStake(stakingRead({ balance: plenty, applied: [] }), 3n, MIN)).toEqual(blocked(0, "court-not-read"));
  });
  it("blocks values setStake cannot carry", () => {
    const read = stakingRead({ balance: plenty, applied: [[2n, MIN]] });
    expect(checkStake(read, 2n, -1n)).toEqual(blocked(0, "invalid-request"));
    expect(checkStake(read, 2n, 2n ** 128n)).toEqual(blocked(0, "invalid-request"));
    expect(checkStake(read, 2n ** 96n, MIN)).toEqual(blocked(0, "invalid-request"));
    expect(checkStake(read, 2n, 1 as unknown as bigint)).toEqual(blocked(0, "invalid-request"));
    expect(checkStake({} as StakingRead, 2n, MIN)).toEqual({
      ok: false,
      blockedBy: "invalid-request",
      phase: -1,
      queued: true,
      warnings: [],
    });
  });
  it("is a blocked value, never a throw, for a read whose property read throws", () => {
    const read = stakingRead({ balance: plenty, applied: [[2n, MIN]] });
    const throwing = (key: keyof StakingRead) =>
      Object.defineProperty({ ...read }, key, {
        get: () => {
          throw new Error("read");
        },
      });
    const unreadable = blocked(-1, "invalid-request");
    expect(checkStake(throwing("phase"), 2n, 0n)).toEqual(unreadable);
    expect(checkStake(throwing("courts"), 2n, 0n)).toEqual(blocked(0, "invalid-request"));
    const allThrow = new Proxy({} as StakingRead, {
      get: () => {
        throw new Error("read");
      },
    });
    expect(checkStake(allThrow, 2n, 0n)).toEqual(unreadable);
  });
});

// KlerosLiquid._setStake (KlerosLiquid.sol:859-901) written out again for one account, statement by statement, as an
// independent check of checkStake's simulation on random queues.
type Juror = { subcourtIDs: bigint[]; stakedTokens: bigint };
function referenceSetStake(
  juror: Juror,
  stakeOf: Map<bigint, bigint>,
  courts: Map<bigint, bigint>,
  balance: bigint,
  maxStakePaths: bigint,
  subcourtID: bigint,
  stake: bigint,
): boolean {
  const minStake = courts.get(subcourtID);
  if (minStake === undefined) return false;
  if (!(stake === 0n || minStake <= stake)) return false;
  const currentStake = stakeOf.get(subcourtID) ?? 0n;
  if (!(stake === 0n || currentStake > 0n || BigInt(juror.subcourtIDs.length) < maxStakePaths)) return false;
  const newTotalStake = juror.stakedTokens - currentStake + stake;
  if (!(stake === 0n || balance >= newTotalStake)) return false;
  juror.stakedTokens = newTotalStake;
  if (stake === 0n) {
    for (let i = 0; i < juror.subcourtIDs.length; i++)
      if (juror.subcourtIDs[i] === subcourtID) {
        juror.subcourtIDs[i] = juror.subcourtIDs[juror.subcourtIDs.length - 1] as bigint;
        juror.subcourtIDs.length--;
        break;
      }
  } else if (currentStake === 0n) juror.subcourtIDs.push(subcourtID);
  stakeOf.set(subcourtID, stake);
  return true;
}

function random(seed: number) {
  let state = seed >>> 0;
  return (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
}

describe("checkStake against KlerosLiquid._setStake written out again, on random queues", () => {
  it("agrees on the decision, the prediction and every pending item's fate (5,000 cases)", () => {
    const pick = random(20261118);
    const amounts = [0n, 1n, 50n, 100n, 500n, 1000n, 2500n, 5000n];
    for (let round = 0; round < 5000; round++) {
      const maxStakePaths = BigInt(2 + pick(3));
      const courts = new Map<bigint, bigint>();
      for (let court = 0n; court < 7n; court++) courts.set(court, [0n, 1n, 100n, 1000n][pick(4)] as bigint);
      // A consistent applied state: random set-stakes from nothing with a large balance.
      const juror: Juror = { subcourtIDs: [], stakedTokens: 0n };
      const stakeOf = new Map<bigint, bigint>();
      for (let step = pick(8); step > 0; step--)
        referenceSetStake(
          juror,
          stakeOf,
          courts,
          10n ** 9n,
          maxStakePaths,
          BigInt(pick(7)),
          amounts[pick(8)] as bigint,
        );
      const balance = [0n, 1000n, 3000n, 6000n, 10n ** 9n][pick(5)] as bigint;
      const own = Array.from({ length: pick(5) }, (_, i) => ({
        index: 2000n + BigInt(i),
        court: BigInt(pick(7)),
        value: amounts[pick(8)] as bigint,
      }));
      const phase = [0, 1, 2][pick(3)] as number;
      const court = BigInt(pick(7));
      const value = amounts[pick(8)] as bigint;
      const read: StakingRead = {
        chainId: 1,
        account: "0x00000000000000000000000000000000000A11cE",
        blockNumber: 1n,
        phase,
        maxStakePaths,
        balance,
        applied: { courtIds: [...juror.subcourtIDs], stakedTokens: juror.stakedTokens, lockedTokens: 0n },
        // Rule 2 sees a total of 0, so only the contract's own checks decide in these cases.
        view: { courtIds: [], stakedTokens: 0n, lockedTokens: 0n },
        courts: [...courts].map(([id, minStake]) => ({
          court: id,
          minStake,
          applied: stakeOf.get(id) ?? 0n,
          view: 0n,
        })),
        missingCourts: [],
        queue: { next: 2000n, last: 2000n + BigInt(own.length) - 1n, own },
      };
      const outcomes = (items: { court: bigint; value: bigint }[]) => {
        const j = { subcourtIDs: [...juror.subcourtIDs], stakedTokens: juror.stakedTokens };
        const s = new Map(stakeOf);
        const done = items.map((item) =>
          referenceSetStake(j, s, courts, balance, maxStakePaths, item.court, item.value),
        );
        return { done, final: s.get(court) ?? 0n };
      };
      const check = checkStake(read, court, value);
      const without = outcomes(own).done;
      if (phase === 0) {
        const now = outcomes([{ court, value }]);
        expect(check.ok).toBe(now.done[0]);
        if (!check.ok) continue;
        const all = outcomes([{ court, value }, ...own]);
        const later = own.filter((item, i) => item.court === court && all.done[i + 1]);
        const expected = [
          ...(all.final !== value && later.length > 0
            ? [{ kind: "overwritten-by-queued", index: later[later.length - 1]?.index, finalStake: all.final }]
            : []),
          ...own.flatMap((item, i) => (all.done[i + 1] ? [] : [{ index: item.index, becauseOfThis: without[i] }])),
        ];
        expect(
          check.warnings.map((w) =>
            w.kind === "queued-dropped" ? { index: w.index, becauseOfThis: w.becauseOfThis } : w,
          ),
        ).toEqual(expected);
      } else {
        // Rule 1, and rule 2 with a shown total and court stake of 0: the value is at most the balance.
        const minStake = courts.get(court) as bigint;
        expect(check.ok).toBe(value === 0n || (value >= minStake && value <= balance));
        if (!check.ok) continue;
        const all = outcomes([...own, { court, value }]);
        expect(check.prediction === "applies").toBe(all.done[own.length]);
        expect(check.warnings.map((w) => (w.kind === "queued-dropped" ? w.index : undefined))).toEqual(
          own.flatMap((item, i) => (all.done[i] ? [] : [item.index])),
        );
      }
    }
  });
});
