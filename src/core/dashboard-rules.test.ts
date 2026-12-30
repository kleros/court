// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import {
  COUNT_UNVOTED_ROUNDS,
  ONGOING_CARD_LIMIT,
  caseFigures,
  casesCard,
  countRounds,
  nativeCoin,
  ongoingOrder,
  parseDraws,
  parseShifts,
  performancePercent,
  rewardTotals,
  roundPaid,
  roundVerdict,
  seatCoherent,
  type CaseFacts,
  type OpenCase,
  type RoundVerdict,
} from "./dashboard-rules.ts";
import type { VoteSlot } from "./dispute.ts";
import { drawRow, shiftRow } from "./testing/dashboard-fixture.ts";

const juror = "0x00000000000000000000000000000000000A11cE" as Address;
const other = "0x0000000000000000000000000000000000000B0b" as Address;
const COMMIT = `0x${"ab".repeat(32)}` as Hex;
const NO_COMMIT = `0x${"00".repeat(32)}` as Hex;

describe("parseDraws and parseShifts", () => {
  it("read the rows as numbers, in returned order, whatever the letter case of the address", () => {
    expect(
      parseDraws([drawRow(juror, 1052, 1, 4), drawRow(juror.toUpperCase().replace("0X", "0x"), 7, 0, 0)], juror),
    ).toEqual([
      { disputeId: 1052n, appeal: 1n, voteId: 4n },
      { disputeId: 7n, appeal: 0n, voteId: 0n },
    ]);
    expect(
      parseShifts([shiftRow(juror, 9, 0, 0n, -2200n * 10n ** 18n), shiftRow(juror, 9, 1, 16n, 0n)], juror),
    ).toEqual([
      { disputeId: 9n, eth: 0n, pnk: -2200n * 10n ** 18n },
      { disputeId: 9n, eth: 16n, pnk: 0n },
    ]);
    expect(parseDraws([], juror)).toEqual([]);
  });

  it("refuse the whole list for any row that breaks a rule, never a shorter list", () => {
    const good = drawRow(juror, 5, 0, 1);
    for (const bad of [
      { ...good, disputeID: "" },
      { ...good, disputeID: "-1" },
      { ...good, appeal: "1e3" },
      { ...good, voteID: "01" },
      { ...good, voteID: 3 },
      { ...good, address: other.toLowerCase() },
      { ...good, id: undefined },
      null,
      "row",
    ])
      expect(parseDraws([drawRow(juror, 4, 0, 0), bad], juror)).toBeUndefined();
    expect(parseDraws([good, { ...good, id: "x" }], juror)).toBeUndefined();
    expect(parseDraws([good, { ...drawRow(juror, 6, 0, 0), id: good.id }], juror)).toBeUndefined();
    expect(parseDraws({ length: 0 }, juror)).toBeUndefined();

    const shift = shiftRow(juror, 5, 0, 1n, 1n);
    for (const bad of [
      { ...shift, ETHAmount: "" },
      { ...shift, tokenAmount: "1.5" },
      { ...shift, tokenAmount: "-0" },
      { ...shift, tokenAmount: `${1n << 255n}` },
      { ...shift, ETHAmount: null },
      { ...shift, address: other },
      { ...shift, disputeID: "x" },
    ])
      expect(parseShifts([shift, bad], juror)).toBeUndefined();
    expect(parseShifts([shift, { ...shiftRow(juror, 6, 0, 1n, 1n), id: shift.id }], juror)).toBeUndefined();
    expect(parseShifts([shiftRow(juror, 5, 0, 0n, -(1n << 255n))], juror)).toEqual([
      { disputeId: 5n, eth: 0n, pnk: -(1n << 255n) },
    ]);
  });
});

describe("rewardTotals (P25 NO: net sums)", () => {
  it("sums every shift, PNK lost included as negative tokenAmount, exactly in wei", () => {
    const shifts = parseShifts(
      [
        shiftRow(juror, 1, 0, 16_000_000_000_000_001n, 1_100n * 10n ** 18n),
        shiftRow(juror, 2, 0, 0n, -2_200n * 10n ** 18n),
        shiftRow(juror, 3, 0, 0n, 0n),
        shiftRow(juror, 3, 1, 45n * 10n ** 18n, 7n),
      ],
      juror,
    );
    expect(rewardTotals(shifts ?? [])).toEqual({
      eth: 45n * 10n ** 18n + 16_000_000_000_000_001n,
      pnk: -1_100n * 10n ** 18n + 7n,
      shifts: 4,
    });
  });

  it("gives 0 and 0 with a count of 0 for no shift (empty, not a failure)", () => {
    expect(rewardTotals([])).toEqual({ eth: 0n, pnk: 0n, shifts: 0 });
  });
});

describe("roundPaid (one pass or two, KlerosLiquid.sol:615-625)", () => {
  const notTied = { tied: false, winningChoice: 1n };
  const tied = { tied: true, winningChoice: 0n };

  it("one pass (last round not tied, no vote for its winner in this round): paid at votesLengths[r]", () => {
    for (const [repartitions, paid] of [
      [0n, false],
      [2n, false],
      [3n, true],
      [4n, true],
      [6n, true],
    ] as const)
      expect(roundPaid(repartitions, 3n, notTied, 0n)).toBe(paid);
  });

  it("two passes (a vote for the winner, or a tied last round): paid only at 2 x votesLengths[r]", () => {
    for (const last of [notTied, tied])
      for (const [repartitions, paid] of [
        [0n, false],
        [2n, false],
        [3n, false],
        [5n, false],
        [6n, true],
      ] as const)
        expect(roundPaid(repartitions, 3n, last, 1n)).toBe(paid);
    expect(roundPaid(3n, 3n, tied, 0n)).toBe(false);
  });
});

describe("seat and round verdicts (D-39, C4)", () => {
  const last = { tied: false, winningChoice: 2n };

  it("a seat is coherent when it voted the last round's winning choice, or the last round is tied", () => {
    expect(seatCoherent({ voted: true, choice: 2n }, last)).toBe(true);
    expect(seatCoherent({ voted: true, choice: 1n }, last)).toBe(false);
    expect(seatCoherent({ voted: false, choice: 2n }, last)).toBe(false);
    expect(seatCoherent({ voted: true, choice: 1n }, { tied: true, winningChoice: 2n })).toBe(true);
    expect(seatCoherent({ voted: false, choice: 0n }, { tied: true, winningChoice: 0n })).toBe(false);
  });

  it("a round is coherent only when every seat of the account in it is (split seats count as not coherent)", () => {
    expect(
      roundVerdict(
        [
          { voted: true, choice: 2n },
          { voted: true, choice: 2n },
        ],
        last,
      ),
    ).toEqual({
      voted: true,
      coherent: true,
    });
    expect(
      roundVerdict(
        [
          { voted: true, choice: 2n },
          { voted: true, choice: 1n },
        ],
        last,
      ),
    ).toEqual({
      voted: true,
      coherent: false,
    });
    expect(
      roundVerdict(
        [
          { voted: true, choice: 2n },
          { voted: false, choice: 0n },
        ],
        last,
      ),
    ).toEqual({
      voted: true,
      coherent: false,
    });
    expect(roundVerdict([{ voted: false, choice: 0n }], last)).toEqual({ voted: false, coherent: false });
    expect(roundVerdict([], last)).toBeUndefined();
  });
});

describe("countRounds and COUNT_UNVOTED_ROUNDS", () => {
  const verdicts: RoundVerdict[] = [
    { voted: true, coherent: true },
    { voted: true, coherent: false },
    { voted: false, coherent: false },
    { voted: true, coherent: true },
  ];

  it("COUNT_UNVOTED_ROUNDS is true, and countRounds uses it by default", () => {
    expect(COUNT_UNVOTED_ROUNDS).toBe(true);
    expect(countRounds(verdicts)).toEqual(countRounds(verdicts, true));
  });

  it("true: every paid round counts, a round with no vote as not coherent", () => {
    expect(countRounds(verdicts, true)).toEqual({ coherentRounds: 2, countedRounds: 4 });
  });

  it("false: only rounds where the account voted count (a round with one seat voted counts)", () => {
    expect(countRounds(verdicts, false)).toEqual({ coherentRounds: 2, countedRounds: 3 });
    expect(countRounds([{ voted: false, coherent: false }], false)).toEqual({ coherentRounds: 0, countedRounds: 0 });
  });

  it("gives the same figure whatever order the rounds were paid in", () => {
    const reversed = [...verdicts].reverse();
    for (const flag of [true, false]) expect(countRounds(reversed, flag)).toEqual(countRounds(verdicts, flag));
  });

  it("performancePercent: toFixed(2) then x 100, 0 with nothing counted", () => {
    expect(performancePercent(2, 5)).toBe(40);
    expect(performancePercent(29, 100)).toBe(Number((29 / 100).toFixed(2)) * 100);
    expect(performancePercent(1, 3)).toBe(33);
    expect(performancePercent(13, 13)).toBe(100);
    expect(performancePercent(0, 0)).toBe(0);
  });
});

const slot = (voteID: bigint, fields: Partial<VoteSlot> = {}): VoteSlot => ({
  appeal: 0n,
  voteID,
  account: juror,
  commit: NO_COMMIT,
  choice: 0n,
  voted: false,
  ...fields,
});

/** An open case. */
function open(disputeId: bigint, fields: Partial<OpenCase>): OpenCase {
  return {
    disputeId,
    period: 0,
    lastPeriodChange: 1_000n,
    arbitrated: other,
    ruled: false,
    round: 0n,
    hiddenVotes: false,
    timesPerPeriod: [100n, 200n, 300n, 400n],
    seats: [],
    ...fields,
  };
}

/** A time before the deadline of every case here. */
const EARLY = 0;

describe("casesCard (with D-38)", () => {
  it("counts Closed, Active and Vote Pending, with the soonest Vote Pending deadline", () => {
    const cases: CaseFacts[] = [
      { disputeId: 1n, period: 4 },
      open(2n, { period: 0 }),
      open(3n, { period: 3 }),
      open(4n, { period: 2, seats: [slot(0n)], lastPeriodChange: 5_000n }),
      open(5n, { period: 2, seats: [slot(1n)], lastPeriodChange: 2_000n }),
      open(6n, { period: 2, seats: [slot(1n, { voted: true, choice: 1n })] }),
      open(7n, { period: 1, seats: [] }),
    ];
    expect(casesCard(cases, EARLY)).toEqual({
      total: 7,
      votePending: 2,
      active: 4,
      closed: 1,
      nextDeadlineMs: (2_000 + 300) * 1000,
    });
  });

  it("D-38: in the commit period a committed seat is done (Active, out of the deadline); uncommitted is Vote Pending", () => {
    const committed = open(8n, { period: 1, hiddenVotes: true, seats: [slot(0n, { commit: COMMIT })] });
    const uncommitted = open(9n, { period: 1, hiddenVotes: true, seats: [slot(0n)], lastPeriodChange: 9_000n });
    expect(casesCard([committed], EARLY)).toEqual({
      total: 1,
      votePending: 0,
      active: 1,
      closed: 0,
      nextDeadlineMs: null,
    });
    expect(casesCard([committed, uncommitted], EARLY)).toEqual({
      total: 2,
      votePending: 1,
      active: 1,
      closed: 0,
      nextDeadlineMs: (9_000 + 200) * 1000,
    });
  });

  it("in the vote period of a hidden-vote court, a seat is pending when it is committed and not revealed; one never committed cannot vote, so it is Active and out of the deadline", () => {
    const none = slot(0n);
    const committed = slot(1n, { commit: COMMIT });
    const revealed = slot(2n, { commit: COMMIT, voted: true, choice: 1n });
    for (const [seats, votePending] of [
      [[none], 0],
      [[committed], 1],
      [[revealed], 0],
      [[none, committed], 1],
      [[committed, none], 1],
      [[none, revealed], 0],
      [[committed, revealed], 1],
      [[none, slot(3n)], 0],
    ] as const)
      expect(casesCard([open(10n, { period: 2, hiddenVotes: true, seats })], EARLY)).toEqual({
        total: 1,
        votePending,
        active: 1 - votePending,
        closed: 0,
        nextDeadlineMs: votePending === 1 ? (1_000 + 300) * 1000 : null,
      });
  });

  it("C26: Vote Pending while any seat of the current round still needs its vote, whichever seat is listed last; Active once every seat is done", () => {
    const voted = { voted: true, choice: 1n };
    const lastDone = open(12n, { period: 2, seats: [slot(0n), slot(1n, voted)], lastPeriodChange: 4_000n });
    const firstDone = open(13n, { period: 2, seats: [slot(0n, voted), slot(1n)], lastPeriodChange: 4_000n });
    for (const split of [lastDone, firstDone])
      expect(casesCard([split], EARLY)).toEqual({
        total: 1,
        votePending: 1,
        active: 0,
        closed: 0,
        nextDeadlineMs: (4_000 + 300) * 1000,
      });
    const allDone = open(14n, { period: 2, seats: [slot(2n, voted), slot(10n, voted)] });
    expect(casesCard([allDone], EARLY)).toEqual({
      total: 1,
      votePending: 0,
      active: 1,
      closed: 0,
      nextDeadlineMs: null,
    });
    // The same every-seat rule as Ongoing Cases (C7).
    expect(ongoingOrder([lastDone])[0]?.action).toBe("vote");
  });

  it("C26 with D-38 per seat: a commit period case is Vote Pending while any seat has no commit", () => {
    const hidden = { period: 1, hiddenVotes: true, lastPeriodChange: 6_000n };
    const lastCommitted = open(15n, { ...hidden, seats: [slot(0n), slot(1n, { commit: COMMIT })] });
    expect(casesCard([lastCommitted], EARLY)).toMatchObject({
      votePending: 1,
      active: 0,
      nextDeadlineMs: (6_000 + 200) * 1000,
    });
    const allCommitted = open(16n, { ...hidden, seats: [slot(0n, { commit: COMMIT }), slot(1n, { commit: COMMIT })] });
    expect(casesCard([allCommitted], EARLY)).toMatchObject({ votePending: 0, active: 1, nextDeadlineMs: null });
  });

  it("gives the soonest deadline later than the time handed in; a case past its deadline is still Vote Pending", () => {
    // Each in its vote period, which ends 300 s after it began.
    const endsAt = (disputeId: bigint, seconds: bigint) =>
      open(disputeId, { period: 2, seats: [slot(0n)], lastPeriodChange: seconds - 300n });
    const cases = [endsAt(22n, 1_000n), endsAt(23n, 3_000n), endsAt(24n, 2_000n)];
    for (const [now, nextDeadlineMs] of [
      [999_999, 1_000_000],
      [1_000_000, 2_000_000],
      [2_999_999, 3_000_000],
      [3_000_000, null],
    ] as const)
      expect(casesCard(cases, now)).toEqual({ total: 3, votePending: 3, active: 0, closed: 0, nextDeadlineMs });
  });

  it("counts nothing for no case", () => {
    expect(casesCard([], EARLY)).toEqual({ total: 0, votePending: 0, active: 0, closed: 0, nextDeadlineMs: null });
  });
});

describe("ongoingOrder (D-48)", () => {
  it("puts the cases needing action first, soonest deadline first, then the others by deadline", () => {
    // Deadlines (s): 1001 vote ends 1000+300; 1002 vote ends 900+300 (older case, nearer deadline: first);
    // 1003 evidence ends 100+100; 1004 appeal ends 500+400; 1005 closed.
    const cases: CaseFacts[] = [
      open(1001n, { period: 2, lastPeriodChange: 1_000n, seats: [slot(0n)] }),
      open(1002n, { period: 2, lastPeriodChange: 900n, seats: [slot(2n)] }),
      open(1003n, { period: 0, lastPeriodChange: 100n }),
      open(1004n, { period: 3, lastPeriodChange: 500n }),
      { disputeId: 1005n, period: 4 },
    ];
    const order = ongoingOrder(cases);
    expect(order.map((entry) => entry.facts.disputeId)).toEqual([1002n, 1001n, 1003n, 1004n]);
    expect(order.map((entry) => entry.action)).toEqual(["vote", "vote", null, null]);
    expect(order.map((entry) => entry.deadlineMs)).toEqual([1_200_000, 1_300_000, 200_000, 900_000]);
    expect(order).toHaveLength(4);
    expect(ONGOING_CARD_LIMIT).toBe(3);
  });

  it("breaks a deadline tie with the higher case number first, in both groups", () => {
    const cases: CaseFacts[] = [
      open(1041n, { period: 3, lastPeriodChange: 500n }),
      open(1042n, { period: 3, lastPeriodChange: 500n }),
      open(1038n, { period: 3, lastPeriodChange: 100n }),
      open(1030n, { period: 2, lastPeriodChange: 50n, seats: [slot(0n)] }),
      open(1031n, { period: 2, lastPeriodChange: 50n, seats: [slot(1n)] }),
    ];
    expect(ongoingOrder(cases).map((entry) => entry.facts.disputeId)).toEqual([1031n, 1030n, 1038n, 1042n, 1041n]);
  });

  it("classifies commit, reveal and vote by the dispute's period, with D-38 and C7", () => {
    const hidden = { hiddenVotes: true };
    const cases: CaseFacts[] = [
      open(1n, { ...hidden, period: 1, seats: [slot(0n)] }),
      open(2n, { ...hidden, period: 1, seats: [slot(0n, { commit: COMMIT })] }),
      open(3n, { ...hidden, period: 2, seats: [slot(0n, { commit: COMMIT })] }),
      open(4n, { ...hidden, period: 2, seats: [slot(0n)] }),
      open(5n, { period: 2, seats: [slot(0n)] }),
      open(6n, { period: 2, seats: [slot(0n, { voted: true, choice: 1n })] }),
      open(7n, { period: 2, seats: [] }),
      open(8n, { period: 0, seats: [] }),
    ];
    const byId = new Map(ongoingOrder(cases).map((entry) => [entry.facts.disputeId, entry]));
    expect(byId.size).toBe(8);
    expect(byId.get(1n)).toMatchObject({ action: "commit", stage: "voting" });
    expect(byId.get(2n)).toMatchObject({ action: null, stage: "voting" });
    expect(byId.get(3n)).toMatchObject({ action: "reveal", stage: "voting" });
    expect(byId.get(4n)).toMatchObject({ action: null, stage: "voting" });
    expect(byId.get(5n)).toMatchObject({ action: "vote", stage: "voting" });
    expect(byId.get(6n)).toMatchObject({ action: null, stage: "voting" });
    expect(byId.get(7n)).toMatchObject({ action: null, stage: "appealed" });
    expect(byId.get(8n)).toMatchObject({ action: null, stage: "pending" });
  });

  it("puts a hidden-court seat never committed in the vote period with the other cases", () => {
    const neverCommitted = open(20n, { hiddenVotes: true, period: 2, lastPeriodChange: 10n, seats: [slot(0n)] });
    const voteDue = open(21n, { period: 2, lastPeriodChange: 5_000n, seats: [slot(0n)] });
    expect(ongoingOrder([neverCommitted, voteDue]).map((entry) => entry.facts.disputeId)).toEqual([21n, 20n]);
  });

  it("keeps a case whose court has no length for its period after the others of its group", () => {
    const noLength = open(30n, { period: 0, timesPerPeriod: [] as unknown as OpenCase["timesPerPeriod"] });
    const later = open(31n, { period: 0, lastPeriodChange: 9_999_999n });
    expect(ongoingOrder([noLength, later]).map((entry) => [entry.facts.disputeId, entry.deadlineMs])).toEqual([
      [31n, (9_999_999 + 100) * 1000],
      [30n, null],
    ]);
  });
});

describe("caseFigures (D-40)", () => {
  const rounds = {
    votesLengths: [3n, 7n],
    tokensAtStakePerJuror: [1_100n * 10n ** 18n, 2_200n * 10n ** 18n],
    totalFeesForJurors: [100n, 701n],
  };

  it("before the execution period: the Coherence Reward (integer division per round) and stake locked", () => {
    expect(caseFigures(2, [0n, 1n, 1n], rounds, [])).toEqual({
      kind: "estimate",
      coherenceReward: (1n * 100n) / 3n + (2n * 701n) / 7n,
      atStake: 1_100n * 10n ** 18n + 2n * 2_200n * 10n ** 18n,
    });
  });

  it("in the execution period: pending while the dispute has fewer shifts than seats, then the net result", () => {
    const shifts = [
      { disputeId: 1n, eth: 0n, pnk: -2_200n * 10n ** 18n },
      { disputeId: 1n, eth: 32n, pnk: 0n },
    ];
    expect(caseFigures(4, [0n, 1n, 1n], rounds, shifts)).toEqual({ kind: "pending", seats: 3, shifts: 2 });
    expect(caseFigures(4, [0n, 1n, 1n], rounds, [...shifts, { disputeId: 1n, eth: 0n, pnk: 0n }])).toEqual({
      kind: "result",
      eth: 32n,
      pnk: -2_200n * 10n ** 18n,
    });
    expect(caseFigures(4, [0n], rounds, shifts)).toEqual({ kind: "result", eth: 32n, pnk: -2_200n * 10n ** 18n });
    expect(caseFigures(4, [], rounds, [])).toEqual({ kind: "not-drawn" });
  });

  it("refuses a seat in a round getDispute does not have, or a round with no seats", () => {
    expect(caseFigures(2, [2n], rounds, [])).toBeUndefined();
    expect(caseFigures(2, [0n], { ...rounds, votesLengths: [0n, 7n] }, [])).toBeUndefined();
  });
});

describe("nativeCoin", () => {
  it("names ETH on Ethereum, xDAI on Gnosis and Chiado, sETH on Sepolia", () => {
    expect([1, 100, 10200, 11155111].map((chainId) => nativeCoin(chainId as 1))).toEqual([
      "ETH",
      "xDAI",
      "xDAI",
      "sETH",
    ]);
  });
});
