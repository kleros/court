// @vitest-environment node
import { describe, expect, it } from "vitest";
import { answerOptions } from "./answer-format.ts";
import type { ExecutedRulingResult, FundingReason } from "./appeal-reads.ts";
import {
  MAX_TALLY_SEATS,
  decisionFacts,
  optionsKnown,
  readRoundCause,
  readSeatTally,
  tallySeats,
  type RoundCauseInput,
  type RoundCauseResult,
  type SeatVote,
} from "./decision.ts";
import { lookAlikes, parseConfusables, type ConfusablesTable, type LookAlikeResult } from "./look-alike.ts";
import { seatAnswers, voteCounterAnswer, type SeatSpec } from "./testing/decision-fixture.ts";
import { MULTICALL3, calldata, fixtureConfig, type Answer, type Call } from "./testing/rpc-fixture.ts";
import * as confusables from "./unicode-confusables.ts";

// D-31 cause facts and the decision box's facts. The vectors are the D-31 test cases (Gnosis 900, 939, 772; Mainnet
// 1495, 1678, 1215) and Mainnet 1684 and 1325: rounds, votes, commits, court rulings and getVoteCounter answers as read
// from the chain; the seats are one assignment that gives those counts (the rounds' real seats were not read). Applied
// rulings: 939, 1495, 1678, 1215 from their Ruling logs; 900 from the recorded Curate fixture (applied 0); 772 taken
// from the D-31 test row (box unchanged = the court's ruling applied), not read from the chain.

const MAX_UINT = (1n << 256n) - 1n;

/**
 * castVote's counter update, transcribed from KlerosLiquid.sol:551-562 (xKlerosLiquid.sol has the same lines):
 * counts[_choice] += _voteIDs.length; then a vote for winningChoice clears tied; a vote for another choice that
 * reaches winningChoice's count sets tied; one that passes it becomes winningChoice and clears tied. A round's counter
 * starts tied with winningChoice 0 (KlerosLiquid.sol:709, :739).
 */
function contractCounter(steps: readonly (readonly [choice: bigint, seats: bigint])[]) {
  const counts = new Map<bigint, bigint>();
  const count = (choice: bigint) => counts.get(choice) ?? 0n;
  let winningChoice = 0n;
  let tied = true;
  for (const [choice, seats] of steps) {
    counts.set(choice, count(choice) + seats);
    if (choice === winningChoice) {
      if (tied) tied = false;
    } else if (count(choice) === count(winningChoice)) {
      if (!tied) tied = true;
    } else if (count(choice) > count(winningChoice)) {
      winningChoice = choice;
      tied = false;
    }
  }
  return { winningChoice, counts, tied, ruling: tied ? 0n : winningChoice };
}

/** Every sequence of castVote calls (choice, seats in the call) that uses at most `seats` seats in all. */
function* castSequences(seats: number, choices: readonly bigint[]): Generator<[bigint, bigint][]> {
  function* walk(left: number, prefix: [bigint, bigint][]): Generator<[bigint, bigint][]> {
    yield prefix;
    for (const choice of choices)
      for (let size = 1; size <= left; size++) yield* walk(left - size, [...prefix, [choice, BigInt(size)]]);
  }
  yield* walk(seats, []);
}

const nonZero = (counts: ReadonlyMap<bigint, bigint>) =>
  [...counts].filter(([, n]) => n > 0n).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

describe("tallySeats: the contract's counter from a round's seats", () => {
  it("is tied with no vote counted, whatever the seats that did not vote hold", () => {
    expect(tallySeats([])).toEqual({ votes: 0n, counts: [], tied: true });
    expect(
      tallySeats([
        { choice: 2n, voted: false },
        { choice: 0n, voted: false },
      ]),
    ).toEqual({ votes: 0n, counts: [], tied: true });
  });
  it("counts each seat that voted once for its choice; the most votes alone win, Refuse to Arbitrate included", () => {
    expect(
      tallySeats([
        { choice: 0n, voted: true },
        { choice: 2n, voted: false },
        { choice: 0n, voted: true },
        { choice: 1n, voted: true },
      ]),
    ).toEqual({
      votes: 3n,
      counts: [
        [0n, 2n],
        [1n, 1n],
      ],
      tied: false,
      winningChoice: 0n,
    });
  });
  it("is tied when two choices share the most votes, even with a third behind", () => {
    expect(
      tallySeats([
        { choice: 1n, voted: true },
        { choice: 2n, voted: true },
        { choice: 1n, voted: true },
        { choice: 2n, voted: true },
        { choice: 0n, voted: true },
      ]),
    ).toMatchObject({ votes: 5n, tied: true });
  });
  it("counts choices up to 2^256 − 1 exactly", () => {
    expect(
      tallySeats([
        { choice: MAX_UINT, voted: true },
        { choice: MAX_UINT, voted: true },
        { choice: MAX_UINT - 1n, voted: true },
      ]),
    ).toEqual({
      votes: 3n,
      counts: [
        [MAX_UINT - 1n, 1n],
        [MAX_UINT, 2n],
      ],
      tied: false,
      winningChoice: MAX_UINT,
    });
  });
  it("is undefined for anything that is not a list of seats", () => {
    const throwing = {
      get choice(): bigint {
        throw new Error("getter");
      },
      voted: true,
    };
    for (const value of [undefined, null, {}, [null], [{ choice: 1, voted: true }], [{ choice: -1n, voted: true }]])
      expect(tallySeats(value as unknown as SeatVote[])).toBeUndefined();
    expect(tallySeats([{ choice: 1n, voted: "yes" } as unknown as SeatVote])).toBeUndefined();
    expect(tallySeats([throwing])).toBeUndefined();
  });
});

describe("tallySeats against the contract's counter, every vote order (C3)", () => {
  it("gives the counter's tie, ruling, winner and counts for every order of up to 7 seats over choices 0-3, votes cast one seat or several seats per call, with 0 to 7 seats not voted", () => {
    const choices = [0n, 1n, 2n, 3n];
    const text = (counts: readonly (readonly [bigint, bigint])[]) => counts.map(([c, n]) => `${c}:${n}`).join(",");
    const byCounts = new Map<string, string>();
    const orderDependent: string[] = [];
    const failures: unknown[] = [];
    let sequences = 0;
    let compared = 0;
    for (const steps of castSequences(7, choices)) {
      sequences++;
      const counter = contractCounter(steps);
      const counterCounts = text(nonZero(counter.counts));
      const voted: SeatVote[] = steps.flatMap(([choice, seats]) =>
        Array.from({ length: Number(seats) }, () => ({ choice, voted: true })),
      );
      // The contract's own result for this multiset of votes must not depend on their order.
      const value = `${counter.tied}/${counter.ruling}`;
      const seen = byCounts.get(counterCounts);
      if (seen !== undefined && seen !== value) orderDependent.push(counterCounts);
      byCounts.set(counterCounts, value);
      for (let notVoted = 0; notVoted + voted.length <= 7; notVoted++) {
        // Seats in another order than the votes, with seats that did not vote between them (any choice field).
        const seats: SeatVote[] = [...voted].reverse();
        for (let i = 0; i < notVoted; i++)
          seats.splice((i * 3) % (seats.length + 1), 0, { choice: BigInt(i % 4), voted: false });
        const ours = tallySeats(seats);
        compared++;
        if (
          ours === undefined ||
          ours.tied !== counter.tied ||
          (ours.tied ? 0n : ours.winningChoice) !== counter.ruling ||
          (!counter.tied && ours.winningChoice !== counter.winningChoice) ||
          ours.votes !== BigInt(voted.length) ||
          text(ours.counts) !== counterCounts
        )
          failures.push({ steps, seats, ours, counter });
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(orderDependent).toEqual([]);
    expect(sequences).toBe(78_125);
    expect(compared).toBe(97_656);
    // Multisets of up to 7 votes over 4 choices: C(7 + 4, 4) = 330.
    expect(byCounts.size).toBe(330);
    expect(byCounts.get("")).toBe("true/0");
  });
});

// readRoundCause

interface Vector {
  readonly name: string;
  readonly chainId: 1 | 100;
  readonly disputeId: bigint;
  readonly votesLengths: readonly bigint[];
  readonly votesInEachRound: readonly bigint[];
  readonly commits: bigint;
  readonly courtRuling: bigint;
  /** getVoteCounter of the last round as read from the chain: winningChoice, counts, tied. */
  readonly counter: readonly [bigint, readonly bigint[], boolean];
  /** The last round's seats: one assignment with the counter's counts. */
  readonly seats: readonly SeatSpec[];
  readonly expected: { tally: "tied" | "most-votes"; defaulted?: "no-reveal" | "no-vote" | "tie"; ruling: bigint };
  /** No read decides it: a non-zero court ruling, or no vote counted. */
  readonly noRead?: "court-ruling" | "no-votes";
}

const seat = (choice: bigint, voted = true): SeatSpec => ({ choice, voted });
const NOT_VOTED = seat(0n, false);

const VECTORS: readonly Vector[] = [
  {
    name: "Gnosis 900: two commits, no vote revealed",
    chainId: 100,
    disputeId: 900n,
    votesLengths: [3n],
    votesInEachRound: [0n],
    commits: 2n,
    courtRuling: 0n,
    counter: [0n, [0n, 0n, 0n], true],
    seats: [NOT_VOTED, NOT_VOTED, NOT_VOTED],
    expected: { tally: "tied", defaulted: "no-reveal", ruling: 0n },
    noRead: "no-votes",
  },
  {
    name: "Gnosis 939: the last round's votes 0-3-3",
    chainId: 100,
    disputeId: 939n,
    votesLengths: [3n, 7n],
    votesInEachRound: [3n, 6n],
    commits: 6n,
    courtRuling: 0n,
    counter: [1n, [0n, 3n, 3n], true],
    seats: [seat(1n), seat(2n), seat(1n), NOT_VOTED, seat(2n), seat(2n), seat(1n)],
    expected: { tally: "tied", defaulted: "tie", ruling: 0n },
  },
  {
    name: "Mainnet 1495: votes 1-1-1",
    chainId: 1,
    disputeId: 1495n,
    votesLengths: [3n],
    votesInEachRound: [3n],
    commits: 0n,
    courtRuling: 0n,
    counter: [2n, [1n, 1n, 1n], true],
    seats: [seat(2n), seat(0n), seat(1n)],
    expected: { tally: "tied", defaulted: "tie", ruling: 0n },
  },
  {
    name: "Mainnet 1678: votes 1-0-1, one seat not voted",
    chainId: 1,
    disputeId: 1678n,
    votesLengths: [3n],
    votesInEachRound: [2n],
    commits: 0n,
    courtRuling: 0n,
    counter: [0n, [1n, 0n, 1n], true],
    seats: [seat(0n), NOT_VOTED, seat(2n)],
    expected: { tally: "tied", defaulted: "tie", ruling: 0n },
  },
  {
    name: "Mainnet 1215: votes 0-1-2",
    chainId: 1,
    disputeId: 1215n,
    votesLengths: [3n],
    votesInEachRound: [3n],
    commits: 0n,
    courtRuling: 2n,
    counter: [2n, [0n, 1n, 2n], false],
    seats: [seat(2n), seat(1n), seat(2n)],
    expected: { tally: "most-votes", ruling: 2n },
    noRead: "court-ruling",
  },
  {
    name: "Gnosis 772: the last round's votes 0-15-0",
    chainId: 100,
    disputeId: 772n,
    votesLengths: [3n, 7n, 15n],
    votesInEachRound: [3n, 7n, 15n],
    commits: 0n,
    courtRuling: 1n,
    counter: [1n, [0n, 15n, 0n], false],
    seats: Array.from({ length: 15 }, () => seat(1n)),
    expected: { tally: "most-votes", ruling: 1n },
    noRead: "court-ruling",
  },
  {
    name: "Mainnet 1684: three votes for Refuse to Arbitrate",
    chainId: 1,
    disputeId: 1684n,
    votesLengths: [5n],
    votesInEachRound: [3n],
    commits: 0n,
    courtRuling: 0n,
    counter: [0n, [3n, 0n, 0n], false],
    seats: [seat(0n), NOT_VOTED, seat(0n), seat(0n), NOT_VOTED],
    expected: { tally: "most-votes", ruling: 0n },
  },
  {
    name: "Mainnet 1325: the last round's votes 0-5-1 after a tie in round 2",
    chainId: 1,
    disputeId: 1325n,
    votesLengths: [1n, 3n, 7n],
    votesInEachRound: [1n, 2n, 6n],
    commits: 0n,
    courtRuling: 1n,
    counter: [1n, [0n, 5n, 1n], false],
    seats: [seat(1n), seat(1n), seat(2n), seat(1n), NOT_VOTED, seat(1n), seat(1n)],
    expected: { tally: "most-votes", ruling: 1n },
    noRead: "court-ruling",
  },
];

const lastRound = (vector: Vector) => BigInt(vector.votesLengths.length - 1);

function causeInput(vector: Vector, numberOfChoices: bigint, extra: Partial<RoundCauseInput> = {}): RoundCauseInput {
  return {
    disputeId: vector.disputeId,
    dispute: { numberOfChoices, period: 4, commitsInRound: vector.commits },
    rounds: { votesLengths: vector.votesLengths, votesInEachRound: vector.votesInEachRound },
    courtRuling: vector.courtRuling,
    ...extra,
  };
}

function vectorAnswers(vector: Vector): Answer[] {
  const [winningChoice, counts, tied] = vector.counter;
  return [
    voteCounterAnswer(vector.chainId, vector.disputeId, lastRound(vector), winningChoice, counts, tied),
    ...seatAnswers(vector.chainId, vector.disputeId, lastRound(vector), vector.seats),
  ];
}

const counterCalls = (calls: readonly Call[], vector: Vector) =>
  calls.filter(
    (call) => call.data === calldata("getVoteCounter(uint256,uint256)", vector.disputeId, lastRound(vector)),
  );

describe("readRoundCause: the D-31 cause of each test case", () => {
  for (const vector of VECTORS)
    it(`${vector.name} → ${vector.expected.tally}${vector.expected.defaulted ? ` (${vector.expected.defaulted})` : ""}, from the counter`, async () => {
      const { config, calls } = fixtureConfig(vectorAnswers(vector));
      const result = await readRoundCause(config, vector.chainId, causeInput(vector, 2n));
      expect(result).toEqual({
        status: "known",
        cause: {
          votes: vector.votesInEachRound[vector.votesInEachRound.length - 1],
          commits: vector.commits,
          ...vector.expected,
          multipleRounds: vector.votesLengths.length > 1,
          source: vector.noRead ?? "counter",
        },
      });
      // No read where the court's ruling or the vote count decides; otherwise one getVoteCounter of the last round.
      expect(calls).toHaveLength(vector.noRead ? 0 : 1);
      if (!vector.noRead) expect(counterCalls(calls, vector)).toHaveLength(1);
    });

  for (const vector of VECTORS.filter((candidate) => !candidate.noRead))
    it(`${vector.name} → the same cause from every seat of the last round above 512 choices, all at one block`, async () => {
      const { config, calls } = fixtureConfig(vectorAnswers(vector), { blockNumber: 0x7777n });
      const result = await readRoundCause(config, vector.chainId, causeInput(vector, MAX_UINT));
      expect(result).toMatchObject({ status: "known", cause: { ...vector.expected, source: "seats" } });
      expect(counterCalls(calls, vector)).toHaveLength(0);
      expect(calls[0]?.method).toBe("eth_blockNumber");
      const aggregates = calls.filter((call) => call.to === MULTICALL3);
      expect(aggregates.length).toBeGreaterThan(0);
      expect(aggregates.every((call) => call.block === "0x7777")).toBe(true);
      expect(aggregates.flatMap((call) => call.inner ?? []).map((call) => call.data)).toEqual(
        vector.seats.map((_, voteID) =>
          calldata("getVote(uint256,uint256,uint256)", vector.disputeId, lastRound(vector), voteID),
        ),
      );
    });

  it("reads the seats at the inputs' block when one is given, with no block number request", async () => {
    const vector = VECTORS[1] as Vector;
    const { config, calls } = fixtureConfig(vectorAnswers(vector));
    const result = await readRoundCause(config, 100, causeInput(vector, 513n, { blockNumber: 42n }));
    expect(result).toMatchObject({ status: "known", cause: { tally: "tied", source: "seats" } });
    expect(calls.some((call) => call.method === "eth_blockNumber")).toBe(false);
    expect(calls.every((call) => call.block === "0x2a")).toBe(true);
  });

  it("reads the counter at the inputs' block when one is given", async () => {
    const vector = VECTORS[1] as Vector;
    const { config, calls } = fixtureConfig(vectorAnswers(vector));
    const result = await readRoundCause(config, 100, causeInput(vector, 2n, { blockNumber: 42n }));
    expect(result).toMatchObject({ status: "known", cause: { tally: "tied", source: "counter" } });
    expect(calls.map((call) => call.block)).toEqual(["0x2a"]);
  });

  it("uses the counter at exactly 512 choices and the seats at 513", async () => {
    const base = VECTORS[2] as Vector;
    const at512: Vector = { ...base, counter: [2n, [1n, 1n, 1n, ...Array.from({ length: 510 }, () => 0n)], true] };
    const one = fixtureConfig(vectorAnswers(at512));
    expect(await readRoundCause(one.config, 1, causeInput(at512, 512n))).toMatchObject({
      status: "known",
      cause: { source: "counter", tally: "tied" },
    });
    const two = fixtureConfig(vectorAnswers(base));
    expect(await readRoundCause(two.config, 1, causeInput(base, 513n))).toMatchObject({
      status: "known",
      cause: { source: "seats", tally: "tied" },
    });
  });

  it("says 'no-vote' for a round with no vote counted and no commit", async () => {
    const vector: Vector = { ...(VECTORS[0] as Vector), commits: 0n };
    const { config, calls } = fixtureConfig([]);
    expect(await readRoundCause(config, 100, causeInput(vector, 2n))).toMatchObject({
      status: "known",
      cause: { tally: "tied", defaulted: "no-vote", ruling: 0n, source: "no-votes" },
    });
    expect(calls).toHaveLength(0);
  });
});

describe("readRoundCause: gates, checks and failures", () => {
  const tie = VECTORS[1] as Vector;
  const expectNoRead = (calls: readonly Call[]) => expect(calls).toHaveLength(0);

  it("is not-final before the appeal period, with no read", async () => {
    for (const period of [0, 1, 2]) {
      const { config, calls } = fixtureConfig(vectorAnswers(tie));
      const input = causeInput(tie, 2n);
      expect(await readRoundCause(config, 100, { ...input, dispute: { ...input.dispute, period } })).toEqual({
        status: "not-final",
      });
      expectNoRead(calls);
    }
  });
  it("reads in the appeal period too (the last round's tally is final there)", async () => {
    const { config } = fixtureConfig(vectorAnswers(tie));
    const input = causeInput(tie, 2n);
    expect(await readRoundCause(config, 100, { ...input, dispute: { ...input.dispute, period: 3 } })).toMatchObject({
      status: "known",
      cause: { tally: "tied" },
    });
  });

  const inconsistent = { status: "unreadable", reason: "inconsistent" };

  it("is unreadable when the counter's counts do not add up to the round's votes", async () => {
    const vector: Vector = { ...tie, votesInEachRound: [3n, 5n] };
    const { config } = fixtureConfig(vectorAnswers(vector));
    expect(await readRoundCause(config, 100, causeInput(vector, 2n))).toEqual(inconsistent);
  });
  it("is unreadable when the counter's tie flag or winner is not what its counts give", async () => {
    for (const counter of [
      [2n, [1n, 1n, 1n], false],
      [0n, [0n, 1n, 2n], true],
      [1n, [0n, 1n, 2n], false],
      [1n, [3n, 0n, 0n], false],
    ] as const) {
      const vector: Vector = { ...(VECTORS[2] as Vector), counter, courtRuling: 0n };
      const { config } = fixtureConfig(vectorAnswers(vector));
      expect(await readRoundCause(config, 1, causeInput(vector, 2n))).toEqual(inconsistent);
    }
  });
  it("is unreadable when the counter gives another ruling than the court's", async () => {
    const vector: Vector = { ...(VECTORS[2] as Vector), counter: [2n, [0n, 1n, 2n], false] };
    const { config } = fixtureConfig(vectorAnswers(vector));
    expect(await readRoundCause(config, 1, causeInput(vector, 2n))).toEqual(inconsistent);
  });
  it("is unreadable when the counter has another number of counts than numberOfChoices + 1", async () => {
    const vector: Vector = { ...tie, counter: [1n, [0n, 3n, 3n, 0n], true] };
    const { config } = fixtureConfig(vectorAnswers(vector));
    expect(await readRoundCause(config, 100, causeInput(vector, 2n))).toEqual(inconsistent);
  });
  it("is unreadable when the seats voted are not the round's votes, or give another ruling than the court's", async () => {
    const fewer: Vector = { ...tie, seats: tie.seats.map((one, i) => (i === 0 ? NOT_VOTED : one)) };
    const a = fixtureConfig(vectorAnswers(fewer));
    expect(await readRoundCause(a.config, 100, causeInput(fewer, MAX_UINT))).toEqual(inconsistent);
    const winner: Vector = { ...tie, seats: tie.seats.map((one, i) => (i === 1 ? seat(1n) : one)) };
    const b = fixtureConfig(vectorAnswers(winner));
    expect(await readRoundCause(b.config, 100, causeInput(winner, MAX_UINT))).toEqual(inconsistent);
  });
  it("is unreadable with no read for a non-zero ruling with no vote counted, or more votes than seats", async () => {
    const a = fixtureConfig([]);
    expect(await readRoundCause(a.config, 100, causeInput({ ...(VECTORS[0] as Vector), courtRuling: 1n }, 2n))).toEqual(
      inconsistent,
    );
    expectNoRead(a.calls);
    const b = fixtureConfig([]);
    expect(await readRoundCause(b.config, 100, causeInput({ ...tie, votesInEachRound: [3n, 8n] }, 2n))).toEqual(
      inconsistent,
    );
    expectNoRead(b.calls);
  });
  it(`is unreadable with no read for a round of more than ${MAX_TALLY_SEATS} seats above 512 choices`, async () => {
    const big: Vector = { ...tie, votesLengths: [3n, BigInt(MAX_TALLY_SEATS) + 1n] };
    const { config, calls } = fixtureConfig([]);
    expect(await readRoundCause(config, 100, causeInput(big, MAX_UINT))).toEqual({
      status: "unreadable",
      reason: "too-many-seats",
    });
    expectNoRead(calls);
  });
  it("is read-failed when the counter or a seat bundle cannot be read, never a partial tally", async () => {
    const a = fixtureConfig([]);
    expect(await readRoundCause(a.config, 100, causeInput(tie, 2n))).toEqual({ status: "error", kind: "read-failed" });
    const b = fixtureConfig(vectorAnswers(tie), { failAggregate: () => true });
    expect(await readRoundCause(b.config, 100, causeInput(tie, MAX_UINT))).toEqual({
      status: "error",
      kind: "read-failed",
    });
    const missingSeat = fixtureConfig(vectorAnswers(tie).slice(0, -1));
    expect(await readRoundCause(missingSeat.config, 100, causeInput(tie, MAX_UINT))).toEqual({
      status: "error",
      kind: "read-failed",
    });
  });
  it("is invalid-input for inputs it cannot read, with no read", async () => {
    const good = causeInput(tie, 2n);
    const throwing = {
      ...good,
      get courtRuling(): bigint {
        throw new Error("getter");
      },
    };
    const bad: unknown[] = [
      undefined,
      null,
      {},
      { ...good, disputeId: 939 },
      { ...good, courtRuling: -1n },
      { ...good, dispute: { ...good.dispute, period: 4.5 } },
      { ...good, dispute: { ...good.dispute, commitsInRound: 6 } },
      { ...good, rounds: { votesLengths: [], votesInEachRound: [] } },
      { ...good, rounds: { votesLengths: [3n, 7n], votesInEachRound: [6n] } },
      { ...good, rounds: { votesLengths: [3n, 7], votesInEachRound: [3n, 6n] } },
      { ...good, blockNumber: "0x2a" },
      throwing,
    ];
    for (const input of bad) {
      const { config, calls } = fixtureConfig(vectorAnswers(tie));
      expect(await readRoundCause(config, 100, input as RoundCauseInput)).toEqual({
        status: "error",
        kind: "invalid-input",
      });
      expectNoRead(calls);
    }
  });
});

describe("readSeatTally", () => {
  const tie = VECTORS[1] as Vector;
  it("reads getVote of every seat of the round at one block and tallies them", async () => {
    const { config, calls } = fixtureConfig(vectorAnswers(tie), { blockNumber: 0x99n });
    expect(await readSeatTally(config, 100, tie.disputeId, 1n, 7n)).toEqual({
      status: "ok",
      seats: 7,
      tally: {
        votes: 6n,
        counts: [
          [1n, 3n],
          [2n, 3n],
        ],
        tied: true,
      },
    });
    expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
    expect(calls.filter((call) => call.to === MULTICALL3).every((call) => call.block === "0x99")).toBe(true);
  });
  it("is unreadable above the seat bound and invalid-input for inputs that are not uints, with no read", async () => {
    const { config, calls } = fixtureConfig([]);
    expect(await readSeatTally(config, 100, 1n, 0n, BigInt(MAX_TALLY_SEATS) + 1n)).toEqual({
      status: "unreadable",
      reason: "too-many-seats",
    });
    expect(await readSeatTally(config, 100, 1n, 0n, -1n)).toEqual({ status: "error", kind: "invalid-input" });
    expect(await readSeatTally(config, 100, 1n, 0n, 3n, { blockNumber: -2n })).toEqual({
      status: "error",
      kind: "invalid-input",
    });
    expect(calls).toHaveLength(0);
  });
  it(`reads a round of exactly ${MAX_TALLY_SEATS} seats`, async () => {
    const seats = Array.from({ length: MAX_TALLY_SEATS }, (_, i) => seat(BigInt(i % 3), i % 5 !== 0));
    const { config } = fixtureConfig(seatAnswers(1, 5n, 0n, seats));
    const result = await readSeatTally(config, 1, 5n, 0n, BigInt(MAX_TALLY_SEATS));
    expect(result).toMatchObject({ status: "ok", seats: MAX_TALLY_SEATS });
    expect(result.status === "ok" ? result.tally : undefined).toEqual(tallySeats(seats));
  });
  it("is an empty tally for a round with no seats", async () => {
    const { config, calls } = fixtureConfig([]);
    expect(await readSeatTally(config, 100, 1n, 0n, 0n)).toEqual({
      status: "ok",
      seats: 0,
      tally: { votes: 0n, counts: [], tied: true },
    });
    expect(calls).toHaveLength(0);
  });
});

// decisionFacts

const POSITION = { blockNumber: 1, logIndex: 0 };
const same = (applied: bigint): ExecutedRulingResult => ({
  status: "applied",
  applied,
  courtRuling: applied,
  position: POSITION,
  source: "chain",
  sameAsCourt: true,
});
const differs = (applied: bigint, courtRuling: bigint, reason: FundingReason): ExecutedRulingResult => ({
  status: "applied",
  applied,
  courtRuling,
  position: POSITION,
  source: "chain",
  sameAsCourt: false,
  reason,
});

const TWO_OPTIONS = answerOptions({ type: "single-select", titles: ["Yes", "No"] }, { reality: false });
const NO_LOOK_ALIKES: LookAlikeResult = { every: false, rulings: [], positions: [] };

async function causeOf(vector: Vector): Promise<RoundCauseResult> {
  const { config } = fixtureConfig(vectorAnswers(vector));
  return readRoundCause(config, vector.chainId, causeInput(vector, 2n));
}

const byName = (prefix: string) => VECTORS.find((vector) => vector.name.startsWith(prefix)) as Vector;

describe("decisionFacts: the decision box of each test case (D-31)", () => {
  const cases: readonly {
    readonly vector: Vector;
    readonly executed: ExecutedRulingResult;
    readonly execution: object;
  }[] = [
    {
      vector: byName("Gnosis 900"),
      executed: same(0n),
      execution: { status: "applied", applied: 0n, sameAsCourt: true, reasonConfirmed: false },
    },
    {
      vector: byName("Gnosis 939"),
      executed: differs(2n, 0n, { status: "confirmed" }),
      execution: {
        status: "applied",
        applied: 2n,
        sameAsCourt: false,
        reason: { status: "confirmed" },
        reasonConfirmed: true,
      },
    },
    {
      vector: byName("Mainnet 1495"),
      executed: differs(2n, 0n, { status: "confirmed" }),
      execution: {
        status: "applied",
        applied: 2n,
        sameAsCourt: false,
        reason: { status: "confirmed" },
        reasonConfirmed: true,
      },
    },
    {
      vector: byName("Mainnet 1678"),
      executed: differs(2n, 0n, { status: "unknown" }),
      execution: {
        status: "applied",
        applied: 2n,
        sameAsCourt: false,
        reason: { status: "unknown" },
        reasonConfirmed: false,
      },
    },
    {
      vector: byName("Mainnet 1215"),
      executed: differs(1n, 2n, { status: "unknown" }),
      execution: {
        status: "applied",
        applied: 1n,
        sameAsCourt: false,
        reason: { status: "unknown" },
        reasonConfirmed: false,
      },
    },
    {
      vector: byName("Gnosis 772"),
      executed: same(1n),
      execution: { status: "applied", applied: 1n, sameAsCourt: true, reasonConfirmed: false },
    },
  ];
  for (const { vector, executed, execution } of cases)
    it(`${vector.name}: the applied ruling, the funding reason and the last round's cause`, async () => {
      const cause = await causeOf(vector);
      expect(cause.status).toBe("known");
      expect(
        decisionFacts({
          courtRuling: vector.courtRuling,
          executed,
          cause,
          options: TWO_OPTIONS,
          lookAlikes: NO_LOOK_ALIKES,
        }),
      ).toEqual({
        status: "facts",
        courtRuling: vector.courtRuling,
        execution,
        optionsKnown: true,
        cause,
        numbered: [],
      });
    });
});

describe("decisionFacts: numbers, states and checks", () => {
  const tieCause = async () => causeOf(byName("Gnosis 939"));
  const facts = async (overrides: Partial<Parameters<typeof decisionFacts>[0]> = {}) =>
    decisionFacts({
      courtRuling: 0n,
      executed: differs(2n, 0n, { status: "confirmed" }),
      cause: await tieCause(),
      options: TWO_OPTIONS,
      lookAlikes: NO_LOOK_ALIKES,
      ...overrides,
    });

  it("numbers both rulings when every ruling shows its number, and only the court's when it was applied", async () => {
    expect(await facts({ lookAlikes: { every: true, reason: "data-unavailable" } })).toMatchObject({
      numbered: [0n, 2n],
    });
    expect(await facts({ executed: same(0n), lookAlikes: { every: true, reason: "failed" } })).toMatchObject({
      numbered: [0n],
    });
  });
  it("numbers only the look-alike ruling (D-11 (b))", async () => {
    expect(await facts({ lookAlikes: { every: false, rulings: [2n], positions: [] } })).toMatchObject({
      numbered: [2n],
    });
    expect(await facts({ lookAlikes: { every: false, rulings: [0n], positions: [] } })).toMatchObject({
      numbered: [0n],
    });
  });
  it("numbers a multiple-select ruling with a look-alike option ticked", async () => {
    const options = answerOptions({ type: "multiple-select", titles: ["A", "B"] }, { reality: false });
    // Ruling 3 = answer 2 = option position 1 ticked.
    expect(
      await facts({
        options,
        executed: differs(3n, 0n, { status: "unknown" }),
        lookAlikes: { every: false, rulings: [], positions: [1] },
      }),
    ).toMatchObject({ numbered: [3n] });
  });
  it("is not confirmed for a funding read that names other rulings or could not be read", async () => {
    for (const reason of [
      { status: "not-confirmed", funded: [1n, 2n] },
      { status: "not-confirmed", funded: [] },
      { status: "unreadable", reason: "unexpected", what: "round" },
      { status: "error", kind: "deadline" },
      { status: "unknown", family: "escrowV1" },
    ] as const)
      expect(await facts({ executed: differs(2n, 0n, reason) })).toMatchObject({
        execution: { status: "applied", applied: 2n, sameAsCourt: false, reason, reasonConfirmed: false },
      });
  });
  it("keeps not-executed, not-execution-period, unreadable and error apart", async () => {
    expect(await facts({ executed: { status: "not-executed" } })).toMatchObject({
      status: "facts",
      execution: { status: "not-executed" },
      numbered: [],
    });
    expect(await facts({ executed: { status: "not-execution-period" } })).toMatchObject({
      execution: { status: "not-execution-period" },
    });
    expect(await facts({ executed: { status: "unreadable", reason: "several-values" } })).toMatchObject({
      execution: { status: "unreadable", reason: "several-values" },
    });
    expect(await facts({ executed: { status: "unreadable", reason: "unexpected", what: "round" } })).toMatchObject({
      execution: { status: "unreadable", reason: "unexpected", what: "round" },
    });
    expect(await facts({ executed: { status: "error", kind: "budget" } })).toMatchObject({
      execution: { status: "error", kind: "budget" },
    });
  });
  it("passes an unknown cause through with the executed ruling", async () => {
    for (const cause of [
      { status: "not-final" },
      { status: "unreadable", reason: "inconsistent" },
      { status: "error", kind: "read-failed" },
    ] as const)
      expect(await facts({ cause })).toMatchObject({ status: "facts", cause, execution: { applied: 2n } });
  });
  it("is inconsistent when the executed ruling or the cause was read with another court ruling", async () => {
    expect(await facts({ executed: differs(2n, 1n, { status: "confirmed" }) })).toEqual({ status: "inconsistent" });
    expect(await facts({ courtRuling: 2n, executed: same(2n) })).toEqual({ status: "inconsistent" });
    expect(
      await facts({
        executed: { ...same(0n), sameAsCourt: false, reason: { status: "confirmed" } } as ExecutedRulingResult,
      }),
    ).toEqual({ status: "inconsistent" });
  });
  it("is invalid-input for inputs it cannot read", async () => {
    const throwing = {
      get courtRuling(): bigint {
        throw new Error("getter");
      },
    };
    for (const input of [
      { courtRuling: 0 },
      { courtRuling: 0n, executed: null },
      { courtRuling: 0n, executed: same(0n) },
      throwing,
    ])
      expect(decisionFacts(input as unknown as Parameters<typeof decisionFacts>[0])).toEqual({
        status: "invalid-input",
      });
  });
});

describe("optionsKnown: whether a ruling can be named or said not to be one of the options", () => {
  const titles = (n: number) => Array.from({ length: n }, (_, i) => `Option ${i + 1}`);
  // known matches the previous app's hasRulingOptions on the sanitized options, except where a row notes a difference.
  const rows: readonly (readonly [name: string, raw: unknown, reality: boolean, known: boolean])[] = [
    ["absent", undefined, false, false],
    ["null", null, false, false],
    ["an empty object", {}, false, false],
    ["a single-select with no titles (the fallback case file)", { type: "single-select", titles: [] }, false, false],
    ["a single-select whose titles are not a list", { type: "single-select", titles: "Yes" }, false, false],
    ["a single-select with two titles", { type: "single-select", titles: ["Yes", "No"] }, false, true],
    ["a single-select with one empty title", { type: "single-select", titles: [""] }, false, true],
    ["a Reality single-select with 128 titles", { type: "single-select", titles: titles(128) }, true, true],
    ["a multiple-select with no titles", { type: "multiple-select", titles: [] }, false, true],
    ["a multiple-select with two titles", { type: "multiple-select", titles: ["A", "B"] }, false, true],
    ["a case file's multiple-select with 255 titles", { type: "multiple-select", titles: titles(255) }, false, true],
    ["a uint with precision 2", { type: "uint", precision: 2 }, false, true],
    ["a uint without precision", { type: "uint" }, false, true],
    ["an int", { type: "int" }, false, true],
    ["a bool", { type: "bool" }, false, true],
    ["a datetime", { type: "datetime" }, false, true],
    ["a hash", { type: "hash" }, false, true],
    ["a string", { type: "string" }, false, true],
    ["an empty type", { type: "" }, false, false],
    ["a type that is not text, with titles", { type: 7, titles: ["A"] }, false, true],
    // Options that offer only Refuse (A1 title caps, M-A3 precision): decodeRuling names none of their rulings, so
    // none can be said not to be an option (the previous app's hasRulingOptions: true).
    ["a Reality single-select with 129 titles", { type: "single-select", titles: titles(129) }, true, false],
    ["a case file's multiple-select with 256 titles", { type: "multiple-select", titles: titles(256) }, false, false],
    ["a case file's single-select with 300 titles", { type: "single-select", titles: titles(300) }, false, false],
    ["a uint with precision 100", { type: "uint", precision: 100 }, false, false],
    ["a uint with precision 'abc'", { type: "uint", precision: "abc" }, false, false],
  ];
  for (const [name, raw, reality, known] of rows)
    it(`is ${known} for ${name}`, () => {
      expect(optionsKnown(answerOptions(raw, { reality }))).toBe(known);
    });
  it("is false for anything that is not answer options", () => {
    expect(optionsKnown(undefined as unknown as ReturnType<typeof answerOptions>)).toBe(false);
    expect(optionsKnown({ type: "single-select" } as unknown as ReturnType<typeof answerOptions>)).toBe(false);
  });
});

describe("decisionFacts: rulings that read the same, whatever made the label, show their numbers (D-11 (b))", () => {
  const table = parseConfusables(confusables) as ConfusablesTable;
  const numberedFor = (rulingOptions: unknown, courtRuling: bigint, applied: bigint, reality = false) => {
    const options = answerOptions(rulingOptions, { reality });
    const facts = decisionFacts({
      courtRuling,
      executed: differs(applied, courtRuling, { status: "confirmed" }),
      cause: { status: "not-final" },
      options,
      lookAlikes: lookAlikes(options, table),
    });
    return facts.status === "facts" ? facts.numbered : facts.status;
  };

  it("numbers both rulings when the box shows a bool's Yes and a reserved Yes", () => {
    expect(numberedFor({ type: "bool", reserved: { "3": "Yes" } }, 2n, 3n)).toEqual([2n, 3n]);
  });
  it("numbers both rulings when the box shows a typed number and a reserved label that reads as it", () => {
    expect(numberedFor({ type: "uint", precision: 0, reserved: { "7": "5" } }, 6n, 7n)).toEqual([6n, 7n]);
  });
  it("numbers a title that reads as the court's Refuse once a line separator is removed", () => {
    const options = { type: "single-select", titles: ["Yes", "Re\u2028fuse to Arbitrate / Invalid"] };
    expect(numberedFor(options, 2n, 1n)).toEqual([2n]);
    expect(numberedFor(options, 2n, 1n, true)).toEqual([2n]);
  });
});
