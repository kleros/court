// @vitest-environment node
import { getAddress, toFunctionSelector, type Address } from "viem";
import { describe, expect, it } from "vitest";
import type { CourtConfig } from "./config.ts";
import {
  FIRST_VISIT_WINDOW_MS,
  NOTIFICATION_KEY_PREFIX,
  NOTIFICATION_RECORDS_KEPT,
  NOTIFICATION_SEAT_LIMIT,
  createNotificationSession,
  type NotificationRow,
  type NotificationsResult,
} from "./notifications.ts";
import { fakeClock, memoryStorage } from "./testing/appeal-fixture.ts";
import { E18, SOME_COMMIT, disputeAnswers, type DisputeModel, type SeatModel } from "./testing/dashboard-fixture.ts";
import {
  DAY_MS,
  SECONDS_PER_BLOCK,
  appealLog,
  drawLog,
  notificationChain,
  shiftLog,
  timeOf,
  type FakeLog,
  type NotificationChain,
} from "./testing/notification-fixture.ts";
import { MULTICALL3, addresses, type Answer, type Call } from "./testing/rpc-fixture.ts";

const JUROR = getAddress("0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed");
const OTHER = getAddress("0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359");
const LATE = getAddress("0xdbf03b407c01e7cd3cbea99509d93f8dddc8c6fb");

/** The head; the first visit is at its time, so the 7-day window starts WINDOW_BLOCKS earlier. */
const HEAD = 400_000;
const WINDOW_BLOCKS = FIRST_VISIT_WINDOW_MS / 1000 / SECONDS_PER_BLOCK;
const BOUND = HEAD - WINDOW_BLOCKS;
const NOW_MS = timeOf(HEAD) * 1000;

const seats = (account: Address, count: number, seat: Omit<SeatModel, "account"> = {}): SeatModel[] =>
  Array.from({ length: count }, () => ({ account, ...seat }));

function dispute(disputeId: bigint, rounds: readonly (readonly SeatModel[])[], period = 2): DisputeModel {
  return { chainId: 100, disputeId, period, rounds: rounds.map((roundSeats) => ({ seats: roundSeats })) };
}

/** Draw logs of every seat of `account` in a round, from block `block` (one transaction, consecutive log indexes). */
function drawsOf(model: DisputeModel, round: number, account: Address, block: number, txIndex = 0): FakeLog[] {
  const logs: FakeLog[] = [];
  (model.rounds[round]?.seats ?? []).forEach((seat, voteId) => {
    if (seat.account === account)
      logs.push(
        drawLog({
          juror: account,
          disputeId: model.disputeId,
          round: BigInt(round),
          voteId: BigInt(voteId),
          block,
          logIndex: logs.length,
          txIndex,
          tx: block,
        }),
      );
  });
  return logs;
}

function setup(chain: Partial<NotificationChain> & { logs: FakeLog[] }, models: readonly DisputeModel[] = []) {
  const answers: Answer[] = models.flatMap(disputeAnswers);
  const spec: NotificationChain = { latest: HEAD, ...chain };
  const fixture = notificationChain(spec, answers);
  const clock = fakeClock(NOW_MS);
  const storage = memoryStorage();
  return { ...fixture, spec, clock, storage, session: createNotificationSession(fixture.config, { storage, clock }) };
}

const GET_VOTE = toFunctionSelector("getVote(uint256,uint256,uint256)");

/** getVote reads sent for one dispute, over every Multicall3 bundle. */
const voteReads = (calls: readonly Call[], disputeId: bigint) =>
  calls
    .flatMap((call) => call.inner ?? [])
    .filter((inner) => inner.data.startsWith(GET_VOTE) && BigInt(`0x${inner.data.slice(10, 74)}`) === disputeId).length;

function ok(result: NotificationsResult) {
  if (result.status !== "ok") throw new Error(`not ok: ${JSON.stringify(result)}`);
  return result;
}

const summary = (row: NotificationRow) => ({
  kind: row.kind,
  disputeId: row.disputeId,
  blockNumber: row.blockNumber,
  read: row.read,
  ...(row.kind === "draw" ? { round: row.round, seats: row.seats } : {}),
  ...(row.kind === "payout" ? { round: row.round, tokenAmount: row.tokenAmount, ethAmount: row.ethAmount } : {}),
  ...(row.kind === "appeal" ? { round: row.round } : {}),
});

describe("rows (D-43)", () => {
  const model = dispute(7n, [seats(JUROR, 3, { voted: true, choice: 1n })], 4);
  const logs = () => [
    ...drawsOf(model, 0, JUROR, BOUND + 1000),
    ...[0, 1, 2].map((i) =>
      shiftLog({
        juror: JUROR,
        disputeId: 7n,
        tokens: 100n * E18,
        eth: 10n ** 16n,
        block: BOUND + 9000,
        logIndex: i,
        tx: 1,
      }),
    ),
  ];

  it("gives a 3-seat draw and its payout as 2 rows, the newest on top", async () => {
    const { session } = setup({ logs: logs() }, [model]);
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows.map(summary)).toEqual([
      {
        kind: "payout",
        disputeId: 7n,
        blockNumber: BOUND + 9000,
        read: "unread",
        round: 0n,
        tokenAmount: 300n * E18,
        ethAmount: 3n * 10n ** 16n,
      },
      { kind: "draw", disputeId: 7n, blockNumber: BOUND + 1000, read: "done", round: 0n, seats: 3 },
    ]);
    expect(result.rows.every((row) => row.chainId === 100 && row.account === JUROR)).toBe(true);
  });

  it("names each row's event by its first log: block, transaction index and log index, and its block time", async () => {
    const { session } = setup({ logs: logs() }, [model]);
    const [payout, draw] = ok(await session.readNotifications(100, JUROR)).rows;
    expect(payout?.id).toBe(`${BOUND + 9000}-0-0`);
    expect(payout?.timestamp).toBe(timeOf(BOUND + 9000));
    expect(draw?.id).toBe(`${BOUND + 1000}-0-0`);
    expect(draw?.timestamp).toBe(timeOf(BOUND + 1000));
  });

  it("gives one draw row per round, its seats drawn over several transactions included", async () => {
    const two = dispute(8n, [seats(JUROR, 2), [...seats(OTHER, 1), ...seats(JUROR, 2), ...seats(OTHER, 2)]]);
    const { session } = setup(
      { logs: [...drawsOf(two, 0, JUROR, BOUND + 10), ...drawsOf(two, 1, JUROR, BOUND + 50)] },
      [two],
    );
    const split = [
      drawLog({ juror: JUROR, disputeId: 8n, round: 0n, voteId: 0n, block: BOUND + 10, tx: 1 }),
      drawLog({ juror: JUROR, disputeId: 8n, round: 0n, voteId: 1n, block: BOUND + 12, tx: 2, txIndex: 3 }),
      ...drawsOf(two, 1, JUROR, BOUND + 50),
    ];
    const other = setup({ logs: split }, [two]);
    for (const s of [session, other.session]) {
      const rows = ok(await s.readNotifications(100, JUROR)).rows;
      expect(rows.map((row) => [row.kind, row.blockNumber, row.kind === "draw" ? [row.round, row.seats] : []])).toEqual(
        [
          ["draw", BOUND + 50, [1n, 2]],
          ["draw", BOUND + 10, [0n, 2]],
        ],
      );
    }
  });

  it("keeps a draw row's id when more seats of its round are drawn later", async () => {
    const model3 = dispute(9n, [seats(JUROR, 3)]);
    const first = drawLog({ juror: JUROR, disputeId: 9n, round: 0n, voteId: 0n, block: BOUND + 10 });
    const { session, spec } = setup({ logs: [first] }, [model3]);
    const before = ok(await session.readNotifications(100, JUROR)).rows[0];
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 9n, round: 0n, voteId: 1n, block: BOUND + 20 }));
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 9n, round: 0n, voteId: 2n, block: BOUND + 30 }));
    const after = ok(await session.readNotifications(100, JUROR)).rows;
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(before?.id);
    expect(after[0]?.kind === "draw" && after[0].seats).toBe(3);
  });

  it("gives one payout row per dispute and round over its execute calls, PNK lost as negative tokenAmount; any other transaction is a row of its own", async () => {
    const via = getAddress("0x00000000000000000000000000000000000ba7c4");
    const shifts = [
      shiftLog({ juror: JUROR, disputeId: 3n, tokens: -2200n * E18, eth: 0n, block: BOUND + 100, logIndex: 0, tx: 5 }),
      shiftLog({ juror: JUROR, disputeId: 3n, tokens: 500n * E18, eth: 7n, block: BOUND + 100, logIndex: 1, tx: 5 }),
      shiftLog({ juror: JUROR, disputeId: 3n, tokens: 0n, eth: 0n, block: BOUND + 200, tx: 6 }),
      shiftLog({ juror: JUROR, disputeId: 4n, tokens: 1n, eth: 1n, block: BOUND + 200, logIndex: 1, tx: 7 }),
      shiftLog({ juror: JUROR, disputeId: 3n, round: 1n, tokens: 5n, eth: 5n, block: BOUND + 300, tx: 8 }),
      shiftLog({ juror: JUROR, disputeId: 3n, via, tokens: 9n, eth: 9n, block: BOUND + 400, tx: 9 }),
      {
        ...shiftLog({ juror: JUROR, disputeId: 3n, tokens: 4n, eth: 4n, block: BOUND + 500, tx: 10 }),
        transaction: { to: addresses[100].klerosLiquid, input: "0x12345678" },
      },
    ];
    const { session, count } = setup({ logs: shifts });
    const raw = ok(await session.readNotifications(100, JUROR)).rows;
    const rows = raw.map(summary);
    expect(rows).toEqual([
      { kind: "payout", disputeId: 3n, blockNumber: BOUND + 500, read: "unread", tokenAmount: 4n, ethAmount: 4n },
      { kind: "payout", disputeId: 3n, blockNumber: BOUND + 400, read: "unread", tokenAmount: 9n, ethAmount: 9n },
      {
        kind: "payout",
        disputeId: 3n,
        blockNumber: BOUND + 300,
        read: "unread",
        round: 1n,
        tokenAmount: 5n,
        ethAmount: 5n,
      },
      {
        kind: "payout",
        disputeId: 4n,
        blockNumber: BOUND + 200,
        read: "unread",
        round: 0n,
        tokenAmount: 1n,
        ethAmount: 1n,
      },
      {
        kind: "payout",
        disputeId: 3n,
        blockNumber: BOUND + 100,
        read: "unread",
        round: 0n,
        tokenAmount: -1700n * E18,
        ethAmount: 7n,
      },
    ]);
    expect(raw[0]).not.toHaveProperty("round");
    expect(raw[1]).not.toHaveProperty("round");
    // A transaction never changes: the session reads each one once.
    expect(count("eth_getTransactionByHash")).toBe(6);
    await session.readNotifications(100, JUROR);
    expect(count("eth_getTransactionByHash")).toBe(6);
  });

  it("is inconsistent when an execute call's transaction emits a payout of another dispute", async () => {
    const log = {
      ...shiftLog({ juror: JUROR, disputeId: 3n, tokens: 1n, eth: 0n, block: BOUND + 100 }),
      transaction: shiftLog({ juror: JUROR, disputeId: 99n, tokens: 1n, eth: 0n, block: BOUND + 100 }).transaction,
    };
    const { session } = setup({ logs: [log] });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });

  it("orders rows of every kind newest first, by block then log index", async () => {
    const model1 = dispute(1n, [seats(JUROR, 1)]);
    const logs1 = [
      drawLog({ juror: JUROR, disputeId: 1n, round: 0n, voteId: 0n, block: BOUND + 500, logIndex: 4 }),
      shiftLog({ juror: JUROR, disputeId: 2n, tokens: 1n, eth: 0n, block: BOUND + 500, logIndex: 9 }),
      shiftLog({ juror: JUROR, disputeId: 3n, tokens: 1n, eth: 0n, block: BOUND + 400, logIndex: 0 }),
    ];
    const { session } = setup({ logs: logs1 }, [model1]);
    const rows = ok(await session.readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => [row.blockNumber, row.logIndex])).toEqual([
      [BOUND + 500, 9],
      [BOUND + 500, 4],
      [BOUND + 400, 0],
    ]);
  });

  it("uses the logs' blockTimestamp when sent, else one header per distinct block", async () => {
    const shifts = [0, 1, 2].map((i) =>
      shiftLog({
        juror: JUROR,
        disputeId: BigInt(5 + i),
        tokens: 1n,
        eth: 0n,
        block: BOUND + 300 + (i === 2 ? 1 : 0),
        logIndex: i,
        tx: i + 1,
      }),
    );
    const plain = setup({ logs: shifts });
    const rows = ok(await plain.session.readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => row.timestamp)).toEqual([timeOf(BOUND + 301), timeOf(BOUND + 300), timeOf(BOUND + 300)]);
    const headersPlain = plain.count("eth_getBlockByNumber");
    const stamped = setup({ logs: shifts, withTimestamps: true });
    const stampedRows = ok(await stamped.session.readNotifications(100, JUROR)).rows;
    expect(stampedRows.map((row) => row.timestamp)).toEqual(rows.map((row) => row.timestamp));
    expect(headersPlain - stamped.count("eth_getBlockByNumber")).toBe(2);
  });

  it("is inconsistent when logs of one block send different times", async () => {
    const at = (disputeId: bigint, blockTimestamp: number) => ({
      ...shiftLog({ juror: JUROR, disputeId, tokens: 1n, eth: 0n, block: BOUND + 300, logIndex: Number(disputeId) }),
      blockTimestamp,
    });
    const agreeing = setup({ logs: [at(1n, timeOf(BOUND + 300)), at(2n, timeOf(BOUND + 300))] });
    expect(ok(await agreeing.session.readNotifications(100, JUROR)).rows.map((row) => row.timestamp)).toEqual([
      timeOf(BOUND + 300),
      timeOf(BOUND + 300),
    ]);
    const { session } = setup({ logs: [at(1n, timeOf(BOUND + 300)), at(2n, timeOf(BOUND + 300) + 60)] });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });

  it("gives the same rows when the provider refuses large ranges (-32005)", async () => {
    const whole = setup({ logs: logs() }, [model]);
    const limited = setup({ logs: logs(), maxRange: 5000 }, [model]);
    const a = ok(await whole.session.readNotifications(100, JUROR)).rows;
    const b = ok(await limited.session.readNotifications(100, JUROR)).rows;
    expect(b).toEqual(a);
    expect(whole.getLogs).toHaveLength(3);
    expect(limited.getLogs.length).toBeGreaterThan(3);
  });
});

describe("appeal rows (D-43, sent to jurors drawn before the appeal)", () => {
  // Dispute 20: round 0 = JUROR + OTHER, appealed at BOUND + 100; round 1 drawn after it = LATE.
  const model = dispute(20n, [
    [...seats(JUROR, 1), ...seats(OTHER, 2)],
    [...seats(LATE, 3), ...seats(OTHER, 4)],
  ]);
  const chainLogs = () => [
    ...drawsOf(model, 0, JUROR, BOUND - 5000),
    appealLog({ disputeId: 20n, block: BOUND + 100 }),
    ...drawsOf(model, 1, LATE, BOUND + 200),
  ];

  it("sends the appeal to a juror of an earlier round, drawn before the scan's first block", async () => {
    const { session } = setup({ logs: chainLogs() }, [model]);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "appeal", disputeId: 20n, blockNumber: BOUND + 100, read: "unread", round: 0n },
    ]);
  });

  it("does not send it to a juror drawn only in the round it opened, who gets the draw row", async () => {
    const { session } = setup({ logs: chainLogs() }, [model]);
    expect(ok(await session.readNotifications(100, LATE)).rows.map((row) => row.kind)).toEqual(["draw"]);
  });

  it("judges each of several appeals by the round it appealed", async () => {
    const three = dispute(21n, [seats(OTHER, 3), [...seats(JUROR, 1), ...seats(OTHER, 6)], seats(OTHER, 15)]);
    const { session } = setup(
      {
        logs: [
          appealLog({ disputeId: 21n, block: BOUND + 10 }),
          ...drawsOf(three, 1, JUROR, BOUND + 20),
          appealLog({ disputeId: 21n, block: BOUND + 30 }),
        ],
      },
      [three],
    );
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "appeal", disputeId: 21n, blockNumber: BOUND + 30, read: "unread", round: 1n },
      { kind: "draw", disputeId: 21n, blockNumber: BOUND + 20, read: "unread", round: 1n, seats: 1 },
    ]);
  });

  it("is inconsistent when the scan has more appeals than the dispute has rounds", async () => {
    const one = dispute(22n, [seats(JUROR, 3), seats(OTHER, 7)]);
    const { session } = setup(
      {
        logs: [appealLog({ disputeId: 22n, block: BOUND + 10 }), appealLog({ disputeId: 22n, block: BOUND + 20 })],
      },
      [one],
    );
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });
});

describe("done on chain (D-46, D-38)", () => {
  const read = async (model: DisputeModel, logs: FakeLog[]) => {
    const { session } = setup({ logs }, [model]);
    return ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.read);
  };

  it("open court: done once every seat of the juror in the round is voted", async () => {
    const all = dispute(30n, [[...seats(JUROR, 2, { voted: true, choice: 1n }), ...seats(OTHER, 1)]]);
    expect(await read(all, drawsOf(all, 0, JUROR, BOUND + 10))).toEqual(["done"]);
    const one = dispute(30n, [[{ account: JUROR, voted: true, choice: 1n }, { account: JUROR }, ...seats(OTHER, 1)]]);
    expect(await read(one, drawsOf(one, 0, JUROR, BOUND + 10))).toEqual(["unread"]);
  });

  it("hidden court: done once every seat is committed, before any reveal", async () => {
    const all = dispute(31n, [seats(JUROR, 3, { commit: SOME_COMMIT })], 1);
    expect(await read(all, drawsOf(all, 0, JUROR, BOUND + 10))).toEqual(["done"]);
    const one = dispute(31n, [[...seats(JUROR, 2, { commit: SOME_COMMIT }), ...seats(JUROR, 1)]], 1);
    expect(await read(one, drawsOf(one, 0, JUROR, BOUND + 10))).toEqual(["unread"]);
  });

  it("counts a seat of the round drawn before the scan's first block", async () => {
    const model = dispute(32n, [[{ account: JUROR }, { account: JUROR, voted: true, choice: 2n }, ...seats(OTHER, 1)]]);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 32n, round: 0n, voteId: 0n, block: BOUND - 10 }),
      drawLog({ juror: JUROR, disputeId: 32n, round: 0n, voteId: 1n, block: BOUND + 10 }),
    ];
    expect(await read(model, logs)).toEqual(["unread"]);
  });

  it("judges the row's own round, not the dispute's current one", async () => {
    const model = dispute(33n, [seats(JUROR, 3, { voted: true, choice: 1n }), seats(OTHER, 7)]);
    expect(await read(model, drawsOf(model, 0, JUROR, BOUND + 10))).toEqual(["done"]);
  });

  it("sees a vote that lands after an earlier read of the same session", async () => {
    const before = dispute(34n, [seats(JUROR, 1)]);
    const answers = disputeAnswers(before);
    const fixture = notificationChain({ latest: HEAD, logs: drawsOf(before, 0, JUROR, BOUND + 10) }, answers);
    const session = createNotificationSession(fixture.config, { storage: memoryStorage(), clock: fakeClock(NOW_MS) });
    expect(ok(await session.readNotifications(100, JUROR)).rows[0]?.read).toBe("unread");
    answers.splice(0, answers.length, ...disputeAnswers(dispute(34n, [seats(JUROR, 1, { voted: true, choice: 1n })])));
    expect(ok(await session.readNotifications(100, JUROR)).rows[0]?.read).toBe("done");
  });

  it("is inconsistent when the chain gives a logged seat to another account", async () => {
    const model = dispute(35n, [seats(OTHER, 3)]);
    const logs = [drawLog({ juror: JUROR, disputeId: 35n, round: 0n, voteId: 1n, block: BOUND + 10 })];
    const { session } = setup({ logs }, [model]);
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });

  it("a round over NOTIFICATION_SEAT_LIMIT seats sends no getVote: its draw row is listed, never done", async () => {
    const big: DisputeModel = {
      chainId: 100,
      disputeId: 37n,
      period: 2,
      rounds: [{ seats: seats(JUROR, 1, { voted: true, choice: 1n }), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) }],
    };
    const { session, calls } = setup({ logs: drawsOf(big, 0, JUROR, BOUND + 10) }, [big]);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 37n, blockNumber: BOUND + 10, read: "unread", round: 0n, seats: 1 },
    ]);
    expect(calls.filter((call) => call.inner !== undefined)).toEqual([]);
  });

  it("checks a round length the chain answers before listing its slots, for draws and appeals", async () => {
    const huge = (disputeId: bigint): DisputeModel => ({
      chainId: 100,
      disputeId,
      period: 2,
      rounds: [{ seats: seats(JUROR, 1), length: 2n ** 32n }, { seats: seats(OTHER, 3) }],
    });
    const drawn = setup({ logs: drawsOf(huge(38n), 0, JUROR, BOUND + 10) }, [huge(38n)]);
    expect(ok(await drawn.session.readNotifications(100, JUROR)).rows.map((row) => row.kind)).toEqual(["draw"]);
    expect(drawn.calls.filter((call) => call.inner !== undefined)).toEqual([]);
    const appealed = setup({ logs: [appealLog({ disputeId: 39n, block: BOUND + 10 })] }, [huge(39n)]);
    expect(ok(await appealed.session.readNotifications(100, JUROR)).rows).toEqual([]);
    expect(appealed.calls.filter((call) => call.inner !== undefined)).toEqual([]);
  });

  it("a dispute over NOTIFICATION_SEAT_LIMIT seats fails no scan: the account's other rows stay, mark all works, an account with no logged seat in it gets no row", async () => {
    const mine = dispute(9n, [seats(JUROR, 1)]);
    const big: DisputeModel = {
      chainId: 100,
      disputeId: 50n,
      period: 0,
      rounds: [
        { seats: seats(OTHER, 1), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) },
        { seats: [], length: BigInt(2 * NOTIFICATION_SEAT_LIMIT + 3) },
      ],
    };
    const logs = () => [...drawsOf(mine, 0, JUROR, BOUND + 500), appealLog({ disputeId: 50n, block: BOUND + 1000 })];
    const { session, calls } = setup({ logs: logs() }, [mine, big]);
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 9n, blockNumber: BOUND + 500, read: "unread", round: 0n, seats: 1 },
    ]);
    expect(voteReads(calls, 50n)).toBe(0);
    expect(session.markAllRead(result)).toEqual({ status: "ok" });
    const other = setup({ logs: logs() }, [mine, big]);
    expect(ok(await other.session.readNotifications(100, LATE)).rows).toEqual([]);
    expect(voteReads(other.calls, 50n)).toBe(0);
  });

  it("an appeal of a dispute over NOTIFICATION_SEAT_LIMIT seats goes to an account whose scanned Draw logs hold a seat in the appealed round or earlier", async () => {
    const big: DisputeModel = {
      chainId: 100,
      disputeId: 51n,
      period: 2,
      rounds: [
        { seats: seats(JUROR, 1), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) },
        { seats: seats(LATE, 1), length: 3n },
      ],
    };
    const logs = [
      ...drawsOf(big, 0, JUROR, BOUND + 10),
      appealLog({ disputeId: 51n, block: BOUND + 20 }),
      ...drawsOf(big, 1, LATE, BOUND + 30),
    ];
    const juror = setup({ logs }, [big]);
    expect(ok(await juror.session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "appeal", disputeId: 51n, blockNumber: BOUND + 20, read: "unread", round: 0n },
      { kind: "draw", disputeId: 51n, blockNumber: BOUND + 10, read: "unread", round: 0n, seats: 1 },
    ]);
    const late = setup({ logs }, [big]);
    expect(ok(await late.session.readNotifications(100, LATE)).rows.map((row) => row.kind)).toEqual(["draw"]);
    expect(voteReads(juror.calls, 51n) + voteReads(late.calls, 51n)).toBe(0);
  });

  it("reads every vote slot of a dispute at exactly NOTIFICATION_SEAT_LIMIT seats", async () => {
    // No getVote answers: the read is sent and fails, so the count shows every slot was asked for.
    const full: DisputeModel = {
      chainId: 100,
      disputeId: 52n,
      period: 2,
      rounds: [{ seats: [], length: BigInt(NOTIFICATION_SEAT_LIMIT) }],
    };
    const logs = [drawLog({ juror: JUROR, disputeId: 52n, round: 0n, voteId: 0n, block: BOUND + 10 })];
    const { session, calls } = setup({ logs }, [full]);
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "read-failed" });
    expect(voteReads(calls, 52n)).toBe(NOTIFICATION_SEAT_LIMIT);
  });

  it("is inconsistent when a logged seat is past the round's seats", async () => {
    const model = dispute(36n, [seats(JUROR, 1)]);
    const logs = [drawLog({ juror: JUROR, disputeId: 36n, round: 1n, voteId: 0n, block: BOUND + 10 })];
    const { session } = setup({ logs }, [model]);
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });
});

describe("scan bounds (D-46)", () => {
  // Each block's payout is another case's.
  const shift = (block: number) =>
    shiftLog({ juror: JUROR, disputeId: BigInt(block), tokens: 1n, eth: 0n, block, tx: block });

  it("first visit: rows older than 7 days at that moment are not shown; the window's first block is", async () => {
    const { session, getLogs, storage } = setup({ logs: [shift(BOUND - 1), shift(BOUND), shift(HEAD)] });
    const rows = ok(await session.readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => row.blockNumber)).toEqual([HEAD, BOUND]);
    expect(getLogs.every((call) => call.fromBlock === BOUND && call.toBlock === HEAD)).toBe(true);
    expect(JSON.parse(storage.getItem(`${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`) ?? "")).toEqual({
      at: NOW_MS,
      fromBlock: BOUND,
    });
  });

  it("the first-visit window is 7 days: a row 7 days and one block before the first visit is not shown", async () => {
    expect(FIRST_VISIT_WINDOW_MS).toBe(604_800_000);
    const sevenDays = HEAD - 604_800 / SECONDS_PER_BLOCK;
    const { session } = setup({ logs: [shift(sevenDays - 1), shift(sevenDays)] });
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([sevenDays]);
  });

  it("takes the first visit's moment from the head block, not the device clock: a clock days ahead or behind keeps the 7-day window", async () => {
    const key = `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`;
    const model = dispute(9n, [seats(JUROR, 1)]);
    for (const skew of [8 * DAY_MS, -30 * DAY_MS]) {
      const { session, clock, storage } = setup(
        { logs: [...drawsOf(model, 0, JUROR, HEAD - 720), shift(BOUND - 1), shift(BOUND)] },
        [model],
      );
      clock.advance(skew);
      const rows = ok(await session.readNotifications(100, JUROR)).rows;
      expect(rows.map((row) => [row.kind, row.blockNumber])).toEqual([
        ["draw", HEAD - 720],
        ["payout", BOUND],
      ]);
      expect(JSON.parse(storage.getItem(key) ?? "")).toEqual({ at: NOW_MS, fromBlock: BOUND });
    }
  });

  it("stores the first visit's head time once the head is read, so a scan that fails after it keeps it", async () => {
    let failing = true;
    const key = `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`;
    const { session, storage, spec } = setup({
      logs: [shift(BOUND - 1000), shift(BOUND + 1000)],
      override: (method, params) => {
        if (failing && method === "eth_getBlockByNumber" && params[0] !== "latest")
          throw Object.assign(new Error("internal error"), { code: -32603 });
      },
    });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "rpc" });
    expect(JSON.parse(storage.getItem(key) ?? "")).toEqual({ at: NOW_MS });
    failing = false;
    spec.latest = HEAD + (3 * DAY_MS) / 1000 / SECONDS_PER_BLOCK;
    const rows = ok(await session.readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => row.blockNumber)).toEqual([BOUND + 1000]);
  });

  it("a later visit starts at the stored first block, with no search for it", async () => {
    const { session, config, storage, clock } = setup({ logs: [shift(BOUND + 10)] });
    await session.readNotifications(100, JUROR);
    clock.advance(30 * DAY_MS);
    const later = notificationChain({ latest: HEAD + 1000, logs: [shift(BOUND + 10), shift(HEAD + 500)] });
    const again = createNotificationSession({ ...config, transport: later.config.transport }, { storage, clock });
    const rows = ok(await again.readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => row.blockNumber)).toEqual([HEAD + 500, BOUND + 10]);
    // The head, then one header per row block.
    expect(later.count("eth_getBlockByNumber")).toBe(3);
  });

  it("a head older than a stored first visit's window reads no log and stores no first block, so a later scan finds it", async () => {
    // A first visit whose window search did not end, at a head 8 days newer than the one answered now: its window
    // starts a day after this head.
    const key = `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`;
    const start = HEAD + DAY_MS / 1000 / SECONDS_PER_BLOCK;
    const { session, spec, storage, getLogs } = setup({ logs: [shift(start - 1), shift(start)] });
    storage.setItem(key, JSON.stringify({ at: NOW_MS + 8 * DAY_MS }));
    expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
    expect(getLogs).toEqual([]);
    expect(JSON.parse(storage.getItem(key) ?? "")).toEqual({ at: NOW_MS + 8 * DAY_MS });
    spec.latest = start + 100;
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([start]);
  });

  it("never starts before the deploy block", async () => {
    const { config, storage, clock } = setup({ logs: [] });
    const deployed = { ...config, klerosLiquidBlockNumbers: { 100: HEAD - 10 } };
    const fixture = notificationChain({ latest: HEAD, logs: [shift(HEAD - 20), shift(HEAD - 5)] });
    const session = createNotificationSession({ ...deployed, transport: fixture.config.transport }, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([HEAD - 5]);
    expect(fixture.getLogs.every((call) => call.fromBlock === HEAD - 10)).toBe(true);
  });

  it("an error, never no notifications, when the request budget is spent", async () => {
    const { session } = setup({ logs: [shift(HEAD)], maxRange: 100 });
    expect(await session.readNotifications(100, JUROR)).toEqual({
      status: "error",
      kind: "budget",
      chainId: 100,
      account: JUROR,
      headBlock: HEAD,
    });
  });

  it("an error, never no notifications, when the time limit is spent", async () => {
    const clock = fakeClock(NOW_MS);
    const fixture = notificationChain({
      latest: HEAD,
      logs: [shift(HEAD)],
      maxRange: 1000,
      before: () => clock.advance(500),
    });
    const session = createNotificationSession(fixture.config, { storage: memoryStorage(), clock });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "deadline" });
  });

  it("counts the chain fact reads against the request budget, 10 getVote reads a request: 1,500 pass, one more is budget", async () => {
    // A stored first block 49,700 blocks back on a provider answering 100 blocks at a time: the head and the log
    // windows take 1,496 requests; then getDispute and the getVote bundles of one drawn dispute.
    const scan = async (seatCount: number) => {
      const model = dispute(220n, [[...seats(JUROR, 1), ...seats(OTHER, seatCount - 1)]]);
      const fixture = setup({ logs: drawsOf(model, 0, JUROR, HEAD - 10), maxRange: 100, withTimestamps: true }, [
        model,
      ]);
      fixture.storage.setItem(
        `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`,
        JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 49_699 }),
      );
      return { result: await fixture.session.readNotifications(100, JUROR), requests: fixture.calls.length };
    };
    const thirty = await scan(30);
    expect(thirty.result.status).toBe("ok");
    expect(thirty.requests).toBe(1500);
    const more = await scan(31);
    expect(more.result).toEqual({ status: "error", kind: "budget", chainId: 100, account: JUROR, headBlock: HEAD });
    expect(more.requests).toBeLessThanOrEqual(1500);
  });

  it("reads no chain fact once the time limit is spent", async () => {
    const model = dispute(210n, [seats(JUROR, 1)]);
    const clock = fakeClock(NOW_MS);
    const fixture = notificationChain(
      {
        latest: HEAD,
        logs: drawsOf(model, 0, JUROR, BOUND + 10),
        withTimestamps: true,
        before: (method) => {
          if (method === "eth_getLogs") clock.advance(10_500);
        },
      },
      disputeAnswers(model),
    );
    const session = createNotificationSession(fixture.config, { storage: memoryStorage(), clock });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "deadline" });
    expect(fixture.calls.filter((call) => call.method === "eth_call")).toEqual([]);
  });

  it("a null log list is an error, never no notifications (D-57)", async () => {
    const { session } = setup({
      logs: [shift(HEAD)],
      override: (method) => (method === "eth_getLogs" ? null : undefined),
    });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "rpc" });
  });

  it("a payout transaction that is missing, another one or not well-formed is an error, never a row (D-57)", async () => {
    const hash = shift(BOUND + 10).transactionHash;
    for (const answer of [
      null,
      { hash: `0x${"ab".repeat(32)}`, to: null, input: "0x" },
      { hash, to: "0x1234", input: "0x" },
      { hash, to: null, input: "0x123" },
    ]) {
      const { session } = setup({
        logs: [shift(BOUND + 10)],
        override: (method) => (method === "eth_getTransactionByHash" ? answer : undefined),
      });
      expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "rpc" });
    }
  });

  it("a log without its transaction index is inconsistent", async () => {
    const log = { ...shift(BOUND + 10), transactionIndex: undefined };
    const { session } = setup({ logs: [log] });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });

  it("a log whose data does not decode is inconsistent", async () => {
    const log = { ...shift(BOUND + 10), data: "0x1234" };
    const { session } = setup({ logs: [log] });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });
});

describe("cancel and account switch", () => {
  it("a cancel mid-scan ends the read at once and sends no further request", async () => {
    const stop = new AbortController();
    let held: (() => void) | undefined;
    let logsSeen = 0;
    const { session, methods } = setup({
      logs: [],
      maxRange: 1000,
      before: (method) => {
        if (method !== "eth_getLogs" || ++logsSeen !== 3) return;
        stop.abort();
        return new Promise<void>((resolve) => (held = resolve));
      },
    });
    const result = await session.readNotifications(100, JUROR, { signal: stop.signal });
    expect(result).toEqual({ status: "cancelled", chainId: 100, account: JUROR });
    const sent = methods.length;
    held?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(methods.length).toBe(sent);
  });

  it("a cancel while the chain facts are read starts no further dispute", async () => {
    const models = Array.from({ length: 10 }, (_, i) => dispute(BigInt(100 + i), [seats(JUROR, 1)]));
    const { config, calls } = setup(
      { logs: models.flatMap((model, i) => drawsOf(model, 0, JUROR, BOUND + 10 + i)) },
      models,
    );
    const stop = new AbortController();
    let aggregates = 0;
    const base = config.transport as NonNullable<CourtConfig["transport"]>;
    const watched: CourtConfig = {
      ...config,
      transport: (url, chainId) => {
        const make = base(url, chainId);
        return (options) => {
          const transport = make(options);
          const request: typeof transport.request = async (args) => {
            const [call] = (args.params ?? []) as [{ to?: string }?];
            // The cancel comes as the first batch sends its last getVote bundle.
            if (args.method === "eth_call" && call?.to?.toLowerCase() === MULTICALL3 && ++aggregates === 8)
              stop.abort();
            return transport.request(args);
          };
          return { ...transport, request };
        };
      },
    };
    const session = createNotificationSession(watched, { storage: memoryStorage(), clock: fakeClock(NOW_MS) });
    expect((await session.readNotifications(100, JUROR, { signal: stop.signal })).status).toBe("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const getDispute = toFunctionSelector("getDispute(uint256)");
    // The chain facts go 8 disputes at a time: the first batch was under way, the second never starts.
    expect(calls.filter((call) => call.data?.startsWith(getDispute))).toHaveLength(8);
    expect(calls.filter((call) => call.inner !== undefined)).toHaveLength(8);
  });

  it("an aborted signal reads nothing", async () => {
    const { session, methods } = setup({ logs: [] });
    const stop = new AbortController();
    stop.abort();
    expect((await session.readNotifications(100, JUROR, { signal: stop.signal })).status).toBe("cancelled");
    expect(methods).toEqual([]);
  });

  it("a call for another account supersedes the read in flight, which stays superseded", async () => {
    let release: (() => void) | undefined;
    let first = true;
    const shift = shiftLog({ juror: JUROR, disputeId: 50n, tokens: 1n, eth: 0n, block: HEAD });
    const { session } = setup({
      logs: [shift, shiftLog({ juror: OTHER, disputeId: 51n, tokens: 2n, eth: 0n, block: HEAD, logIndex: 1 })],
      before: (method) => {
        if (method !== "eth_getLogs" || !first) return;
        first = false;
        return new Promise<void>((resolve) => (release = resolve));
      },
    });
    const pending = session.readNotifications(100, JUROR);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const other = await session.readNotifications(100, OTHER);
    expect(ok(other).rows.map((row) => [row.account, row.disputeId])).toEqual([[OTHER, 51n]]);
    const again = session.readNotifications(100, JUROR);
    release?.();
    expect(await pending).toEqual({ status: "superseded", chainId: 100, account: JUROR });
    expect(ok(await again).rows.map((row) => row.disputeId)).toEqual([50n]);
  });

  it("refuses options that are not an object with an AbortSignal, with no request; null options are none", async () => {
    const { session, methods, config } = setup({ logs: [] });
    for (const request of [{ signal: {} }, { signal: null }, 5, "signal"])
      expect(await session.readNotifications(100, JUROR, request as never)).toEqual({
        status: "error",
        kind: "invalid-request",
      });
    expect(methods).toEqual([]);
    const bare = createNotificationSession(config, null as never);
    expect((await bare.readNotifications(100, JUROR, null as never)).status).toBe("ok");
  });

  it("refuses a call with no personal account or not on a Court chain, with no request", async () => {
    const { session, methods } = setup({ logs: [] });
    for (const [chainId, account] of [
      [100, undefined],
      [100, "0x0000000000000000000000000000000000000000"],
      [100, "0x1234"],
      [5, JUROR],
      ["100", JUROR],
    ] as const)
      expect(await session.readNotifications(chainId, account)).toEqual({ status: "error", kind: "invalid-request" });
    expect(methods).toEqual([]);
  });

  it("is not-configured without KlerosLiquid, a read RPC or a deploy block that is a block number", async () => {
    const { config } = setup({ logs: [] });
    const cases = [
      { ...config, contracts: {} },
      { ...config, rpcUrls: {} },
      { ...config, klerosLiquidBlockNumbers: { 100: Number.NaN } },
      { ...config, klerosLiquidBlockNumbers: { 100: -1 } },
    ];
    for (const broken of cases)
      expect(await createNotificationSession(broken).readNotifications(100, JUROR)).toMatchObject({
        status: "error",
        kind: "not-configured",
      });
  });
});

describe("marks (D-45, D-46)", () => {
  // Each block's payout is another case's.
  const shift = (block: number, juror: Address = JUROR) =>
    shiftLog({ juror, disputeId: BigInt(block), tokens: 1n, eth: 0n, block, tx: block });

  it("mark one: the row reads as marked, under the account's chain-and-address key", async () => {
    const { session, storage } = setup({ logs: [shift(BOUND + 1), shift(BOUND + 2), shift(BOUND + 3, OTHER)] });
    const [newest] = ok(await session.readNotifications(100, JUROR)).rows;
    expect(session.markRead(newest as NotificationRow)).toEqual({ status: "ok" });
    expect(storage.getItem(`${NOTIFICATION_KEY_PREFIX}/read/100/${JUROR}/${BOUND + 2}-0-0`)).toBe(
      JSON.stringify({ at: NOW_MS }),
    );
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.read)).toEqual(["marked", "unread"]);
    expect(ok(await session.readNotifications(100, OTHER)).rows.map((row) => row.read)).toEqual(["unread"]);
  });

  it("marks change only the read state: rows, kinds and amounts stay", async () => {
    const { session } = setup({ logs: [shift(BOUND + 1), shift(BOUND + 2)] });
    const before = ok(await session.readNotifications(100, JUROR)).rows;
    for (const row of before) session.markRead(row);
    const after = ok(await session.readNotifications(100, JUROR)).rows;
    expect(after.map((row) => ({ ...row, read: "unread" }))).toEqual(before);
  });

  it("mark all: every row at or below the scanned head is read, and later scans start at it", async () => {
    const { session, spec, getLogs } = setup({ logs: [shift(BOUND + 1), shift(HEAD)] });
    const result = ok(await session.readNotifications(100, JUROR));
    expect(session.markAllRead(result)).toEqual({ status: "ok" });
    spec.latest = HEAD + 100;
    spec.logs.push(shift(HEAD + 50));
    getLogs.length = 0;
    const next = ok(await session.readNotifications(100, JUROR));
    expect(next.rows.map((row) => [row.blockNumber, row.read])).toEqual([
      [HEAD + 50, "unread"],
      [HEAD, "marked"],
    ]);
    expect(getLogs.every((call) => call.fromBlock === HEAD)).toBe(true);
  });

  it("mark all needs a scan that read the head", () => {
    const { session } = setup({ logs: [] });
    for (const result of [
      { status: "error", kind: "budget", chainId: 100, account: JUROR },
      { status: "error", kind: "invalid-request" },
      { status: "cancelled", chainId: 100, account: JUROR },
      { status: "superseded", chainId: 100, account: JUROR },
      { status: "ok", chainId: 100, account: JUROR, headBlock: -1, rows: [] },
    ] as const)
      expect(session.markAllRead(result as NotificationsResult)).toEqual({ status: "error", kind: "invalid-request" });
  });

  it("mark all is refused after a failed read whose range was not the cause", async () => {
    const { session } = setup({
      logs: [shiftLog({ juror: JUROR, disputeId: 61n, tokens: 1n, eth: 0n, block: BOUND + 1 })],
      override: (method) => {
        if (method === "eth_getLogs") throw Object.assign(new Error("internal error"), { code: -32603 });
      },
    });
    const failed = await session.readNotifications(100, JUROR);
    expect(failed).toEqual({ status: "error", kind: "rpc", chainId: 100, account: JUROR });
    expect(session.markAllRead(failed)).toEqual({ status: "error", kind: "invalid-request" });
    for (const kind of ["rpc", "read-failed", "inconsistent", "not-configured"] as const)
      for (const head of [{}, { headBlock: HEAD }])
        expect(session.markAllRead({ status: "error", kind, chainId: 100, account: JUROR, ...head })).toEqual({
          status: "error",
          kind: "invalid-request",
        });
  });

  it("mark all after a scan that spent its budget covers the head it read, so the next scan is short", async () => {
    const { session, spec } = setup({ logs: [shift(BOUND + 1), shift(HEAD)], maxRange: 100 });
    const failed = await session.readNotifications(100, JUROR);
    expect(failed).toEqual({ status: "error", kind: "budget", chainId: 100, account: JUROR, headBlock: HEAD });
    expect(session.markAllRead(failed)).toEqual({ status: "ok" });
    spec.latest = HEAD + 50;
    spec.logs.push(shift(HEAD + 40));
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => [row.blockNumber, row.read])).toEqual([
      [HEAD + 40, "unread"],
      [HEAD, "marked"],
    ]);
  });

  it("a draw row covered by mark all stays read when another seat of its round is drawn later", async () => {
    const undrawn = getAddress("0x0000000000000000000000000000000000000000");
    const before = dispute(62n, [[{ account: JUROR }, { account: undrawn }, ...seats(OTHER, 1)]], 0);
    const answers = disputeAnswers(before);
    const chain: NotificationChain = {
      latest: HEAD,
      logs: [drawLog({ juror: JUROR, disputeId: 62n, round: 0n, voteId: 0n, block: HEAD - 3 })],
    };
    const fixture = notificationChain(chain, answers);
    const session = createNotificationSession(fixture.config, { storage: memoryStorage(), clock: fakeClock(NOW_MS) });
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.map((row) => row.read)).toEqual(["unread"]);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    chain.latest = HEAD + 10;
    chain.logs.push(drawLog({ juror: JUROR, disputeId: 62n, round: 0n, voteId: 1n, block: HEAD + 5 }));
    answers.splice(0, answers.length, ...disputeAnswers(dispute(62n, [[...seats(JUROR, 2), ...seats(OTHER, 1)]], 0)));
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => [row.kind, row.read])).toEqual([
      ["draw", "marked"],
    ]);
  });

  it("two tabs marking at once keep both marks", async () => {
    const { config, storage, clock } = setup({ logs: [shift(BOUND + 1), shift(BOUND + 2)] });
    const tabA = createNotificationSession(config, { storage, clock });
    const tabB = createNotificationSession(config, { storage, clock });
    const rowsA = ok(await tabA.readNotifications(100, JUROR)).rows;
    const rowsB = ok(await tabB.readNotifications(100, JUROR)).rows;
    tabA.markRead(rowsA[0] as NotificationRow);
    tabB.markRead(rowsB[1] as NotificationRow);
    const tabC = createNotificationSession(config, { storage, clock });
    expect(ok(await tabC.readNotifications(100, JUROR)).rows.map((row) => row.read)).toEqual(["marked", "marked"]);
  });

  it("two tabs marking all at once never lower the mark: the higher head counts", async () => {
    for (const order of [
      ["high", "low"],
      ["low", "high"],
    ]) {
      const { config, storage, clock, spec } = setup({ logs: [shift(HEAD - 5), shift(HEAD + 5)], latest: HEAD });
      const tabA = createNotificationSession(config, { storage, clock });
      const low = ok(await tabA.readNotifications(100, JUROR));
      spec.latest = HEAD + 10;
      const tabB = createNotificationSession(config, { storage, clock });
      const high = ok(await tabB.readNotifications(100, JUROR));
      for (const which of order) (which === "high" ? tabB : tabA).markAllRead(which === "high" ? high : low);
      const keys = [...storage.items.keys()].filter((key) => key.includes("/read-all/"));
      expect(keys).toEqual([`${NOTIFICATION_KEY_PREFIX}/read-all/100/${JUROR}/${HEAD + 10}`]);
      spec.logs.push(shift(HEAD + 20));
      spec.latest = HEAD + 30;
      const tabC = createNotificationSession(config, { storage, clock });
      expect(ok(await tabC.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([HEAD + 20]);
    }
  });

  it("a tab that marks all mid-scan of another counts at that scan's end", async () => {
    const tabs: { b?: ReturnType<typeof createNotificationSession> } = {};
    let marked = false;
    const fixture = setup({
      logs: [shift(BOUND + 1)],
      before: (method) => {
        if (method === "eth_getLogs" && !marked && tabs.b !== undefined) {
          marked = true;
          tabs.b.markAllRead({ status: "ok", chainId: 100, account: JUROR, headBlock: HEAD, rows: [] });
        }
      },
    });
    tabs.b = createNotificationSession(fixture.config, { storage: fixture.storage, clock: fixture.clock });
    const tabA = createNotificationSession(fixture.config, { storage: fixture.storage, clock: fixture.clock });
    expect(ok(await tabA.readNotifications(100, JUROR)).rows.map((row) => row.read)).toEqual(["marked"]);
  });

  it("ignores and removes stored values that do not parse, and leaves other keys alone", async () => {
    const { config, clock } = setup({ logs: [shift(BOUND + 1)] });
    const prefix = NOTIFICATION_KEY_PREFIX;
    const storage = memoryStorage({
      "unrelated-key": "keep me",
      [`${prefix}/read/100/${JUROR}/${BOUND + 1}-0-0`]: "not json",
      [`${prefix}/read/100/${JUROR.toLowerCase()}/${BOUND + 1}-0-0`]: JSON.stringify({ at: 1 }),
      [`${prefix}/read/100/${JUROR}/0${BOUND + 1}-0-0`]: JSON.stringify({ at: 1 }),
      [`${prefix}/read-all/100/${JUROR}/${HEAD}`]: JSON.stringify({ at: 1, extra: true }),
      [`${prefix}/first-visit/100/${JUROR}`]: JSON.stringify({ at: "yesterday" }),
      [`${prefix}/read/5/${JUROR}/1-0-0`]: JSON.stringify({ at: 1 }),
      [`${prefix}/something`]: "{}",
    });
    const session = createNotificationSession(config, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.read)).toEqual(["unread"]);
    expect([...storage.items.keys()].sort()).toEqual([`${prefix}/first-visit/100/${JUROR}`, "unrelated-key"]);
    expect(storage.getItem("unrelated-key")).toBe("keep me");
  });

  it("storage that fails: every visit is a first visit and marks are refused, never a crash", async () => {
    const { config, clock } = setup({ logs: [shift(BOUND + 1)] });
    const broken = {
      get length(): number {
        throw new Error("denied");
      },
      key: () => {
        throw new Error("denied");
      },
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const session = createNotificationSession(config, { storage: broken, clock });
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows.map((row) => row.read)).toEqual(["unread"]);
    expect(session.markRead(result.rows[0] as NotificationRow)).toEqual({
      status: "error",
      kind: "storage-unavailable",
    });
    const none = createNotificationSession(config, { clock });
    expect(none.markAllRead(ok(await none.readNotifications(100, JUROR)))).toEqual({
      status: "error",
      kind: "storage-unavailable",
    });
  });

  it("keeps at most NOTIFICATION_RECORDS_KEPT records, the oldest removed first, never the account's first visit", async () => {
    const { config, clock } = setup({ logs: [shift(BOUND + 1)] });
    const prefix = NOTIFICATION_KEY_PREFIX;
    const initial: Record<string, string> = {};
    for (let i = 0; i < NOTIFICATION_RECORDS_KEPT; i++)
      initial[`${prefix}/read/100/${OTHER}/${i + 1}-0-0`] = JSON.stringify({ at: i + 1 });
    const storage = memoryStorage(initial);
    const session = createNotificationSession(config, { storage, clock });
    const result = ok(await session.readNotifications(100, JUROR));
    expect(session.markRead(result.rows[0] as NotificationRow)).toEqual({ status: "ok" });
    const keys = [...storage.items.keys()];
    expect(keys).toHaveLength(NOTIFICATION_RECORDS_KEPT);
    expect(keys).toContain(`${prefix}/first-visit/100/${JUROR}`);
    expect(keys).toContain(`${prefix}/read/100/${JUROR}/${BOUND + 1}-0-0`);
    expect(keys).not.toContain(`${prefix}/read/100/${OTHER}/1-0-0`);
    expect(keys).not.toContain(`${prefix}/read/100/${OTHER}/2-0-0`);
    expect(keys).toContain(`${prefix}/read/100/${OTHER}/3-0-0`);
  });

  it("refuses to mark a value that is not a row", () => {
    const { session } = setup({ logs: [] });
    const row = { chainId: 100, account: JUROR, id: "1-0-0" } as unknown as NotificationRow;
    expect(session.markRead({ ...row, id: "../x" })).toEqual({ status: "error", kind: "invalid-request" });
    expect(session.markRead({ ...row, chainId: 5 } as unknown as NotificationRow)).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(session.markRead(null as unknown as NotificationRow)).toEqual({ status: "error", kind: "invalid-request" });
  });
});
