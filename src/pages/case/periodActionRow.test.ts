// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Period } from "../../core/index.ts";
import type { CaseRounds, CaseRoundsRead } from "../../data/index.ts";
import { periodActionRow, waitsForDraws } from "./periodActionRow.ts";

// Every combination of what the button depends on, against two tables written by hand: what the case says of it, and,
// where the case has it, what it is for the visitor. A row names what it depends on; one row fits each combination.

const y = true;
const n = false;

type Table<Key extends string, Row> = readonly (readonly [when: Partial<Record<Key, boolean>>, row: Row])[];

/** `isOver`: the period's end has passed on the chain's clock; `isHourOver`: the hour after it on the device's. */
const CASES: Table<"ruled" | "isLast" | "isOver" | "isHourOver", "none" | "hour" | "button"> = [
  [{ ruled: y }, "none"],
  [{ ruled: n, isLast: y }, "button"],
  [{ ruled: n, isLast: n, isOver: n }, "none"],
  [{ ruled: n, isLast: n, isOver: y, isHourOver: n }, "hour"],
  [{ ruled: n, isLast: n, isOver: y, isHourOver: y }, "button"],
];

type VisitorRow = ReturnType<typeof periodActionRow>;
const VISITORS: Table<"hasAccount" | "canConnect" | "isRunning" | "hasOpenRequest" | "isSending", VisitorRow> = [
  [{ hasAccount: n, canConnect: n }, "no-connect"],
  [{ hasAccount: n, canConnect: y }, "connect"],
  [{ hasAccount: y, isRunning: y }, "running"],
  [{ hasAccount: y, isRunning: n, hasOpenRequest: y }, "open-request"],
  [{ hasAccount: y, isRunning: n, hasOpenRequest: n, isSending: y }, "in-flight"],
  [{ hasAccount: y, isRunning: n, hasOpenRequest: n, isSending: n }, "ready"],
];

function combinations<Key extends string>(keys: readonly Key[]): Record<Key, boolean>[] {
  const none = [{}] as Record<Key, boolean>[];
  return keys.reduce((all, key) => all.flatMap((one) => [y, n].map((value) => ({ ...one, [key]: value }))), none);
}

function rowOf<Key extends string, Row>(table: Table<Key, Row>, state: Record<Key, boolean>): Row | undefined {
  const rows = table.filter(([when]) => (Object.keys(when) as Key[]).every((key) => when[key] === state[key]));
  expect(rows, JSON.stringify(state)).toHaveLength(1);
  return rows[0]?.[1];
}

it("is what the tables say of a case's button, for every case and visitor", () => {
  const visitors = combinations(["hasAccount", "canConnect", "isRunning", "hasOpenRequest", "isSending"]);
  for (const state of combinations(["ruled", "isLast", "isOver", "isHourOver"])) {
    const { ruled, isLast, isOver, isHourOver } = state;
    const ofCase = rowOf(CASES, state);
    const periods = isLast ? [Period.execution] : [Period.evidence, Period.commit, Period.vote, Period.appeal];
    // No end is known, or one that is still ahead.
    const ends = isOver ? [0] : [undefined, 1_700_003_600_000];
    for (const visitor of visitors)
      for (const period of periods)
        for (const endsAt of ends) {
          const all = { period, ruled, endsAt, isHourOver, ...visitor };
          const row = ofCase === "button" ? rowOf(VISITORS, visitor) : ofCase;
          expect(periodActionRow(all), JSON.stringify(all)).toBe(row);
        }
  }
});

describe("whether the button waits until the jurors of the round are drawn", () => {
  const read = {
    isPending: false,
    isError: false,
    hasFailed: false,
    data: undefined,
    onRetry: () => undefined,
    errorTitle: "",
  };
  /** Five seats in the first round and three in the last, read when none of the three was drawn. */
  const data = {
    snapshot: { dispute: { drawsInRound: 0n } },
    rounds: { votesLengths: [5n, 3n] },
  } as unknown as CaseRounds;
  const ROUNDS: Record<string, CaseRoundsRead> = {
    loading: { ...read, isPending: true },
    failed: { ...read, isError: true, hasFailed: true },
    "read again after a failure": { ...read, isPending: true, hasFailed: true },
    read: { ...read, data },
    "read once, then failed": { ...read, isError: true, hasFailed: true, data },
  };
  /** How many of the last round's seats are drawn by now. */
  const DRAWN = [0n, 2n, 3n];

  const TABLE: readonly (readonly [period: keyof typeof Period, rounds: string, waits: readonly boolean[]])[] = [
    ["evidence", "loading", [y, y, y]],
    ["evidence", "failed", [n, n, n]],
    ["evidence", "read again after a failure", [n, n, n]],
    ["evidence", "read", [y, y, n]],
    ["evidence", "read once, then failed", [y, y, n]],
    ["commit", "loading", [n, n, n]],
    ["commit", "failed", [n, n, n]],
    ["commit", "read again after a failure", [n, n, n]],
    ["commit", "read", [n, n, n]],
    ["commit", "read once, then failed", [n, n, n]],
    ["vote", "loading", [n, n, n]],
    ["vote", "failed", [n, n, n]],
    ["vote", "read again after a failure", [n, n, n]],
    ["vote", "read", [n, n, n]],
    ["vote", "read once, then failed", [n, n, n]],
    ["appeal", "loading", [n, n, n]],
    ["appeal", "failed", [n, n, n]],
    ["appeal", "read again after a failure", [n, n, n]],
    ["appeal", "read", [n, n, n]],
    ["appeal", "read once, then failed", [n, n, n]],
    ["execution", "loading", [n, n, n]],
    ["execution", "failed", [n, n, n]],
    ["execution", "read again after a failure", [n, n, n]],
    ["execution", "read", [n, n, n]],
    ["execution", "read once, then failed", [n, n, n]],
  ];
  it.each(TABLE)("in the %s period, with the rounds %s", (period, rounds, waits) => {
    const now = DRAWN.map((drawsInRound) =>
      waitsForDraws({ period: Period[period], drawsInRound }, ROUNDS[rounds] as CaseRoundsRead),
    );
    expect(now).toEqual(waits);
  });
});
