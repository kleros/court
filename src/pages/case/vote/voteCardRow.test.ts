// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { VoteSlot, VoteState } from "../../../core/index.ts";
import { voteCardRow, type VoteCardRow } from "./voteCardRow.ts";

const ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const COMMIT = `0x${"ab".repeat(32)}` as const;
const NO_COMMIT = `0x${"00".repeat(32)}` as const;

/** The kinds of seat a round can hold: open, committed, voted with no commit, revealed. */
const SEATS = {
  o: { commit: NO_COMMIT, voted: false },
  c: { commit: COMMIT, voted: false },
  v: { commit: NO_COMMIT, voted: true },
  r: { commit: COMMIT, voted: true },
} as const;
type Kind = keyof typeof SEATS;

/** Every mix of the four kinds, one seat each: "" for no seat, then "o", "c", "oc" and so on. */
const MIXES = Array.from({ length: 16 }, (_, bits) =>
  (["o", "c", "v", "r"] as const).filter((_kind, bit) => (bits >> bit) % 2 === 1).join(""),
);

const votes = (mix: string, state: Partial<VoteState> = {}): VoteState => ({
  chainId: 1,
  disputeId: 7n,
  account: ACCOUNT,
  blockNumber: 100n,
  period: 2,
  round: 0n,
  roundSize: 5n,
  drawsInRound: 5n,
  drawingComplete: true,
  subcourtID: 2n,
  hiddenVotes: false,
  numberOfChoices: 2n,
  ruled: false,
  seats: [...mix].map((kind, index): VoteSlot => ({
    appeal: 0n,
    voteID: BigInt(index),
    account: ACCOUNT,
    // A vote for the case's second answer; the votes for ruling 0 have a test of their own.
    choice: SEATS[kind as Kind].voted ? 2n : 0n,
    ...SEATS[kind as Kind],
  })),
  ...state,
});
const read = (data?: VoteState, isError = false) => ({ data, isError });
const viewer = { account: ACCOUNT, waiting: false, period: 0 } as const;

/**
 * By court, period and mix of seats, written from what the contract allows. A mix that is not listed cannot be on the
 * chain. A period in which jurors are still drawn has a list of its own.
 */
const ROWS: Readonly<Record<string, Readonly<Record<string, VoteCardRow>>>> = {
  "open votes, period 0, drawing": { "": "drawing", o: "evidence-drawn" },
  "open votes, period 0": { "": "evidence-not-drawn", o: "evidence-drawn" },
  "open votes, period 2": { "": "vote-not-drawn", o: "vote", ov: "vote", v: "voted" },
  "open votes, period 3": { "": "ended-not-drawn", o: "ended-not-cast", ov: "ended-voted", v: "ended-voted" },
  "open votes, period 4": { "": "ended-not-drawn", o: "ended-not-cast", ov: "ended-voted", v: "ended-voted" },
  "hidden votes, period 0, drawing": { "": "drawing", o: "evidence-drawn" },
  "hidden votes, period 0": { "": "evidence-not-drawn", o: "evidence-drawn" },
  "hidden votes, period 1": { "": "commit-not-drawn", o: "commit", oc: "commit", c: "committed" },
  "hidden votes, period 2": {
    "": "vote-not-drawn",
    o: "vote-not-committed",
    c: "reveal",
    oc: "reveal",
    cr: "reveal",
    ocr: "reveal",
    r: "voted",
    or: "voted",
  },
  "hidden votes, period 3": {
    "": "ended-not-drawn",
    o: "ended-not-committed",
    c: "ended-not-revealed",
    oc: "ended-not-revealed",
    cr: "ended-voted",
    ocr: "ended-voted",
    r: "ended-voted",
    or: "ended-voted",
  },
  "hidden votes, period 4": {
    "": "ended-not-drawn",
    o: "ended-not-committed",
    c: "ended-not-revealed",
    oc: "ended-not-revealed",
    cr: "ended-voted",
    ocr: "ended-voted",
    r: "ended-voted",
    or: "ended-voted",
  },
};

describe("the vote card's row for votes that were read", () => {
  const states = [false, true].flatMap((hiddenVotes) =>
    [0, 1, 2, 3, 4].flatMap((period) =>
      [true, false].map((drawingComplete) => ({ hiddenVotes, period, drawingComplete })),
    ),
  );
  it.each(states)("hidden votes $hiddenVotes, period $period, drawn $drawingComplete", (state) => {
    const { hiddenVotes, period, drawingComplete } = state;
    const list =
      ROWS[`${hiddenVotes ? "hidden" : "open"} votes, period ${period}${drawingComplete ? "" : ", drawing"}`] ?? {};
    const rows = Object.fromEntries(MIXES.map((mix) => [mix, voteCardRow(viewer, read(votes(mix, state)))]));
    expect(rows).toEqual(Object.fromEntries(MIXES.map((mix) => [mix, list[mix] ?? "not-read"])));
  });

  it("follows the votes' period, not the page's", () => {
    expect(voteCardRow({ ...viewer, period: 0 }, read(votes("o", { period: 2 })))).toBe("vote");
    expect(voteCardRow({ ...viewer, period: 4 }, read(votes("o", { period: 2 })))).toBe("vote");
  });

  it("counts a vote for Refuse to Arbitrate, ruling 0, as cast", () => {
    const refused = (mix: string, state: Partial<VoteState>) => {
      const { seats, ...rest } = votes(mix, state);
      return read({ ...rest, seats: seats.map((seat) => ({ ...seat, choice: 0n })) });
    };
    expect(voteCardRow(viewer, refused("v", { period: 2 }))).toBe("voted");
    expect(voteCardRow(viewer, refused("v", { period: 3 }))).toBe("ended-voted");
    expect(voteCardRow(viewer, refused("r", { period: 4, hiddenVotes: true }))).toBe("ended-voted");
  });
});

describe("the vote card's row without votes read", () => {
  it.each<[what: string, period: number, waiting: boolean, row: VoteCardRow]>([
    ["asks to connect while the case is open", 0, false, "connect"],
    ["asks to connect in the Commit period", 1, false, "connect"],
    ["asks to connect in the Voting period", 2, false, "connect"],
    ["asks to connect in the Appeal period", 3, false, "connect"],
    ["shows nothing in a closed case", 4, false, "nothing"],
    ["waits for a wallet that is being restored", 2, true, "reading"],
    ["waits for that wallet in no closed case", 4, true, "nothing"],
  ])("without an account %s", (_what, period, waiting, row) => {
    expect(voteCardRow({ account: undefined, waiting, period }, read())).toBe(row);
    // The read of an account that left is not the visitor's.
    expect(voteCardRow({ account: undefined, waiting, period }, read(votes("o")))).toBe(row);
  });

  it.each([0, 1, 2, 3, 4])("with an account in period %i is being read, or could not be", (period) => {
    expect(voteCardRow({ ...viewer, period }, read())).toBe("reading");
    expect(voteCardRow({ ...viewer, period, waiting: true }, read())).toBe("reading");
    expect(voteCardRow({ ...viewer, period }, read(undefined, true))).toBe("not-read");
  });

  it("keeps the row of the votes read before when a later read failed", () => {
    expect(voteCardRow(viewer, read(votes("o"), true))).toBe("vote");
    expect(voteCardRow(viewer, read(votes("", { period: 1, hiddenVotes: true }), true))).toBe("commit-not-drawn");
  });
});
