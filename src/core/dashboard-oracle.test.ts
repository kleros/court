// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getAddress, type Hex } from "viem";
import {
  caseFigures,
  casesCard,
  nativeCoin,
  ongoingOrder,
  parseShifts,
  performancePercent,
  rewardTotals,
  type CaseFacts,
} from "./dashboard-rules.ts";
import type { VoteSlot } from "./dispute.ts";
import { dashboardOracle as oracle } from "./testing/dashboard-oracle.ts";
import { stakeTokenId } from "./tokens.ts";

// Master's own card code on seeded vectors (src/core/testing/dashboard-oracle.ts, generated outside this repository).
// Every difference below is a named rule: D-38, D-39, D-40, D-48, C7 (Ongoing Cases: every seat of the current
// round), C26 (Cases card: every seat of the current round), P22.

const juror = getAddress(oracle.juror);

type Vector = (typeof oracle.cases)[number];
type DisputeVector = Vector["disputes"][number];

const times = (court: string) => {
  const table = oracle.times as Readonly<Record<string, readonly string[]>>;
  const row = table[court] ?? table["0"];
  return (row ?? []).map(BigInt) as unknown as readonly [bigint, bigint, bigint, bigint];
};

/** The vector's dispute as core/dashboard.ts reads it from the chain. */
function facts(dispute: DisputeVector): CaseFacts {
  const disputeId = BigInt(dispute.id);
  const period = Number(dispute.period);
  if (period === 4) return { disputeId, period: 4 };
  const round = dispute.votesLengths.length - 1;
  const votes = dispute.votes as Readonly<Record<string, { voted: boolean; commit: string; choice: string }>>;
  const seats: VoteSlot[] =
    period === 1 || period === 2
      ? dispute.seats
          .filter((seat) => seat.round === round)
          .map((seat) => {
            const vote = votes[`${dispute.id}-${seat.round}-${seat.voteID}`];
            if (vote === undefined) throw new Error("vector without a vote");
            return {
              appeal: BigInt(seat.round),
              voteID: BigInt(seat.voteID),
              account: juror,
              commit: vote.commit as Hex,
              choice: BigInt(vote.choice),
              voted: vote.voted,
            };
          })
      : [];
  return {
    disputeId,
    period,
    lastPeriodChange: BigInt(dispute.lastPeriodChange),
    subcourtID: BigInt(dispute.subcourtID),
    arbitrated: juror,
    numberOfChoices: 2n,
    drawsInRound: BigInt(dispute.votesLengths[round] ?? 0),
    ruled: dispute.ruled,
    round: BigInt(round),
    roundSize: BigInt(dispute.votesLengths[round] ?? 0),
    hiddenVotes: dispute.hidden,
    timesPerPeriod: times(dispute.subcourtID),
    seats,
  };
}

const factsOf = (vector: Vector) => vector.disputes.map((dispute) => facts(dispute));

const rule = (vector: Vector) => ("rule" in vector ? (vector.rule as string) : undefined);
const plain = oracle.cases.filter((vector) => rule(vector) === undefined);
const named = (name: string) => {
  const vector = oracle.cases.find((candidate) => rule(candidate) === name);
  if (vector === undefined) throw new Error(`no ${name} vector`);
  return vector;
};

describe("oracle: master's reward-card.js sums", () => {
  it("covers the vectors the oracle made", () => {
    expect(oracle.meta.master).toBe("6df637a");
    expect(oracle.shifts.length).toBeGreaterThanOrEqual(16);
    expect(plain.length).toBeGreaterThanOrEqual(24);
  });

  for (const vector of oracle.shifts)
    it(`gives master's net sums in wei: ${vector.name}`, () => {
      const shifts = parseShifts(vector.rows, juror);
      expect(shifts).toBeDefined();
      const totals = rewardTotals(shifts ?? []);
      expect([totals.eth.toString(), totals.pnk.toString(), totals.shifts]).toEqual([
        vector.eth,
        vector.pnk,
        vector.rows.length,
      ]);
    });
});

describe("oracle: master's performance-card.js percent", () => {
  for (const vector of oracle.shifts)
    it(`gives master's percent for master's counts: ${vector.name}`, () => {
      const { totalCases, coherentVote, percent } = vector.performance;
      expect(performancePercent(coherentVote, totalCases)).toBe(percent);
    });

  it("counts rounds, not cases (D-39): the per-round figure needs chain reads these rows do not carry", () => {
    // core/dashboard.ts counts paid rounds (D-39) from getDispute / getVote / getVoteCounter; these rows carry no
    // round (unit tests in dashboard.test.ts, proof on the lab).
    expect(oracle.shifts.some((vector) => vector.performance.totalCases > 0)).toBe(true);
  });
});

describe("oracle: master's get-token-symbol.js", () => {
  it("names the same native coin and stake token on every Court chain", () => {
    for (const { chainId, native, pnk } of oracle.symbols) {
      expect(nativeCoin(chainId)).toBe(native);
      expect(stakeTokenId(chainId)).toBe(pnk);
    }
  });
});

describe("oracle: master's cases-list-card.js", () => {
  for (const vector of plain)
    it(`counts as master does: ${vector.name}`, () => {
      const card = casesCard(factsOf(vector));
      const master = vector.master.cases;
      expect(card).toEqual({
        total: master.total,
        votePending: master.votePending,
        active: master.active,
        closed: master.executed,
        nextDeadlineMs: master.deadline,
      });
    });

  it("D-38: a committed seat in the commit period counts as done: Active, not Vote Pending, no deadline", () => {
    const vector = named("D-38");
    const card = casesCard(factsOf(vector));
    const committed = vector.disputes.length;
    expect(vector.master.cases.votePending).toBe(committed);
    expect(card.votePending).toBe(0);
    expect(card.active).toBe(vector.master.cases.active + committed);
    expect(card.nextDeadlineMs).toBeNull();
    expect(vector.master.cases.deadline).not.toBeNull();
  });

  it("C7 changes nothing on the Cases card: a hidden-court seat never committed is Vote Pending in the vote period", () => {
    const vector = named("C7");
    const card = casesCard(factsOf(vector));
    expect([card.votePending, card.nextDeadlineMs]).toEqual([
      vector.master.cases.votePending,
      vector.master.cases.deadline,
    ]);
  });

  it("P22: takes the current round by number: a round 10 seat with no vote is Vote Pending", () => {
    const vector = named("P22");
    expect(vector.master.cases).toMatchObject({ votePending: 0, active: 1 });
    expect(casesCard(factsOf(vector))).toMatchObject({ votePending: 1, active: 0 });
  });

  it("C26: judges every seat of the juror in the current round: a seat with no vote is Vote Pending", () => {
    const vector = named("every-seat");
    const [dispute] = vector.disputes;
    if (dispute === undefined || vector.disputes.length !== 1) throw new Error("expected one dispute");
    const votes = dispute.votes as Readonly<Record<string, { voted: boolean }>>;
    const round = dispute.votesLengths.length - 1;
    const voted = dispute.seats
      .filter((seat) => seat.round === round)
      .map((seat) => votes[`${dispute.id}-${seat.round}-${seat.voteID}`]?.voted);
    expect(voted).toContain(true);
    expect(voted).toContain(false);
    expect(vector.master.cases).toMatchObject({ votePending: 0, active: 1, deadline: null });
    const period = Number(dispute.period);
    const deadline = (Number(dispute.lastPeriodChange) + Number(times(dispute.subcourtID)[period])) * 1000;
    expect(casesCard(factsOf(vector))).toEqual({
      total: 1,
      votePending: 1,
      active: 0,
      closed: 0,
      nextDeadlineMs: deadline,
    });
    // The same every-seat rule as Ongoing Cases (C7).
    const subject = { chainId: 100 as const, account: juror, blockNumber: 1n };
    expect(ongoingOrder(factsOf(vector), subject)[0]).toMatchObject({ action: "vote" });
  });
});

describe("oracle: master's ongoing-cases-card.js", () => {
  const subject = { chainId: 100 as const, account: juror, blockNumber: 1n };
  const stageOf = { Voting: "voting", Appealed: "appealed", Pending: "pending" } as const;

  for (const vector of plain)
    it(`lists master's open cases with master's status and master's Vote Pending set as the ones needing action: ${vector.name}`, () => {
      const entries = ongoingOrder(factsOf(vector), subject);
      const master = vector.master.ongoing;
      const ids = (list: readonly (string | bigint)[]) => [...list].map(String).sort();
      expect(ids(entries.map((entry) => entry.facts.disputeId))).toEqual(ids(master.all.map((entry) => entry.ID)));
      expect(ids(entries.filter((entry) => entry.action !== null).map((entry) => entry.facts.disputeId))).toEqual(
        ids(master.votePending),
      );
      const stages = new Map(entries.map((entry) => [String(entry.facts.disputeId), entry.stage]));
      for (const entry of master.all)
        expect(stages.get(entry.ID)).toBe(stageOf[entry.statusDiv as keyof typeof stageOf]);
    });

  it("D-48: orders the same cases by need, then deadline (named difference)", () => {
    const differing = plain.filter((vector) => {
      const ours = ongoingOrder(factsOf(vector), subject)
        .slice(0, 3)
        .map((entry) => String(entry.facts.disputeId));
      return JSON.stringify(ours) !== JSON.stringify(vector.master.ongoing.shown);
    });
    expect(differing.length).toBeGreaterThan(0);
  });

  it("D-38 and C7: a committed seat in the commit period, and a hidden-court seat never committed in the vote period, need no action", () => {
    for (const name of ["D-38", "C7"]) {
      const vector = named(name);
      const entries = ongoingOrder(factsOf(vector), subject);
      expect(vector.master.ongoing.votePending.length).toBe(vector.disputes.length);
      expect(entries.filter((entry) => entry.action !== null)).toEqual([]);
    }
  });

  it("P22: a round 10 seat with no vote is Voting with a vote to cast", () => {
    const vector = named("P22");
    expect(vector.master.ongoing.all[0]?.statusDiv).toBe("Appealed");
    expect(ongoingOrder(factsOf(vector), subject)[0]).toMatchObject({ stage: "voting", action: "vote" });
  });
});

describe("oracle: master's case-card.js and case.js figures", () => {
  const all = oracle.cases.flatMap((vector) =>
    vector.disputes.map((dispute) => ({
      dispute,
      master: vector.master.figures.find((figure) => figure.id === dispute.id),
    })),
  );

  it("gives master's Coherence Reward and stake locked before the execution period, and D-40's result or Payout pending in it", () => {
    let open = 0;
    let closed = 0;
    for (const { dispute, master } of all) {
      const rounds = {
        votesLengths: dispute.votesLengths.map(BigInt),
        tokensAtStakePerJuror: dispute.tokensAtStakePerJuror.map(BigInt),
        totalFeesForJurors: dispute.totalFeesForJurors.map(BigInt),
      };
      const seatRounds = dispute.seats.map((seat) => BigInt(seat.round));
      const figures = caseFigures(Number(dispute.period), seatRounds, rounds, []);
      expect(master).toBeDefined();
      expect(master?.headerAtStake).toBe(master?.atStake);
      if (dispute.period === "4") {
        closed++;
        expect(figures).toEqual({ kind: "pending", seats: seatRounds.length, shifts: 0 });
        continue;
      }
      open++;
      expect(figures).toEqual({
        kind: "estimate",
        coherenceReward: BigInt(master?.coherenceReward ?? -1),
        atStake: BigInt(master?.atStake ?? -1),
      });
    }
    expect(open).toBeGreaterThan(10);
    expect(closed).toBeGreaterThan(3);
  });
});
