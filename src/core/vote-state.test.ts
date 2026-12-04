// @vitest-environment node
import { getAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { Period } from "./dispute.ts";
import { fixtureConfig, MULTICALL3 } from "./testing/rpc-fixture.ts";
import { voteChain } from "./testing/vote-fixture.ts";
import { readVoteState, voteStateChanges, voteStatus, type VoteState } from "./vote-state.ts";

const juror = "0x00000000000000000000000000000000000a11ce" as Hex;
const other = "0x0000000000000000000000000000000000000b0b" as Hex;
const commitA = `0x${"aa".repeat(32)}` as Hex;
const commitB = `0x${"bb".repeat(32)}` as Hex;

function chain(overrides: Partial<Parameters<typeof voteChain>[0]> = {}) {
  return voteChain({
    chainId: 100,
    disputeId: 717n,
    period: Period.commit,
    subcourtID: 19n,
    hiddenVotes: true,
    numberOfChoices: 2n,
    votesLengths: [3n, 7n],
    seats: [
      { voteID: 1, account: juror },
      { voteID: 4, account: juror },
    ],
    other,
    ...overrides,
  });
}

describe("readVoteState (D-15, C12)", () => {
  it("reads the dispute, its rounds, its court and the account's seats at one block", async () => {
    const { answers } = chain();
    const { config, calls } = fixtureConfig(answers, { blockNumber: 0xabcn });
    const read = await readVoteState(config, 100, 717n, juror.toUpperCase().replace("0X", "0x"));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.state).toMatchObject({
      chainId: 100,
      disputeId: 717n,
      account: getAddress(juror),
      blockNumber: 0xabcn,
      period: Period.commit,
      round: 1n,
      roundSize: 7n,
      drawsInRound: 7n,
      drawingComplete: true,
      subcourtID: 19n,
      hiddenVotes: true,
      numberOfChoices: 2n,
      ruled: false,
    });
    expect(read.state.seats.map((seat) => seat.voteID)).toEqual([1n, 4n]);
    expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
    const ethCalls = calls.filter((call) => call.method === "eth_call");
    expect(ethCalls).toHaveLength(4);
    expect(ethCalls.every((call) => call.block === "0xabc")).toBe(true);
    expect(ethCalls.filter((call) => call.to === MULTICALL3)).toHaveLength(1);
    expect(calls.some((call) => call.method === "eth_getLogs")).toBe(false);
  });

  it("says drawing is not complete while drawsInRound is below the round's seats", async () => {
    const { answers } = chain({ period: Period.evidence, drawsInRound: 5n });
    const { config } = fixtureConfig(answers);
    const read = await readVoteState(config, 100, 717n, juror);
    expect(read.ok && read.state.drawingComplete).toBe(false);
  });

  it("takes hiddenVotes from the dispute's current court on every read", async () => {
    const fixture = chain();
    const { config } = fixtureConfig(fixture.answers);
    const first = await readVoteState(config, 100, 717n, juror);
    fixture.spec.subcourtID = 1n;
    fixture.spec.hiddenVotes = false;
    fixture.refresh();
    const second = await readVoteState(config, 100, 717n, juror);
    expect(first.ok && first.state.hiddenVotes).toBe(true);
    expect(second.ok && [second.state.subcourtID, second.state.hiddenVotes]).toEqual([1n, false]);
  });

  it("returns read-failed, never a partial state, when one read fails", async () => {
    const { answers } = chain();
    const { config } = fixtureConfig(answers.slice(0, 2));
    expect(await readVoteState(config, 100, 717n, juror)).toMatchObject({ ok: false, error: "read-failed" });
    const { config: noSeats } = fixtureConfig(answers.slice(0, 3));
    expect(await readVoteState(noSeats, 100, 717n, juror)).toMatchObject({ ok: false, error: "read-failed" });
  });

  it("returns invalid-request and not-configured as values", async () => {
    const { config } = fixtureConfig([]);
    expect(await readVoteState(config, 100, 717n, "0x1234")).toEqual({ ok: false, error: "invalid-request" });
    expect(await readVoteState(config, 5, 717n, juror)).toEqual({ ok: false, error: "invalid-request" });
    expect(await readVoteState(config, 100, -1n, juror)).toEqual({ ok: false, error: "invalid-request" });
    expect(await readVoteState(config, 10200, 717n, juror)).toMatchObject({ ok: false, error: "not-configured" });
  });
});

function state(overrides: Partial<VoteState> = {}): VoteState {
  return {
    chainId: 100,
    disputeId: 717n,
    account: getAddress(juror),
    blockNumber: 1n,
    period: Period.vote,
    round: 0n,
    roundSize: 5n,
    drawsInRound: 5n,
    drawingComplete: true,
    subcourtID: 19n,
    hiddenVotes: true,
    numberOfChoices: 2n,
    ruled: false,
    seats: [],
    ...overrides,
  };
}

const seat = (voteID: bigint, fields: { commit?: Hex; voted?: boolean; choice?: bigint } = {}) => ({
  appeal: 0n,
  voteID,
  account: getAddress(juror),
  commit: fields.commit ?? (`0x${"00".repeat(32)}` as Hex),
  choice: fields.choice ?? 0n,
  voted: fields.voted ?? false,
});

describe("voteStatus (C22, S-A5, P11): from every seat", () => {
  it("commit period: sends every seat not committed yet", () => {
    const status = voteStatus(
      state({ period: Period.commit, seats: [seat(4n), seat(1n, { commit: commitA }), seat(2n)] }),
    );
    expect(status).toMatchObject({ action: "commit", sendList: [2n, 4n], allCommitted: false, uncommitted: [2n, 4n] });
  });

  it("hidden reveal: committed and not voted seats, grouped by commit", () => {
    const status = voteStatus(
      state({
        seats: [
          seat(0n, { commit: commitA }),
          seat(1n, { commit: commitB }),
          seat(2n, { commit: commitA, voted: true, choice: 1n }),
          seat(3n, { commit: commitA }),
          seat(4n),
        ],
      }),
    );
    expect(status.action).toBe("reveal");
    expect(status.sendList).toEqual([0n, 1n, 3n]);
    expect(status.commitGroups).toEqual([
      { commit: commitA, voteIDs: [0n, 3n] },
      { commit: commitB, voteIDs: [1n] },
    ]);
    expect(status.uncommitted).toEqual([4n]);
    expect([status.allCommitted, status.allVoted]).toEqual([false, false]);
  });

  it("open court: every seat not voted; success only when every seat is cast", () => {
    const some = voteStatus(state({ hiddenVotes: false, seats: [seat(0n, { voted: true, choice: 0n }), seat(1n)] }));
    expect(some).toMatchObject({ action: "vote", sendList: [1n], allVoted: false, uncommitted: [] });
    const all = voteStatus(
      state({ hiddenVotes: false, seats: [seat(0n, { voted: true }), seat(1n, { voted: true })] }),
    );
    expect(all).toMatchObject({ sendList: [], allVoted: true });
  });

  it("no action outside the commit and vote periods, or without a seat", () => {
    expect(voteStatus(state({ period: Period.evidence, seats: [seat(0n)] })).action).toBeNull();
    expect(voteStatus(state({ period: Period.appeal, seats: [seat(0n)] })).action).toBeNull();
    expect(voteStatus(state({ seats: [] }))).toMatchObject({ drawn: false, action: null, allVoted: false });
  });
});

describe("voteStateChanges (C12: never from logs)", () => {
  const base = state({ period: Period.evidence, drawingComplete: false, drawsInRound: 2n, seats: [seat(0n)] });

  it("sees drawing complete in the same round", () => {
    expect(voteStateChanges(base, { ...base, drawingComplete: true, drawsInRound: 5n })).toMatchObject({
      drawingCompleted: true,
      periodChanged: false,
      roundChanged: false,
      any: true,
    });
  });

  it("sees a period change, a round change and a court change", () => {
    expect(voteStateChanges(base, { ...base, period: Period.commit }).periodChanged).toBe(true);
    const appealed = voteStateChanges(base, { ...base, round: 1n, drawingComplete: true, seats: [] });
    expect(appealed).toMatchObject({ roundChanged: true, seatsChanged: true, drawingCompleted: false });
    expect(voteStateChanges(base, { ...base, subcourtID: 0n }).courtChanged).toBe(true);
  });

  it("sees a seat's commit or vote change, and nothing when nothing changed", () => {
    expect(voteStateChanges(base, { ...base, seats: [seat(0n, { commit: commitA })] }).seatsChanged).toBe(true);
    expect(voteStateChanges(base, { ...base, blockNumber: 9n }).any).toBe(false);
  });

  it("treats another account, dispute or chain as a full change", () => {
    expect(voteStateChanges(base, { ...base, account: getAddress(other) })).toMatchObject({
      subjectChanged: true,
      any: true,
    });
  });
});
