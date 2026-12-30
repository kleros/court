// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress, toFunctionSelector } from "viem";
import type { CourtConfig } from "./config.ts";
import { CASE_HEADER_SLOT_LIMIT, createDashboardSession, PAID_ROUNDS_KEPT } from "./dashboard.ts";
import { MAX_TALLY_SEATS } from "./decision.ts";
import { SUBGRAPH_PAGE_LIMIT, SUBGRAPH_TIMEOUT_MS } from "./subgraph.ts";
import {
  ARBITRABLE,
  E18,
  SOME_COMMIT,
  courtAnswers,
  courtsCardAnswers,
  disputeAnswers,
  drawRow,
  drawRowsOf,
  serveSubgraph,
  shiftRow,
  type DisputeModel,
  type RoundModel,
  type SeatModel,
} from "./testing/dashboard-fixture.ts";
import { calldata, fixtureConfig, type Answer, type FixtureOptions } from "./testing/rpc-fixture.ts";

const juror = getAddress("0x00000000000000000000000000000000000a11ce");
const other = getAddress("0x0000000000000000000000000000000000000b0b");
const third = getAddress("0x0000000000000000000000000000000000000c0c");

const GET_VOTE = toFunctionSelector("getVote(uint256,uint256,uint256)");
const GET_VOTE_COUNTER = toFunctionSelector("getVoteCounter(uint256,uint256)");
const GET_DISPUTE = toFunctionSelector("getDispute(uint256)");

function setup(answers: readonly Answer[], options: FixtureOptions = {}) {
  const { config, calls } = fixtureConfig(answers, options);
  const withSubgraph: CourtConfig = {
    ...config,
    displaySubgraphUrls: { 1: "http://subgraph.invalid/1", 100: "http://subgraph.invalid/100" },
  };
  return { config: withSubgraph, calls };
}

/** Every inner call of the aggregate3 requests, and every plain eth_call. */
const innerCalls = (calls: ReturnType<typeof setup>["calls"]): { to?: string; data?: string }[] =>
  calls.flatMap((call): { to?: string; data?: string }[] =>
    call.inner ? [...call.inner] : call.method === "eth_call" ? [{ to: call.to, data: call.data }] : [],
  );

/** The config with its chain requests held while `hold(method, params)` is true for them, until `release()`. */
function holding(config: CourtConfig, hold: (method: string, params: readonly unknown[]) => boolean) {
  const held: (() => void)[] = [];
  const base = config.transport as NonNullable<CourtConfig["transport"]>;
  const transport = (url: string, chainId: number) => {
    const inner = base(url, chainId);
    return ((options: Parameters<typeof inner>[0]) => {
      const instance = inner(options);
      const request = async (args: { method: string; params?: unknown }) => {
        if (hold(args.method, Array.isArray(args.params) ? args.params : []))
          await new Promise<void>((resolve) => held.push(resolve));
        return instance.request(args as never);
      };
      return { ...instance, request };
    }) as typeof inner;
  };
  const release = () => {
    for (const resume of held.splice(0)) resume();
  };
  return { config: { ...config, transport }, held, release };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const me = (voted: boolean, choice = 0n, fields: Partial<SeatModel> = {}): SeatModel => ({
  account: juror,
  voted,
  choice,
  ...fields,
});
const them = (voted: boolean, choice = 0n): SeatModel => ({ account: other, voted, choice });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("account and chain (P35, C3-account-switch)", () => {
  it("refuses no account, the zero address, a malformed address and a chain that is not a Court chain, with no request", async () => {
    const { fetch } = serveSubgraph({});
    const { config, calls } = setup([]);
    const session = createDashboardSession(config);
    for (const [chainId, account] of [
      [1, undefined],
      [1, "0x0000000000000000000000000000000000000000"],
      [1, "0x12"],
      [1, 7],
      [5, juror],
      ["1", juror],
    ] as const) {
      expect(await session.readRewards(chainId, account)).toEqual({ status: "error", kind: "invalid-request" });
      expect(await session.readVotingPerformance(chainId, account)).toEqual({
        status: "error",
        kind: "invalid-request",
      });
      expect(await session.readCasesCard(chainId, account)).toEqual({ status: "error", kind: "invalid-request" });
      expect(await session.readOngoingCases(chainId, account)).toEqual({ status: "error", kind: "invalid-request" });
      expect(await session.readCaseResults(chainId, account)).toEqual({ status: "error", kind: "invalid-request" });
      expect(await session.readCaseHeader(chainId, account, 1n)).toEqual({ status: "error", kind: "invalid-request" });
      expect(await session.readCourtsCard(chainId, account)).toEqual({ status: "error", kind: "invalid-request" });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("discards a late answer for the previous account: it comes back superseded, the new account's answer is kept", async () => {
    const resolvers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => resolvers.push(resolve))),
    );
    const { config } = setup([]);
    const session = createDashboardSession(config);
    const first = session.readRewards(100, juror);
    const second = session.readRewards(100, other);
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    resolvers[1]?.(Response.json({ data: { tokenAndETHShifts: [shiftRow(other, 1, 0, 5n, 6n)] } }));
    resolvers[0]?.(Response.json({ data: { tokenAndETHShifts: [shiftRow(juror, 1, 0, 1n, 2n)] } }));
    expect(await first).toEqual({ status: "superseded", chainId: 100, account: juror });
    expect(await second).toEqual({ status: "ok", chainId: 100, account: other, eth: 5n, pnk: 6n, shifts: 1 });
  });

  it("supersedes a read when the chain changes, and when a later call names no valid account", async () => {
    const resolvers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => resolvers.push(resolve))),
    );
    const { config } = setup([]);
    const session = createDashboardSession(config);
    const onGnosis = session.readRewards(100, juror);
    const onMainnet = session.readRewards(1, juror);
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    const disconnected = await session.readRewards(1, undefined);
    for (const resolve of resolvers) resolve(Response.json({ data: { tokenAndETHShifts: [] } }));
    expect(await onGnosis).toEqual({ status: "superseded", chainId: 100, account: juror });
    expect(await onMainnet).toEqual({ status: "superseded", chainId: 1, account: juror });
    expect(disconnected).toEqual({ status: "error", kind: "invalid-request" });
  });

  it("shares one subgraph request series between reads in flight for the same account, and reads fresh on the next call", async () => {
    const { requests } = serveSubgraph({
      shifts: [
        { rows: [shiftRow(juror, 1, 0, 1n, 1n)] },
        { rows: [shiftRow(juror, 1, 0, 1n, 1n), shiftRow(juror, 2, 0, 0n, -3n)] },
      ],
    });
    const { config } = setup([]);
    const session = createDashboardSession(config);
    const [a, b] = await Promise.all([session.readRewards(1, juror), session.readRewards(1, juror)]);
    expect(a).toEqual(b);
    expect(requests).toHaveLength(1);
    expect(await session.readRewards(1, juror)).toMatchObject({ status: "ok", eth: 1n, pnk: -2n, shifts: 2 });
    expect(requests).toHaveLength(2);
  });
});

describe("readRewards (Coherence Rewards, P25 NO)", () => {
  it("returns the net sums in wei, PNK lost included, with the chain and the EIP-55 account", async () => {
    const { requests } = serveSubgraph({
      shifts: {
        rows: [
          shiftRow(juror, 1104, 0, 24n * E18, 1_100n * E18),
          shiftRow(juror, 1106, 0, 0n, -2_200n * E18),
          shiftRow(juror, 1114, 0, 0n, -2_200n * E18),
          shiftRow(juror, 1114, 1, 16n * E18, 0n),
          shiftRow(juror, 1115, 0, 0n, 0n),
        ],
      },
    });
    const { config } = setup([]);
    const result = await createDashboardSession(config).readRewards(100, juror.toLowerCase());
    expect(result).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      eth: 40n * E18,
      pnk: -3_300n * E18,
      shifts: 5,
    });
    expect(requests[0]?.variables).toEqual({ address: juror, lastId: "" });
  });

  it("returns an empty result (count 0) for an account with no shift", async () => {
    serveSubgraph({ shifts: { rows: [] } });
    const { config } = setup([]);
    expect(await createDashboardSession(config).readRewards(1, juror)).toEqual({
      status: "ok",
      chainId: 1,
      account: juror,
      eth: 0n,
      pnk: 0n,
      shifts: 0,
    });
  });

  it("gives subgraph-failed, never 0, on an HTTP error, an answer without data, a stuck cursor or a list past the page limit", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => shiftRow(juror, 1000 + i, 0, 1n, 1n));
    const pages = (count: number) =>
      Array.from({ length: count }, (_, page) => ({
        rows: Array.from({ length: 1000 }, (_, i) => shiftRow(juror, 10000 + page * 1000 + i, 0, 1n, 1n)),
      }));
    const plans = [
      { status: 500 },
      { body: { errors: [{ message: "indexing_error" }], data: null } },
      { body: { data: {} } },
      [{ rows: full }, { rows: full }],
      pages(SUBGRAPH_PAGE_LIMIT + 1),
    ];
    for (const shifts of plans) {
      serveSubgraph({ shifts });
      const { config } = setup([]);
      expect(await createDashboardSession(config).readRewards(1, juror)).toEqual({
        status: "error",
        kind: "subgraph-failed",
        chainId: 1,
        account: juror,
      });
    }
  });

  it("gives subgraph-failed after the time limit when the subgraph never answers", async () => {
    vi.useFakeTimers();
    serveSubgraph({ shifts: "never" });
    const { config } = setup([]);
    const read = createDashboardSession(config).readRewards(1, juror);
    await vi.advanceTimersByTimeAsync(SUBGRAPH_TIMEOUT_MS);
    expect(await read).toEqual({ status: "error", kind: "subgraph-failed", chainId: 1, account: juror });
  });

  it("gives inconsistent for a row that does not parse or names another account, and not-configured without a subgraph", async () => {
    for (const row of [
      { ...shiftRow(juror, 1, 0, 1n, 1n), tokenAmount: "" },
      { ...shiftRow(juror, 1, 0, 1n, 1n), ETHAmount: "1e18" },
      shiftRow(other, 1, 0, 1n, 1n),
    ]) {
      serveSubgraph({ shifts: { rows: [shiftRow(juror, 2, 0, 1n, 1n), row] } });
      const { config } = setup([]);
      expect(await createDashboardSession(config).readRewards(1, juror)).toMatchObject({
        status: "error",
        kind: "inconsistent",
      });
    }
    const { fetch } = serveSubgraph({});
    const { config } = setup([]);
    expect(await createDashboardSession({ ...config, displaySubgraphUrls: {} }).readRewards(1, juror)).toEqual({
      status: "error",
      kind: "not-configured",
      chainId: 1,
      account: juror,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("draws failures on every draws-based read (T03-draws-failure-spinner, P21)", () => {
  const full = Array.from({ length: 1000 }, (_, i) => drawRow(juror, 1000 + i, 0, 0));
  const failures = [
    ["HTTP error", { status: 500 }],
    ["no data", { body: { errors: [{ message: "indexing_error" }], data: null } }],
    ["no list", { body: { data: { draws: null } } }],
    ["stuck cursor", [{ rows: full }, { rows: full }]],
  ] as const;
  const reads = ["readVotingPerformance", "readCasesCard", "readOngoingCases", "readCaseResults"] as const;

  for (const [label, draws] of failures)
    it(`gives subgraph-failed, never 0, no case or 0 %, on ${label}`, async () => {
      for (const read of reads) {
        serveSubgraph({ draws: draws as never, shifts: { rows: [] } });
        const { config, calls } = setup([]);
        expect(await createDashboardSession(config)[read](100, juror)).toEqual({
          status: "error",
          kind: "subgraph-failed",
          chainId: 100,
          account: juror,
        });
        expect(innerCalls(calls)).toEqual([]);
      }
    });

  it("gives subgraph-failed after the time limit on every draws-based read", async () => {
    vi.useFakeTimers();
    for (const read of reads) {
      serveSubgraph({ draws: "never", shifts: { rows: [] } });
      const pending = createDashboardSession(setup([]).config)[read](100, juror);
      await vi.advanceTimersByTimeAsync(SUBGRAPH_TIMEOUT_MS);
      expect(await pending).toMatchObject({ status: "error", kind: "subgraph-failed" });
    }
  });

  it("gives not-configured, with no request, on every draws-based read without a read RPC or a KlerosLiquid address", async () => {
    const { fetch } = serveSubgraph({});
    const { config, calls } = setup([]);
    for (const missing of [{ rpcUrls: {} }, { contracts: {} }])
      for (const read of reads)
        expect(await createDashboardSession({ ...config, ...missing })[read](100, juror), read).toEqual({
          status: "error",
          kind: "not-configured",
          chainId: 100,
          account: juror,
        });
    expect(fetch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("gives inconsistent for a draw row that does not parse", async () => {
    for (const read of reads) {
      serveSubgraph({ draws: { rows: [{ ...drawRow(juror, 5, 0, 0), voteID: "x" }] }, shifts: { rows: [] } });
      expect(await createDashboardSession(setup([]).config)[read](100, juror)).toMatchObject({
        status: "error",
        kind: "inconsistent",
      });
    }
  });

  it("gives inconsistent, never a figure, for a null row in the draws or the shifts list", async () => {
    for (const read of reads) {
      serveSubgraph({ draws: { rows: [null] }, shifts: { rows: [] } });
      expect(await createDashboardSession(setup([]).config)[read](100, juror)).toMatchObject({
        status: "error",
        kind: "inconsistent",
      });
    }
    const paid = oneRound(11n, me(true, 1n));
    for (const read of ["readRewards", "readCaseResults"] as const) {
      serveSubgraph({
        draws: { rows: drawRowsOf(paid, juror) },
        shifts: { rows: [shiftRow(juror, 11, 0, 1n, 1n), null] },
      });
      expect(await createDashboardSession(setup(disputeAnswers(paid)).config)[read](100, juror)).toMatchObject({
        status: "error",
        kind: "inconsistent",
      });
    }
    serveSubgraph({ shifts: { rows: [null] } });
    expect(
      await createDashboardSession(setup(disputeAnswers(paid)).config).readCaseHeader(100, juror, 11n),
    ).toMatchObject({ status: "error", kind: "inconsistent" });
  });
});

// Voting Performance

/** A paid one-round dispute where the juror votes `mine` and the two others vote 1 (the winner). */
const oneRound = (disputeId: bigint, mine: SeatModel, repartitions = 6n): DisputeModel => ({
  chainId: 100,
  disputeId,
  period: 4,
  rounds: [{ seats: [mine, them(true, 1n), them(true, 1n)], repartitions }],
});

/** An appealed dispute: round 0 (3 seats) the juror votes 2 against two votes for 1... the appeal round (7 seats)
 * ends 1; `repartitions` per round. */
const appealed = (disputeId: bigint, repartitions: readonly [bigint, bigint]): DisputeModel => ({
  chainId: 100,
  disputeId,
  period: 4,
  rounds: [
    { seats: [me(true, 2n), them(true, 1n), them(true, 1n)], repartitions: repartitions[0] },
    {
      seats: [me(true, 1n), ...Array.from({ length: 6 }, (_, i) => them(true, i < 4 ? 1n : 2n))],
      repartitions: repartitions[1],
    },
  ],
});

function performanceSetup(models: readonly DisputeModel[], options: FixtureOptions = {}) {
  const { requests } = serveSubgraph({ draws: { rows: models.flatMap((model) => drawRowsOf(model, juror)) } });
  const fixture = setup(
    models.flatMap((model) => disputeAnswers(model)),
    options,
  );
  return { ...fixture, requests };
}

describe("readVotingPerformance (D-39, C3, C4)", () => {
  it("counts one per paid round the juror held seats in: 2 coherent of 5 = 40%", async () => {
    const models = [
      oneRound(1104n, me(true, 1n)), // coherent
      oneRound(1106n, me(true, 2n)), // not coherent
      oneRound(1107n, me(false)), // no vote: not coherent
      appealed(1114n, [6n, 14n]), // round 0 not coherent, round 1 coherent
    ];
    const { config } = performanceSetup(models);
    expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      blockNumber: 0x100n,
      paidRounds: 5,
      unvotedRounds: 1,
      coherentRounds: 2,
      countedRounds: 5,
      percent: 40,
    });
  });

  it("gives the same figure when the appeal round is paid first as when the rounds are paid in order", async () => {
    const figure = async (repartitions: readonly [bigint, bigint]) => {
      const { config } = performanceSetup([appealed(1114n, repartitions)]);
      const result = await createDashboardSession(config).readVotingPerformance(100, juror);
      return result.status === "ok" ? [result.coherentRounds, result.countedRounds] : result;
    };
    expect(await figure([0n, 14n])).toEqual([1, 1]);
    expect(await figure([6n, 0n])).toEqual([0, 1]);
    expect(await figure([6n, 14n])).toEqual([1, 2]);
  });

  it("does not count a round paid only in part, or not paid", async () => {
    const figure = async (repartitions: bigint) => {
      const { config } = performanceSetup([oneRound(1n, me(true, 1n), repartitions)]);
      const result = await createDashboardSession(config).readVotingPerformance(100, juror);
      return result.status === "ok" ? result.countedRounds : result;
    };
    expect(await figure(0n)).toBe(0);
    expect(await figure(2n)).toBe(0);
    expect(await figure(3n)).toBe(0);
    expect(await figure(5n)).toBe(0);
    expect(await figure(6n)).toBe(1);
  });

  it("counts a one-pass round (no vote for the final winner in it) once repartitionsInEachRound reaches its seats", async () => {
    const model: DisputeModel = {
      chainId: 100,
      disputeId: 9n,
      period: 4,
      rounds: [
        { seats: [me(true, 2n), them(true, 2n), them(false)], repartitions: 3n },
        { seats: [them(true, 1n), them(true, 1n), them(true, 1n)], repartitions: 6n },
      ],
    };
    const { config } = performanceSetup([model]);
    expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toMatchObject({
      status: "ok",
      paidRounds: 1,
      coherentRounds: 0,
      countedRounds: 1,
    });
  });

  it("counts every voted seat as coherent when the last round is tied", async () => {
    const model: DisputeModel = {
      chainId: 1,
      disputeId: 3n,
      period: 4,
      rounds: [{ seats: [me(true, 2n), them(true, 1n), them(false)], repartitions: 6n }],
    };
    serveSubgraph({ draws: { rows: drawRowsOf(model, juror) } });
    const { config } = setup(disputeAnswers(model));
    expect(await createDashboardSession(config).readVotingPerformance(1, juror)).toMatchObject({
      status: "ok",
      coherentRounds: 1,
      countedRounds: 1,
      percent: 100,
    });
  });

  it("counts a round with split seats as not coherent", async () => {
    const model: DisputeModel = {
      chainId: 100,
      disputeId: 12n,
      period: 4,
      rounds: [{ seats: [me(true, 1n), me(true, 2n), them(true, 1n)], repartitions: 6n }],
    };
    const { config } = performanceSetup([model]);
    expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toMatchObject({
      status: "ok",
      paidRounds: 1,
      coherentRounds: 0,
      countedRounds: 1,
    });
  });

  it("counts a paid round with no vote as not coherent (COUNT_UNVOTED_ROUNDS true) and gives its count for false", async () => {
    const { config } = performanceSetup([oneRound(1n, me(false)), oneRound(2n, me(true, 1n))]);
    const result = await createDashboardSession(config).readVotingPerformance(100, juror);
    expect(result).toMatchObject({
      status: "ok",
      paidRounds: 2,
      unvotedRounds: 1,
      coherentRounds: 1,
      countedRounds: 2,
      percent: 50,
    });
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.countedRounds - result.unvotedRounds).toBe(1);
  });

  it("returns 0 rounds (empty, not a failure) for an account with no paid round", async () => {
    const { config } = performanceSetup([{ ...oneRound(1n, me(true, 1n), 0n), period: 2 }]);
    expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toMatchObject({
      status: "ok",
      paidRounds: 0,
      countedRounds: 0,
      percent: 0,
    });
  });

  it("reads every value at one block and sends nothing for a dispute with no paid round but disputes and getDispute", async () => {
    const { config, calls } = performanceSetup([
      oneRound(1n, me(true, 1n)),
      { ...oneRound(2n, me(true, 1n), 0n), period: 3 },
    ]);
    await createDashboardSession(config).readVotingPerformance(100, juror);
    const blocks = calls.filter((call) => call.method === "eth_call").map((call) => call.block);
    expect(new Set(blocks)).toEqual(new Set(["0x100"]));
    const inner = innerCalls(calls);
    expect(
      inner.filter((call) => call.data?.startsWith(GET_VOTE) && call.data.includes("2".padStart(64, "0"))),
    ).toEqual([]);
  });

  it("uses the seat tally above 512 choices: no getVoteCounter is sent, the tally gives the winner", async () => {
    const model: DisputeModel = {
      chainId: 100,
      disputeId: 77n,
      period: 4,
      numberOfChoices: 1_000_000n,
      rounds: [
        { seats: [me(true, 700n), them(true, 3n), them(true, 3n)], repartitions: 3n },
        {
          seats: [me(true, 700n), ...Array.from({ length: 6 }, (_, i) => them(true, i < 4 ? 700n : 3n))],
          repartitions: 14n,
        },
      ],
    };
    const { config, calls } = performanceSetup([model]);
    expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toMatchObject({
      status: "ok",
      paidRounds: 1,
      coherentRounds: 1,
      countedRounds: 1,
    });
    expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE_COUNTER))).toEqual([]);

    // Round 0 gave the final winner (700) no vote: one pass, paid at its 3 seats, the juror's vote not coherent.
    const onePass: DisputeModel = {
      ...model,
      rounds: [
        { seats: [me(true, 3n), them(true, 3n), them(true, 3n)], repartitions: 3n },
        model.rounds[1] as RoundModel,
      ],
    };
    const tallied = performanceSetup([onePass]);
    expect(await createDashboardSession(tallied.config).readVotingPerformance(100, juror)).toMatchObject({
      status: "ok",
      paidRounds: 2,
      coherentRounds: 1,
      countedRounds: 2,
    });
  });

  it("is unreadable above 512 choices when a round to tally has more than MAX_TALLY_SEATS seats", async () => {
    const seats = [me(true, 1n), ...Array.from({ length: MAX_TALLY_SEATS }, () => them(true, 1n))];
    const model: DisputeModel = {
      chainId: 1,
      disputeId: 5n,
      period: 4,
      numberOfChoices: 600n,
      rounds: [{ seats, repartitions: 2n * BigInt(seats.length) }],
    };
    serveSubgraph({ draws: { rows: drawRowsOf(model, juror) } });
    const { config, calls } = setup(disputeAnswers(model).filter((answer) => !answer.data.startsWith(GET_VOTE)));
    expect(await createDashboardSession(config).readVotingPerformance(1, juror)).toEqual({
      status: "unreadable",
      reason: "too-many-seats",
      chainId: 1,
      account: juror,
    });
    expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE))).toEqual([]);
  });

  it("gives inconsistent when a counter disagrees with the round, a seat belongs to another account, or a seat is out of range", async () => {
    const wrongLength = oneRound(1n, me(true, 1n));
    const cases: DisputeModel[] = [
      {
        ...wrongLength,
        rounds: [
          { ...(wrongLength.rounds[0] as RoundModel), counter: { winningChoice: 1n, counts: [0n, 2n], tied: false } },
        ],
      },
      { ...wrongLength, rounds: [{ ...(wrongLength.rounds[0] as RoundModel), votesInRound: 2n }] },
    ];
    for (const model of cases) {
      const { config } = performanceSetup([model]);
      expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toMatchObject({
        status: "error",
        kind: "inconsistent",
      });
    }
    // The subgraph names seat 1, which the chain gives to another account.
    const model = oneRound(2n, me(true, 1n));
    serveSubgraph({ draws: { rows: [drawRow(juror, 2, 0, 0), drawRow(juror, 2, 0, 1)] } });
    expect(
      await createDashboardSession(setup(disputeAnswers(model)).config).readVotingPerformance(100, juror),
    ).toMatchObject({ status: "error", kind: "inconsistent" });
    for (const row of [drawRow(juror, 2, 1, 0), drawRow(juror, 2, 0, 3)]) {
      serveSubgraph({ draws: { rows: [row] } });
      expect(
        await createDashboardSession(setup(disputeAnswers(model)).config).readVotingPerformance(100, juror),
      ).toMatchObject({ status: "error", kind: "inconsistent" });
    }
  });

  it("gives read-failed, never 0 %, when a chain request fails, and subgraph-failed when the draws fail", async () => {
    const { config } = performanceSetup([oneRound(1n, me(true, 1n))], { failAggregate: (index) => index === 1 });
    expect(await createDashboardSession(config).readVotingPerformance(100, juror)).toEqual({
      status: "error",
      kind: "read-failed",
      chainId: 100,
      account: juror,
    });
    serveSubgraph({ draws: { status: 502 } });
    expect(await createDashboardSession(setup([]).config).readVotingPerformance(100, juror)).toMatchObject({
      status: "error",
      kind: "subgraph-failed",
    });
  });

  it("keeps a paid round's verdict per account: the next call reads only rounds not yet paid", async () => {
    const models = [oneRound(1n, me(true, 1n)), { ...oneRound(2n, me(true, 1n), 0n), period: 2 }];
    const { config, calls } = performanceSetup(models);
    const session = createDashboardSession(config);
    const first = await session.readVotingPerformance(100, juror);
    const sentFirst = innerCalls(calls).length;
    const second = await session.readVotingPerformance(100, juror);
    expect(second).toEqual(first);
    const sentSecond = innerCalls(calls).slice(sentFirst);
    expect(
      sentSecond.filter((call) => call.data?.startsWith(GET_VOTE) || call.data?.startsWith(GET_VOTE_COUNTER)),
    ).toEqual([]);
    expect(sentSecond.filter((call) => call.data?.startsWith(GET_DISPUTE))).toHaveLength(1);
  });

  it("reads a kept round again for another account, after the subgraph names other seats, and once the bound drops it", async () => {
    const model: DisputeModel = {
      chainId: 100,
      disputeId: 1n,
      period: 4,
      rounds: [
        { seats: [me(true, 1n), { account: third, voted: true, choice: 1n }, them(true, 2n)], repartitions: 6n },
      ],
    };
    const { config, calls } = setup(disputeAnswers(model));
    const count = () => innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE)).length;
    const session = createDashboardSession(config, { paidRoundsKept: 1 });
    serveSubgraph({ draws: { rows: drawRowsOf(model, juror) } });
    await session.readVotingPerformance(100, juror);
    const afterFirst = count();
    serveSubgraph({ draws: { rows: [drawRow(third, 1, 0, 1)] } });
    expect(await session.readVotingPerformance(100, third)).toMatchObject({ status: "ok", coherentRounds: 1 });
    expect(count()).toBeGreaterThan(afterFirst);
    const afterThird = count();
    serveSubgraph({ draws: { rows: drawRowsOf(model, juror) } });
    await session.readVotingPerformance(100, juror);
    expect(count()).toBeGreaterThan(afterThird);
    expect(PAID_ROUNDS_KEPT).toBe(4096);
  });
});

// Cases card and Ongoing Cases

const TIMES = [100n, 200n, 300n, 400n] as const;

function casesSetup(
  models: readonly DisputeModel[],
  courts: readonly [bigint, boolean][],
  options: FixtureOptions = {},
) {
  const { requests } = serveSubgraph({ draws: { rows: models.flatMap((model) => drawRowsOf(model, juror)) } });
  const fixture = setup(
    [
      ...models.flatMap((model) => disputeAnswers(model)),
      ...courts.flatMap(([court, hidden]) => courtAnswers(100, court, hidden, TIMES)),
    ],
    options,
  );
  return { ...fixture, requests };
}

const openModel = (
  disputeId: bigint,
  period: number,
  lastPeriodChange: bigint,
  mine: readonly SeatModel[],
  subcourtID = 0n,
): DisputeModel => ({
  chainId: 100,
  disputeId,
  period,
  lastPeriodChange,
  subcourtID,
  rounds: [{ seats: [...mine, them(false)] }],
});

/** A session told a time before the deadline of every case here. */
const EARLY = { now: () => 0 };

describe("readCasesCard and readOngoingCases (D-38, D-48)", () => {
  // Court 0 open, court 15 hidden. Deadlines: lastPeriodChange + timesPerPeriod[period].
  const models = [
    openModel(1050n, 2, 1_000n, [me(false)]), // vote due, ends 1300
    openModel(1052n, 2, 1_100n, [me(false)]), // vote due, ends 1400
    openModel(1060n, 1, 1_000n, [me(false, 0n, { commit: SOME_COMMIT })], 15n), // committed: done (D-38), ends 1200
    openModel(1061n, 1, 500n, [me(false)], 15n), // commit due, ends 700
    openModel(1070n, 3, 900n, [me(true, 1n)]), // appeal, ends 1300
    openModel(1071n, 3, 900n, [me(true, 1n)]), // appeal, ends 1300: tie with 1070
    { ...openModel(1080n, 4, 1n, [me(true, 1n)]) }, // closed
  ];

  it("counts the Cases card with D-38, and orders Ongoing Cases with a count", async () => {
    const { config } = casesSetup(models, [
      [0n, false],
      [15n, true],
    ]);
    const session = createDashboardSession(config, EARLY);
    expect(await session.readCasesCard(100, juror)).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      blockNumber: 0x100n,
      listedSeats: 7,
      card: { total: 7, votePending: 3, active: 3, closed: 1, nextDeadlineMs: 700_000 },
    });
    const ongoing = await session.readOngoingCases(100, juror);
    expect(ongoing).toMatchObject({ status: "ok", chainId: 100, account: juror, openCount: 6 });
    if (ongoing.status !== "ok") throw new Error("expected ok");
    expect(ongoing.cards.map((card) => [card.disputeId, card.action, card.stage, card.deadlineMs])).toEqual([
      [1061n, "commit", "voting", 700_000],
      [1050n, "vote", "voting", 1_300_000],
      [1052n, "vote", "voting", 1_400_000],
    ]);
  });

  it("finds the next deadline by the time it is given for the chain when the chain has answered", async () => {
    const { config } = casesSetup(models, [
      [0n, false],
      [15n, true],
    ]);
    const gate = holding(config, (method) => method === "eth_blockNumber");
    let time = 0;
    const now = (chainId: number) => (chainId === 100 ? time : NaN);
    const read = createDashboardSession(gate.config, { now }).readCasesCard(100, juror);
    await vi.waitFor(() => expect(gate.held).toHaveLength(1));
    time = 700_000;
    gate.release();
    expect(await read).toMatchObject({ card: { votePending: 3, nextDeadlineMs: 1_300_000 } });
  });

  it("finds the next deadline by the device's clock when it is given no time", async () => {
    const { config } = casesSetup(models, [
      [0n, false],
      [15n, true],
    ]);
    const session = createDashboardSession(config);
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [time, nextDeadlineMs] of [
      [1_299_999, 1_300_000],
      [1_400_000, null],
    ] as const) {
      vi.setSystemTime(time);
      expect(await session.readCasesCard(100, juror)).toMatchObject({ card: { votePending: 3, nextDeadlineMs } });
    }
  });

  it("says how many seats the subgraph lists for the account: each seat of every round, of closed cases too", async () => {
    const appealed: DisputeModel = {
      ...openModel(5n, 2, 10n, []),
      rounds: [{ seats: [me(true, 1n), me(true, 1n), them(true, 1n)] }, { seats: [me(false), them(false)] }],
    };
    const closed = openModel(6n, 4, 10n, [me(true, 1n), me(true, 1n)]);
    const { config } = casesSetup([appealed, closed], [[0n, false]]);
    expect(await createDashboardSession(config).readCasesCard(100, juror)).toMatchObject({
      listedSeats: 5,
      card: { total: 2, votePending: 1, closed: 1 },
    });
  });

  it("orders the other open cases by deadline with the higher case number first on a tie", async () => {
    const quiet = models.filter((model) => [1060n, 1070n, 1071n].includes(model.disputeId));
    const { config } = casesSetup(quiet, [
      [15n, true],
      [0n, false],
    ]);
    const ongoing = await createDashboardSession(config).readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    expect(ongoing.cards.map((card) => [card.disputeId, card.action])).toEqual([
      [1060n, null],
      [1071n, null],
      [1070n, null],
    ]);
  });

  it("shares one draws read between the two cards in flight", async () => {
    const { config, requests } = casesSetup(models, [
      [0n, false],
      [15n, true],
    ]);
    const session = createDashboardSession(config);
    await Promise.all([session.readCasesCard(100, juror), session.readOngoingCases(100, juror)]);
    expect(requests).toHaveLength(1);
  });

  it("reads its own block for a call made after an earlier read of the same account took its block number", async () => {
    // Block 0x100: the juror's seat has no vote; block 0x101: it has one.
    const unvoted = openModel(7n, 2, 10n, [me(false)]);
    const voted = openModel(7n, 2, 10n, [me(true, 1n)]);
    serveSubgraph({ draws: { rows: drawRowsOf(unvoted, juror) } });
    const head = { blockNumber: 0x100n };
    const base = setup(
      [
        ...disputeAnswers(unvoted).map((answer) => ({ ...answer, block: 0x100n })),
        ...disputeAnswers(voted).map((answer) => ({ ...answer, block: 0x101n })),
        ...courtAnswers(100, 0n, false, TIMES),
      ],
      head,
    );
    let holdNext = true;
    const gate = holding(base.config, (method) => {
      if (method !== "eth_call" || !holdNext) return false;
      holdNext = false;
      return true;
    });
    const session = createDashboardSession(gate.config);
    const before = session.readCasesCard(100, juror);
    await vi.waitFor(() => expect(gate.held).toHaveLength(1));
    head.blockNumber = 0x101n;
    const after = session.readCasesCard(100, juror);
    const afterOngoing = session.readOngoingCases(100, juror);
    await pause(20);
    gate.release();
    expect(await before).toMatchObject({ status: "ok", blockNumber: 0x100n, card: { votePending: 1, active: 0 } });
    expect(await after).toMatchObject({ status: "ok", blockNumber: 0x101n, card: { votePending: 0, active: 1 } });
    expect(await afterOngoing).toMatchObject({
      status: "ok",
      blockNumber: 0x101n,
      cards: [{ disputeId: 7n, stage: "voting", action: null }],
    });
  });

  it("takes the current round by number (P22): seats in round 2 and round 10 of a dispute whose current round is 10", async () => {
    const rounds = Array.from({ length: 11 }, (_, round) => ({
      seats: round === 2 || round === 10 ? [me(round === 2), them(false)] : [them(false)],
    }));
    const model: DisputeModel = { chainId: 100, disputeId: 7n, period: 2, lastPeriodChange: 10n, rounds };
    const { config } = casesSetup([model], [[0n, false]]);
    const session = createDashboardSession(config);
    expect(await session.readCasesCard(100, juror)).toMatchObject({ card: { votePending: 1, active: 0 } });
    const ongoing = await session.readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    expect(ongoing.cards[0]).toMatchObject({ disputeId: 7n, stage: "voting", action: "vote" });
  });

  it("C26: counts a case Vote Pending while any seat of the current round has no vote, in either Draw row order, as Ongoing Cases does (C7)", async () => {
    // The account holds seats 2 and 10 of an 11-seat round in the vote period.
    for (const order of [
      [10, 2],
      [2, 10],
    ] as const) {
      for (const votedSeats of [[2], [10], [2, 10]] as const) {
        const seats = Array.from({ length: 11 }, (_, voteId) => {
          if (voteId !== 2 && voteId !== 10) return them(false);
          const voted = (votedSeats as readonly number[]).includes(voteId);
          return me(voted, voted ? 1n : 0n);
        });
        const model: DisputeModel = {
          chainId: 100,
          disputeId: 9n,
          period: 2,
          lastPeriodChange: 10n,
          rounds: [{ seats }],
        };
        serveSubgraph({ draws: { rows: order.map((voteId) => drawRow(juror, 9, 0, voteId)) } });
        const session = createDashboardSession(
          setup([...disputeAnswers(model), ...courtAnswers(100, 0n, false, TIMES)]).config,
          EARLY,
        );
        const allVoted = votedSeats.length === 2;
        expect(await session.readCasesCard(100, juror)).toMatchObject({
          status: "ok",
          card: allVoted
            ? { total: 1, votePending: 0, active: 1, nextDeadlineMs: null }
            : { total: 1, votePending: 1, active: 0, nextDeadlineMs: (10 + 300) * 1000 },
        });
        expect(await session.readOngoingCases(100, juror)).toMatchObject({
          status: "ok",
          cards: [{ disputeId: 9n, action: allVoted ? null : "vote" }],
        });
      }
    }
  });

  it("C26: counts a hidden-court case Vote Pending in the commit period while any seat has no commit, in either Draw row order (D-38 per seat)", async () => {
    // Court 2 is hidden; the account holds seats 0 and 2 of a 3-seat round in the commit period.
    for (const order of [
      [0, 2],
      [2, 0],
    ] as const) {
      for (const committedSeats of [[2], [0], [0, 2]] as const) {
        const seats = Array.from({ length: 3 }, (_, voteId) => {
          if (voteId === 1) return them(false);
          return (committedSeats as readonly number[]).includes(voteId)
            ? me(false, 0n, { commit: SOME_COMMIT })
            : me(false);
        });
        const model: DisputeModel = {
          chainId: 100,
          disputeId: 61n,
          subcourtID: 2n,
          period: 1,
          lastPeriodChange: 10n,
          rounds: [{ seats }],
        };
        serveSubgraph({ draws: { rows: order.map((voteId) => drawRow(juror, 61, 0, voteId)) } });
        const session = createDashboardSession(
          setup([...disputeAnswers(model), ...courtAnswers(100, 2n, true, TIMES)]).config,
          EARLY,
        );
        const allCommitted = committedSeats.length === 2;
        expect(await session.readCasesCard(100, juror)).toMatchObject({
          status: "ok",
          card: allCommitted
            ? { total: 1, votePending: 0, active: 1, nextDeadlineMs: null }
            : { total: 1, votePending: 1, active: 0, nextDeadlineMs: (10 + 200) * 1000 },
        });
        expect(await session.readOngoingCases(100, juror)).toMatchObject({
          status: "ok",
          cards: [{ disputeId: 61n, action: allCommitted ? null : "commit" }],
        });
      }
    }
  });

  it("takes the current round by number when the subgraph lists round 10's Draw row before round 2's (C23)", async () => {
    // Round 2: the account holds vote id 1 (voted). Round 10, the current one: it holds vote id 0 (not voted).
    const rounds = Array.from({ length: 11 }, (_, round) => ({
      seats: round === 2 ? [them(false), me(true, 1n)] : round === 10 ? [me(false), them(false)] : [them(false)],
    }));
    const model: DisputeModel = { chainId: 100, disputeId: 7n, period: 2, lastPeriodChange: 10n, rounds };
    serveSubgraph({ draws: { rows: [drawRow(juror, 7, 10, 0), drawRow(juror, 7, 2, 1)] } });
    const session = createDashboardSession(
      setup([...disputeAnswers(model), ...courtAnswers(100, 0n, false, TIMES)]).config,
      EARLY,
    );
    expect(await session.readCasesCard(100, juror)).toMatchObject({
      status: "ok",
      card: { total: 1, votePending: 1, active: 0, nextDeadlineMs: (10 + 300) * 1000 },
    });
    expect(await session.readOngoingCases(100, juror)).toMatchObject({
      status: "ok",
      cards: [{ disputeId: 7n, action: "vote" }],
    });
  });

  it("names an open case with seats only in earlier rounds Appealed and never reads its old seats", async () => {
    const model: DisputeModel = {
      chainId: 100,
      disputeId: 8n,
      period: 2,
      rounds: [
        { seats: [me(false), them(false), them(false)] },
        { seats: Array.from({ length: 7 }, () => them(false)) },
      ],
    };
    const { config, calls } = casesSetup([model], [[0n, false]]);
    const ongoing = await createDashboardSession(config).readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    expect(ongoing.cards[0]).toMatchObject({ stage: "appealed", action: null });
    expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE))).toEqual([]);
  });

  it("gives inconsistent, never a count, for a Draw row of a round the chain does not have", async () => {
    const model = openModel(5n, 2, 10n, [me(false)]);
    serveSubgraph({ draws: { rows: [drawRow(juror, 5, 0, 0), drawRow(juror, 5, 3, 0)] } });
    const session = createDashboardSession(
      setup([...disputeAnswers(model), ...courtAnswers(100, 0n, false, TIMES)]).config,
    );
    expect(await session.readCasesCard(100, juror)).toEqual({
      status: "error",
      kind: "inconsistent",
      chainId: 100,
      account: juror,
    });
    expect(await session.readOngoingCases(100, juror)).toEqual({
      status: "error",
      kind: "inconsistent",
      chainId: 100,
      account: juror,
    });
  });

  it("returns the empty card and no Ongoing card for an account with no case", async () => {
    const { config } = casesSetup([], []);
    const session = createDashboardSession(config);
    expect(await session.readCasesCard(100, juror)).toMatchObject({
      status: "ok",
      card: { total: 0, votePending: 0, active: 0, closed: 0, nextDeadlineMs: null },
    });
    expect(await session.readOngoingCases(100, juror)).toMatchObject({ status: "ok", openCount: 0, cards: [] });
  });

  it("gives an error, never zero counts or no case, when the draws or a chain read fail, or a seat is another account's", async () => {
    const failing = casesSetup(
      models,
      [
        [0n, false],
        [15n, true],
      ],
      { failAggregate: (index) => index === 2 || index === 5 },
    );
    const session = createDashboardSession(failing.config);
    expect(await session.readCasesCard(100, juror)).toMatchObject({ status: "error", kind: "read-failed" });
    expect(await session.readOngoingCases(100, juror)).toMatchObject({ status: "error", kind: "read-failed" });

    serveSubgraph({ draws: { status: 500 } });
    const noDraws = createDashboardSession(setup([]).config);
    expect(await noDraws.readCasesCard(100, juror)).toMatchObject({ status: "error", kind: "subgraph-failed" });
    expect(await noDraws.readOngoingCases(100, juror)).toMatchObject({ status: "error", kind: "subgraph-failed" });

    const model = openModel(5n, 2, 10n, [me(false)]);
    serveSubgraph({ draws: { rows: [drawRow(juror, 5, 0, 1)] } });
    const wrongSeat = createDashboardSession(
      setup([...disputeAnswers(model), ...courtAnswers(100, 0n, false, TIMES)]).config,
    );
    expect(await wrongSeat.readOngoingCases(100, juror)).toMatchObject({ status: "error", kind: "inconsistent" });
  });
});

// Case results (D-40)

describe("readCaseResults (My Cases cards, D-40)", () => {
  // The account's seats 0 and 2 of a 3-seat current round: "-" nothing done, "c" committed, "v" voted (a vote in a court
  // that hides them keeps its commit), "" no seat there; then the case's group in the evidence, commit, vote, appeal and
  // execution periods, and last in the vote period of a court that hides its votes.
  const groups = [
    ["", "active", "active", "active", "active", "closed", "active"],
    ["-", "active", "vote-pending", "vote-pending", "active", "closed", "active"],
    ["c", "active", "active", "vote-pending", "active", "closed", "vote-pending"],
    ["v", "active", "active", "active", "active", "closed", "active"],
    ["-c", "active", "vote-pending", "vote-pending", "active", "closed", "vote-pending"],
    ["c-", "active", "vote-pending", "vote-pending", "active", "closed", "vote-pending"],
    ["cc", "active", "active", "vote-pending", "active", "closed", "vote-pending"],
    ["-v", "active", "vote-pending", "vote-pending", "active", "closed", "active"],
    ["v-", "active", "vote-pending", "vote-pending", "active", "closed", "active"],
    ["cv", "active", "active", "vote-pending", "active", "closed", "vote-pending"],
    ["vc", "active", "active", "vote-pending", "active", "closed", "vote-pending"],
    ["vv", "active", "active", "active", "active", "closed", "active"],
  ] as const;

  it("gives every case the group the Cases card counts it in, ascending by number, whatever the order of the Draw rows", async () => {
    const seat = (state: string | undefined, hidden: boolean): SeatModel =>
      state === undefined
        ? them(false)
        : me(state === "v", 0n, state === "c" || (state === "v" && hidden) ? { commit: SOME_COMMIT } : {});
    // Each in a court that shows its votes (0) and in one that hides them (15), after a round where the account missed
    // its vote.
    const cases = groups.flatMap(([seats, evidence, commit, vote, appeal, execution, hiddenVote]) =>
      [evidence, commit, vote, appeal, execution].flatMap((group, period) => [
        { seats, group, period, subcourtID: 0n },
        { seats, group: period === 2 ? hiddenVote : group, period, subcourtID: 15n },
      ]),
    );
    const models = cases.map(({ seats, period, subcourtID }, index): DisputeModel => ({
      chainId: 100,
      disputeId: BigInt(index + 1),
      subcourtID,
      period,
      rounds: [
        { seats: [me(false), them(true)] },
        { seats: [seat(seats[0], subcourtID === 15n), them(false), seat(seats[1], subcourtID === 15n)] },
      ],
    }));
    const { config } = setup([
      ...models.flatMap((model) => disputeAnswers(model)),
      ...courtAnswers(100, 0n, false, TIMES),
      ...courtAnswers(100, 15n, true, TIMES),
    ]);
    const rows = models.flatMap((model) => drawRowsOf(model, juror));
    const shuffled = [2, 0, 1].flatMap((rest) => rows.filter((_, index) => index % 3 === rest));
    serveSubgraph({ draws: { rows: shuffled }, shifts: { rows: [] } });
    const session = createDashboardSession(config);
    const results = await session.readCaseResults(100, juror);
    if (results.status !== "ok") throw new Error("expected ok");
    expect(results.cases.map(({ disputeId, group }) => [disputeId, group])).toEqual(
      cases.map(({ group }, index) => [BigInt(index + 1), group]),
    );
    const inGroup = (name: string) => results.cases.filter(({ group }) => group === name).length;
    expect(await session.readCasesCard(100, juror)).toMatchObject({
      listedSeats: results.listedSeats,
      card: {
        total: 120,
        votePending: inGroup("vote-pending"),
        active: inGroup("active"),
        closed: inGroup("closed"),
      },
    });
  });

  it("reads the courts and the current round's votes of the open cases only, each once and at one block", async () => {
    const open: DisputeModel = {
      ...openModel(10n, 2, 1n, [], 15n),
      rounds: [{ seats: [me(true, 1n), them(true, 1n)] }, { seats: [them(false), me(false)] }],
    };
    const closed = { ...oneRound(11n, me(true, 1n)), subcourtID: 7n };
    serveSubgraph({
      draws: { rows: [open, closed].flatMap((model) => drawRowsOf(model, juror)) },
      shifts: { rows: [] },
    });
    const { config, calls } = setup([
      ...[open, closed].flatMap((model) => disputeAnswers(model)),
      ...courtAnswers(100, 15n, true, TIMES),
    ]);
    expect(await createDashboardSession(config).readCaseResults(100, juror)).toMatchObject({ status: "ok" });
    expect(
      innerCalls(calls)
        .map(({ data }) => data)
        .sort(),
    ).toEqual(
      [
        calldata("disputes(uint256)", 10n),
        calldata("disputes(uint256)", 11n),
        calldata("getDispute(uint256)", 10n),
        calldata("getDispute(uint256)", 11n),
        calldata("courts(uint256)", 15n),
        calldata("getSubcourt(uint96)", 15n),
        calldata("getVote(uint256,uint256,uint256)", 10n, 1n, 1n),
      ].sort(),
    );
    expect(calls.filter(({ method }) => method === "eth_blockNumber")).toHaveLength(1);
    expect(calls.filter(({ method }) => method === "eth_call").map(({ block }) => block)).toEqual(
      Array(4).fill("0x100"),
    );
  });

  it("gives inconsistent for one seat the chain gives to another account in the commit and vote periods, and trusts the list in the others", async () => {
    for (const seats of [
      [me(false), them(false)],
      [them(false), me(false)],
    ]) {
      const statuses = [];
      for (const period of [0, 1, 2, 3]) {
        const model: DisputeModel = { chainId: 100, disputeId: 5n, period, rounds: [{ seats }] };
        serveSubgraph({ draws: { rows: [drawRow(juror, 5, 0, 0), drawRow(juror, 5, 0, 1)] }, shifts: { rows: [] } });
        const { config } = setup([...disputeAnswers(model), ...courtAnswers(100, 0n, false, TIMES)]);
        const result = await createDashboardSession(config).readCaseResults(100, juror);
        statuses.push(result.status === "error" ? result.kind : result.status);
      }
      expect(statuses).toEqual(["ok", "inconsistent", "inconsistent", "ok"]);
    }
  });

  it("gives the round, the kind of court and the deadline of an open case while the account has a seat in its current round, its vote sent or not", async () => {
    const mine: RoundModel = { seats: [me(false), them(false)] };
    const committed: RoundModel = { seats: [me(false, 0n, { commit: SOME_COMMIT }), them(false)] };
    const revealed: RoundModel = { seats: [me(true, 1n, { commit: SOME_COMMIT }), them(false)] };
    const others: RoundModel = { seats: [them(false), them(false)] };
    // Period, court (15 hides its votes and has longer periods), rounds, and what is expected; every period began at
    // 1000 s.
    const cases = [
      [0, 0n, [mine], { round: 0n, hiddenVotes: false, deadlineMs: 1_100_000 }],
      [0, 15n, [others, mine], { round: 1n, hiddenVotes: true, deadlineMs: 1_500_000 }],
      [1, 15n, [mine], { round: 0n, hiddenVotes: true, deadlineMs: 1_600_000 }],
      [1, 15n, [committed], { round: 0n, hiddenVotes: true, deadlineMs: 1_600_000 }],
      [2, 0n, [mine, mine], { round: 1n, hiddenVotes: false, deadlineMs: 1_300_000 }],
      [2, 15n, [revealed], { round: 0n, hiddenVotes: true, deadlineMs: 1_700_000 }],
      [3, 0n, [mine], { round: 0n, hiddenVotes: false, deadlineMs: 1_400_000 }],
      [0, 0n, [mine, others], null],
      [1, 15n, [mine, others], null],
      [2, 0n, [mine, others], null],
      [3, 0n, [mine, others], null],
      [4, 0n, [mine], null],
    ] as const;
    const models = cases.map(([period, subcourtID, rounds], index): DisputeModel => ({
      chainId: 100,
      disputeId: BigInt(index),
      subcourtID,
      period,
      lastPeriodChange: 1_000n,
      rounds,
    }));
    serveSubgraph({ draws: { rows: models.flatMap((model) => drawRowsOf(model, juror)) }, shifts: { rows: [] } });
    const { config } = setup([
      ...models.flatMap((model) => disputeAnswers(model)),
      ...courtAnswers(100, 0n, false, TIMES),
      ...courtAnswers(100, 15n, true, [500n, 600n, 700n, 800n]),
    ]);
    const results = await createDashboardSession(config).readCaseResults(100, juror);
    if (results.status !== "ok") throw new Error("expected ok");
    expect(results.cases.map(({ step }) => step)).toEqual(cases.map(([, , , step]) => step));
  });

  it("answers from the subgraph's lists while they are behind the chain: no step without the new round's draw, pending without the payout", async () => {
    const mine: RoundModel = { seats: [me(false), them(false)] };
    const drawnAgain: DisputeModel = { ...openModel(20n, 2, 1n, []), rounds: [mine, mine] };
    const paid = oneRound(21n, me(true, 1n));
    serveSubgraph({
      draws: { rows: [drawRow(juror, 20, 0, 0), ...drawRowsOf(paid, juror)] },
      shifts: { rows: [] },
    });
    const { config } = setup([
      ...[drawnAgain, paid].flatMap((model) => disputeAnswers(model)),
      ...courtAnswers(100, 0n, false, TIMES),
    ]);
    expect(await createDashboardSession(config).readCaseResults(100, juror)).toMatchObject({
      listedSeats: 2,
      cases: [
        { disputeId: 20n, group: "active", step: null, figures: { kind: "estimate", atStake: 1_000n * E18 } },
        { disputeId: 21n, group: "closed", step: null, figures: { kind: "pending", seats: 1, shifts: 0 } },
      ],
    });
  });

  it("gives the Coherence Reward and stake locked before the execution period, pending until every seat has its shift, then the net result", async () => {
    const open = openModel(10n, 2, 1n, [me(false), me(false)]);
    const paid = { ...oneRound(11n, me(true, 1n)), arbitrated: other, ruled: true };
    const partly = appealed(12n, [0n, 14n]);
    serveSubgraph({
      draws: { rows: [open, paid, partly].flatMap((model) => drawRowsOf(model, juror)) },
      shifts: {
        rows: [shiftRow(juror, 11, 0, 1n * 10n ** 16n, 0n), shiftRow(juror, 12, 0, 16n * E18, 1_100n * E18)],
      },
    });
    const { config } = setup([
      ...[open, paid, partly].flatMap((model) => disputeAnswers(model)),
      ...courtAnswers(100, 0n, false, TIMES),
    ]);
    const unruled = { arbitrated: getAddress(ARBITRABLE), ruled: false };
    expect(await createDashboardSession(config).readCaseResults(100, juror)).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      blockNumber: 0x100n,
      listedSeats: 5,
      cases: [
        {
          disputeId: 10n,
          period: 2,
          group: "vote-pending",
          dispute: unruled,
          step: { round: 0n, hiddenVotes: false, deadlineMs: 301_000 },
          figures: { kind: "estimate", coherenceReward: (2n * 3n * 10n ** 16n) / 3n, atStake: 2_000n * E18 },
        },
        {
          disputeId: 11n,
          period: 4,
          group: "closed",
          dispute: { arbitrated: other, ruled: true },
          step: null,
          figures: { kind: "result", eth: 10n ** 16n, pnk: 0n },
        },
        {
          disputeId: 12n,
          period: 4,
          group: "closed",
          dispute: unruled,
          step: null,
          figures: { kind: "pending", seats: 2, shifts: 1 },
        },
      ],
    });
  });

  it("gives the net of both rounds once the second round is paid too", async () => {
    const both = appealed(12n, [6n, 14n]);
    serveSubgraph({
      draws: { rows: drawRowsOf(both, juror) },
      shifts: { rows: [shiftRow(juror, 12, 0, 16n * E18, 1_100n * E18), shiftRow(juror, 12, 1, 0n, -2_200n * E18)] },
    });
    const { config } = setup(disputeAnswers(both));
    expect(await createDashboardSession(config).readCaseResults(100, juror)).toMatchObject({
      status: "ok",
      cases: [{ disputeId: 12n, figures: { kind: "result", eth: 16n * E18, pnk: -1_100n * E18 } }],
    });
  });

  it("gives inconsistent, never Payout pending, for a Draw row of a round the chain does not have", async () => {
    const paid = oneRound(11n, me(true, 1n));
    serveSubgraph({
      draws: { rows: [drawRow(juror, 11, 0, 0), drawRow(juror, 11, 5, 0)] },
      shifts: { rows: [shiftRow(juror, 11, 0, 10n ** 16n, 0n)] },
    });
    expect(await createDashboardSession(setup(disputeAnswers(paid)).config).readCaseResults(100, juror)).toEqual({
      status: "error",
      kind: "inconsistent",
      chainId: 100,
      account: juror,
    });
  });

  it("gives an error when the shifts or the chain fail", async () => {
    const paid = oneRound(11n, me(true, 1n));
    serveSubgraph({ draws: { rows: drawRowsOf(paid, juror) }, shifts: { status: 500 } });
    expect(await createDashboardSession(setup(disputeAnswers(paid)).config).readCaseResults(100, juror)).toMatchObject({
      status: "error",
      kind: "subgraph-failed",
    });
    serveSubgraph({ draws: { rows: drawRowsOf(paid, juror) }, shifts: { rows: [] } });
    const failing = setup(disputeAnswers(paid), { failAggregate: () => true }).config;
    expect(await createDashboardSession(failing).readCaseResults(100, juror)).toMatchObject({
      status: "error",
      kind: "read-failed",
    });
  });
});

describe("readCaseHeader (case header, D-40)", () => {
  it("takes the seats from the chain, every round, whatever the subgraph lists", async () => {
    const both = appealed(12n, [6n, 0n]);
    serveSubgraph({ shifts: { rows: [shiftRow(juror, 12, 0, 0n, -1_000n * E18), shiftRow(juror, 99, 0, 5n, 5n)] } });
    const { config, calls } = setup(disputeAnswers(both));
    expect(await createDashboardSession(config).readCaseHeader(100, juror, 12n)).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      disputeId: 12n,
      blockNumber: 0x100n,
      period: 4,
      seats: 2,
      figures: { kind: "pending", seats: 2, shifts: 1 },
    });
    expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE))).toHaveLength(10);
  });

  it("gives the locked PNK before the execution period and not-drawn for a closed case without a seat", async () => {
    const open = openModel(10n, 1, 1n, [me(false), me(false)]);
    serveSubgraph({ shifts: { rows: [] } });
    expect(
      await createDashboardSession(setup(disputeAnswers(open)).config).readCaseHeader(100, juror, 10n),
    ).toMatchObject({
      status: "ok",
      seats: 2,
      figures: { kind: "estimate", atStake: 2_000n * E18 },
    });
    const closed = oneRound(11n, them(true, 1n));
    serveSubgraph({ shifts: { rows: [] } });
    expect(
      await createDashboardSession(setup(disputeAnswers(closed)).config).readCaseHeader(100, juror, 11n),
    ).toMatchObject({ status: "ok", seats: 0, figures: { kind: "not-drawn" } });
  });

  it("is unreadable, with no getVote sent, for a dispute with one vote slot more than CASE_HEADER_SLOT_LIMIT", async () => {
    const limit = 4096n;
    for (const lengths of [[limit + 1n], [3n, 7n, limit - 9n]]) {
      const model: DisputeModel = {
        chainId: 100,
        disputeId: 13n,
        period: 2,
        rounds: lengths.map((length) => ({ seats: [], length })),
      };
      serveSubgraph({ shifts: { rows: [] } });
      const { config, calls } = setup(disputeAnswers(model));
      expect(await createDashboardSession(config).readCaseHeader(100, juror, 13n)).toEqual({
        status: "unreadable",
        reason: "too-many-seats",
        chainId: 100,
        account: juror,
        disputeId: 13n,
      });
      expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE))).toEqual([]);
    }
    expect(BigInt(CASE_HEADER_SLOT_LIMIT)).toBe(limit);
  });

  it("is unreadable at once for round sizes of 2^64 and 2^256 - 1, and reads a dispute of exactly CASE_HEADER_SLOT_LIMIT slots", async () => {
    for (const length of [1n << 64n, (1n << 256n) - 1n]) {
      const model: DisputeModel = { chainId: 100, disputeId: 13n, period: 2, rounds: [{ seats: [], length }] };
      serveSubgraph({ shifts: { rows: [] } });
      const { config, calls } = setup(disputeAnswers(model));
      expect(await createDashboardSession(config).readCaseHeader(100, juror, 13n)).toMatchObject({
        status: "unreadable",
        reason: "too-many-seats",
      });
      expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE))).toEqual([]);
    }
    const atLimit: DisputeModel = {
      chainId: 100,
      disputeId: 14n,
      period: 2,
      rounds: [{ seats: [], length: BigInt(CASE_HEADER_SLOT_LIMIT) }],
    };
    serveSubgraph({ shifts: { rows: [] } });
    const { config, calls } = setup(disputeAnswers(atLimit));
    expect(await createDashboardSession(config).readCaseHeader(100, juror, 14n)).not.toMatchObject({
      status: "unreadable",
    });
    expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE)).length).toBeGreaterThan(0);
  });

  it("gives superseded, never an error, for a read overlapped by another account or none, after the account comes back", async () => {
    for (const between of [other, undefined]) {
      const both = appealed(12n, [6n, 0n]);
      const resolvers: ((response: Response) => void)[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise<Response>((resolve) => resolvers.push(resolve))),
      );
      let holdChain = true;
      const gate = holding(setup(disputeAnswers(both)).config, (method) => method === "eth_call" && holdChain);
      const session = createDashboardSession(gate.config);
      const first = session.readCaseHeader(100, juror, 12n);
      await vi.waitFor(() => expect(resolvers).toHaveLength(1));
      await vi.waitFor(() => expect(gate.held.length).toBeGreaterThan(0));
      const switched = session.readRewards(100, between);
      const shifts = (account: string) =>
        Response.json({ data: { tokenAndETHShifts: [shiftRow(account, 12, 0, 0n, -1_000n * E18)] } });
      resolvers[0]?.(shifts(juror));
      await pause(20);
      const second = session.readCaseHeader(100, juror, 12n);
      await vi.waitFor(() => expect(resolvers).toHaveLength(between === undefined ? 2 : 3));
      if (between !== undefined) resolvers[1]?.(shifts(between));
      resolvers[resolvers.length - 1]?.(shifts(juror));
      holdChain = false;
      gate.release();
      expect(await first).toEqual({ status: "superseded", chainId: 100, account: juror });
      expect(await second).toMatchObject({
        status: "ok",
        account: juror,
        figures: { kind: "pending", seats: 2, shifts: 1 },
      });
      expect(await switched).toEqual(
        between === undefined
          ? { status: "error", kind: "invalid-request" }
          : { status: "superseded", chainId: 100, account: between },
      );
    }
  });

  it("refuses a malformed dispute id and gives read-failed for a dispute the chain does not have", async () => {
    serveSubgraph({ shifts: { rows: [] } });
    const session = createDashboardSession(setup([]).config);
    for (const id of [-1n, 1, "1", 1n << 256n])
      expect(await session.readCaseHeader(100, juror, id)).toEqual({
        status: "error",
        kind: "invalid-request",
      });
    expect(await session.readCaseHeader(100, juror, 404n)).toMatchObject({ status: "error", kind: "read-failed" });
  });
});

// Request counts

/** A made-up juror with 300 disputes, 350 case-rounds and 525 seats (one subgraph page), every round paid, two
 * choices. */
function largeJurorShape(numberOfChoices = 2n): DisputeModel[] {
  let pairs = 175; // case-rounds where the juror holds 2 seats; the other 175 hold 1
  return Array.from({ length: 300 }, (_, i): DisputeModel => {
    const rounds = i < 50 ? 2 : 1;
    return {
      chainId: 100,
      disputeId: BigInt(5000 + i),
      period: 4,
      numberOfChoices,
      rounds: Array.from({ length: rounds }, (_, round) => {
        const two = pairs-- > 0;
        const length = round === 0 ? 3 : 7;
        const seats = [
          me(true, 1n),
          ...(two ? [me(true, 1n)] : []),
          ...Array.from({ length: length - (two ? 2 : 1) }, () => them(true, 1n)),
        ];
        return { seats, repartitions: BigInt(2 * length) };
      }),
    };
  });
}

describe("request counts (bounded reads)", () => {
  it("reads a large juror's Voting Performance in a bounded number of requests, and far fewer the second time", async () => {
    const models = largeJurorShape();
    const { config, calls } = performanceSetup(models);
    const session = createDashboardSession(config);
    const first = await session.readVotingPerformance(100, juror);
    expect(first).toMatchObject({ status: "ok", paidRounds: 350, countedRounds: 350, coherentRounds: 350 });
    const firstCalls = calls.filter((call) => call.method === "eth_call").length;
    const firstHeads = calls.filter((call) => call.method === "eth_blockNumber").length;
    await session.readVotingPerformance(100, juror);
    const secondCalls = calls.filter((call) => call.method === "eth_call").length - firstCalls;
    // Measured with viem 2.57.14's stock multicall chunks: 97 eth_call and one eth_blockNumber, then none.
    expect(firstCalls).toBeLessThanOrEqual(100);
    expect(firstHeads).toBe(1);
    expect(secondCalls).toBe(0);
  });

  it("reads a large juror's Cases card and Ongoing Cases in a bounded number of requests", async () => {
    const models = largeJurorShape();
    const { config, calls } = casesSetup(models, [[0n, false]]);
    const session = createDashboardSession(config);
    const [card, ongoing] = await Promise.all([
      session.readCasesCard(100, juror),
      session.readOngoingCases(100, juror),
    ]);
    expect(card).toMatchObject({ status: "ok", card: { total: 300, closed: 300 } });
    expect(ongoing).toMatchObject({ status: "ok", openCount: 0, cards: [] });
    // Measured: 11 eth_call (the disputes(id) bundle of 300 cases), shared by both cards.
    expect(calls.filter((call) => call.method === "eth_call").length).toBeLessThanOrEqual(12);
  });

  it("reads seat tallies above 512 choices one bundle per tallied round", async () => {
    const models = largeJurorShape(1_000n).slice(0, 50);
    const { config, calls } = performanceSetup(models);
    const result = await createDashboardSession(config).readVotingPerformance(100, juror);
    expect(result).toMatchObject({ status: "ok", paidRounds: 100, coherentRounds: 100 });
    // 50 last rounds tallied, each its own bundle, plus the disputes and seat bundles: measured 74.
    const sent = calls.filter((call) => call.method === "eth_call").length;
    expect(sent).toBeGreaterThanOrEqual(50);
    expect(sent).toBeLessThanOrEqual(75);
    expect(innerCalls(calls).filter((call) => call.data?.startsWith(GET_VOTE_COUNTER))).toEqual([]);
  });
});

// Late answers

describe("an answer that comes back after the session names no account (C3-account-switch)", () => {
  const models = [openModel(1050n, 2, 1_000n, [me(false)]), oneRound(11n, me(true, 1n))];
  const answers = [
    ...models.flatMap((model) => disputeAnswers(model)),
    ...courtAnswers(100, 0n, false, TIMES),
    ...courtsCardAnswers(100, juror, [7n], { "7": 5n * E18 }, { "7": "" }),
  ];
  const reads = {
    readVotingPerformance: (session: ReturnType<typeof createDashboardSession>) =>
      session.readVotingPerformance(100, juror),
    readCasesCard: (session: ReturnType<typeof createDashboardSession>) => session.readCasesCard(100, juror),
    readOngoingCases: (session: ReturnType<typeof createDashboardSession>) => session.readOngoingCases(100, juror),
    readCaseResults: (session: ReturnType<typeof createDashboardSession>) => session.readCaseResults(100, juror),
    readCaseHeader: (session: ReturnType<typeof createDashboardSession>) => session.readCaseHeader(100, juror, 11n),
    readCourtsCard: (session: ReturnType<typeof createDashboardSession>) => session.readCourtsCard(100, juror),
  } as const;
  const serve = () =>
    serveSubgraph({ draws: { rows: models.flatMap((model) => drawRowsOf(model, juror)) }, shifts: { rows: [] } });

  for (const [name, read] of Object.entries(reads))
    it(`gives superseded from ${name} when the session names no account while its last chain request is in flight`, async () => {
      serve();
      let counted = 0;
      const dry = holding(setup(answers).config, () => (counted++, false));
      expect(await read(createDashboardSession(dry.config))).toMatchObject({ status: "ok" });
      serve();
      let sent = 0;
      const gate = holding(setup(answers).config, () => ++sent === counted);
      const session = createDashboardSession(gate.config);
      const late = read(session);
      await vi.waitFor(() => expect(gate.held).toHaveLength(1));
      expect(await session.readRewards(100, undefined)).toEqual({ status: "error", kind: "invalid-request" });
      gate.release();
      expect(await late).toEqual({ status: "superseded", chainId: 100, account: juror });
    });
});
