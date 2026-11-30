// @vitest-environment node
import { getAddress, toFunctionSelector, type Address } from "viem";
import { describe, expect, it } from "vitest";
import type { CourtConfig } from "./config.ts";
import {
  FIRST_VISIT_WINDOW_MS,
  NOTIFICATION_HEAD_MARGIN,
  NOTIFICATION_KEY_PREFIX,
  NOTIFICATION_PAGE_SIZE,
  NOTIFICATION_RECORDS_KEPT,
  NOTIFICATION_SEAT_LIMIT,
  createNotificationSession,
  type NotificationFilter,
  type NotificationRow,
  type NotificationsResult,
} from "./notifications.ts";
import { fakeClock, memoryStorage } from "./testing/appeal-fixture.ts";
import {
  E18,
  SOME_COMMIT,
  courtAnswers,
  disputeAnswers,
  type DisputeModel,
  type SeatModel,
} from "./testing/dashboard-fixture.ts";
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
/** The newest block a load records as scanned. */
const SAFE = HEAD - NOTIFICATION_HEAD_MARGIN;

const TOPICS = {
  Draw: drawLog({ juror: JUROR, disputeId: 0n, round: 0n, voteId: 0n, block: 0 }).topics[0],
  TokenAndETHShift: shiftLog({ juror: JUROR, disputeId: 0n, tokens: 0n, eth: 0n, block: 0 }).topics[0],
  AppealDecision: appealLog({ disputeId: 0n, block: 0 }).topics[0],
};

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

/** A payout of its own case at `block`. */
const shift = (block: number, juror: Address = JUROR, tokens = 1n) =>
  shiftLog({ juror, disputeId: BigInt(block), tokens, eth: 0n, block, tx: block });

/** `deploy`: the deploy block (default 0), the lowest block the account's earlier seats are read from. Court 0, the
 * models' court unless they name another, has open votes. */
function setup(
  chain: Partial<NotificationChain> & { logs: FakeLog[]; deploy?: number },
  models: readonly DisputeModel[] = [],
) {
  const answers: Answer[] = [...courtAnswers(100, 0n, false, [0, 0, 0, 0]), ...models.flatMap(disputeAnswers)];
  const spec: NotificationChain = { latest: HEAD, ...chain };
  const fixture = notificationChain(spec, answers);
  const config: CourtConfig =
    chain.deploy === undefined
      ? fixture.config
      : { ...fixture.config, klerosLiquidBlockNumbers: { 100: chain.deploy } };
  const clock = fakeClock(NOW_MS);
  const storage = memoryStorage();
  const tab = () => createNotificationSession(config, { storage, clock });
  return { ...fixture, config, answers, spec, clock, storage, tab, session: tab() };
}

/** The getLogs a provider answering `maxRange` blocks answered. */
const answered = <T extends { readonly fromBlock: number; readonly toBlock: number }>(
  calls: readonly T[],
  maxRange: number,
) => calls.filter((call) => call.toBlock - call.fromBlock < maxRange);

const GET_VOTE = toFunctionSelector("getVote(uint256,uint256,uint256)");
const GET_DISPUTE = toFunctionSelector("getDispute(uint256)");

/** getVote reads sent for one dispute, over every Multicall3 bundle. */
const voteReads = (calls: readonly Call[], disputeId: bigint) =>
  calls
    .flatMap((call) => call.inner ?? [])
    .filter((inner) => inner.data.startsWith(GET_VOTE) && BigInt(`0x${inner.data.slice(10, 74)}`) === disputeId).length;

const disputeReads = (calls: readonly Call[]) => calls.filter((call) => call.data?.startsWith(GET_DISPUTE)).length;

function ok(result: NotificationsResult) {
  if (result.status !== "ok")
    throw new Error(`not ok: ${JSON.stringify(result, (_, v) => (typeof v === "bigint" ? String(v) : v))}`);
  return result;
}

const summary = (row: NotificationRow) => ({
  kind: row.kind,
  disputeId: row.disputeId,
  blockNumber: row.blockNumber,
  ...(row.kind === "draw" ? { round: row.round, seats: row.seats, voting: row.voting, unchecked: row.unchecked } : {}),
  ...(row.kind === "payout" ? { round: row.round, tokenAmount: row.tokenAmount, ethAmount: row.ethAmount } : {}),
});

const FIRST_VISIT_KEY = `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`;

/** Stored keys of one record kind. */
const storedKeys = (storage: ReturnType<typeof memoryStorage>, kind: string) =>
  [...storage.items.keys()].filter((key) => key.startsWith(`${NOTIFICATION_KEY_PREFIX}/${kind}/`));

/** A store that throws on setItem of the keys `refuse` names, as a full browser store does. */
function refusing(refuse: (key: string) => boolean) {
  const storage = memoryStorage();
  const setItem = storage.setItem;
  storage.setItem = (key, value) => {
    if (refuse(key)) throw new DOMException("full", "QuotaExceededError");
    setItem(key, value);
  };
  return storage;
}

/** The scanned ranges stored for one kind. */
const scannedOf = (storage: ReturnType<typeof memoryStorage>, kind: string) =>
  storedKeys(storage, "scanned")
    .filter((key) => key.includes(`/${kind}/`))
    .map((key) =>
      key
        .slice(key.lastIndexOf("/") + 1)
        .split("-")
        .map(Number),
    )
    .sort((a, b) => (a[0] as number) - (b[0] as number));

const topicsOf = (calls: readonly { topics: readonly (string | null)[] }[]) => new Set(calls.map((c) => c.topics[0]));

/** A store of this account's first visit, its draw blocks scanned and one cached unread draw row per model (round 0,
 * vote 0), at blocks BOUND + 10 on in the models' order. */
function cachedDrawRows(models: readonly DisputeModel[]): Record<string, string> {
  const initial: Record<string, string> = {
    [FIRST_VISIT_KEY]: JSON.stringify({ at: NOW_MS, fromBlock: BOUND }),
    [`${NOTIFICATION_KEY_PREFIX}/scanned/100/${JUROR}/draw/${BOUND}-${SAFE}`]: JSON.stringify({ at: 1 }),
  };
  models.forEach((model, i) => {
    const block = BOUND + 10 + i;
    initial[`${NOTIFICATION_KEY_PREFIX}/part/100/${JUROR}/draw-${model.disputeId}-0/${block}-${block}`] =
      JSON.stringify({ at: 1, logs: [[`${block}-0-0`, "0", timeOf(block)]] });
  });
  return initial;
}

describe("rows (D-43)", () => {
  const model = dispute(7n, [seats(JUROR, 3)]);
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
        round: 0n,
        tokenAmount: 300n * E18,
        ethAmount: 3n * 10n ** 16n,
      },
      {
        kind: "draw",
        disputeId: 7n,
        blockNumber: BOUND + 1000,
        round: 0n,
        seats: 3,
        voting: "open",
        unchecked: false,
      },
    ]);
    expect(result.rows.every((row) => row.chainId === 100 && row.account === JUROR)).toBe(true);
  });

  it("names each row's event by its first log: block, transaction index and log index, and its block time", async () => {
    const { session } = setup({ logs: logs() }, [model]);
    const [payout, draw] = ok(await session.readNotifications(100, JUROR)).rows;
    expect(payout?.id).toBe(`${BOUND + 9000}-0-0`);
    expect(payout?.timestamp).toBe(timeOf(BOUND + 9000));
    expect(payout?.kind === "payout" && payout.lastBlockNumber).toBe(BOUND + 9000);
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

  it("keeps a draw row's id when more seats of its round are drawn in later blocks", async () => {
    const model3 = dispute(9n, [seats(JUROR, 3)], 0);
    const first = drawLog({ juror: JUROR, disputeId: 9n, round: 0n, voteId: 0n, block: HEAD - 100 });
    const { session, spec } = setup({ logs: [first] }, [model3]);
    const before = ok(await session.readNotifications(100, JUROR)).rows[0];
    spec.latest = HEAD + 50;
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 9n, round: 0n, voteId: 1n, block: HEAD + 20 }));
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 9n, round: 0n, voteId: 2n, block: HEAD + 30 }));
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
    expect(raw.map(summary)).toEqual([
      { kind: "payout", disputeId: 3n, blockNumber: BOUND + 500, tokenAmount: 4n, ethAmount: 4n },
      { kind: "payout", disputeId: 3n, blockNumber: BOUND + 400, tokenAmount: 9n, ethAmount: 9n },
      { kind: "payout", disputeId: 3n, blockNumber: BOUND + 300, round: 1n, tokenAmount: 5n, ethAmount: 5n },
      { kind: "payout", disputeId: 4n, blockNumber: BOUND + 200, round: 0n, tokenAmount: 1n, ethAmount: 1n },
      { kind: "payout", disputeId: 3n, blockNumber: BOUND + 100, round: 0n, tokenAmount: -1700n * E18, ethAmount: 7n },
    ]);
    expect(raw[0]).not.toHaveProperty("round");
    expect(raw[1]).not.toHaveProperty("round");
    expect(raw[4]?.kind === "payout" && raw[4].lastBlockNumber).toBe(BOUND + 200);
    // A transaction never changes: each is read once, and the cache keeps the rows.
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

  it("reads one header per block over every kind, and a block whose logs of two kinds send different times is inconsistent", async () => {
    const model = dispute(9n, [seats(JUROR, 1)]);
    const block = BOUND + 140;
    const logs = [
      ...drawsOf(model, 0, JUROR, block),
      shiftLog({ juror: JUROR, disputeId: 3n, tokens: 1n, eth: 0n, block, logIndex: 1, tx: 77 }),
    ];
    const headers: unknown[] = [];
    const { session, storage } = setup(
      {
        logs,
        override: (method, params) => {
          if (method === "eth_getBlockByNumber") headers.push(params[0]);
        },
      },
      [model],
    );
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: BOUND }));
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.timestamp)).toEqual([
      timeOf(block),
      timeOf(block),
    ]);
    expect(headers.filter((param) => param === `0x${block.toString(16)}`)).toHaveLength(1);
    const [draw, payout] = logs as [FakeLog, FakeLog];
    const other = setup(
      {
        logs: [
          { ...draw, blockTimestamp: timeOf(block) },
          { ...payout, blockTimestamp: timeOf(block) + 5 },
        ],
      },
      [model],
    );
    expect(await other.session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
  });

  it("gives the same rows when the provider refuses large ranges (-32005)", async () => {
    const whole = setup({ logs: logs() }, [model]);
    const limited = setup({ logs: logs(), maxRange: 5000 }, [model]);
    const a = ok(await whole.session.readNotifications(100, JUROR)).rows;
    const b = ok(await limited.session.readNotifications(100, JUROR)).rows;
    expect(b).toEqual(a);
    // A provider that answers whole ranges: one request per kind for the page, one for the seats below it.
    expect(whole.getLogs).toHaveLength(4);
    expect(limited.getLogs.length).toBeGreaterThan(4);
  });
});

describe("pages (newest first, one page per load)", () => {
  // 25 payouts, one per case, 100 blocks apart from the newest one down.
  const blocks = Array.from({ length: 25 }, (_, i) => SAFE - 100 * i);

  it("a load shows one page of the newest rows and says older ones exist", async () => {
    const { session } = setup({ logs: blocks.map((block) => shift(block)) });
    const result = ok(await session.readNotifications(100, JUROR));
    expect(NOTIFICATION_PAGE_SIZE).toBe(20);
    expect(result.rows.map((row) => row.blockNumber)).toEqual(blocks.slice(0, 20));
    // The blocks below the page are not taken in yet: the count is a floor.
    expect(result).toMatchObject({ more: true, unread: 20, unreadExact: false, pages: 1, filter: "all" });
  });

  it("on a provider that answers the whole range, a load takes in one page of the answer: its reads follow the page, not the window's history", async () => {
    // 800 payouts, one per 100 blocks, in one answer of the whole window.
    const many = Array.from({ length: 800 }, (_, i) => shift(SAFE - 100 * i));
    const { session, count, tab } = setup({ logs: many });
    const first = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(first.rows.map((row) => row.blockNumber)).toEqual(many.slice(0, 20).map((log) => log.blockNumber));
    expect(first).toMatchObject({ more: true, unreadExact: false });
    expect(count("eth_getTransactionByHash")).toBe(20);
    // Another session (no transaction kept) shows the same page; one page more takes in the next blocks.
    const again = tab();
    expect(ok(await again.readNotifications(100, JUROR, { filter: "payout" })).rows).toHaveLength(20);
    const two = ok(await again.readNotifications(100, JUROR, { filter: "payout", pages: 2 }));
    expect(two.rows.map((row) => row.blockNumber)).toEqual(many.slice(0, 40).map((log) => log.blockNumber));
    expect(count("eth_getTransactionByHash")).toBeLessThanOrEqual(100);
  });

  it("a later load of one page reads only new blocks: a row opened is not made up for from older blocks, Load older reads them", async () => {
    const near = Array.from({ length: 20 }, (_, i) => shift(SAFE - 10 * i));
    const { session, getLogs } = setup({ logs: [...near, shift(BOUND + 10)], maxRange: 1000 });
    const first = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(first.rows).toHaveLength(20);
    const lowestRead = Math.min(...answered(getLogs, 1000).map((call) => call.fromBlock));
    expect(session.markRead(first.rows[0] as NotificationRow)).toEqual({ status: "ok" });
    getLogs.length = 0;
    const again = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(again).toMatchObject({ more: true, unreadExact: false });
    expect(again.rows).toHaveLength(19);
    expect(getLogs.every((call) => call.fromBlock > SAFE)).toBe(true);
    expect(lowestRead).toBeGreaterThan(BOUND + 10);
    const older = ok(await session.readNotifications(100, JUROR, { filter: "payout", pages: 2 }));
    expect(older.rows.map((row) => row.blockNumber)).toContain(BOUND + 10);
  });

  it("stops reading once the page is full: older blocks are not read", async () => {
    const { session, getLogs } = setup({ logs: blocks.map((block) => shift(block)), maxRange: 1000 });
    const result = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(result.rows).toHaveLength(20);
    expect(result).toMatchObject({ more: true, unreadExact: false });
    expect(result.unread).toBeGreaterThanOrEqual(20);
    // The 20th row is 1,900 blocks below the newest: the load read the newest 2,000 blocks, not the 7 days.
    expect(Math.min(...answered(getLogs, 1000).map((call) => call.fromBlock))).toBeGreaterThan(HEAD - 2_001);
  });

  it("Load older (one page more) reads the next blocks down and never below the first visit's window", async () => {
    const old = [...blocks.map((block) => shift(block)), shift(BOUND + 5), shift(BOUND - 5)];
    const { session, storage, getLogs } = setup({ logs: old, maxRange: 1000 });
    ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    const [[firstFrom, firstTo]] = scannedOf(storage, "payout") as [[number, number]];
    expect(firstTo).toBe(SAFE);
    getLogs.length = 0;
    const two = ok(await session.readNotifications(100, JUROR, { filter: "payout", pages: 2 }));
    expect(two.rows.map((row) => row.blockNumber)).toEqual([...blocks, BOUND + 5]);
    expect(two).toMatchObject({ more: false, unread: 26, unreadExact: true });
    expect(getLogs.every((call) => call.fromBlock >= BOUND)).toBe(true);
    // The blocks the first page read are not read again; only the head margin is.
    expect(answered(getLogs, 1000).filter((call) => call.toBlock >= firstFrom && call.fromBlock <= SAFE)).toEqual([]);
  });

  it("refuses options that are not a filter or a positive whole page count, or whose accessors throw, with no request", async () => {
    const { session, methods } = setup({ logs: [] });
    const throwing = Object.defineProperty({}, "filter", {
      get: () => {
        throw new TypeError("no filter");
      },
    });
    for (const request of [{ filter: "votes" }, { filter: 1 }, { pages: 0 }, { pages: 1.5 }, { pages: "2" }, throwing])
      expect(await session.readNotifications(100, JUROR, request as never)).toEqual({
        status: "error",
        kind: "invalid-request",
      });
    expect(methods).toEqual([]);
  });

  it("on a provider that refuses large ranges, a first load reads windows of the size it answers from the head down and stops once the page is full", async () => {
    // The 25 payouts lie in the newest 2,500 blocks; the provider answers at most 120 blocks.
    const { session, storage, getLogs } = setup({ logs: blocks.map((block) => shift(block)), maxRange: 120 });
    const result = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(result.rows.map((row) => row.blockNumber)).toEqual(blocks.slice(0, 20));
    expect(result).toMatchObject({ more: true, unreadExact: false });
    expect(getLogs.map((call) => [call.fromBlock, call.toBlock])).toEqual([
      // The whole window, then shrinking windows at the head while refused: no answer.
      [BOUND, HEAD],
      [HEAD - 9_999, HEAD],
      [HEAD - 1_999, HEAD],
      [HEAD - 399, HEAD],
      // 100-block windows down from the head; the 20th holds the page's last row.
      ...Array.from({ length: 20 }, (_, i) => [HEAD - 100 * i - 99, HEAD - 100 * i]),
    ]);
    // Only the answered windows are scanned, and not the head margin.
    expect(scannedOf(storage, "payout")).toEqual([[HEAD - 1_999, SAFE]]);
  });

  it("on a provider that refuses large ranges, a window whose read fails is not scanned: the windows above it are, and the next load goes on below them", async () => {
    let failing = true;
    const { session, storage, getLogs } = setup({
      logs: blocks.map((block) => shift(block)),
      maxRange: 120,
      override: (method, params) => {
        const [filter] = params as [{ fromBlock?: string }?];
        if (failing && method === "eth_getLogs" && Number(filter?.fromBlock) === HEAD - 1_099)
          throw Object.assign(new Error("internal error"), { code: -32603 });
      },
    });
    expect(await session.readNotifications(100, JUROR, { filter: "payout" })).toMatchObject({
      status: "error",
      kind: "rpc",
    });
    expect(scannedOf(storage, "payout")).toEqual([[HEAD - 999, SAFE]]);
    failing = false;
    getLogs.length = 0;
    const result = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(result.rows.map((row) => row.blockNumber)).toEqual(blocks.slice(0, 20));
    // The head margin, then the windows below the scanned blocks, newest first.
    expect(answered(getLogs, 120).map((call) => [call.fromBlock, call.toBlock])).toEqual([
      [SAFE + 1, HEAD],
      ...Array.from({ length: 10 }, (_, i) => [HEAD - 100 * i - 1_099, HEAD - 100 * i - 1_000]),
    ]);
    expect(scannedOf(storage, "payout")).toEqual([[HEAD - 1_999, SAFE]]);
  });

  it("on a provider that refuses even the smallest window, the load ends with a range error after one request per window size", async () => {
    const { session, getLogs } = setup({ logs: blocks.map((block) => shift(block)), maxRange: 50 });
    expect(await session.readNotifications(100, JUROR, { filter: "payout" })).toMatchObject({
      status: "error",
      kind: "range",
      rows: [],
    });
    expect(getLogs.map((call) => call.toBlock - call.fromBlock + 1)).toEqual([
      HEAD - BOUND + 1,
      10_000,
      2_000,
      400,
      100,
    ]);
  });

  it("on a provider that refuses large ranges, every kind of the page and the account's earlier seats are read newest first, never older windows before newer ones", async () => {
    const { session, getLogs } = setup({ logs: blocks.map((block) => shift(block)), maxRange: 120 });
    ok(await session.readNotifications(100, JUROR));
    const windows = Array.from({ length: 20 }, (_, i) => [HEAD - 100 * i - 99, HEAD - 100 * i]);
    for (const topic of [TOPICS.TokenAndETHShift, TOPICS.AppealDecision])
      expect(
        answered(getLogs, 120)
          .filter((call) => call.topics[0] === topic)
          .map((call) => [call.fromBlock, call.toBlock]),
      ).toEqual(windows);
    // The Draw logs: the page's windows, then the seats below them, each window right under the one before.
    const draws = answered(getLogs, 120).filter((call) => call.topics[0] === TOPICS.Draw);
    expect(draws.slice(0, 20).map((call) => [call.fromBlock, call.toBlock])).toEqual(windows);
    expect(draws.length).toBeGreaterThan(20);
    draws.slice(1).forEach((call, i) => expect(call.toBlock).toBe((draws[i] as { fromBlock: number }).fromBlock - 1));
  });

  it("the account's earlier seats, when the page's reads were answered whole, are read from the window's start down at the size the provider answers", async () => {
    // A stored first block 100 blocks back: the page's blocks fit the provider's 120; the 900 blocks below do not.
    const deploy = HEAD - 1000;
    const logs = [
      appealLog({ disputeId: 7n, block: HEAD - 80 }),
      drawLog({ juror: JUROR, disputeId: 7n, round: 0n, voteId: 0n, block: HEAD - 950, tx: HEAD - 950 }),
    ];
    const { session, storage, getLogs } = setup({ logs, maxRange: 120, deploy });
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 100 }));
    const result = ok(await session.readNotifications(100, JUROR, { filter: "appeal" }));
    expect(result).toMatchObject({ appealsComplete: true, unreadExact: true });
    expect(result.rows.map((row) => [row.kind, row.disputeId])).toEqual([["appeal", 7n]]);
    const seatReads = getLogs.filter((call) => call.topics[0] === TOPICS.Draw && call.toBlock < HEAD - 100);
    expect(seatReads.map((call) => [call.fromBlock, call.toBlock])).toEqual([
      // The whole run, then a smaller window at its top while refused: no answer.
      [deploy, HEAD - 101],
      [HEAD - 500, HEAD - 101],
      ...Array.from({ length: 9 }, (_, i) => [HEAD - 100 * i - 200, HEAD - 100 * i - 101]),
    ]);
  });
});

describe("cache across visits", () => {
  it("a later visit reads only the blocks it has not scanned and shows the cached rows", async () => {
    const { session, spec, getLogs, storage, tab } = setup({ logs: [shift(BOUND + 10), shift(BOUND + 5000)] });
    ok(await session.readNotifications(100, JUROR));
    expect(scannedOf(storage, "payout")).toEqual([[BOUND, SAFE]]);
    spec.latest = HEAD + 1000;
    spec.logs.push(shift(HEAD + 500));
    getLogs.length = 0;
    const later = ok(await tab().readNotifications(100, JUROR));
    expect(later.rows.map((row) => row.blockNumber)).toEqual([HEAD + 500, BOUND + 5000, BOUND + 10]);
    expect(getLogs.map((call) => [call.fromBlock, call.toBlock])).toEqual([
      [SAFE + 1, HEAD + 1000],
      [SAFE + 1, HEAD + 1000],
      [SAFE + 1, HEAD + 1000],
    ]);
  });

  it("a later visit whose page fills from the new blocks does not read the older blocks not scanned yet", async () => {
    // The first visit's page filled in the newest blocks of a provider answering 1,000 at a time.
    const near = (top: number) => Array.from({ length: 20 }, (_, i) => shift(top - 10 * i));
    const { session, spec, getLogs } = setup({ logs: [...near(SAFE), shift(BOUND + 10)], maxRange: 1000 });
    expect(ok(await session.readNotifications(100, JUROR, { filter: "payout" })).more).toBe(true);
    delete spec.maxRange;
    spec.latest = HEAD + 1000;
    spec.logs.push(...near(HEAD + 1000 - NOTIFICATION_HEAD_MARGIN));
    getLogs.length = 0;
    const later = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(later.rows.map((row) => row.blockNumber)).toEqual(
      near(HEAD + 1000 - NOTIFICATION_HEAD_MARGIN).map((log) => log.blockNumber),
    );
    expect(getLogs.map((call) => [call.fromBlock, call.toBlock])).toEqual([[SAFE + 1, HEAD + 1000]]);
  });

  it("re-checks only the unread draw rows on the chain", async () => {
    const open = dispute(11n, [seats(JUROR, 1)]);
    const { session, calls } = setup({ logs: [...drawsOf(open, 0, JUROR, BOUND + 10), shift(BOUND + 20)] }, [open]);
    ok(await session.readNotifications(100, JUROR));
    expect(disputeReads(calls)).toBe(1);
    ok(await session.readNotifications(100, JUROR));
    expect(disputeReads(calls)).toBe(2);
    const payoutsOnly = setup({ logs: [shift(BOUND + 20)] });
    ok(await payoutsOnly.session.readNotifications(100, JUROR));
    ok(await payoutsOnly.session.readNotifications(100, JUROR));
    expect(payoutsOnly.calls.filter((call) => call.method === "eth_call")).toEqual([]);
  });

  it("two tabs loading at once on one store lose nothing: each kind's blocks and rows are kept", async () => {
    const open = dispute(12n, [seats(JUROR, 1)]);
    const { storage, tab, getLogs } = setup({ logs: [...drawsOf(open, 0, JUROR, BOUND + 10), shift(BOUND + 20)] }, [
      open,
    ]);
    await Promise.all([
      tab().readNotifications(100, JUROR, { filter: "draw" }),
      tab().readNotifications(100, JUROR, { filter: "payout" }),
    ]);
    expect(scannedOf(storage, "draw")).toEqual([[BOUND, SAFE]]);
    expect(scannedOf(storage, "payout")).toEqual([[BOUND, SAFE]]);
    getLogs.length = 0;
    const rows = ok(await tab().readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => row.kind)).toEqual(["payout", "draw"]);
    // Only the appeals and the account's earlier seats are read below the head margin.
    expect(
      getLogs.filter(
        (call) => call.fromBlock <= SAFE && call.toBlock >= BOUND && call.topics[0] !== TOPICS.AppealDecision,
      ),
    ).toEqual([]);
  });

  it("ignores and removes stored values that do not parse, and leaves other keys alone", async () => {
    const { config, clock } = setup({ logs: [shift(BOUND + 1)] });
    const prefix = NOTIFICATION_KEY_PREFIX;
    const storage = memoryStorage({
      "unrelated-key": "keep me",
      "@@kleros/court/notifications/v1/first-visit/100/x": "{}",
      [`${prefix}/read/100/${JUROR}/payout-${BOUND + 1}-0/${BOUND + 1}`]: "not json",
      [`${prefix}/read/100/${JUROR.toLowerCase()}/payout-${BOUND + 1}-0/${BOUND + 1}`]: JSON.stringify({ at: 1 }),
      [`${prefix}/read/100/${JUROR}/payout-0${BOUND + 1}-0/${BOUND + 1}`]: JSON.stringify({ at: 1 }),
      [`${prefix}/read-all/100/${JUROR}/${HEAD}`]: JSON.stringify({ at: 1, extra: true }),
      [`${prefix}/first-visit/100/${JUROR}`]: JSON.stringify({ at: "yesterday" }),
      [`${prefix}/read/5/${JUROR}/draw-1-0/1`]: JSON.stringify({ at: 1 }),
      [`${prefix}/scanned/100/${JUROR}/payout/20-10`]: JSON.stringify({ at: 1 }),
      [`${prefix}/scanned/100/${JUROR}/votes/10-20`]: JSON.stringify({ at: 1 }),
      [`${prefix}/part/100/${JUROR}/draw-1-0/10-20`]: JSON.stringify({ at: 1, logs: [["30-0-0", "0", 1]] }),
      [`${prefix}/part/100/${JUROR}/payout-1-0/10-20`]: JSON.stringify({ at: 1, logs: [["15-0-0", "x", "0", 1]] }),
      [`${prefix}/final/100/${JUROR}/payout-1-0`]: JSON.stringify({ at: 1, voting: "missed" }),
      [`${prefix}/seat/100/${JUROR}/1/15-0`]: JSON.stringify({ at: 1 }),
      [`${prefix}/filling/100/${JUROR}/votes`]: JSON.stringify({ at: 1 }),
      [`${prefix}/filling/100/${JUROR}/all/x`]: JSON.stringify({ at: 1 }),
      [`${prefix}/filling/100/${JUROR}/draw`]: JSON.stringify({ at: 1, page: 2 }),
      [`${prefix}/something`]: "{}",
    });
    const session = createNotificationSession(config, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([BOUND + 1]);
    expect([...storage.items.keys()].filter((key) => !key.startsWith(prefix)).sort()).toEqual([
      "@@kleros/court/notifications/v1/first-visit/100/x",
      "unrelated-key",
    ]);
    expect(storedKeys(storage, "read")).toEqual([]);
    expect(storedKeys(storage, "read-all")).toEqual([]);
    expect(storedKeys(storage, "final")).toEqual([]);
    expect(storedKeys(storage, "seat")).toEqual([]);
    expect(storedKeys(storage, "filling")).toEqual([]);
    expect(storedKeys(storage, "part").every((key) => key.includes(`/payout-${BOUND + 1}-0/`))).toBe(true);
    expect(JSON.parse(storage.getItem(`${prefix}/first-visit/100/${JUROR}`) ?? "")).toEqual({
      at: NOW_MS,
      fromBlock: BOUND,
    });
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
    expect(result.rows.map((row) => row.blockNumber)).toEqual([BOUND + 1]);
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
});

describe("head margin and scanned ranges", () => {
  it(`never records the newest ${NOTIFICATION_HEAD_MARGIN} blocks as scanned: each load reads them again and counts their logs once`, async () => {
    const parts = [0, 1].map((logIndex) =>
      shiftLog({ juror: JUROR, disputeId: 5n, tokens: 10n, eth: 1n, block: HEAD - 10, logIndex, tx: 3 }),
    );
    const { session, storage, getLogs } = setup({ logs: parts });
    for (let load = 0; load < 3; load++) {
      const rows = ok(await session.readNotifications(100, JUROR, { filter: "payout" })).rows;
      expect(rows.map(summary)).toEqual([
        { kind: "payout", disputeId: 5n, blockNumber: HEAD - 10, round: 0n, tokenAmount: 20n, ethAmount: 2n },
      ]);
    }
    expect(scannedOf(storage, "payout")).toEqual([[BOUND, SAFE]]);
    expect(storedKeys(storage, "part")).toEqual([]);
    expect(getLogs.slice(1).map((call) => [call.fromBlock, call.toBlock])).toEqual([
      [SAFE + 1, HEAD],
      [SAFE + 1, HEAD],
    ]);
  });

  it("a window whose read failed or was cancelled is never recorded as scanned", async () => {
    let failing = true;
    const failed = setup({
      logs: [shift(BOUND + 10)],
      override: (method) => {
        if (failing && method === "eth_getLogs") throw Object.assign(new Error("internal error"), { code: -32603 });
      },
    });
    expect(await failed.session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "rpc" });
    expect(storedKeys(failed.storage, "scanned")).toEqual([]);
    failing = false;
    expect(ok(await failed.session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([
      BOUND + 10,
    ]);

    const stop = new AbortController();
    let held: (() => void) | undefined;
    const cancelled = setup({
      logs: [shift(BOUND + 10)],
      before: (method) => {
        if (method !== "eth_getLogs" || held !== undefined) return;
        stop.abort();
        return new Promise<void>((resolve) => (held = resolve));
      },
    });
    expect((await cancelled.session.readNotifications(100, JUROR, { signal: stop.signal })).status).toBe("cancelled");
    held?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(storedKeys(cancelled.storage, "scanned")).toEqual([]);
    expect(storedKeys(cancelled.storage, "part")).toEqual([]);
  });

  it("records blocks as scanned only once the rows found in them are stored", async () => {
    const { config, clock } = setup({ logs: [] });
    const fixture = notificationChain({ latest: HEAD, logs: [shift(BOUND + 10)] });
    const storage = memoryStorage();
    const full = {
      ...storage,
      get length() {
        return storage.length;
      },
      setItem: (key: string, value: string) => {
        if (key.includes("/part/")) throw new Error("quota");
        storage.setItem(key, value);
      },
    };
    const session = createNotificationSession(
      { ...config, transport: fixture.config.transport },
      { storage: full, clock },
    );
    expect(ok(await session.readNotifications(100, JUROR, { filter: "payout" })).rows).toHaveLength(1);
    expect(storedKeys(storage, "scanned")).toEqual([]);
    const again = createNotificationSession({ ...config, transport: fixture.config.transport }, { storage, clock });
    expect(ok(await again.readNotifications(100, JUROR, { filter: "payout" })).rows).toHaveLength(1);
  });

  it("two loads' scanned ranges merge only where they touch: a block neither read stays unscanned", async () => {
    // Two visits a day apart whose pages fill near their own heads: the blocks between them stay unread.
    const day = DAY_MS / 1000 / SECONDS_PER_BLOCK;
    const near = (head: number) =>
      Array.from({ length: 20 }, (_, i) => shift(head - NOTIFICATION_HEAD_MARGIN - 10 * i));
    const between = shift(HEAD + 3000);
    const { session, spec, storage, getLogs } = setup({ logs: [...near(HEAD), between], maxRange: 1000 });
    ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    spec.latest = HEAD + day;
    spec.logs.push(...near(HEAD + day));
    const second = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(second.rows.every((row) => row.blockNumber > HEAD + 3000)).toBe(true);
    const ranges = scannedOf(storage, "payout");
    expect(ranges).toHaveLength(2);
    expect(ranges.some(([from, to]) => (from as number) <= HEAD + 3000 && (to as number) >= HEAD + 3000)).toBe(false);
    getLogs.length = 0;
    const older = ok(await session.readNotifications(100, JUROR, { filter: "payout", pages: 2 }));
    expect(older.rows.map((row) => row.blockNumber)).toContain(HEAD + 3000);
  });
});

describe("filters", () => {
  const open = dispute(40n, [seats(JUROR, 1)]);
  const missed = dispute(41n, [seats(JUROR, 1), seats(OTHER, 3)], 0);
  const voted = dispute(42n, [seats(JUROR, 1, { voted: true, choice: 1n })]);
  const appealed = dispute(43n, [seats(JUROR, 1), seats(OTHER, 3)]);
  const logs = () => [
    ...drawsOf(open, 0, JUROR, BOUND + 10),
    ...drawsOf(missed, 0, JUROR, BOUND + 20),
    ...drawsOf(voted, 0, JUROR, BOUND + 30),
    ...drawsOf(appealed, 0, JUROR, BOUND + 40),
    appealLog({ disputeId: 43n, block: BOUND + 50 }),
    shift(BOUND + 60),
  ];
  const kindsOf = async (filter: NotificationFilter) => {
    const { session, getLogs } = setup({ logs: logs() }, [open, missed, voted, appealed]);
    const result = ok(await session.readNotifications(100, JUROR, { filter }));
    return { rows: result.rows.map((row) => [row.kind, row.disputeId]), read: topicsOf(getLogs), result };
  };

  it("all: every kind; each filter shows only its kind and reads only that kind's logs where it can", async () => {
    const all = await kindsOf("all");
    expect(all.rows).toEqual([
      ["payout", BigInt(BOUND + 60)],
      ["appeal", 43n],
      ["draw", 43n],
      ["draw", 41n],
      ["draw", 40n],
    ]);
    const draws = await kindsOf("draw");
    expect(draws.rows).toEqual([
      ["draw", 43n],
      ["draw", 41n],
      ["draw", 40n],
    ]);
    expect(draws.read).toEqual(new Set([TOPICS.Draw]));
    const payouts = await kindsOf("payout");
    expect(payouts.rows).toEqual([["payout", BigInt(BOUND + 60)]]);
    expect(payouts.read).toEqual(new Set([TOPICS.TokenAndETHShift]));
    const appeals = await kindsOf("appeal");
    expect(appeals.rows).toEqual([["appeal", 43n]]);
    expect(appeals.read).toEqual(new Set([TOPICS.Draw, TOPICS.AppealDecision]));
  });

  it("still to vote on: draw rows a seat of which can still be voted or committed, no closed case or past round", async () => {
    const toVote = await kindsOf("to-vote");
    expect(toVote.rows).toEqual([["draw", 40n]]);
    expect(toVote.read).toEqual(new Set([TOPICS.Draw]));
    expect(toVote.result.unread).toBe(1);
  });

  it("still to vote on follows the chain: a draw opened or covered by mark all stays listed until its seat is voted, or until its case can no longer be voted", async () => {
    const listed = [
      { kind: "draw", disputeId: 44n, blockNumber: BOUND + 10, round: 0n, seats: 1, voting: "open", unchecked: false },
    ];
    for (const how of ["open", "mark all"] as const)
      for (const end of [seats(JUROR, 1, { voted: true, choice: 1n }), seats(JUROR, 1)]) {
        const model = dispute(44n, [seats(JUROR, 1)], 2);
        const { session, answers, storage } = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
        const toVote = async () =>
          ok(await session.readNotifications(100, JUROR, { filter: "to-vote" })).rows.map(summary);
        const all = ok(await session.readNotifications(100, JUROR));
        expect(all.rows.map(summary)).toEqual(listed);
        if (how === "open") expect(session.markRead(all.rows[0] as NotificationRow)).toEqual({ status: "ok" });
        else expect(session.markAllRead(all)).toEqual({ status: "ok" });
        expect(ok(await session.readNotifications(100, JUROR, { filter: "draw" })).rows).toEqual([]);
        expect(await toVote()).toEqual(listed);
        expect(await toVote()).toEqual(listed);
        // Voted, or the appeal period with the seat not voted.
        const period = end[0]?.voted === true ? 2 : 3;
        answers.splice(0, answers.length, ...disputeAnswers(dispute(44n, [end], period)));
        expect(await toVote()).toEqual([]);
        // No view lists it any more: its part leaves the cache.
        expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
        expect(storedKeys(storage, "part")).toEqual([]);
      }
  });

  it("still to vote on keeps a hidden court's draw, opened or not, through its commit until its seats are revealed", async () => {
    const hidden = courtAnswers(100, 1n, true, [0, 0, 0, 0]);
    const at = (period: number, seat: Omit<SeatModel, "account"> = {}): DisputeModel => ({
      ...dispute(45n, [[{ account: JUROR, ...seat }, ...seats(OTHER, 2)]], period),
      subcourtID: 1n,
    });
    const { session, answers } = setup({ logs: drawsOf(at(1), 0, JUROR, BOUND + 10) }, [at(1)]);
    answers.push(...hidden);
    expect(session.markAllRead(ok(await session.readNotifications(100, JUROR)))).toEqual({ status: "ok" });
    const listed = async (model: DisputeModel) => {
      answers.splice(0, answers.length, ...disputeAnswers(model), ...hidden);
      return ok(await session.readNotifications(100, JUROR, { filter: "to-vote" })).rows.map((row) => row.disputeId);
    };
    expect(await listed(at(1))).toEqual([45n]);
    expect(await listed(at(1, { commit: SOME_COMMIT }))).toEqual([45n]);
    expect(await listed(at(2, { commit: SOME_COMMIT }))).toEqual([45n]);
    expect(await listed(at(2, { commit: SOME_COMMIT, voted: true, choice: 1n }))).toEqual([]);
  });

  it("still to vote on lists a draw of a page older than the one mark all covered", async () => {
    const model = dispute(46n, [seats(JUROR, 1)], 2);
    const payouts = Array.from({ length: 20 }, (_, i) => shift(SAFE - 10 * i));
    const { session } = setup(
      { logs: [...drawsOf(model, 0, JUROR, BOUND + 100), ...payouts], maxRange: 1000, deploy: BOUND },
      [model],
    );
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first).toMatchObject({ more: true, unreadExact: false });
    expect(first.rows.some((row) => row.kind === "draw")).toBe(false);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    expect(ok(await session.readNotifications(100, JUROR, { pages: 2 })).rows).toEqual([]);
    const toVote = ok(await session.readNotifications(100, JUROR, { filter: "to-vote", pages: 2 }));
    expect(toVote.rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 46n, blockNumber: BOUND + 100, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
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

  it("sends the appeal to a juror drawn in the dispute before it, a Draw log below the window included", async () => {
    const { session } = setup({ logs: chainLogs() }, [model]);
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows.map(summary)).toEqual([{ kind: "appeal", disputeId: 20n, blockNumber: BOUND + 100 }]);
    expect(result.appealsComplete).toBe(true);
  });

  it("does not send it to a juror drawn only in the round it opened, who gets the draw row", async () => {
    const { session } = setup({ logs: chainLogs() }, [model]);
    expect(ok(await session.readNotifications(100, LATE)).rows.map((row) => row.kind)).toEqual(["draw"]);
  });

  it("judges each of several appeals by whether the juror was drawn before it", async () => {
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
      { kind: "appeal", disputeId: 21n, blockNumber: BOUND + 30 },
      {
        kind: "draw",
        disputeId: 21n,
        blockNumber: BOUND + 20,
        round: 1n,
        seats: 1,
        voting: "missed",
        unchecked: false,
      },
    ]);
  });

  it("an appeal of a dispute the account has no Draw log in costs no chain read and gives no row", async () => {
    const appeals = Array.from({ length: 60 }, (_, i) => appealLog({ disputeId: BigInt(1000 + i), block: BOUND + i }));
    const { session, calls } = setup({ logs: appeals });
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows).toEqual([]);
    expect(calls.filter((call) => call.method === "eth_call")).toEqual([]);
    expect(calls.filter((call) => call.method === "eth_getBlockByNumber").length).toBeLessThan(40);
  });

  it("flags appeal rows as possibly missing until the backfill of earlier seats reaches the deploy block, then shows them", async () => {
    // A seat drawn 60,000 blocks below a 2,000-block window, on a provider answering 100 blocks at a time: the
    // backfill reads at most 300 windows per load.
    const from = HEAD - 2000;
    const deploy = from - 60_000;
    const logs = [...drawsOf(model, 0, JUROR, deploy + 50), appealLog({ disputeId: 20n, block: HEAD - 1000 })];
    const { session, storage, getLogs } = setup({ logs, maxRange: 100, deploy }, [model]);
    storage.setItem(
      `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`,
      JSON.stringify({ at: NOW_MS, fromBlock: from }),
    );
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first).toMatchObject({ rows: [], appealsComplete: false, unreadExact: false });
    expect(storedKeys(storage, "part").some((key) => key.includes("/appeal-20-"))).toBe(true);
    let loads = 1;
    let result = first;
    while (!result.appealsComplete && loads < 10) {
      result = ok(await session.readNotifications(100, JUROR));
      loads++;
    }
    expect(loads).toBeGreaterThan(2);
    expect(result.rows.map(summary)).toEqual([{ kind: "appeal", disputeId: 20n, blockNumber: HEAD - 1000 }]);
    expect(result.unreadExact).toBe(true);
    // The backfill never reads a block twice.
    const seatReads = answered(getLogs, 100).filter((call) => call.toBlock < from);
    expect(new Set(seatReads.map((call) => call.fromBlock)).size).toBe(seatReads.length);
  });

  it("the unread count stays exact while the earlier seats are read, when no appeal in the scanned blocks waits for them", async () => {
    const from = HEAD - 2000;
    const deploy = from - 60_000;
    const { session, storage } = setup({ logs: [shift(HEAD - 1000)], maxRange: 100, deploy });
    storage.setItem(
      `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`,
      JSON.stringify({ at: NOW_MS, fromBlock: from }),
    );
    expect(ok(await session.readNotifications(100, JUROR))).toMatchObject({
      unread: 1,
      unreadExact: true,
      appealsComplete: false,
    });
  });

  it("a later appeal of a dispute with no seat of the account is dropped once its seats are all read", async () => {
    const { session, storage } = setup({ logs: [appealLog({ disputeId: 77n, block: BOUND + 10 })] });
    ok(await session.readNotifications(100, JUROR));
    expect(storedKeys(storage, "part")).toEqual([]);
  });

  it("a failed read of the account's earlier Draw logs ends the load with an error: mark all is refused, and the appeal shows once the read works", async () => {
    let failing = true;
    const { session } = setup(
      {
        logs: chainLogs(),
        override: (method, params) => {
          const [filter] = params as [{ toBlock?: string }?];
          if (failing && method === "eth_getLogs" && Number(filter?.toBlock) < BOUND)
            throw Object.assign(new Error("internal error"), { code: -32603 });
        },
      },
      [model],
    );
    const failed = await session.readNotifications(100, JUROR);
    expect(failed).toMatchObject({ status: "error", kind: "rpc" });
    expect(session.markAllRead(failed)).toEqual({ status: "error", kind: "invalid-request" });
    failing = false;
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "appeal", disputeId: 20n, blockNumber: BOUND + 100 },
    ]);
  });

  it("an appeal waiting for the account's earlier seats keeps the time its log sends: no header is read for it", async () => {
    const stamp = timeOf(BOUND + 100);
    const logs = [
      ...drawsOf(model, 0, JUROR, BOUND - 5000),
      { ...appealLog({ disputeId: 20n, block: BOUND + 100 }), blockTimestamp: stamp },
    ];
    const missing = `0x${(BOUND + 100).toString(16)}`;
    const { session, storage } = setup(
      {
        logs,
        override: (method, params) => (method === "eth_getBlockByNumber" && params[0] === missing ? null : undefined),
      },
      [model],
    );
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: BOUND }));
    expect(
      ok(await session.readNotifications(100, JUROR)).rows.map((row) => [row.kind, row.blockNumber, row.timestamp]),
    ).toEqual([["appeal", BOUND + 100, stamp]]);
  });

  it("an appeal whose block time cannot be read once its seat is found ends the load with an error, never a list without it", async () => {
    // The appeal's log sends no time and waits for the account's earlier seats; the backfill finds them.
    let failing = true;
    const appealBlock = `0x${(BOUND + 100).toString(16)}`;
    const { session, storage } = setup(
      {
        logs: chainLogs(),
        override: (method, params) => {
          if (failing && method === "eth_getBlockByNumber" && params[0] === appealBlock)
            throw Object.assign(new Error("internal error"), { code: -32603 });
        },
      },
      [model],
    );
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: BOUND }));
    const failed = await session.readNotifications(100, JUROR, { filter: "appeal" });
    expect(failed).toMatchObject({ status: "error", kind: "rpc" });
    failing = false;
    expect(ok(await session.readNotifications(100, JUROR, { filter: "appeal" })).rows.map(summary)).toEqual([
      { kind: "appeal", disputeId: 20n, blockNumber: BOUND + 100 },
    ]);
  });

  it("appeals not judged until the account's earlier seats are read never stop the page: older payouts are read", async () => {
    // Other accounts' 30 appeals near the head, while the account's earlier seats take several loads to read, on a
    // provider answering 100 blocks at a time; the account's payouts: 2 near the head and 25 further down.
    const from = HEAD - 30_000;
    const logs = [
      ...Array.from({ length: 30 }, (_, i) => appealLog({ disputeId: BigInt(5000 + i), block: HEAD - 100 - 10 * i })),
      shift(HEAD - 500),
      shift(HEAD - 600),
      ...Array.from({ length: 25 }, (_, i) => shift(HEAD - 15_000 - 100 * i)),
    ];
    const { session, storage } = setup({ logs, maxRange: 100, deploy: from - 100_000 });
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: from }));
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result).toMatchObject({ appealsComplete: false, more: true });
    expect(result.rows.map((row) => row.blockNumber)).toEqual([
      HEAD - 500,
      HEAD - 600,
      ...Array.from({ length: 18 }, (_, i) => HEAD - 15_000 - 100 * i),
    ]);
  });
});

describe("done on chain (D-46, D-38)", () => {
  const listed = async (model: DisputeModel, logs: FakeLog[]) => {
    const { session } = setup({ logs }, [model]);
    return ok(await session.readNotifications(100, JUROR)).rows.map(summary);
  };

  it("open court: done, and read, once every seat of the juror in the round is voted", async () => {
    const all = dispute(30n, [[...seats(JUROR, 2, { voted: true, choice: 1n }), ...seats(OTHER, 1)]]);
    expect(await listed(all, drawsOf(all, 0, JUROR, BOUND + 10))).toEqual([]);
    const one = dispute(30n, [[{ account: JUROR, voted: true, choice: 1n }, { account: JUROR }, ...seats(OTHER, 1)]]);
    expect(await listed(one, drawsOf(one, 0, JUROR, BOUND + 10))).toMatchObject([{ kind: "draw", voting: "open" }]);
  });

  it("hidden court: done once every seat is committed, before any reveal", async () => {
    const all = dispute(31n, [seats(JUROR, 3, { commit: SOME_COMMIT })], 1);
    expect(await listed(all, drawsOf(all, 0, JUROR, BOUND + 10))).toEqual([]);
    const one = dispute(31n, [[...seats(JUROR, 2, { commit: SOME_COMMIT }), ...seats(JUROR, 1)]], 1);
    expect(await listed(one, drawsOf(one, 0, JUROR, BOUND + 10))).toMatchObject([{ kind: "draw", voting: "open" }]);
  });

  it("counts a seat of the round drawn before the window's first block", async () => {
    const model = dispute(32n, [[{ account: JUROR }, { account: JUROR, voted: true, choice: 2n }, ...seats(OTHER, 1)]]);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 32n, round: 0n, voteId: 0n, block: BOUND - 10 }),
      drawLog({ juror: JUROR, disputeId: 32n, round: 0n, voteId: 1n, block: BOUND + 10 }),
    ];
    expect(await listed(model, logs)).toMatchObject([{ kind: "draw", seats: 1, voting: "open" }]);
  });

  it("judges the row's own round, not the dispute's current one", async () => {
    const model = dispute(33n, [seats(JUROR, 3, { voted: true, choice: 1n }), seats(OTHER, 7)]);
    expect(await listed(model, drawsOf(model, 0, JUROR, BOUND + 10))).toEqual([]);
  });

  it("a done draw row leaves the list and the cache", async () => {
    const before = dispute(34n, [seats(JUROR, 1)]);
    const { session, answers, storage } = setup({ logs: drawsOf(before, 0, JUROR, BOUND + 10) }, [before]);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.kind)).toEqual(["draw"]);
    expect(storedKeys(storage, "part")).toHaveLength(1);
    answers.splice(0, answers.length, ...disputeAnswers(dispute(34n, [seats(JUROR, 1, { voted: true, choice: 1n })])));
    expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
    expect(storedKeys(storage, "part")).toEqual([]);
  });

  it("a round over NOTIFICATION_SEAT_LIMIT seats sends no getVote: its draw row is listed, never done, could not be checked", async () => {
    const big: DisputeModel = {
      chainId: 100,
      disputeId: 37n,
      period: 2,
      rounds: [{ seats: seats(JUROR, 1, { voted: true, choice: 1n }), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) }],
    };
    const { session, calls } = setup({ logs: drawsOf(big, 0, JUROR, BOUND + 10) }, [big]);
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 37n, blockNumber: BOUND + 10, round: 0n, seats: 1, voting: "open", unchecked: true },
    ]);
    expect(result.unchecked).toBe(true);
    expect(calls.filter((call) => call.inner !== undefined)).toEqual([]);
  });

  it("checks a round length the chain answers before listing its slots", async () => {
    const huge: DisputeModel = {
      chainId: 100,
      disputeId: 38n,
      period: 2,
      rounds: [{ seats: seats(JUROR, 1), length: 2n ** 32n }, { seats: seats(OTHER, 3) }],
    };
    const { session, calls } = setup({ logs: drawsOf(huge, 0, JUROR, BOUND + 10) }, [huge]);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 38n, blockNumber: BOUND + 10, round: 0n, seats: 1, voting: "closed", unchecked: true },
    ]);
    expect(calls.filter((call) => call.inner !== undefined)).toEqual([]);
  });

  it("a dispute over NOTIFICATION_SEAT_LIMIT seats fails no load: the account's rows of it and its other rows stay, mark all works", async () => {
    const mine = dispute(9n, [seats(JUROR, 1)]);
    const big: DisputeModel = {
      chainId: 100,
      disputeId: 50n,
      period: 0,
      rounds: [
        { seats: seats(JUROR, 1), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) },
        { seats: [], length: BigInt(2 * NOTIFICATION_SEAT_LIMIT + 3) },
      ],
    };
    const logs = () => [
      ...drawsOf(big, 0, JUROR, BOUND + 100),
      ...drawsOf(mine, 0, JUROR, BOUND + 500),
      appealLog({ disputeId: 50n, block: BOUND + 1000 }),
      shiftLog({ juror: JUROR, disputeId: 50n, tokens: -5n, eth: 0n, block: BOUND + 1500 }),
    ];
    const { session, calls } = setup({ logs: logs() }, [mine, big]);
    const result = ok(await session.readNotifications(100, JUROR));
    expect(result.rows.map((row) => [row.kind, row.disputeId, row.kind === "draw" && row.unchecked])).toEqual([
      ["payout", 50n, false],
      ["appeal", 50n, false],
      ["draw", 9n, false],
      ["draw", 50n, true],
    ]);
    expect(voteReads(calls, 50n)).toBe(0);
    expect(session.markAllRead(result)).toEqual({ status: "ok" });
    const other = setup({ logs: logs() }, [mine, big]);
    expect(ok(await other.session.readNotifications(100, LATE)).rows).toEqual([]);
    expect(other.calls.filter((call) => call.method === "eth_call")).toEqual([]);
  });

  it("checks a dispute of exactly NOTIFICATION_SEAT_LIMIT seats, with getVote of the account's own seats only", async () => {
    // No getVote answers: the read is sent and fails, so the count shows which slots were asked for.
    const full: DisputeModel = {
      chainId: 100,
      disputeId: 52n,
      period: 2,
      rounds: [{ seats: [], length: BigInt(NOTIFICATION_SEAT_LIMIT) }],
    };
    const logs = [7n, 4000n].map((voteId) =>
      drawLog({ juror: JUROR, disputeId: 52n, round: 0n, voteId, block: BOUND + 10, logIndex: Number(voteId) }),
    );
    const { session, calls } = setup({ logs }, [full]);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toMatchObject([{ unchecked: true }]);
    const asked = calls
      .flatMap((call) => call.inner ?? [])
      .filter((inner) => inner.data.startsWith(GET_VOTE))
      .map((inner) => BigInt(`0x${inner.data.slice(-64)}`));
    expect(asked).toEqual([7n, 4000n]);
  });

  it("one dispute that cannot be read fails no load: its rows could not be checked, the others are shown", async () => {
    const fine = dispute(60n, [seats(JUROR, 1)]);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 61n, round: 0n, voteId: 0n, block: BOUND + 10 }),
      ...drawsOf(fine, 0, JUROR, BOUND + 20),
    ];
    const { session } = setup({ logs }, [fine]);
    const result = ok(await session.readNotifications(100, JUROR));
    expect(
      result.rows.map((row) => [
        row.disputeId,
        row.kind === "draw" && row.voting,
        row.kind === "draw" && row.unchecked,
      ]),
    ).toEqual([
      [60n, "open", false],
      [61n, "open", true],
    ]);
    expect(result.unchecked).toBe(true);
  });

  it("a logged seat the chain gives to another account, or past the round's seats, could not be checked", async () => {
    const others = dispute(35n, [seats(OTHER, 3)]);
    const past = dispute(36n, [seats(JUROR, 1)]);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 35n, round: 0n, voteId: 1n, block: BOUND + 10 }),
      drawLog({ juror: JUROR, disputeId: 36n, round: 0n, voteId: 4n, block: BOUND + 20 }),
      drawLog({ juror: JUROR, disputeId: 36n, round: 1n, voteId: 0n, block: BOUND + 30 }),
    ];
    const { session } = setup({ logs }, [others, past]);
    expect(
      ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.kind === "draw" && row.unchecked),
    ).toEqual([true, true, true]);
  });
});

describe("rounds that can no longer be voted (contract periods and rounds)", () => {
  const read = async (model: DisputeModel, extra: readonly Answer[] = []) => {
    const fixture = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
    fixture.answers.push(...extra);
    const first = ok(await fixture.session.readNotifications(100, JUROR));
    const reads = disputeReads(fixture.calls);
    const again = ok(await fixture.session.readNotifications(100, JUROR));
    const toVote = ok(await fixture.session.readNotifications(100, JUROR, { filter: "to-vote" }));
    return {
      voting: first.rows.map((row) => row.kind === "draw" && row.voting),
      again: again.rows.map((row) => row.kind === "draw" && row.voting),
      reread: disputeReads(fixture.calls) > reads,
      toVote: toVote.rows.length,
    };
  };

  it("an earlier round, or the appeal or execution period, can no longer be voted: missed, kept as final and not read again", async () => {
    for (const model of [
      dispute(70n, [seats(JUROR, 1), seats(OTHER, 3)], 1),
      dispute(71n, [seats(JUROR, 1)], 3),
      dispute(72n, [seats(JUROR, 1)], 4),
    ])
      expect(await read(model)).toEqual({ voting: ["missed"], again: ["missed"], reread: false, toVote: 0 });
  });

  it("the last round in the evidence, commit or vote period can still be: open, and read again on the next load", async () => {
    for (const period of [0, 1, 2])
      expect(await read(dispute(73n, [seats(JUROR, 1)], period))).toEqual({
        voting: ["open"],
        again: ["open"],
        reread: true,
        toVote: 1,
      });
  });

  it("a hidden court's seat not committed by its vote period can no longer be voted: missed, kept as final, not still to vote on", async () => {
    const model = {
      ...dispute(74n, [[...seats(JUROR, 1), ...seats(OTHER, 2, { commit: SOME_COMMIT })]], 2),
      subcourtID: 1n,
    };
    expect(await read(model, courtAnswers(100, 1n, true, [0, 0, 0, 0]))).toEqual({
      voting: ["missed"],
      again: ["missed"],
      reread: false,
      toVote: 0,
    });
    // A committed seat there is done; in an open court the vote period can still be voted.
    const committed = { ...model, rounds: [{ seats: [{ account: JUROR, commit: SOME_COMMIT }, ...seats(OTHER, 2)] }] };
    expect(await read(committed, courtAnswers(100, 1n, true, [0, 0, 0, 0]))).toMatchObject({ voting: [] });
    expect(await read({ ...model, subcourtID: 2n }, courtAnswers(100, 2n, false, [0, 0, 0, 0]))).toMatchObject({
      voting: ["open"],
      toVote: 1,
    });
  });

  it("a hidden court's round in its vote period with a committed seat of the account is open, not missed: that seat can still be revealed", async () => {
    const hidden = courtAnswers(100, 1n, true, [0, 0, 0, 0]);
    const round = (first: Omit<SeatModel, "account">) => ({
      ...dispute(
        79n,
        [[{ account: JUROR, ...first }, { account: JUROR }, ...seats(OTHER, 1, { commit: SOME_COMMIT })]],
        2,
      ),
      subcourtID: 1n,
    });
    expect(await read(round({ commit: SOME_COMMIT }), hidden)).toEqual({
      voting: ["open"],
      again: ["open"],
      reread: true,
      toVote: 1,
    });
    // Once it is revealed, no seat of the account can be voted any more.
    expect(await read(round({ commit: SOME_COMMIT, voted: true, choice: 1n }), hidden)).toEqual({
      voting: ["missed"],
      again: ["missed"],
      reread: false,
      toVote: 0,
    });
  });

  it("a closed round whose votes could not be read is read again on the next load, never kept as closed", async () => {
    const model = dispute(76n, [seats(JUROR, 1)], 3);
    const fixture = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
    const withoutVotes = fixture.answers.filter((answer) => !answer.data.startsWith(GET_VOTE));
    fixture.answers.splice(0, fixture.answers.length, ...withoutVotes);
    expect(ok(await fixture.session.readNotifications(100, JUROR)).rows.map(summary)).toMatchObject([
      { kind: "draw", voting: "closed", unchecked: true },
    ]);
    expect(storedKeys(fixture.storage, "final")).toEqual([]);
    fixture.answers.splice(
      0,
      fixture.answers.length,
      ...disputeAnswers(dispute(76n, [seats(JUROR, 1, { voted: true, choice: 1n })], 3)),
    );
    expect(ok(await fixture.session.readNotifications(100, JUROR)).rows).toEqual([]);
  });

  it("a round over the seat limit that can no longer be voted is closed and not read again", async () => {
    const big: DisputeModel = {
      chainId: 100,
      disputeId: 75n,
      period: 3,
      rounds: [{ seats: seats(JUROR, 1), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) }],
    };
    expect(await read(big)).toEqual({ voting: ["closed"], again: ["closed"], reread: false, toVote: 0 });
  });

  it("a logged seat the chain gives to another account, or past its round's seats, in a round that can no longer be voted is closed, kept as final and not read again", async () => {
    for (const [model, voteId] of [
      [dispute(77n, [seats(OTHER, 3)], 3), 1n],
      [dispute(78n, [seats(JUROR, 1)], 3), 4n],
    ] as const) {
      const log = drawLog({ juror: JUROR, disputeId: model.disputeId, round: 0n, voteId, block: BOUND + 10 });
      const { session, storage, calls } = setup({ logs: [log] }, [model]);
      const closed = [{ kind: "draw", disputeId: model.disputeId, voting: "closed", unchecked: true }];
      expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toMatchObject(closed);
      expect(storedKeys(storage, "final")).toEqual([
        `${NOTIFICATION_KEY_PREFIX}/final/100/${JUROR}/draw-${model.disputeId}-0`,
      ]);
      const reads = disputeReads(calls);
      expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toMatchObject(closed);
      expect(disputeReads(calls)).toBe(reads);
    }
  });
});

describe("verdicts that leave the cache are read below the head margin", () => {
  /** The same answers as `model`'s, at the head block only. */
  const atHead = (model: DisputeModel): Answer[] =>
    disputeAnswers(model).map((answer) => ({ ...answer, block: BigInt(HEAD) }));

  it("a vote the head block alone shows hides the row but keeps it: a head replaced without the vote shows it again", async () => {
    const model = dispute(97n, [seats(JUROR, 1)]);
    const fixture = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
    fixture.answers.push(...atHead(dispute(97n, [seats(JUROR, 1, { voted: true, choice: 1n })])));
    expect(ok(await fixture.session.readNotifications(100, JUROR)).rows).toEqual([]);
    expect(storedKeys(fixture.storage, "part")).toHaveLength(1);
    fixture.answers.splice(
      0,
      fixture.answers.length,
      ...fixture.answers.filter((answer) => answer.block === undefined),
    );
    expect(ok(await fixture.session.readNotifications(100, JUROR, { filter: "to-vote" })).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 97n, blockNumber: BOUND + 10, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
  });

  it("an appeal period the head block alone shows lists the row as missed but keeps no final verdict", async () => {
    const model = dispute(98n, [seats(JUROR, 1)]);
    const fixture = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
    fixture.answers.push(...atHead(dispute(98n, [seats(JUROR, 1)], 3)));
    expect(ok(await fixture.session.readNotifications(100, JUROR)).rows.map(summary)).toMatchObject([
      { kind: "draw", voting: "missed" },
    ]);
    expect(storedKeys(fixture.storage, "final")).toEqual([]);
    fixture.answers.splice(
      0,
      fixture.answers.length,
      ...fixture.answers.filter((answer) => answer.block === undefined),
    );
    expect(
      ok(await fixture.session.readNotifications(100, JUROR, { filter: "to-vote" })).rows.map((row) => row.disputeId),
    ).toEqual([98n]);
  });

  it("keeps a final verdict only from a read below the head margin that succeeded: votes the head block alone answers keep none", async () => {
    const model = dispute(89n, [seats(JUROR, 1)], 3);
    const fixture = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
    const votes = fixture.answers.filter((answer) => answer.data.startsWith(GET_VOTE));
    fixture.answers.splice(
      0,
      fixture.answers.length,
      ...fixture.answers.filter((answer) => !answer.data.startsWith(GET_VOTE)),
      ...votes.map((answer) => ({ ...answer, block: BigInt(HEAD) })),
    );
    expect(ok(await fixture.session.readNotifications(100, JUROR)).rows.map(summary)).toMatchObject([
      { kind: "draw", voting: "missed", unchecked: false },
    ]);
    expect(storedKeys(fixture.storage, "final")).toEqual([]);
  });

  it("a verdict the block below the head margin also shows is kept: the done row leaves the cache, the missed one stays final", async () => {
    const done = dispute(99n, [seats(JUROR, 1, { voted: true, choice: 1n })]);
    const missed = dispute(100n, [seats(JUROR, 1)], 3);
    const { session, storage, calls } = setup(
      { logs: [...drawsOf(done, 0, JUROR, BOUND + 10), ...drawsOf(missed, 0, JUROR, BOUND + 20)] },
      [done, missed],
    );
    ok(await session.readNotifications(100, JUROR));
    expect(storedKeys(storage, "part").map((key) => key.split("/").at(-2))).toEqual(["draw-100-0"]);
    expect(storedKeys(storage, "final")).toHaveLength(1);
    const blocks = calls.filter((call) => call.data?.startsWith(GET_DISPUTE)).map((call) => call.block);
    expect(new Set(blocks)).toEqual(new Set([`0x${HEAD.toString(16)}`, `0x${SAFE.toString(16)}`]));
  });
});

describe("scan bounds (D-46)", () => {
  it("first visit: rows older than 7 days at that moment are not shown; the window's first block is", async () => {
    const { session, getLogs, storage } = setup({ logs: [shift(BOUND - 1), shift(BOUND), shift(HEAD)] });
    const rows = ok(await session.readNotifications(100, JUROR)).rows;
    expect(rows.map((row) => row.blockNumber)).toEqual([HEAD, BOUND]);
    // The page reads from the window's first block; only the account's earlier Draw logs are read below it.
    for (const call of getLogs)
      expect(call.fromBlock === BOUND || (call.topics[0] === TOPICS.Draw && call.toBlock === BOUND - 1)).toBe(true);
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

  it("stores the first visit's head time once the head is read, so a load that fails after it keeps it", async () => {
    let failing = true;
    const key = `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`;
    const { session, storage, spec } = setup({
      logs: [shift(BOUND - 1000), shift(BOUND + 1000)],
      override: (method, params) => {
        if (failing && method === "eth_getBlockByNumber" && params[0] !== "latest")
          throw Object.assign(new Error("internal error"), { code: -32603 });
      },
    });
    expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "rpc", rows: [] });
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
    // The head, then one header for the new row's block.
    expect(later.count("eth_getBlockByNumber")).toBe(2);
  });

  it("a head older than a stored first visit's window reads no log and stores no first block, so a later load finds it", async () => {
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

  it("never reads before the deploy block", async () => {
    const { config, storage, clock } = setup({ logs: [] });
    const deployed = { ...config, klerosLiquidBlockNumbers: { 100: HEAD - 10 } };
    const fixture = notificationChain({ latest: HEAD, logs: [shift(HEAD - 20), shift(HEAD - 5)] });
    const session = createNotificationSession({ ...deployed, transport: fixture.config.transport }, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([HEAD - 5]);
    expect(fixture.getLogs.every((call) => call.fromBlock >= HEAD - 10)).toBe(true);
  });
});

describe("budget (one per load)", () => {
  it("a spent budget ends the page early with the rows found so far; the next loads continue from there, never needing Mark all", async () => {
    // A stored first block 60,000 blocks back on a provider answering 100 blocks at a time: 600 windows per kind.
    const logs = [shift(HEAD - 1000), shift(HEAD - 30_000), shift(HEAD - 59_000)];
    const { session, storage, getLogs, calls } = setup({ logs, maxRange: 100 });
    storage.setItem(
      `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`,
      JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 59_999 }),
    );
    const first = await session.readNotifications(100, JUROR);
    expect(first).toMatchObject({ status: "error", kind: "budget" });
    const found = first.status === "error" && first.kind === "budget" ? first.rows.map((row) => row.blockNumber) : [];
    expect(found).toContain(HEAD - 1000);
    expect(found).not.toContain(HEAD - 59_000);
    expect(calls.length).toBeLessThanOrEqual(1500);
    expect(storedKeys(storage, "part")).toHaveLength(found.length);
    const recorded = scannedOf(storage, "payout");
    getLogs.length = 0;
    let result: NotificationsResult = first;
    for (let load = 0; load < 6 && result.status !== "ok"; load++) result = await session.readNotifications(100, JUROR);
    expect(ok(result).rows.map((row) => row.blockNumber)).toEqual([HEAD - 1000, HEAD - 30_000, HEAD - 59_000]);
    // The payout blocks the first load recorded are not read again.
    const payoutReads = getLogs.filter((call) => call.topics[0] === TOPICS.TokenAndETHShift);
    for (const [from, to] of recorded)
      expect(payoutReads.some((call) => call.fromBlock >= (from as number) && call.toBlock <= (to as number))).toBe(
        false,
      );
  });

  it("draw rows checked before the budget ran out leave the cache, so the next loads finish the rest", async () => {
    // 505 cached draw rows of their own disputes, every seat voted: six requests each, at the head and below it.
    const models = Array.from({ length: 505 }, (_, i) =>
      dispute(BigInt(1000 + i), [seats(JUROR, 1, { voted: true, choice: 1n })]),
    );
    const { config, clock } = setup({ logs: [] }, models);
    const storage = memoryStorage(cachedDrawRows(models));
    const session = createNotificationSession(config, { storage, clock });
    const ends: string[] = [];
    for (let load = 0; load < 5 && ends.at(-1) !== "ok"; load++) {
      const result = await session.readNotifications(100, JUROR, { filter: "draw" });
      ends.push(result.status === "error" ? result.kind : result.status);
    }
    expect(ends[0]).toBe("budget");
    expect(ends.at(-1)).toBe("ok");
    expect(storedKeys(storage, "part")).toEqual([]);
  });

  it("checks the newest draw rows first: a load the budget ends has checked the newest ones", async () => {
    // The same 505 rows, stored oldest first.
    const models = Array.from({ length: 505 }, (_, i) =>
      dispute(BigInt(1000 + i), [seats(JUROR, 1, { voted: true, choice: 1n })]),
    );
    const { config, clock } = setup({ logs: [] }, models);
    const storage = memoryStorage(cachedDrawRows(models));
    const session = createNotificationSession(config, { storage, clock });
    expect(await session.readNotifications(100, JUROR, { filter: "draw" })).toMatchObject({
      status: "error",
      kind: "budget",
    });
    const left = new Set(storedKeys(storage, "part"));
    const blocks = models.map((_, i) => BOUND + 10 + i);
    const checked = blocks.filter((block) => ![...left].some((key) => key.endsWith(`/${block}-${block}`)));
    const unchecked = blocks.filter((block) => !checked.includes(block));
    expect(checked.length).toBeGreaterThan(0);
    expect(unchecked.length).toBeGreaterThan(0);
    expect(Math.max(...unchecked)).toBeLessThan(Math.min(...checked));
  });

  it("an error lists every row the load found, also below blocks another kind could not read", async () => {
    const model = dispute(9n, [seats(JUROR, 1)]);
    const { session } = setup(
      {
        logs: [...drawsOf(model, 0, JUROR, BOUND + 10), shift(BOUND + 20)],
        override: (method, params) => {
          const [filter] = params as [{ topics?: readonly string[] }?];
          if (method === "eth_getLogs" && filter?.topics?.[0] === TOPICS.TokenAndETHShift)
            throw Object.assign(new Error("internal error"), { code: -32603 });
        },
      },
      [model],
    );
    const result = await session.readNotifications(100, JUROR);
    expect(result).toMatchObject({ status: "error", kind: "rpc" });
    expect(result.status === "error" && result.kind === "rpc" ? result.rows.map((row) => row.kind) : []).toEqual([
      "draw",
    ]);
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

  it("counts the chain fact reads against the budget, 10 getVote reads a request: 1,500 pass, one more is budget", async () => {
    // One drawn dispute in a window of 110,000 blocks from the deploy block on a provider answering 100 at a time
    // (about 1,100 log requests); the account's seats of its round, within NOTIFICATION_SEAT_LIMIT, in a round too
    // large to read whole, set the getVote requests.
    const load = async (seatCount: number) => {
      const model = {
        ...dispute(220n, []),
        rounds: [{ seats: seats(JUROR, seatCount), length: BigInt(NOTIFICATION_SEAT_LIMIT) }],
      };
      const fixture = setup(
        {
          logs: drawsOf(model, 0, JUROR, HEAD - 100),
          maxRange: 100,
          withTimestamps: true,
          deploy: HEAD - 110_000,
        },
        [model],
      );
      fixture.storage.setItem(
        `${NOTIFICATION_KEY_PREFIX}/first-visit/100/${JUROR}`,
        JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 110_000 }),
      );
      const result = await fixture.session.readNotifications(100, JUROR, { filter: "draw" });
      return { result, requests: fixture.calls.length };
    };
    const small = await load(10);
    expect(small.result.status).toBe("ok");
    // Everything but the one getVote request of 10 seats.
    const rest = small.requests - 1;
    const seatsAtBudget = (1500 - rest) * 10;
    expect(seatsAtBudget + 1).toBeLessThanOrEqual(NOTIFICATION_SEAT_LIMIT);
    const full = await load(seatsAtBudget);
    expect(full.result.status).toBe("ok");
    expect(full.requests).toBe(1500);
    const over = await load(seatsAtBudget + 1);
    expect(over.result).toMatchObject({ status: "error", kind: "budget" });
    expect(over.requests).toBeLessThanOrEqual(1500);
  });

  it("a dispute of other accounts' seats costs a load only the account's own seats: getVote of those, never of the round's other seats", async () => {
    // Three executed disputes, each a round of 3,800 seats whose last one is the account's, voted.
    const models = [100n, 101n, 102n].map((disputeId) =>
      dispute(disputeId, [[...seats(OTHER, 3799), ...seats(JUROR, 1, { voted: true, choice: 1n })]], 4),
    );
    const logs = models.flatMap((model, i) => drawsOf(model, 0, JUROR, HEAD - 1000 - i));
    const { session, spec, calls } = setup({ logs }, models);
    for (let load = 0; load < 2; load++) expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
    // At the head and below the head margin, once: the done rows leave the cache.
    for (const model of models) expect(voteReads(calls, model.disputeId)).toBe(2);
    spec.logs.push(shift(HEAD + 250));
    spec.latest = HEAD + 300;
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.kind)).toEqual(["payout"]);
  });

  it("a round too large to read whole: until the account's Draw logs are read back to the deploy block, a round whose known seats are voted stays listed as unchecked and keeps its part; a seat found below then counts", async () => {
    // Seat 0 not voted, far below the window; seat 1 voted; the round's other seats are not read. On a provider
    // answering 1,000 blocks at a time the seats backfill takes several loads.
    const model: DisputeModel = {
      ...dispute(47n, []),
      rounds: [
        {
          seats: [{ account: JUROR }, { account: JUROR, voted: true, choice: 1n }],
          length: BigInt(NOTIFICATION_SEAT_LIMIT),
        },
      ],
    };
    const logs = [
      drawLog({ juror: JUROR, disputeId: 47n, round: 0n, voteId: 0n, block: 1000 }),
      drawLog({ juror: JUROR, disputeId: 47n, round: 0n, voteId: 1n, block: HEAD - 2000 }),
    ];
    const { session, storage } = setup({ logs, maxRange: 1000 }, [model]);
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 5000 }));
    const listed = (unchecked: boolean) => [
      { kind: "draw", disputeId: 47n, blockNumber: HEAD - 2000, round: 0n, seats: 1, voting: "open", unchecked },
    ];
    let result = ok(await session.readNotifications(100, JUROR, { filter: "draw" }));
    expect(result.rows.map(summary)).toEqual(listed(true));
    expect(storedKeys(storage, "part")).toHaveLength(1);
    expect(storedKeys(storage, "final")).toEqual([]);
    for (let load = 0; load < 10 && result.unchecked; load++)
      result = ok(await session.readNotifications(100, JUROR, { filter: "draw" }));
    expect(result.rows.map(summary)).toEqual(listed(false));
  });

  it("a round read whole counts the account's seat below the window in the first load: its row is open and checked", async () => {
    // The same seats in a round of two: getVote of both, whatever the Draw logs read so far.
    const model = dispute(49n, [[{ account: JUROR }, { account: JUROR, voted: true, choice: 1n }]], 2);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 49n, round: 0n, voteId: 0n, block: 1000 }),
      drawLog({ juror: JUROR, disputeId: 49n, round: 0n, voteId: 1n, block: HEAD - 2000 }),
    ];
    const { session, storage } = setup({ logs, maxRange: 1000 }, [model]);
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 5000 }));
    const result = ok(await session.readNotifications(100, JUROR, { filter: "draw" }));
    expect(result.rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 49n, blockNumber: HEAD - 2000, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
    expect(result.unchecked).toBe(false);
  });

  it("a round read whole whose seats of the account are all voted is done in the first load on a provider that limits the range, with the deploy block far below: off every view and out of the cache", async () => {
    // 10,000 blocks of window and 390,000 below it on a provider answering 200 at a time: the account's Draw logs
    // below take many loads.
    const model = dispute(300n, [[{ account: JUROR, voted: true, choice: 1n }, ...seats(OTHER, 2)]]);
    for (const filter of ["all", "draw", "to-vote"] as const) {
      const { session, storage } = setup({ logs: drawsOf(model, 0, JUROR, HEAD - 5000), maxRange: 200, deploy: 1 }, [
        model,
      ]);
      storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 10_000 }));
      const result = ok(await session.readNotifications(100, JUROR, { filter }));
      expect(result.rows).toEqual([]);
      expect(result.unchecked).toBe(false);
      expect(storedKeys(storage, "part")).toEqual([]);
    }
  });

  it("the draw views read no Draw log below the page for a round read whole: a provider that fails old ranges still ends them ok, the row open and checked", async () => {
    const model = dispute(301n, [[{ account: JUROR }, ...seats(OTHER, 2)]]);
    const from = HEAD - 10_000;
    for (const filter of ["draw", "to-vote"] as const) {
      const { session, storage } = setup(
        {
          logs: drawsOf(model, 0, JUROR, HEAD - 5000),
          deploy: 1,
          override: (method, params) => {
            const [query] = params as [{ fromBlock?: string }?];
            if (method === "eth_getLogs" && Number(query?.fromBlock) < from)
              throw Object.assign(new Error("history not available"), { code: -32603 });
          },
        },
        [model],
      );
      storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: from }));
      expect(ok(await session.readNotifications(100, JUROR, { filter })).rows.map(summary)).toEqual([
        {
          kind: "draw",
          disputeId: 301n,
          blockNumber: HEAD - 5000,
          round: 0n,
          seats: 1,
          voting: "open",
          unchecked: false,
        },
      ]);
    }
  });

  it("eight disputes of rounds read whole at the bound, every seat of the account voted, leave the cache in one load with room in its budget", async () => {
    // 512 seats each, the account's first one voted: getVote of all of them, at the head and below the head margin.
    const models = Array.from({ length: 8 }, (_, i) =>
      dispute(BigInt(700 + i), [[{ account: JUROR, voted: true, choice: 1n }, ...seats(OTHER, 511)]]),
    );
    const { config, clock, calls } = setup({ logs: [] }, models);
    const storage = memoryStorage(cachedDrawRows(models));
    const session = createNotificationSession(config, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR, { filter: "draw" })).rows).toEqual([]);
    for (const model of models) expect(voteReads(calls, model.disputeId)).toBe(2 * 512);
    expect(calls.length).toBeLessThan(1000);
    expect(storedKeys(storage, "part")).toEqual([]);
  });

  it("reads a dispute's seats at most 4 getVote requests at a time", async () => {
    const model = dispute(710n, [[{ account: JUROR }, ...seats(OTHER, 511)]]);
    const { config, clock } = setup({ logs: [] }, [model]);
    let open = 0;
    let most = 0;
    const base = config.transport as NonNullable<CourtConfig["transport"]>;
    const watched: CourtConfig = {
      ...config,
      transport: (url, chainId) => {
        const make = base(url, chainId);
        return (options) => {
          const transport = make(options);
          const request: typeof transport.request = async (args) => {
            const [call] = (args.params ?? []) as [{ to?: string }?];
            const counted = args.method === "eth_call" && call?.to?.toLowerCase() === MULTICALL3;
            if (counted) most = Math.max(most, ++open);
            try {
              return await transport.request(args);
            } finally {
              if (counted) open--;
            }
          };
          return { ...transport, request };
        };
      },
    };
    const storage = memoryStorage(cachedDrawRows([model]));
    const session = createNotificationSession(watched, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR, { filter: "draw" })).rows.map(summary)).toMatchObject([
      { disputeId: 710n, voting: "open", unchecked: false },
    ]);
    expect(most).toBe(4);
  });

  it("a seat of the round found after its chain facts were read in the same load is checked too: a voted seat never hides an older one not voted", async () => {
    // Seat 1 voted in the newest blocks; seat 0, not voted, 50,000 blocks lower, past what the seats backfill reads in
    // one load on a provider answering 100 blocks at a time.
    const model = dispute(48n, [[{ account: JUROR }, { account: JUROR, voted: true, choice: 1n }]], 2);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 48n, round: 0n, voteId: 0n, block: HEAD - 50_000 }),
      drawLog({ juror: JUROR, disputeId: 48n, round: 0n, voteId: 1n, block: HEAD - 50 }),
    ];
    const { session, storage } = setup({ logs, maxRange: 100, withTimestamps: true, deploy: HEAD - 60_000 }, [model]);
    storage.setItem(FIRST_VISIT_KEY, JSON.stringify({ at: NOW_MS, fromBlock: HEAD - 60_000 }));
    expect(ok(await session.readNotifications(100, JUROR, { filter: "draw" })).rows.map(summary)).toEqual([
      {
        kind: "draw",
        disputeId: 48n,
        blockNumber: HEAD - 50_000,
        round: 0n,
        seats: 2,
        voting: "open",
        unchecked: false,
      },
    ]);
  });

  it("a load reads the newest blocks before any chain fact: one the budget ends while checking cached draw rows lists a new draw", async () => {
    const models = Array.from({ length: 505 }, (_, i) =>
      dispute(BigInt(1000 + i), [seats(JUROR, 1, { voted: true, choice: 1n })]),
    );
    const fresh = dispute(9999n, [seats(JUROR, 1)]);
    const { config, clock } = setup({ logs: drawsOf(fresh, 0, JUROR, HEAD - 10) }, [...models, fresh]);
    const storage = memoryStorage(cachedDrawRows(models));
    const result = await createNotificationSession(config, { storage, clock }).readNotifications(100, JUROR, {
      filter: "draw",
    });
    expect(result).toMatchObject({ status: "error", kind: "budget" });
    expect(result.status === "error" && result.kind === "budget" ? result.rows[0]?.disputeId : undefined).toBe(9999n);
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
    // Three log reads of 10.5 s each: the chain facts of the draw would start past the 30 s.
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

  it("a log without its transaction index, or whose data does not decode, is inconsistent", async () => {
    for (const log of [
      { ...shift(BOUND + 10), transactionIndex: undefined },
      { ...shift(BOUND + 10), data: "0x1234" },
    ]) {
      const { session } = setup({ logs: [log] });
      expect(await session.readNotifications(100, JUROR)).toMatchObject({ status: "error", kind: "inconsistent" });
    }
  });
});

describe("cancel and account switch", () => {
  it("a cancel mid-load ends the read at once and sends no further request", async () => {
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

  for (const disputes of [8, 10])
    it(`a cancel while the chain facts of ${disputes} disputes are read starts no further dispute and writes nothing`, async () => {
      // Disputes in their appeal period: their rows would be kept as final.
      const models = Array.from({ length: disputes }, (_, i) => dispute(BigInt(100 + i), [seats(JUROR, 1)], 3));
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
      const storage = memoryStorage();
      const session = createNotificationSession(watched, { storage, clock: fakeClock(NOW_MS) });
      expect((await session.readNotifications(100, JUROR, { signal: stop.signal })).status).toBe("cancelled");
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The chain facts go 8 disputes at a time: the first batch was under way, a second never starts.
      expect(disputeReads(calls)).toBe(8);
      expect(calls.filter((call) => call.inner !== undefined)).toHaveLength(8);
      expect(storedKeys(storage, "final")).toEqual([]);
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
    const { session } = setup({
      logs: [shift(HEAD), shiftLog({ juror: OTHER, disputeId: 51n, tokens: 2n, eth: 0n, block: HEAD, logIndex: 1 })],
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
    expect(ok(await again).rows.map((row) => row.disputeId)).toEqual([BigInt(HEAD)]);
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
        rows: [],
      });
  });
});

describe("marks (D-45, D-46)", () => {
  it("mark one: the row leaves the list, under the account's chain-and-address key; another account's rows stay", async () => {
    const { session, storage } = setup({ logs: [shift(BOUND + 1), shift(BOUND + 2), shift(BOUND + 3, OTHER)] });
    const [newest] = ok(await session.readNotifications(100, JUROR)).rows;
    expect(session.markRead(newest as NotificationRow)).toEqual({ status: "ok" });
    expect(storedKeys(storage, "read")).toEqual([
      `${NOTIFICATION_KEY_PREFIX}/read/100/${JUROR}/payout-${BOUND + 2}-0/${BOUND + 2}`,
    ]);
    expect(storedKeys(storage, "part").some((key) => key.includes(`/payout-${BOUND + 2}-0/`))).toBe(false);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([BOUND + 1]);
    expect(ok(await session.readNotifications(100, OTHER)).rows.map((row) => row.blockNumber)).toEqual([BOUND + 3]);
  });

  it("an opened draw row stays read when Load older finds an earlier seat of its round", async () => {
    // Seats of one round drawn days apart; the newer one is the 20th row, so the page stops above the older.
    const model = dispute(80n, [seats(JUROR, 2)], 0);
    const payouts = Array.from({ length: 19 }, (_, i) => shift(SAFE - 10 * i));
    const logs = [
      drawLog({ juror: JUROR, disputeId: 80n, round: 0n, voteId: 0n, block: BOUND + 100 }),
      drawLog({ juror: JUROR, disputeId: 80n, round: 0n, voteId: 1n, block: SAFE - 500 }),
      ...payouts,
    ];
    const { session } = setup({ logs, maxRange: 1000, deploy: BOUND }, [model]);
    const first = ok(await session.readNotifications(100, JUROR));
    const draw = first.rows.find((row) => row.kind === "draw") as NotificationRow;
    expect(draw.blockNumber).toBe(SAFE - 500);
    expect(session.markRead(draw)).toEqual({ status: "ok" });
    const all = ok(await session.readNotifications(100, JUROR, { pages: 5 }));
    expect(all.more).toBe(false);
    expect(all.rows.filter((row) => row.kind === "draw")).toEqual([]);
  });

  it("mark all: every row at or below the head is read, older pages not loaded yet included, and later loads read from the block after its head margin", async () => {
    const blocks = Array.from({ length: 25 }, (_, i) => SAFE - 100 * i);
    const { session, spec, getLogs } = setup({
      logs: blocks.map((block) => shift(block)),
      maxRange: 1000,
      deploy: BOUND,
    });
    const result = ok(await session.readNotifications(100, JUROR, { filter: "all" }));
    expect(result.unreadExact).toBe(false);
    expect(session.markAllRead(result)).toEqual({ status: "ok" });
    spec.latest = HEAD + 100;
    spec.logs.push(shift(HEAD + 50));
    getLogs.length = 0;
    const next = ok(await session.readNotifications(100, JUROR, { pages: 3 }));
    expect(next.rows.map((row) => row.blockNumber)).toEqual([HEAD + 50]);
    expect(next).toMatchObject({ more: false, unread: 1, unreadExact: true });
    // Nothing below the marked head's margin is read; every kind reads that margin again.
    expect(Math.min(...getLogs.map((call) => call.fromBlock))).toBe(SAFE + 1);
    for (const topic of Object.values(TOPICS))
      expect(getLogs.some((call) => call.topics[0] === topic && call.fromBlock === SAFE + 1)).toBe(true);
  });

  it("mark all needs an ok load of every kind: every error result and a filtered list are refused", async () => {
    const { session } = setup({ logs: [shift(BOUND + 1)] });
    const result = ok(await session.readNotifications(100, JUROR));
    const filtered = ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    const named = { chainId: 100, account: JUROR, filter: "all", pages: 1, rows: result.rows } as const;
    for (const refused of [
      ...(["budget", "deadline", "range", "rpc", "inconsistent", "not-configured"] as const).map((kind) => ({
        status: "error",
        kind,
        ...named,
        headBlock: HEAD,
      })),
      { status: "error", kind: "invalid-request" },
      { status: "cancelled", chainId: 100, account: JUROR },
      { status: "superseded", chainId: 100, account: JUROR },
      { ...result, headBlock: -1 },
      filtered,
    ])
      expect(session.markAllRead(refused as NotificationsResult)).toEqual({ status: "error", kind: "invalid-request" });
    const failed = setup({
      logs: [shift(BOUND + 1)],
      override: (method) => {
        if (method === "eth_getLogs") throw Object.assign(new Error("internal error"), { code: -32603 });
      },
    });
    const error = await failed.session.readNotifications(100, JUROR);
    expect(error).toMatchObject({ status: "error", kind: "rpc" });
    expect(failed.session.markAllRead(error)).toEqual({ status: "error", kind: "invalid-request" });
  });

  it("a draw row covered by mark all stays read when another seat of its round is drawn later", async () => {
    const undrawn = getAddress("0x0000000000000000000000000000000000000000");
    const before = dispute(62n, [[{ account: JUROR }, { account: undrawn }, ...seats(OTHER, 1)]], 0);
    const { session, spec, answers } = setup(
      { logs: [drawLog({ juror: JUROR, disputeId: 62n, round: 0n, voteId: 0n, block: HEAD - 3 })] },
      [before],
    );
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.map((row) => row.kind)).toEqual(["draw"]);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    spec.latest = HEAD + 10;
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 62n, round: 0n, voteId: 1n, block: HEAD + 5 }));
    answers.splice(0, answers.length, ...disputeAnswers(dispute(62n, [[...seats(JUROR, 2), ...seats(OTHER, 1)]], 0)));
    const next = ok(await session.readNotifications(100, JUROR));
    expect(next.rows).toEqual([]);
    expect(next.unreadExact).toBe(true);
  });

  it("a draw row the cache holds below the page, covered by mark all, stays read when another seat of its round is drawn later", async () => {
    const model = dispute(85n, [seats(JUROR, 2)], 0);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 85n, round: 0n, voteId: 0n, block: BOUND + 100 }),
      ...Array.from({ length: 25 }, (_, i) => shift(BOUND + 200 + 10 * i)),
    ];
    const { session, spec, storage } = setup({ logs }, [model]);
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.filter((row) => row.kind === "draw")).toEqual([]);
    expect(storedKeys(storage, "part").filter((key) => key.includes("/draw-85-0/"))).toHaveLength(1);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    spec.latest = HEAD + 10;
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 85n, round: 0n, voteId: 1n, block: HEAD + 5 }));
    expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
  });

  it("a round no load had shown or cached when mark all ran shows its seat drawn after it as a new row", async () => {
    // Its first seat lies below a whole-range answer of 25 newer draws, of which the load takes in one page.
    const model = dispute(85n, [seats(JUROR, 2)], 0);
    const others = Array.from({ length: 25 }, (_, i) => dispute(BigInt(500 + i), [seats(JUROR, 1)], 0));
    const logs = [
      drawLog({ juror: JUROR, disputeId: 85n, round: 0n, voteId: 0n, block: BOUND + 10 }),
      ...others.flatMap((other, i) => drawsOf(other, 0, JUROR, BOUND + 100 + 10 * i)),
    ];
    const { session, spec, storage } = setup({ logs }, [model, ...others]);
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.some((row) => row.disputeId === 85n)).toBe(false);
    expect(storedKeys(storage, "part").some((key) => key.includes("/draw-85-0/"))).toBe(false);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    spec.latest = HEAD + 10;
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 85n, round: 0n, voteId: 1n, block: HEAD + 5 }));
    const next = ok(await session.readNotifications(100, JUROR));
    expect(next.rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 85n, blockNumber: HEAD + 5, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
  });

  it("a round no load had shown or cached when mark all ran stays a new row when still to vote on finds its seat below the mark afterwards", async () => {
    const model = dispute(87n, [seats(JUROR, 2)], 0);
    const payouts = Array.from({ length: 20 }, (_, i) => shift(SAFE - 10 * i));
    const { session, spec } = setup(
      {
        logs: [drawLog({ juror: JUROR, disputeId: 87n, round: 0n, voteId: 0n, block: BOUND + 100 }), ...payouts],
        maxRange: 1000,
        deploy: BOUND,
      },
      [model],
    );
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.some((row) => row.kind === "draw")).toBe(false);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    const toVote = ok(await session.readNotifications(100, JUROR, { filter: "to-vote", pages: 2 }));
    expect(toVote.rows.map((row) => row.disputeId)).toEqual([87n]);
    spec.latest = HEAD + 10;
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 87n, round: 0n, voteId: 1n, block: HEAD + 5 }));
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 87n, blockNumber: HEAD + 5, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
  });

  it("a round drawn in two parts after a mark all is a new row: Load older finds its earlier seat and moves it there", async () => {
    // Mark all at the head; later a round drawn in two parts, the newer part among a page of payouts.
    const model = dispute(85n, [seats(JUROR, 2)], 0);
    const { session, spec } = setup({ logs: [shift(BOUND + 1)], maxRange: 1000, deploy: BOUND }, [model]);
    expect(session.markAllRead(ok(await session.readNotifications(100, JUROR)))).toEqual({ status: "ok" });
    const top = HEAD + 30_000;
    spec.latest = top;
    spec.logs.push(
      drawLog({ juror: JUROR, disputeId: 85n, round: 0n, voteId: 0n, block: HEAD + 5000 }),
      drawLog({ juror: JUROR, disputeId: 85n, round: 0n, voteId: 1n, block: top - 150 }),
      ...Array.from({ length: 20 }, (_, i) => shift(top - 100 - i)),
    );
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first).toMatchObject({ more: true });
    expect(first.rows.filter((row) => row.kind === "draw").map((row) => row.blockNumber)).toEqual([]);
    expect(first.unread).toBeGreaterThanOrEqual(21);
    const rows = ok(await session.readNotifications(100, JUROR, { pages: 2 })).rows;
    expect(rows.filter((row) => row.kind === "draw").map(summary)).toEqual([
      { kind: "draw", disputeId: 85n, blockNumber: HEAD + 5000, round: 0n, seats: 2, voting: "open", unchecked: false },
    ]);
  });

  it("a payout part paid after the mark all head, or after an opened payout row's last part, is a new row", async () => {
    const part = (block: number, logIndex = 0) =>
      shiftLog({ juror: JUROR, disputeId: 90n, tokens: 10n, eth: 1n, block, logIndex, tx: block });
    const { session, spec } = setup({ logs: [part(BOUND + 10)] });
    const first = ok(await session.readNotifications(100, JUROR));
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    spec.latest = HEAD + 100;
    spec.logs.push(part(HEAD + 20));
    const second = ok(await session.readNotifications(100, JUROR));
    expect(second.rows.map(summary)).toEqual([
      { kind: "payout", disputeId: 90n, blockNumber: HEAD + 20, round: 0n, tokenAmount: 10n, ethAmount: 1n },
    ]);
    expect(session.markRead(second.rows[0] as NotificationRow)).toEqual({ status: "ok" });
    expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
    spec.latest = HEAD + 200;
    spec.logs.push(part(HEAD + 150));
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "payout", disputeId: 90n, blockNumber: HEAD + 150, round: 0n, tokenAmount: 10n, ethAmount: 1n },
    ]);
  });

  it("an opened payout row with logs in two blocks stays read: no part of it comes back", async () => {
    const part = (block: number) =>
      shiftLog({ juror: JUROR, disputeId: 2001n, tokens: 10n, eth: 1n, block, tx: block });
    const { session } = setup({ logs: [part(BOUND + 100), part(BOUND + 200)] });
    const [row] = ok(await session.readNotifications(100, JUROR)).rows;
    expect(summary(row as NotificationRow)).toMatchObject({ blockNumber: BOUND + 100, tokenAmount: 20n });
    expect(session.markRead(row as NotificationRow)).toEqual({ status: "ok" });
    expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
  });

  it("an opened payout row reads only the blocks it showed: a part of its round in older blocks not scanned yet is a new row once Load older finds it", async () => {
    // One round paid by two execute calls in adjacent blocks (4 logs, then 20) and 19 newer payouts: the page takes in
    // the newest 20 logs' blocks, so it shows the round's newer call only.
    const paid = BOUND + 5000;
    const part = (block: number, logIndex: number, tx: number) =>
      shiftLog({ juror: JUROR, disputeId: 2000n, tokens: 10n, eth: 1n, block, logIndex, tx });
    const newer = Array.from({ length: 19 }, (_, i) =>
      shiftLog({
        juror: JUROR,
        disputeId: BigInt(3000 + i),
        tokens: 1n,
        eth: 0n,
        block: paid + 100 + 10 * i,
        tx: 9000 + i,
      }),
    );
    const logs = [
      ...Array.from({ length: 4 }, (_, i) => part(paid, i, 8001)),
      ...Array.from({ length: 20 }, (_, i) => part(paid + 1, i, 8002)),
      ...newer,
    ];
    const { session } = setup({ logs });
    const page = ok(await session.readNotifications(100, JUROR));
    const row = page.rows.find((r) => r.disputeId === 2000n) as NotificationRow;
    expect(summary(row)).toMatchObject({ blockNumber: paid + 1, tokenAmount: 200n, ethAmount: 20n });
    expect(session.markRead(row)).toEqual({ status: "ok" });
    const older = ok(await session.readNotifications(100, JUROR, { pages: 3 }));
    expect(older.rows.filter((r) => r.disputeId === 2000n).map(summary)).toEqual([
      { kind: "payout", disputeId: 2000n, blockNumber: paid, round: 0n, tokenAmount: 40n, ethAmount: 4n },
    ]);
  });

  it("an opened payout row reads only the blocks of the logs it showed: a part of its round paid in a block between them, not scanned yet, is a new row once Load older finds it", async () => {
    // One round paid 1, 2 and 4 in three blocks. The first visit finds the first payment; before the next, 20 other
    // payouts above the second payment fill the page of a provider answering 10,000 blocks a request, so the second
    // payment stays in blocks not scanned yet while the row shows the first and the third.
    const pay = (disputeId: bigint, tokens: bigint, block: number) =>
      shiftLog({ juror: JUROR, disputeId, tokens, eth: 0n, block, tx: block });
    const [first, middle, last] = [HEAD - 200, HEAD + 1000, HEAD + 30_000];
    const { session, spec } = setup({ logs: [pay(2000n, 1n, first)], maxRange: 10_000 });
    ok(await session.readNotifications(100, JUROR));
    spec.logs.push(pay(2000n, 2n, middle), pay(2000n, 4n, last));
    for (let i = 0; i < 20; i++) spec.logs.push(pay(BigInt(3000 + i), 10n, HEAD + 25_000 + 10 * i));
    spec.latest = HEAD + 30_100;
    let page = ok(await session.readNotifications(100, JUROR));
    expect(page.rows.some((row) => row.disputeId === 2000n)).toBe(false);
    expect(session.markRead(page.rows[0] as NotificationRow)).toEqual({ status: "ok" });
    page = ok(await session.readNotifications(100, JUROR));
    const row = page.rows.find((r) => r.disputeId === 2000n) as NotificationRow;
    expect(summary(row)).toMatchObject({ blockNumber: first, tokenAmount: 5n });
    expect(session.markRead(row)).toEqual({ status: "ok" });
    const older = ok(await session.readNotifications(100, JUROR, { pages: 2 }));
    expect(older.rows.filter((r) => r.disputeId === 2000n).map(summary)).toEqual([
      { kind: "payout", disputeId: 2000n, blockNumber: middle, round: 0n, tokenAmount: 2n, ethAmount: 0n },
    ]);
  });

  it("a mark whose write the store refuses answers storage-write-failed and marks nothing: the row stays unread", async () => {
    const { config, clock } = setup({ logs: [shift(BOUND + 1)] });
    let full = false;
    const storage = refusing((key) => full && key.startsWith(`${NOTIFICATION_KEY_PREFIX}/read`));
    const session = createNotificationSession(config, { storage, clock });
    const result = ok(await session.readNotifications(100, JUROR));
    full = true;
    expect(session.markAllRead(result)).toEqual({ status: "error", kind: "storage-write-failed" });
    expect(session.markRead(result.rows[0] as NotificationRow)).toEqual({
      status: "error",
      kind: "storage-write-failed",
    });
    full = false;
    expect(ok(await session.readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([BOUND + 1]);
  });

  it("a mark whose later record the store refuses answers storage-write-failed and leaves nothing marked", async () => {
    // Mark all with a read record for the draw round it shows; opening a payout row of two blocks apart.
    const model = dispute(9n, [seats(JUROR, 1)]);
    const part = (block: number) => shiftLog({ juror: JUROR, disputeId: 90n, tokens: 10n, eth: 0n, block, tx: block });
    const { config, clock } = setup(
      { logs: [...drawsOf(model, 0, JUROR, BOUND + 10), part(BOUND + 100), part(BOUND + 200)] },
      [model],
    );
    let refuse: (key: string) => boolean = () => false;
    const storage = refusing((key) => refuse(key));
    const session = createNotificationSession(config, { storage, clock });
    const listed = async () =>
      ok(await session.readNotifications(100, JUROR)).rows.map((row) => [row.kind, row.blockNumber]);
    const result = ok(await session.readNotifications(100, JUROR));
    refuse = (key) => key.startsWith(`${NOTIFICATION_KEY_PREFIX}/read/`);
    expect(session.markAllRead(result)).toEqual({ status: "error", kind: "storage-write-failed" });
    refuse = () => false;
    expect(storedKeys(storage, "read-all")).toEqual([]);
    expect(await listed()).toEqual([
      ["payout", BOUND + 100],
      ["draw", BOUND + 10],
    ]);
    refuse = (key) => key.startsWith(`${NOTIFICATION_KEY_PREFIX}/read/`) && key.endsWith(`/${BOUND + 200}`);
    const payout = result.rows.find((row) => row.kind === "payout") as NotificationRow;
    expect(session.markRead(payout)).toEqual({ status: "error", kind: "storage-write-failed" });
    refuse = () => false;
    expect(storedKeys(storage, "read")).toEqual([]);
    expect(ok(await session.readNotifications(100, JUROR, { filter: "payout" })).rows.map(summary)).toEqual([
      { kind: "payout", disputeId: 90n, blockNumber: BOUND + 100, round: 0n, tokenAmount: 20n, ethAmount: 0n },
    ]);
  });

  it("mark all keeps the head margin read again: a draw of the marked head's newest blocks its load did not get is a new row, the rows it showed stay read", async () => {
    // The marked load's log answer lagged its head: the draw two blocks below it came in later.
    const model = dispute(88n, [[{ account: JUROR }, ...seats(OTHER, 2)]], 0);
    const appealed = dispute(6n, [seats(JUROR, 1), seats(OTHER, 3)], 0);
    const shown = [
      ...drawsOf(appealed, 0, JUROR, BOUND + 10),
      shiftLog({ juror: JUROR, disputeId: 5n, tokens: 1n, eth: 0n, block: HEAD - 10, tx: 1 }),
      appealLog({ disputeId: 6n, block: HEAD - 5 }),
    ];
    const { session, spec, tab } = setup({ logs: shown }, [model, appealed]);
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.map((row) => [row.kind, row.blockNumber])).toEqual([
      ["appeal", HEAD - 5],
      ["payout", HEAD - 10],
      ["draw", BOUND + 10],
    ]);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    spec.logs.push(...drawsOf(model, 0, JUROR, HEAD - 2));
    spec.latest = HEAD + 100;
    expect(ok(await tab().readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 88n, blockNumber: HEAD - 2, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
    expect(
      ok(await tab().readNotifications(100, JUROR, { filter: "to-vote" })).rows.map((row) => row.disputeId),
    ).toEqual([88n]);
  });

  it("a draw or payout round with logs before the first visit's window shows its part in the window", async () => {
    const model = dispute(91n, [seats(JUROR, 2)], 0);
    const logs = [
      drawLog({ juror: JUROR, disputeId: 91n, round: 0n, voteId: 0n, block: BOUND - 10 }),
      drawLog({ juror: JUROR, disputeId: 91n, round: 0n, voteId: 1n, block: BOUND + 10 }),
      shiftLog({ juror: JUROR, disputeId: 92n, tokens: 3n, eth: 0n, block: BOUND - 5 }),
      shiftLog({ juror: JUROR, disputeId: 92n, tokens: 4n, eth: 0n, block: BOUND + 5 }),
    ];
    const { session } = setup({ logs }, [model]);
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 91n, blockNumber: BOUND + 10, round: 0n, seats: 1, voting: "open", unchecked: false },
      { kind: "payout", disputeId: 92n, blockNumber: BOUND + 5, round: 0n, tokenAmount: 4n, ethAmount: 0n },
    ]);
  });

  it("two tabs marking at once keep both marks", async () => {
    const { storage, tab } = setup({ logs: [shift(BOUND + 1), shift(BOUND + 2)] });
    const tabA = tab();
    const tabB = tab();
    const rowsA = ok(await tabA.readNotifications(100, JUROR)).rows;
    const rowsB = ok(await tabB.readNotifications(100, JUROR)).rows;
    tabA.markRead(rowsA[0] as NotificationRow);
    tabB.markRead(rowsB[1] as NotificationRow);
    expect(storedKeys(storage, "read")).toHaveLength(2);
    expect(ok(await tab().readNotifications(100, JUROR)).rows).toEqual([]);
  });

  it("two tabs marking all at once never lower the mark: the higher head counts", async () => {
    for (const order of [
      ["high", "low"],
      ["low", "high"],
    ]) {
      const { storage, spec, tab } = setup({ logs: [shift(HEAD - 5), shift(HEAD + 5)], latest: HEAD });
      const tabA = tab();
      const low = ok(await tabA.readNotifications(100, JUROR));
      spec.latest = HEAD + 10;
      const tabB = tab();
      const high = ok(await tabB.readNotifications(100, JUROR));
      for (const which of order) (which === "high" ? tabB : tabA).markAllRead(which === "high" ? high : low);
      expect(storedKeys(storage, "read-all")).toEqual([
        `${NOTIFICATION_KEY_PREFIX}/read-all/100/${JUROR}/${HEAD + 10}`,
      ]);
      spec.logs.push(shift(HEAD + 20));
      spec.latest = HEAD + 30;
      expect(ok(await tab().readNotifications(100, JUROR)).rows.map((row) => row.blockNumber)).toEqual([HEAD + 20]);
    }
  });

  it("a tab that marks all mid-load of another counts at that load's end", async () => {
    const tabs: { b?: ReturnType<typeof createNotificationSession>; head?: NotificationsResult } = {};
    let marked = false;
    const fixture = setup({
      logs: [shift(BOUND + 1)],
      before: (method) => {
        if (method === "eth_getLogs" && !marked && tabs.b !== undefined && tabs.head !== undefined) {
          marked = true;
          tabs.b.markAllRead(tabs.head);
        }
      },
    });
    tabs.b = fixture.tab();
    tabs.head = ok(
      await createNotificationSession(fixture.config, { clock: fixture.clock }).readNotifications(100, JUROR),
    );
    const tabA = fixture.tab();
    expect(ok(await tabA.readNotifications(100, JUROR)).rows).toEqual([]);
    expect(marked).toBe(true);
  });

  it("refuses to mark a value that is not a row", () => {
    const { session } = setup({ logs: [] });
    const row = {
      chainId: 100,
      account: JUROR,
      id: "1-0-0",
      kind: "appeal",
      disputeId: 1n,
    } as unknown as NotificationRow;
    expect(session.markRead({ ...row, id: "../x" })).toEqual({ status: "error", kind: "invalid-request" });
    expect(session.markRead({ ...row, chainId: 5 } as unknown as NotificationRow)).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(session.markRead({ ...row, kind: "draw" } as unknown as NotificationRow)).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(session.markRead({ ...row, kind: "payout", lastBlockNumber: 0 } as unknown as NotificationRow)).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(session.markRead(null as unknown as NotificationRow)).toEqual({ status: "error", kind: "invalid-request" });
    // A round or dispute past uint256 would give a mark no load reads.
    const payout = { ...row, id: `${BOUND + 1}-0-0`, kind: "payout", lastBlockNumber: BOUND + 1, blocks: [BOUND + 1] };
    for (const past of [{ round: 1n << 256n }, { round: 0n, disputeId: 1n << 256n }, { round: -1n }])
      expect(session.markRead({ ...payout, ...past } as unknown as NotificationRow)).toEqual({
        status: "error",
        kind: "invalid-request",
      });
    expect(session.markRead({ ...payout, round: (1n << 256n) - 1n } as unknown as NotificationRow)).toEqual({
      status: "ok",
    });
  });

  it("a round over NOTIFICATION_SEAT_LIMIT seats covered by mark all stays read when a later seat of it is drawn", async () => {
    // Its row cached, then one in the head margin, which only the result holds.
    for (const block of [BOUND + 10, HEAD - 3]) {
      const big: DisputeModel = {
        chainId: 100,
        disputeId: 95n,
        period: 0,
        rounds: [{ seats: seats(JUROR, 2), length: BigInt(NOTIFICATION_SEAT_LIMIT + 1) }],
      };
      const { session, spec } = setup(
        { logs: [drawLog({ juror: JUROR, disputeId: 95n, round: 0n, voteId: 0n, block })] },
        [big],
      );
      const first = ok(await session.readNotifications(100, JUROR));
      expect(first.rows.map(summary)).toMatchObject([{ kind: "draw", unchecked: true }]);
      expect(session.markAllRead(first)).toEqual({ status: "ok" });
      spec.latest = HEAD + 10;
      spec.logs.push(drawLog({ juror: JUROR, disputeId: 95n, round: 0n, voteId: 1n, block: HEAD + 5 }));
      expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
    }
  });

  it("a round with a seat before the first visit's window shows its seat drawn after a mark all as a new row", async () => {
    const model = dispute(96n, [[...seats(JUROR, 2), ...seats(OTHER, 1)]], 0);
    const { session, spec } = setup(
      {
        logs: [drawLog({ juror: JUROR, disputeId: 96n, round: 0n, voteId: 0n, block: BOUND - 10 }), shift(BOUND + 50)],
      },
      [model],
    );
    const first = ok(await session.readNotifications(100, JUROR));
    expect(first.rows.map((row) => row.kind)).toEqual(["payout"]);
    expect(session.markAllRead(first)).toEqual({ status: "ok" });
    spec.latest = HEAD + 10;
    spec.logs.push(drawLog({ juror: JUROR, disputeId: 96n, round: 0n, voteId: 1n, block: HEAD + 5 }));
    expect(ok(await session.readNotifications(100, JUROR)).rows.map(summary)).toEqual([
      { kind: "draw", disputeId: 96n, blockNumber: HEAD + 5, round: 0n, seats: 1, voting: "open", unchecked: false },
    ]);
  });
});

describe("storage bound", () => {
  const prefix = NOTIFICATION_KEY_PREFIX;

  it("keeps at most NOTIFICATION_RECORDS_KEPT records: read records go first, oldest first", async () => {
    const { config, clock } = setup({ logs: [shift(BOUND + 1)] });
    const initial: Record<string, string> = {};
    for (let i = 0; i < NOTIFICATION_RECORDS_KEPT; i++)
      initial[`${prefix}/read/100/${OTHER}/draw-${i}-0/${i + 1}`] = JSON.stringify({ at: i + 1 });
    const storage = memoryStorage(initial);
    const session = createNotificationSession(config, { storage, clock });
    const result = ok(await session.readNotifications(100, JUROR));
    expect(session.markRead(result.rows[0] as NotificationRow)).toEqual({ status: "ok" });
    const keys = [...storage.items.keys()];
    expect(keys.length).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
    expect(keys).toContain(`${prefix}/first-visit/100/${JUROR}`);
    expect(keys).toContain(`${prefix}/read/100/${JUROR}/payout-${BOUND + 1}-0/${BOUND + 1}`);
    expect(keys).not.toContain(`${prefix}/read/100/${OTHER}/draw-0-0/1`);
    expect(keys).toContain(
      `${prefix}/read/100/${OTHER}/draw-${NOTIFICATION_RECORDS_KEPT - 1}-0/${NOTIFICATION_RECORDS_KEPT}`,
    );
  });

  /** First visits of made-up accounts on chain 1: records the bound never removes. */
  const visits = (count: number): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `${prefix}/first-visit/1/${getAddress(`0x${(i + 1).toString(16).padStart(40, "0")}`)}`,
        JSON.stringify({ at: 1 }),
      ]),
    );
  const counted = (storage: ReturnType<typeof memoryStorage>) =>
    storage.items.size - storedKeys(storage, "trimmed").length - storedKeys(storage, "filling").length;

  it("an opened draw row whose part is kept keeps its read record at the bound: it never comes back unread", async () => {
    const model = dispute(49n, [seats(JUROR, 1)], 2);
    const { session, storage } = setup({ logs: drawsOf(model, 0, JUROR, BOUND + 10) }, [model]);
    const [row] = ok(await session.readNotifications(100, JUROR)).rows;
    expect(session.markRead(row as NotificationRow)).toEqual({ status: "ok" });
    // Read records of another account, newer than this one's, take the store past the bound.
    for (let i = 0; i < NOTIFICATION_RECORDS_KEPT; i++)
      storage.setItem(`${prefix}/read/100/${OTHER}/draw-${i}-0/${i + 1}`, JSON.stringify({ at: NOW_MS + 1 + i }));
    for (let load = 0; load < 2; load++) expect(ok(await session.readNotifications(100, JUROR)).rows).toEqual([]);
    expect(storedKeys(storage, "part")).toHaveLength(1);
    expect(counted(storage)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
  });

  it("the oldest rows by block time go first, over chains whose block numbers differ", async () => {
    const { config, clock } = setup({ logs: [] });
    const part = (chainId: number, block: number, time: number) => [
      `${prefix}/part/${chainId}/${OTHER}/payout-${block}-0/${block}-${block}`,
      JSON.stringify({ at: 1, logs: [[`${block}-0-0`, "1", "0", time]] }),
    ];
    const older = part(100, 48_000_000, 1_000);
    const newer = part(1, 26_000_000, 2_000);
    // This account's first visit takes the store one record past the bound; its scanned range goes before a row.
    const storage = memoryStorage({
      ...Object.fromEntries([older, newer]),
      ...visits(NOTIFICATION_RECORDS_KEPT - 2),
    });
    const session = createNotificationSession(config, { storage, clock });
    ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(storage.getItem(older[0] as string)).toBeNull();
    expect(storage.getItem(newer[0] as string)).not.toBeNull();
    expect(counted(storage)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
  });

  it("scanned ranges and seats go before unread rows, and the store stays within the bound", async () => {
    const { config, clock } = setup({ logs: [] });
    const seatRecords: Record<string, string> = {};
    for (let i = 0; i < NOTIFICATION_RECORDS_KEPT; i++)
      seatRecords[`${prefix}/seat/100/${LATE}/${i}/${i + 1}-${i + 1}`] = JSON.stringify({
        at: 1,
        logs: [[`${i + 1}-0-0`, "0", "0"]],
      });
    const full = memoryStorage(seatRecords);
    ok(
      await createNotificationSession(config, { storage: full, clock }).readNotifications(100, JUROR, {
        filter: "payout",
      }),
    );
    expect(counted(full)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
    // Another account's 2,047 disjoint scanned ranges and a third account's one unread row.
    const row = `${prefix}/part/100/${OTHER}/payout-7-0/${BOUND}-${BOUND}`;
    const ranges: Record<string, string> = {
      [row]: JSON.stringify({ at: 1, logs: [[`${BOUND}-0-0`, "1", "0", timeOf(BOUND)]] }),
    };
    for (let i = 0; i < NOTIFICATION_RECORDS_KEPT - 1; i++)
      ranges[`${prefix}/scanned/100/${LATE}/payout/${3 * i}-${3 * i + 1}`] = JSON.stringify({ at: 1 });
    const store = memoryStorage(ranges);
    ok(
      await createNotificationSession(config, { storage: store, clock }).readNotifications(100, JUROR, {
        filter: "payout",
      }),
    );
    expect(store.getItem(row)).not.toBeNull();
    expect(storedKeys(store, "trimmed")).toEqual([]);
    expect(counted(store)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
  });

  it("a seat the bound removes makes the blocks it was found in unscanned: the appeal it sends is still found", async () => {
    // Another account's cache: its seat in dispute 20 below the window (the oldest record), the blocks read for it,
    // and its appeal in the window.
    const model = dispute(20n, [[...seats(OTHER, 1), ...seats(JUROR, 2)], seats(LATE, 7)]);
    const fixture = setup(
      { logs: [...drawsOf(model, 0, OTHER, BOUND - 5000), appealLog({ disputeId: 20n, block: BOUND + 100 })] },
      [model],
    );
    const initial: Record<string, string> = {
      [`${prefix}/first-visit/100/${OTHER}`]: JSON.stringify({ at: NOW_MS, fromBlock: BOUND }),
      [`${prefix}/seat/100/${OTHER}/20/${BOUND - 5000}-${BOUND - 5000}`]: JSON.stringify({
        at: 1,
        logs: [[`${BOUND - 5000}-0-0`, "0", "0"]],
      }),
      [`${prefix}/scanned/100/${OTHER}/seat/0-${BOUND - 1}`]: JSON.stringify({ at: 2 }),
      [`${prefix}/scanned/100/${OTHER}/appeal/${BOUND}-${SAFE}`]: JSON.stringify({ at: 2 }),
      [`${prefix}/scanned/100/${OTHER}/draw/${BOUND}-${SAFE}`]: JSON.stringify({ at: 2 }),
      [`${prefix}/scanned/100/${OTHER}/payout/${BOUND}-${SAFE}`]: JSON.stringify({ at: 2 }),
      [`${prefix}/part/100/${OTHER}/appeal-20-${BOUND + 100}-0-0/${BOUND}-${SAFE}`]: JSON.stringify({
        at: 2,
        logs: [[`${BOUND + 100}-0-0`, timeOf(BOUND + 100)]],
      }),
    };
    const storage = memoryStorage({ ...initial, ...visits(NOTIFICATION_RECORDS_KEPT - 7) });
    const session = createNotificationSession(fixture.config, { storage, clock: fixture.clock });
    // This account's first visit takes the store past the bound: the oldest record, the seat, goes.
    ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(storedKeys(storage, "seat")).toEqual([]);
    expect(storedKeys(storage, "part")).toHaveLength(1);
    const rows = ok(await session.readNotifications(100, OTHER)).rows;
    expect(rows.map(summary)).toEqual([{ kind: "appeal", disputeId: 20n, blockNumber: BOUND + 100 }]);
  });

  it("an unread row the bound forces out makes its blocks unscanned again: the result says trimmed, a later load finds it", async () => {
    // Another account's 3 unread payouts and its scanned range; made-up first visits fill the store to the bound.
    const blocks = [BOUND + 10, BOUND + 11, BOUND + 12];
    const { config, clock } = setup({ logs: [] });
    const fixture = notificationChain({
      latest: HEAD,
      logs: [shift(BOUND + 5000), ...blocks.map((b) => shift(b, OTHER))],
    });
    const initial: Record<string, string> = {
      [`${prefix}/first-visit/100/${OTHER}`]: JSON.stringify({ at: NOW_MS, fromBlock: BOUND }),
      [`${prefix}/scanned/100/${OTHER}/payout/${BOUND}-${SAFE}`]: JSON.stringify({ at: 1 }),
    };
    for (const block of blocks)
      initial[`${prefix}/part/100/${OTHER}/payout-${block}-0/${block}-${block}`] = JSON.stringify({
        at: 1,
        logs: [[`${block}-0-0`, "1", "0", timeOf(block)]],
      });
    const storage = memoryStorage({ ...initial, ...visits(NOTIFICATION_RECORDS_KEPT - 5) });
    const session = createNotificationSession({ ...config, transport: fixture.config.transport }, { storage, clock });
    // This account's first visit, row and scanned range take the store past the bound: the scanned ranges go, then
    // the oldest row.
    ok(await session.readNotifications(100, JUROR, { filter: "payout" }));
    expect(counted(storage)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
    expect(
      storage.getItem(`${prefix}/part/100/${OTHER}/payout-${BOUND + 10}-0/${BOUND + 10}-${BOUND + 10}`),
    ).toBeNull();
    expect(storedKeys(storage, "scanned").filter((key) => key.includes(`/${OTHER}/`))).toEqual([]);
    expect(storedKeys(storage, "part").some((key) => key.includes(`/${JUROR}/payout-${BOUND + 5000}-0/`))).toBe(true);
    // Room again: the other account's load finds its rows and stores them, still saying some were dropped until a
    // load of every kind has scanned every block.
    for (const key of storedKeys(storage, "first-visit")
      .filter((k) => k.includes("/first-visit/1/"))
      .slice(0, 20))
      storage.removeItem(key);
    const other = ok(await session.readNotifications(100, OTHER, { filter: "payout" }));
    expect(other.trimmed).toBe(true);
    expect(other.rows.map((row) => row.blockNumber)).toEqual([BOUND + 12, BOUND + 11, BOUND + 10]);
    for (const block of blocks)
      expect(storedKeys(storage, "part").some((key) => key.includes(`/${OTHER}/payout-${block}-0/`))).toBe(true);
    const all = ok(await session.readNotifications(100, OTHER));
    expect(all).toMatchObject({ unreadExact: true, trimmed: false });
    expect(storage.getItem(`${prefix}/trimmed/100/${OTHER}`)).toBeNull();
  });

  it("loads the budget ends stay within the bound: final verdicts go before unread rows, which all stay", async () => {
    // 505 cached draw rows of disputes in their appeal period, each check keeping a final verdict, and made-up first
    // visits: about 250 checks a load take the store past the bound.
    const models = Array.from({ length: 505 }, (_, i) => dispute(BigInt(1000 + i), [seats(JUROR, 1)], 3));
    const { config, clock } = setup({ logs: [] }, models);
    const storage = memoryStorage({ ...cachedDrawRows(models), ...visits(1400) });
    const session = createNotificationSession(config, { storage, clock });
    for (let load = 0; load < 2; load++) {
      expect(await session.readNotifications(100, JUROR, { filter: "draw" })).toMatchObject({
        status: "error",
        kind: "budget",
      });
      expect(counted(storage)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
      expect(storedKeys(storage, "final").length).toBeGreaterThan(0);
      expect(storedKeys(storage, "part")).toHaveLength(505);
      expect(storedKeys(storage, "trimmed")).toEqual([]);
    }
  }, 30_000);

  it("a load that dates an appeal after the bound removed its row stays within the bound", async () => {
    // A cached appeal waiting for the account's earlier seats, with no time; the store three records past the bound,
    // so the load's first window takes the scanned ranges and that row; the backfill then finds its seat.
    const model = dispute(20n, [[...seats(JUROR, 1), ...seats(OTHER, 2)]]);
    const logs = [...drawsOf(model, 0, JUROR, BOUND - 5000), appealLog({ disputeId: 20n, block: BOUND + 100 })];
    const { config, clock } = setup({ logs }, [model]);
    const storage = memoryStorage({
      [FIRST_VISIT_KEY]: JSON.stringify({ at: NOW_MS, fromBlock: BOUND }),
      [`${prefix}/scanned/100/${JUROR}/draw/${BOUND}-${SAFE}`]: JSON.stringify({ at: 1 }),
      [`${prefix}/scanned/100/${JUROR}/appeal/${BOUND}-${SAFE}`]: JSON.stringify({ at: 1 }),
      [`${prefix}/part/100/${JUROR}/appeal-20-${BOUND + 100}-0-0/${BOUND}-${SAFE}`]: JSON.stringify({
        at: 1,
        logs: [[`${BOUND + 100}-0-0`]],
      }),
      ...visits(NOTIFICATION_RECORDS_KEPT - 1),
    });
    const session = createNotificationSession(config, { storage, clock });
    const result = ok(await session.readNotifications(100, JUROR, { filter: "appeal" }));
    expect(result).toMatchObject({ trimmed: true });
    expect(counted(storage)).toBeLessThanOrEqual(NOTIFICATION_RECORDS_KEPT);
  });

  it("a cached payout row of 130,000 logs gives a value, never a rejected promise", async () => {
    const { config, clock } = setup({ logs: [] });
    const count = 130_000;
    const logs = Array.from({ length: count }, (_, i) => [`${BOUND + 1}-0-${i}`, "1", "0", timeOf(BOUND + 1)]);
    const storage = memoryStorage({
      [FIRST_VISIT_KEY]: JSON.stringify({ at: NOW_MS, fromBlock: BOUND }),
      [`${prefix}/scanned/100/${JUROR}/payout/${BOUND}-${SAFE}`]: JSON.stringify({ at: 1 }),
      [`${prefix}/part/100/${JUROR}/payout-5-0/${BOUND + 1}-${BOUND + 1}`]: JSON.stringify({ at: 1, logs }),
    });
    const session = createNotificationSession(config, { storage, clock });
    expect(ok(await session.readNotifications(100, JUROR, { filter: "payout" })).rows.map(summary)).toEqual([
      { kind: "payout", disputeId: 5n, blockNumber: BOUND + 1, round: 0n, tokenAmount: BigInt(count), ethAmount: 0n },
    ]);
  }, 30_000);
});
