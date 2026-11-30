// @vitest-environment node
import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import { createNotificationSession, type NotificationRow } from "./notifications.ts";
import { fakeClock, memoryStorage } from "./testing/appeal-fixture.ts";
import { disputeAnswers, type DisputeModel } from "./testing/dashboard-fixture.ts";
import {
  SECONDS_PER_BLOCK,
  T0,
  appealLog,
  drawLog,
  notificationChain,
  shiftLog,
  timeOf,
  type FakeLog,
} from "./testing/notification-fixture.ts";
import { notificationOracle } from "./testing/notification-oracle.ts";

// Master's own notification code (testing/notification-oracle.ts: its handlers, scan loop and card filter) and ours on
// the same chain. Every row master shows maps to one of ours with the same event and time; every difference is a named
// rule: one row per case event (D-43: a draw per round, a payout per round, an appeal once), rows kept until read
// over the first visit's 7 days (D-46: also closed disputes, earlier rounds and blocks before the last 256), appeals
// only to jurors drawn before them, and newest first.

interface OracleEvent {
  readonly kind: "Draw" | "TokenAndETHShift" | "AppealDecision";
  readonly juror?: Address;
  readonly disputeId: string;
  /** Draw: its round; TokenAndETHShift: the round its transaction pays. */
  readonly round?: string;
  readonly voteId?: string;
  readonly tokens?: string;
  readonly eth?: string;
  readonly block: number;
  readonly logIndex: number;
  readonly txIndex: number;
  readonly tx: number;
}

interface OracleScenario {
  readonly name: string;
  readonly jurors: readonly Address[];
  readonly disputes: readonly {
    readonly disputeId: string;
    readonly period: number;
    readonly rounds: readonly (readonly { readonly account: Address; readonly voted: boolean }[])[];
  }[];
  readonly events: readonly OracleEvent[];
  readonly master: Readonly<Record<string, readonly { account: string; key: string; date: number; to: string }[]>>;
}

const oracle = notificationOracle as unknown as {
  readonly meta: {
    readonly T0: number;
    readonly SECONDS_PER_BLOCK: number;
    readonly HEAD: number;
    readonly NOW_MS: number;
  };
  readonly scenarios: readonly OracleScenario[];
};
const { HEAD, NOW_MS } = oracle.meta;

function logOf(event: OracleEvent): FakeLog {
  const position = { block: event.block, logIndex: event.logIndex, txIndex: event.txIndex, tx: event.tx };
  const disputeId = BigInt(event.disputeId);
  if (event.kind === "Draw")
    return drawLog({
      ...position,
      juror: event.juror as Address,
      disputeId,
      round: BigInt(event.round as string),
      voteId: BigInt(event.voteId as string),
    });
  if (event.kind === "TokenAndETHShift")
    return shiftLog({
      ...position,
      juror: event.juror as Address,
      disputeId,
      round: BigInt(event.round as string),
      tokens: BigInt(event.tokens as string),
      eth: BigInt(event.eth as string),
    });
  return appealLog({ ...position, disputeId });
}

const modelOf = (dispute: OracleScenario["disputes"][number]): DisputeModel => ({
  chainId: 100,
  disputeId: BigInt(dispute.disputeId),
  period: dispute.period,
  rounds: dispute.rounds.map((seats) => ({
    seats: seats.map((seat) => ({ account: seat.account, voted: seat.voted, ...(seat.voted ? { choice: 1n } : {}) })),
  })),
});

const idOf = (event: OracleEvent) => `${event.block}-${event.txIndex}-${event.logIndex}`;
const byPosition = (a: OracleEvent, b: OracleEvent) => a.block - b.block || a.logIndex - b.logIndex;

/** The juror's payouts of the shift's dispute and round, first one first. */
const paidWith = (scenario: OracleScenario, juror: Address, shift: OracleEvent) =>
  scenario.events
    .filter(
      (e) =>
        e.kind === "TokenAndETHShift" &&
        e.juror === juror &&
        e.disputeId === shift.disputeId &&
        e.round === shift.round,
    )
    .sort(byPosition);

async function oursFor(scenario: OracleScenario, juror: Address): Promise<readonly NotificationRow[]> {
  const fixture = notificationChain(
    { latest: HEAD, logs: scenario.events.map(logOf) },
    scenario.disputes.map(modelOf).flatMap(disputeAnswers),
  );
  const session = createNotificationSession(fixture.config, { storage: memoryStorage(), clock: fakeClock(NOW_MS) });
  const result = await session.readNotifications(100, juror);
  if (result.status !== "ok") throw new Error(`not ok: ${JSON.stringify(result)}`);
  return result.rows;
}

/** The round an appeal opened: the dispute's rounds minus its later appeals in the scenario. */
function appealedRound(scenario: OracleScenario, appeal: OracleEvent): number {
  const rounds = scenario.disputes.find((d) => d.disputeId === appeal.disputeId)?.rounds.length ?? 0;
  const later = scenario.events.filter(
    (e) => e.kind === "AppealDecision" && e.disputeId === appeal.disputeId && byPosition(e, appeal) > 0,
  ).length;
  return rounds - 1 - later - 1;
}

describe("notifications against today's code", () => {
  it("uses the fixture's block times", () => {
    expect([oracle.meta.T0, oracle.meta.SECONDS_PER_BLOCK]).toEqual([T0, SECONDS_PER_BLOCK]);
  });

  for (const scenario of oracle.scenarios)
    for (const juror of scenario.jurors)
      it(`maps every row today's code shows, with named differences only: ${scenario.name}, ${juror.slice(0, 6)}`, async () => {
        const ours = await oursFor(scenario, juror);
        const master = scenario.master[juror] ?? [];
        const events = new Map(scenario.events.map((event) => [idOf(event), event]));
        const backed = new Set<NotificationRow>();

        for (const row of master) {
          expect(row.account).toBe(juror);
          const event = events.get(row.key.slice(0, row.key.lastIndexOf("-"))) as OracleEvent;
          expect(row.key).toBe(`${idOf(event)}-${juror}`);
          expect(row.date).toBe(timeOf(event.block) * 1000);
          expect(row.to).toBe(`/cases/${event.disputeId}`);
          let mine: NotificationRow | undefined;
          if (event.kind === "Draw")
            mine = ours.find(
              (r) =>
                r.kind === "draw" &&
                r.disputeId === BigInt(event.disputeId) &&
                r.round === BigInt(event.round as string),
            );
          else if (event.kind === "TokenAndETHShift") {
            const first = paidWith(scenario, juror, event)[0] as OracleEvent;
            mine = ours.find(
              (r) => r.kind === "payout" && r.id === idOf(first) && r.round === BigInt(event.round as string),
            );
          } else {
            const round = appealedRound(scenario, event);
            const seatBefore = scenario.disputes
              .find((d) => d.disputeId === event.disputeId)
              ?.rounds.slice(0, round + 1)
              .some((seats) => seats.some((seat) => seat.account === juror));
            mine = ours.find((r) => r.kind === "appeal" && r.id === idOf(event));
            // Appeals go only to jurors drawn before them: a juror of the round it opened gets its draw row instead.
            if (!seatBefore) {
              expect(mine).toBeUndefined();
              continue;
            }
          }
          expect(mine, `no row of ours for ${row.key}`).toBeDefined();
          backed.add(mine as NotificationRow);
          // The row's time is its first log's; today's row of a later seat of the same round is not earlier.
          expect((mine as NotificationRow).timestamp * 1000).toBeLessThanOrEqual(row.date);
        }

        // One row per case event (D-43): a draw row stands for every seat today's code lists one by one.
        for (const row of ours.filter((r) => r.kind === "draw" && backed.has(r)))
          if (row.kind === "draw")
            expect(row.seats).toBe(
              master.filter((m) => {
                const event = events.get(m.key.slice(0, m.key.lastIndexOf("-"))) as OracleEvent;
                return (
                  event.kind === "Draw" &&
                  BigInt(event.disputeId) === row.disputeId &&
                  BigInt(event.round as string) === row.round
                );
              }).length,
            );
        for (const row of ours.filter((r) => r.kind === "payout"))
          if (row.kind === "payout") {
            const group = paidWith(scenario, juror, events.get(row.id) as OracleEvent);
            expect(row.tokenAmount).toBe(group.reduce((sum, e) => sum + BigInt(e.tokens as string), 0n));
            expect(row.ethAmount).toBe(group.reduce((sum, e) => sum + BigInt(e.eth as string), 0n));
          }

        // Our rows with no counterpart today are kept until read (D-46), each for a named reason.
        for (const row of ours.filter((r) => !backed.has(r))) {
          const event = events.get(row.id) as OracleEvent;
          const dispute = scenario.disputes.find((d) => d.disputeId === event.disputeId);
          const closed = dispute?.period === 4;
          const earlierRound = row.kind === "draw" && Number(row.round) < (dispute?.rounds.length ?? 0) - 1;
          const beforeWindow = row.blockNumber < HEAD - 256;
          expect(closed || earlierRound || beforeWindow, `row ${row.id} of ours has no reason`).toBe(true);
          expect(row.timestamp).toBe(timeOf(row.blockNumber));
        }

        // Newest first.
        const positions = ours.map((r) => [r.blockNumber, r.logIndex] as const);
        expect(positions).toEqual([...positions].sort((a, b) => b[0] - a[0] || b[1] - a[1]));
      });
});
