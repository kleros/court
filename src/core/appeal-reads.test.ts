// @vitest-environment node
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbi,
  type Abi,
  type AbiFunction,
  type Address,
  type Hex,
} from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  createAppealSession,
  readAppealRules,
  readExecutedRuling,
  readLoserDeadline,
  type ExecutedRulingResult,
} from "./appeal-reads.ts";
import type { CourtChainId } from "./chains.ts";
import { Period } from "./dispute.ts";
import { appealOracle } from "./testing/appeal-oracle.ts";
import {
  appealChain,
  appealChainTransport,
  appealConfig,
  appealErrors,
  appealTopics as TOPICS,
  ARBITRATORS,
  fakeClock,
  logRange,
  memoryStorage,
  rawLog,
  replayTransport,
  T0,
  timestampOf,
  word,
  type AppealChain,
} from "./testing/appeal-fixture.ts";

// Fake code stands for each recognised family, as in master's src/temp/appeal-display-reads.test.js (origin/master
// 6df637a): the real code hashes are tested in appeal-rules.test.ts. The oracle's flow vectors use the same table.
vi.mock("./appeal-families.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./appeal-families.ts")>();
  const { appealOracle: oracle } = await import("./testing/appeal-oracle.ts");
  return { ...actual, RECOGNISED_CODE: oracle.fakeTable };
});

// Ports (master's file -> here):
// - appeal-display-reads.test.js: every fetchExecutedRuling and fetchAppealRules test is an oracle flow vector below
//   (master's own outcome and requests, replayed), and the cache and request-count assertions are ported on the fake
//   chain with these named differences: C7 (nothing is kept across page sessions, so master's stored entry has no
//   counterpart; in the same session an applied ruling from a full read needs no request; the funding confirmation is
//   never kept), P21 (a failed rules read is an error, not "unknown").
// - use-appeal-display.test.js (hook gates): "reads nothing before execution", "never a stale value" (each call returns
//   its own result; identical calls in flight share one read), "known deadline", "unknown", "nothing outside the
//   appeal period"; P21 as above.
// - dispute-timeline.test.js (deadline rules): the countdown, "concluded", "same time = nothing", "general note",
//   "extension after the end" are deadline values here (C13: bigint, the clock is the page's; C6/D-33: a call with a
//   longer appeal period gives the later deadline); hiding the notice at the period's end and the countdown text are
//   the page's (C11); a start that is not a number cannot be passed (C13).

const ARBITRABLE = appealOracle.meta.addresses.arbitrable as Address;
const CLONE_TARGET = appealOracle.meta.addresses.cloneTarget as Address;
const IMPLEMENTATION = appealOracle.meta.addresses.implementation as Address;
const CLONE_CODE = `0x363d3d373d3d3d363d73${CLONE_TARGET.slice(2)}5af43d82803e903d91602b57fd5bf3`;
const EIP1967_SLOT = BigInt("0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc").toString();
const EXECUTION_BLOCK = 500000;
const DAY_BLOCKS = 7200;
const MAX_UINT = (1n << 256n) - 1n;
const PREFIX = "@@kleros/court/executed-ruling/v2";

const rulingLog = (
  block: number,
  ruling: bigint | number,
  options: { chainId?: 1 | 100; disputeId?: number; logIndex?: number } = {},
) =>
  rawLog(
    ARBITRABLE,
    block,
    [TOPICS.Ruling, word(ARBITRATORS[options.chainId ?? 1]), word(options.disputeId ?? 7)],
    word(ruling),
    options.logIndex ?? 0,
  );

const executed = (
  overrides: {
    courtRuling?: bigint;
    lastPeriodChange?: bigint;
    disputeId?: bigint;
    ruled?: boolean;
    period?: number;
  } = {},
) => ({
  disputeId: overrides.disputeId ?? 7n,
  dispute: {
    period: overrides.period ?? Period.execution,
    ruled: overrides.ruled ?? true,
    arbitrated: ARBITRABLE,
    lastPeriodChange: overrides.lastPeriodChange ?? BigInt(T0 + 12 * EXECUTION_BLOCK),
  },
  courtRuling: overrides.courtRuling ?? 0n,
  lastRound: 0n,
});

function setup(chain: AppealChain, options: { clock?: ReturnType<typeof fakeClock> } = {}) {
  const wire = appealChainTransport(chain);
  const config = appealConfig(wire.transport);
  const clock = options.clock ?? fakeClock();
  const session = createAppealSession({ clock });
  return { wire, config, session, clock };
}

/** eth_call data -> answer for `fn(...args)` returning `values`, encoded from the signatures written here. */
function answers(abi: Abi, rows: readonly [string, readonly unknown[], readonly unknown[]][]): Record<string, Hex> {
  const out: Record<string, Hex> = {};
  for (const [name, args, values] of rows) {
    const fn = abi.find((item): item is AbiFunction => item.type === "function" && item.name === name) as AbiFunction;
    const data = encodeFunctionData({ abi: [fn], functionName: name, args: args as never }).toLowerCase();
    out[data] = encodeAbiParameters(fn.outputs, values as never);
  }
  return out;
}

const curateLightAbi = parseAbi([
  "function arbitratorDisputeIDToItemID(address, uint256) view returns (bytes32)",
  "function getItemInfo(bytes32) view returns (uint8, uint256, uint256)",
  "function getRequestInfo(bytes32, uint256) view returns (bool, uint256, uint256, bool, address[3], uint256, uint8, address, bytes, uint256)",
  "function getRoundInfo(bytes32, uint256, uint256) view returns (bool, uint256[3], bool[3], uint256)",
]);
const ITEM: Hex = "0x3b1ea7a279a81c8eb3e12555da61b660b425cc2470ce6b49fab7ba5dc52581ae";
function curateLightCalls(hasPaid: readonly [boolean, boolean, boolean]) {
  return {
    [ARBITRABLE]: answers(curateLightAbi, [
      ["arbitratorDisputeIDToItemID", [ARBITRATORS[1], 7n], [ITEM]],
      ["getItemInfo", [ITEM], [0, 1n, 0n]],
      [
        "getRequestInfo",
        [ITEM, 0n],
        [true, 7n, 0n, true, [ARBITRABLE, ARBITRABLE, ARBITRABLE], 2n, 1, ARBITRATORS[1], "0x", 0n],
      ],
      ["getRoundInfo", [ITEM, 0n, 1n], [false, [0n, 0n, 0n], hasPaid, 0n]],
    ]),
  };
}
const curateLightChain = (hasPaid: readonly [boolean, boolean, boolean], logs = [rulingLog(EXECUTION_BLOCK + 2, 1)]) =>
  appealChain({ logs, code: { [ARBITRABLE]: CLONE_CODE, [CLONE_TARGET]: "0xa3" }, calls: curateLightCalls(hasPaid) });

const multiplierCalls = (value: bigint) =>
  answers(parseAbi(["function loserAppealPeriodMultiplier() view returns (uint256)"]), [
    ["loserAppealPeriodMultiplier", [], [value]],
  ]);

// ---------------------------------------------------------------------------------------------------------------

describe("the reads on the oracle flow vectors (recorded requests replayed, recorded outcome)", () => {
  /** Vectors whose recorded outcome has no applied ruling: ours. */
  const NO_VALUE: Record<string, unknown> = {
    "windowed scan: two values within 7 days": { status: "unreadable", reason: "several-values" },
    "no Ruling log": { status: "unreadable", reason: "no-ruling-log" },
    "RPC behind the execution period": { status: "unreadable", reason: "head-before-start" },
    "windowed scan: refused even at 100 blocks": { status: "error", kind: "range" },
    "windowed scan: block 1 not before the start": { status: "unreadable", reason: "start-before-first-block" },
    "malformed Ruling data": { status: "unreadable", reason: "malformed-data" },
    "whole range refused for a reason other than its range": { status: "error", kind: "rpc" },
    // D-57: a null log list is an error, never "no log".
    "eth_getLogs answers null": { status: "error", kind: "rpc" },
    "Ruling logs of another round's appeal period dated before the start": {
      status: "unreadable",
      reason: "no-ruling-log",
    },
  };
  /** Vectors whose recorded outcome has no confirmed reason: ours. */
  const NO_REASON: Record<string, unknown> = {
    "Curate light clone: both funded": { status: "unreadable", reason: "unexpected", what: "funded sides" },
    "unknown contract: no funding read": { status: "unknown" },
    "PoH v2: another implementation behind the proxy": { status: "unknown" },
    "applied 2^256 - 1 differs from the court's, unknown contract": { status: "unknown" },
    "binaryProxy2019: no reader": { status: "unknown", family: "binaryProxy2019" },
    "testnet: the applied ruling is read, no funding reader": { status: "unknown" },
  };
  /** Named differences: ours sends fewer requests (C8: more than 64 Ruling logs whose headers would be read is
   * unreadable). */
  const DIFFERS: Record<string, unknown> = {
    "more than 64 Ruling logs with one value": { status: "unreadable", reason: "too-many-logs" },
  };

  it("give the recorded applied ruling and reason with the recorded requests, on every executed vector", async () => {
    const executedRows = appealOracle.flows.filter((row) => row.kind === "executed");
    expect(executedRows.length).toBe(27);
    const counts = { applied: 0, confirmed: 0, noReason: 0, noValue: 0, differs: 0, recordedStored: 0 };
    for (const row of executedRows) {
      const named = DIFFERS[row.name];
      const replay = replayTransport(row.requests, named === undefined ? "sequence" : "lookup");
      const session = createAppealSession({ clock: fakeClock() });
      const input = row.input as Record<string, string | number>;
      const chainId = Number(input.chainId) as CourtChainId;
      const ours = await readExecutedRuling(appealConfig(replay.transport), session, chainId, {
        disputeId: BigInt(input.disputeId as string),
        dispute: {
          period: Period.execution,
          ruled: true,
          arbitrated: input.arbitrable as Address,
          lastPeriodChange: BigInt(input.lastPeriodChange as string),
        },
        courtRuling: BigInt(input.courtRuling as string),
        lastRound: BigInt(input.lastRound as number),
      });
      const label = { name: row.name };
      expect({ ...label, mismatches: replay.mismatches }).toEqual({ ...label, mismatches: [] });
      const recorded = row.outcome as { applied: string | null; reasonConfirmed?: boolean };
      if (named !== undefined) {
        expect({ ...label, ours }).toEqual({ ...label, ours: named });
        expect(replay.sent.length).toBeLessThan(row.requestCount);
        counts.differs++;
        continue;
      }
      expect({ ...label, sent: replay.sent.length }).toEqual({ ...label, sent: row.requestCount });
      // C7: the recorded read stores an entry here; ours keeps nothing across page sessions.
      counts.recordedStored += row.cached;
      if (recorded.applied === null) {
        expect({ ...label, ours }).toEqual({ ...label, ours: NO_VALUE[row.name] ?? "missing expectation" });
        counts.noValue++;
        continue;
      }
      const applied = ours as Extract<ExecutedRulingResult, { status: "applied" }>;
      expect({ ...label, status: ours.status, applied: applied.applied?.toString(), source: applied.source }).toEqual({
        ...label,
        status: "applied",
        applied: recorded.applied,
        source: "chain",
      });
      if (recorded.reasonConfirmed === undefined) {
        expect({ ...label, sameAsCourt: applied.sameAsCourt }).toEqual({ ...label, sameAsCourt: true });
        counts.applied++;
      } else if (recorded.reasonConfirmed) {
        expect({ ...label, ours }).toMatchObject({
          ...label,
          ours: { sameAsCourt: false, reason: { status: "confirmed" } },
        });
        counts.confirmed++;
      } else {
        expect({ ...label, ours }).toMatchObject({
          ...label,
          ours: { sameAsCourt: false, reason: NO_REASON[row.name] ?? "missing" },
        });
        counts.noReason++;
      }
    }
    expect(counts).toEqual({ applied: 7, confirmed: 4, noReason: 6, noValue: 9, differs: 1, recordedStored: 11 });
  });

  it("give the recorded appeal rules with the recorded requests, and an error where the recorded read gave none (P21)", async () => {
    const ruleRows = appealOracle.flows.filter((row) => row.kind === "rules");
    expect(ruleRows.length).toBe(13);
    for (const row of ruleRows) {
      const replay = replayTransport(row.requests, "sequence");
      const session = createAppealSession({ clock: fakeClock() });
      const input = row.input as { chainId: number; arbitrable: Address };
      const ours = await readAppealRules(
        appealConfig(replay.transport),
        session,
        input.chainId as CourtChainId,
        input.arbitrable,
      );
      const recorded = row.outcome as { family?: string; multiplier?: string };
      const label = { name: row.name };
      expect({ ...label, mismatches: replay.mismatches, sent: replay.sent.length }).toEqual({
        ...label,
        mismatches: [],
        sent: row.requestCount,
      });
      const expected =
        recorded.family === undefined
          ? { status: "error", kind: "rpc" }
          : recorded.family === "undefined"
            ? { status: "unknown" }
            : recorded.multiplier === undefined
              ? { status: "known", family: recorded.family }
              : { status: "known", family: recorded.family, multiplier: BigInt(recorded.multiplier) };
      expect({ ...label, ours }).toEqual({ ...label, ours: expected });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("readExecutedRuling on the fake chain", () => {
  it("reads the Ruling logs from the first block of the execution period, then the value costs no request in the same session (C7)", async () => {
    const chain = appealChain({
      logs: [
        rulingLog(EXECUTION_BLOCK - 1, 1),
        rulingLog(EXECUTION_BLOCK, 2),
        rulingLog(EXECUTION_BLOCK + 8 * DAY_BLOCKS, 2),
      ],
    });
    const { wire, config, session } = setup(chain);
    const first = await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }));
    expect(first).toEqual({
      status: "applied",
      applied: 2n,
      courtRuling: 2n,
      position: { blockNumber: EXECUTION_BLOCK, logIndex: 0 },
      source: "chain",
      sameAsCourt: true,
    });
    // The whole chain in one request: the log before the execution period is dropped by its block's timestamp.
    expect(wire.getLogs().map(logRange)).toEqual([[0, chain.latest]]);
    expect(wire.calls).toHaveLength(5); // The head, the logs and the 3 log blocks.

    wire.calls.length = 0;
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toMatchObject({
      applied: 2n,
      source: "session",
    });
    expect(wire.calls).toHaveLength(0);

    // Another page session reads the chain again, with the same requests.
    const again = createAppealSession({ clock: fakeClock() });
    expect(await readExecutedRuling(config, again, 1, executed({ courtRuling: 2n }))).toEqual(first);
    expect(wire.calls).toHaveLength(5);
  });

  it("scans every window from the execution period's start for 7 days when the provider refuses the whole range", async () => {
    const chain = appealChain({
      maxRange: 10000,
      logs: [rulingLog(EXECUTION_BLOCK + 5, 2), rulingLog(EXECUTION_BLOCK + 6 * DAY_BLOCKS, 1)],
    });
    const { wire, config, session } = setup(chain);
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toEqual({
      status: "unreadable",
      reason: "several-values",
    });
    const [, ...scans] = wire.getLogs().map(logRange);
    expect(scans.length).toBeGreaterThan(5);
    expect(Math.min(...scans.map(([from]) => from))).toBe(EXECUTION_BLOCK);
    expect(Math.max(...scans.map(([, to]) => to))).toBe(EXECUTION_BLOCK + 7 * DAY_BLOCKS);
    for (const [from, to] of scans) {
      expect(from).toBeGreaterThanOrEqual(EXECUTION_BLOCK);
      expect(to).toBeLessThanOrEqual(chain.latest);
    }
  });

  it("finds only the logs of the execution period when scanning from its start", async () => {
    const chain = appealChain({
      maxRange: 10000,
      logs: [rulingLog(EXECUTION_BLOCK - 1, 1), rulingLog(EXECUTION_BLOCK, 2)],
    });
    const { config, session } = setup(chain);
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toMatchObject({ applied: 2n });
  });

  it("does not keep an unreadable ruling", async () => {
    const chain = appealChain();
    const { config, session } = setup(chain);
    expect(await readExecutedRuling(config, session, 1, executed())).toEqual({
      status: "unreadable",
      reason: "no-ruling-log",
    });
    chain.logs = [rulingLog(EXECUTION_BLOCK + 1, 0)];
    expect(await readExecutedRuling(config, session, 1, executed())).toMatchObject({ applied: 0n, sameAsCourt: true });
  });

  it("is unreadable when the RPC has not reached the execution period", async () => {
    const { wire, config, session } = setup(appealChain({ latest: EXECUTION_BLOCK - 10 }));
    expect(await readExecutedRuling(config, session, 1, executed())).toEqual({
      status: "unreadable",
      reason: "head-before-start",
    });
    expect(wire.getLogs()).toHaveLength(0);
  });

  it("confirms the reason from a Curate light clone's last round (Gnosis 1042), and reads the funding again on every call", async () => {
    const confirmed = setup(curateLightChain([false, true, false]));
    expect(
      await readExecutedRuling(confirmed.config, confirmed.session, 1, executed({ courtRuling: 2n })),
    ).toMatchObject({
      applied: 1n,
      sameAsCourt: false,
      reason: { status: "confirmed" },
    });

    // Both sides funded can't be the last round: no reason.
    const both = setup(curateLightChain([false, true, true]));
    expect(await readExecutedRuling(both.config, both.session, 1, executed({ courtRuling: 2n }))).toMatchObject({
      applied: 1n,
      reason: { status: "unreadable", reason: "unexpected", what: "funded sides" },
    });
    for (const { wire, config, session } of [confirmed, both]) {
      wire.calls.length = 0;
      expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toMatchObject({
        applied: 1n,
        source: "session",
      });
      expect(wire.calls.filter((call) => call.method === "eth_call").length).toBeGreaterThan(0);
      expect(wire.getLogs()).toHaveLength(0);
    }
  });

  it("gives no reason, without reading funding, for an unknown contract", async () => {
    const { wire, config, session } = setup(
      appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 2, 2)], code: { [ARBITRABLE]: "0xbeef" } }),
    );
    expect(await readExecutedRuling(config, session, 1, executed())).toMatchObject({
      applied: 2n,
      reason: { status: "unknown" },
    });
    expect(wire.calls.filter((call) => call.method === "eth_call")).toHaveLength(0);
  });

  it("reads nothing before execution, or outside the execution period", async () => {
    const { wire, config, session } = setup(appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 2, 2)] }));
    expect(await readExecutedRuling(config, session, 1, executed({ ruled: false }))).toEqual({
      status: "not-executed",
    });
    expect(await readExecutedRuling(config, session, 1, executed({ period: Period.appeal }))).toEqual({
      status: "not-execution-period",
    });
    expect(await readExecutedRuling(config, session, 1, executed({ period: Period.appeal, ruled: true }))).toEqual({
      status: "not-execution-period",
    });
    expect(wire.calls).toHaveLength(0);
  });

  it("gives each call its own result; identical calls in flight share one read", async () => {
    const chain = appealChain({
      logs: [rulingLog(EXECUTION_BLOCK + 2, 1), rulingLog(EXECUTION_BLOCK + 3, 2, { disputeId: 8 })],
    });
    const { wire, config, session } = setup(chain);
    const [a, b, c] = await Promise.all([
      readExecutedRuling(config, session, 1, executed({ courtRuling: 1n })),
      readExecutedRuling(config, session, 1, executed({ courtRuling: 1n })),
      readExecutedRuling(config, session, 1, executed({ courtRuling: 2n, disputeId: 8n })),
    ]);
    expect(a).toBe(b);
    expect(a).toMatchObject({ applied: 1n });
    expect(c).toMatchObject({ applied: 2n });
    expect(wire.getLogs()).toHaveLength(2);
  });

  it("C14: any uint256 the arbitrable applied is its value", async () => {
    const { config, session } = setup(appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 1, MAX_UINT)] }));
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 1n }))).toMatchObject({
      applied: MAX_UINT,
      sameAsCourt: false,
      reason: { status: "unknown" },
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("verified rulings (C7)", () => {
  const twoValues = (maxRange: number) =>
    appealChain({ maxRange, logs: [rulingLog(EXECUTION_BLOCK + 2, 1), rulingLog(EXECUTION_BLOCK + 4, 2)] });

  it("never reads or writes the page's storage: with an entry stored for either of two values, the read stays unreadable", async () => {
    const keys = [`${PREFIX}/1/${ARBITRATORS[1]}/7`, `@@kleros/court/executed-ruling/v1/1/${ARBITRATORS[1]}/7`];
    for (const maxRange of [Infinity, 10000])
      for (const [applied, block] of [
        ["1", EXECUTION_BLOCK + 2],
        ["2", EXECUTION_BLOCK + 4],
      ] as const) {
        const text = JSON.stringify({ applied, blockNumber: String(block), logIndex: 0 });
        const storage = memoryStorage(Object.fromEntries(keys.map((key) => [key, text])));
        const used: string[] = [];
        const watched = {
          get length() {
            used.push("length");
            return storage.length;
          },
          key: (index: number) => (used.push("key"), storage.key(index)),
          getItem: (key: string) => (used.push("getItem"), storage.getItem(key)),
          setItem: (key: string, value: string) => (used.push("setItem"), storage.setItem(key, value)),
          removeItem: (key: string) => (used.push("removeItem"), storage.removeItem(key)),
        };
        // A page that passes its storage anyway: the session takes only the clock.
        const options = { storage: watched, clock: fakeClock() };
        const wire = appealChainTransport(twoValues(maxRange));
        const config = appealConfig(wire.transport);
        const result = await readExecutedRuling(config, createAppealSession(options), 1, executed({ courtRuling: 1n }));
        expect({ maxRange, applied, result, used }).toEqual({
          maxRange,
          applied,
          result: { status: "unreadable", reason: "several-values" },
          used: [],
        });
      }
  });

  it("keeps a full read's value in the session for that arbitrable and execution start only", async () => {
    const { config, session } = setup(appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 2, 2)] }));
    const input = executed({ courtRuling: 2n });
    expect(await readExecutedRuling(config, session, 1, input)).toMatchObject({ applied: 2n, source: "chain" });
    const other = { ...input, dispute: { ...input.dispute, arbitrated: CLONE_TARGET } };
    expect(await readExecutedRuling(config, session, 1, other)).toEqual({
      status: "unreadable",
      reason: "no-ruling-log",
    });
    const later = executed({ courtRuling: 2n, lastPeriodChange: BigInt(T0 + 12 * (EXECUTION_BLOCK + 3)) });
    expect(await readExecutedRuling(config, session, 1, later)).toEqual({
      status: "unreadable",
      reason: "no-ruling-log",
    });
    expect(await readExecutedRuling(config, session, 1, input)).toMatchObject({ applied: 2n, source: "session" });
  });

  it("keeps at most 256 verified values in the session", async () => {
    const chain = appealChain({
      logs: Array.from({ length: 258 }, (_, i) => rulingLog(EXECUTION_BLOCK + 1 + i, 1, { disputeId: 1000 + i })),
    });
    const { wire, config, session } = setup(chain);
    for (let i = 0; i < 258; i++)
      await readExecutedRuling(config, session, 1, executed({ courtRuling: 1n, disputeId: BigInt(1000 + i) }));
    wire.calls.length = 0;
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 1n, disputeId: 1257n }))).toMatchObject(
      { source: "session" },
    );
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 1n, disputeId: 1000n }))).toMatchObject(
      { source: "chain" },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("read budget and error kinds", () => {
  it("spends at most 1500 requests per call; the applied ruling stays when the funding read runs out (budget)", async () => {
    const chain = appealChain({
      maxRange: 100,
      code: { [ARBITRABLE]: "0xa2" },
      logs: [
        rulingLog(EXECUTION_BLOCK + 2, 1),
        rawLog(ARBITRATORS[1], 10, [TOPICS.AppealPossible, word(7), word(ARBITRABLE)]),
      ],
      calls: {
        [ARBITRABLE]: answers(
          parseAbi([
            "function externalIDtoLocalID(uint256) view returns (uint256)",
            "function disputes(uint256) view returns (bytes, bool, uint256, uint256)",
          ]),
          [
            ["externalIDtoLocalID", [7n], [3n]],
            ["disputes", [3n], ["0x", true, 0n, 7n]],
          ],
        ),
      },
    });
    const { wire, config, session } = setup(chain);
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toMatchObject({
      applied: 1n,
      reason: { status: "error", kind: "budget" },
    });
    expect(wire.calls.length).toBe(1500);
  });

  it("stops at its 30 s deadline (deadline)", async () => {
    const clock = fakeClock();
    const chain = appealChain({ maxRange: 100, logs: [rulingLog(EXECUTION_BLOCK + 2, 1)] });
    chain.override = () => {
      clock.advance(1000);
      return undefined;
    };
    const { wire, config, session } = setup(chain, { clock });
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 1n }))).toEqual({
      status: "error",
      kind: "deadline",
    });
    expect(wire.calls.length).toBe(31);
  });

  it("retries other errors after 500 ms and 2000 ms, then gives an rpc error; a range error at the smallest window is a range error", async () => {
    const clock = fakeClock();
    const chain = appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 2, 1)] });
    chain.override = (method) => (method === "eth_getLogs" ? { error: appealErrors.internal() } : undefined);
    const { wire, config, session } = setup(chain, { clock });
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 1n }))).toEqual({
      status: "error",
      kind: "rpc",
    });
    expect(wire.getLogs()).toHaveLength(3);
    expect(clock.now()).toBe(2500);

    const refused = setup(appealChain({ maxRange: 50, logs: [rulingLog(EXECUTION_BLOCK + 2, 1)] }));
    expect(await readExecutedRuling(refused.config, refused.session, 1, executed({ courtRuling: 1n }))).toEqual({
      status: "error",
      kind: "range",
    });
  });

  it("gives an rpc error for a chain without a read RPC or a KlerosLiquid address", async () => {
    const { config, session } = setup(appealChain());
    const bare = { ...config, rpcUrls: {}, contracts: {} };
    expect(await readExecutedRuling(bare, session, 1, executed())).toEqual({ status: "error", kind: "rpc" });
    expect(await readLoserDeadline({ ...config, rpcUrls: {} }, session, 1, deadlineInput())).toEqual({
      status: "error",
      kind: "rpc",
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------

function deadlineInput(
  overrides: { period?: number; courtRuling?: bigint; lastPeriodChange?: bigint; appealPeriodTime?: bigint } = {},
) {
  return {
    dispute: {
      period: overrides.period ?? Period.appeal,
      arbitrated: ARBITRABLE,
      lastPeriodChange: overrides.lastPeriodChange ?? 1643684591n,
    },
    courtRuling: overrides.courtRuling ?? 2n,
    appealPeriodTime: overrides.appealPeriodTime ?? 302400n,
  };
}

describe("readLoserDeadline", () => {
  it("is the losing side's deadline of a known contract, read again on every call (C6)", async () => {
    const { wire, config, session } = setup(appealChain({ code: { [ARBITRABLE]: "0xa1" } }));
    expect(await readLoserDeadline(config, session, 1, deadlineInput())).toEqual({
      status: "known",
      family: "realitySingleChain",
      deadline: 1643835791n,
    });
    await readLoserDeadline(config, session, 1, deadlineInput());
    expect(wire.calls.map((call) => call.method)).toEqual(["eth_getCode", "eth_getCode"]);
  });

  it("uses the Dispute Resolver's live multiplier", async () => {
    const chain = appealChain({ code: { [ARBITRABLE]: "0xa2" }, calls: { [ARBITRABLE]: multiplierCalls(5000n) } });
    const { config, session } = setup(chain);
    expect(
      await readLoserDeadline(
        config,
        session,
        1,
        deadlineInput({ appealPeriodTime: 216000n, lastPeriodChange: 1687128135n }),
      ),
    ).toEqual({
      status: "known",
      family: "disputeResolver",
      multiplier: 5000n,
      deadline: 1687236135n,
    });
    chain.calls = { [ARBITRABLE]: multiplierCalls(10000n) };
    expect(await readLoserDeadline(config, session, 1, deadlineInput())).toMatchObject({
      multiplier: 10000n,
      deadline: null,
    });
    chain.calls = { [ARBITRABLE]: multiplierCalls(MAX_UINT) };
    expect(await readLoserDeadline(config, session, 1, deadlineInput())).toMatchObject({ deadline: null });
  });

  it("is unknown for an unrecognised contract, and on a chain without a table with no request (C9)", async () => {
    const { wire, config, session } = setup(appealChain({ code: { [ARBITRABLE]: "0xbeef" } }));
    expect(await readLoserDeadline(config, session, 1, deadlineInput())).toEqual({ status: "unknown" });
    wire.calls.length = 0;
    expect(await readLoserDeadline(config, session, 11155111, deadlineInput())).toEqual({ status: "unknown" });
    expect(await readLoserDeadline(config, session, 10200, deadlineInput())).toEqual({ status: "unknown" });
    expect(wire.calls).toHaveLength(0);
  });

  it("P21: a read that fails is an error, not unknown", async () => {
    const chain = appealChain({ code: { [ARBITRABLE]: "0xa2" } }); // The multiplier read reverts.
    const { config, session } = setup(chain);
    expect(await readLoserDeadline(config, session, 1, deadlineInput())).toEqual({ status: "error", kind: "rpc" });
  });

  it("reads nothing outside the appeal period", async () => {
    const { wire, config, session } = setup(appealChain({ code: { [ARBITRABLE]: "0xa1" } }));
    for (const period of [Period.evidence, Period.commit, Period.vote, Period.execution])
      expect(await readLoserDeadline(config, session, 1, deadlineInput({ period }))).toEqual({
        status: "not-appeal-period",
      });
    expect(wire.calls).toHaveLength(0);
  });

  it("deadline rules of the timeline notice: ahead or passed alike (the clock is the page's), none when every side has the same time, later when the period is longer", async () => {
    const NOW = 1800000000n;
    const { config, session } = setup(appealChain({ code: { [ARBITRABLE]: "0xa1" } }));
    // A 3.5 day appeal period that started a day ago: the losing side's deadline is 18 h ahead.
    const ahead = await readLoserDeadline(config, session, 1, deadlineInput({ lastPeriodChange: NOW - 86400n }));
    expect(ahead).toMatchObject({ deadline: NOW + 64800n });
    const passed = await readLoserDeadline(config, session, 1, deadlineInput({ lastPeriodChange: NOW - 302400n }));
    expect(passed).toMatchObject({ deadline: NOW - 151200n });
    // The court's appeal time extended by an hour: the deadline moves by half of it (D-33).
    const extended = await readLoserDeadline(
      config,
      session,
      1,
      deadlineInput({ lastPeriodChange: NOW - 302400n, appealPeriodTime: 302400n + 3600n }),
    );
    expect(extended).toMatchObject({ deadline: NOW - 151200n + 1800n });

    const none = setup(appealChain({ code: { [ARBITRABLE]: "0xa7" } }));
    expect(await readLoserDeadline(none.config, none.session, 1, deadlineInput())).toEqual({
      status: "known",
      family: "binaryProxy2019",
      deadline: null,
    });
  });

  it("ruling 0: no deadline on an all-full family, the deadline on an rta-winner family", async () => {
    const curate = setup(appealChain({ code: { [ARBITRABLE]: CLONE_CODE, [CLONE_TARGET]: "0xa3" } }));
    expect(await readLoserDeadline(curate.config, curate.session, 1, deadlineInput({ courtRuling: 0n }))).toEqual({
      status: "known",
      family: "curateLight",
      deadline: null,
    });
    const reality = setup(appealChain({ code: { [ARBITRABLE]: "0xa1" } }));
    expect(
      await readLoserDeadline(reality.config, reality.session, 1, deadlineInput({ courtRuling: 0n })),
    ).toMatchObject({
      deadline: 1643835791n,
    });
  });

  it("recognises PoH v2 only while its EIP-1967 slot holds the recorded implementation", async () => {
    const chain = appealChain({
      code: { [ARBITRABLE]: "0xa4" },
      storage: { [ARBITRABLE]: { [EIP1967_SLOT]: BigInt(IMPLEMENTATION) } },
    });
    const { config, session } = setup(chain);
    expect(await readLoserDeadline(config, session, 1, deadlineInput())).toMatchObject({
      family: "pohV2",
      deadline: 1643835791n,
    });
    for (const value of [BigInt(IMPLEMENTATION) | (1n << 200n), 1n, 0n]) {
      chain.storage = { [ARBITRABLE]: { [EIP1967_SLOT]: value } };
      expect(await readLoserDeadline(config, session, 1, deadlineInput())).toEqual({ status: "unknown" });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("never throws on any answer", () => {
  const junk: unknown[] = [
    null,
    {},
    [],
    "",
    "0x",
    "0x1",
    "0xzz",
    `0x${"f".repeat(80)}`,
    7,
    true,
    { number: "0x1" },
    { number: "0x1", timestamp: `0x${"f".repeat(30)}` },
    [{}],
    [null],
    [{ address: ARBITRABLE, topics: "x" }],
    [{ address: ARBITRABLE, topics: [TOPICS.Ruling, word(ARBITRATORS[1]), word(7)], data: word(1), blockNumber: null }],
    [
      {
        address: ARBITRABLE,
        topics: [TOPICS.Ruling, word(ARBITRATORS[1]), word(7)],
        data: 5,
        blockNumber: "0x7a121",
        logIndex: "0x0",
        transactionHash: word(9),
      },
    ],
  ];
  const methods = ["eth_getBlockByNumber", "eth_getLogs", "eth_getCode", "eth_getStorageAt", "eth_call"];
  const allowed = new Set(["applied", "unreadable", "error", "unknown", "known"]);

  it("every read resolves to a result for every junk answer to every method", async () => {
    let runs = 0;
    for (const method of methods)
      for (const value of [...junk, undefined]) {
        for (const chain of [
          curateLightChain([false, true, false]),
          appealChain({ code: { [ARBITRABLE]: "0xa2" }, calls: { [ARBITRABLE]: multiplierCalls(5000n) } }),
        ]) {
          chain.override = (m) =>
            m === method ? (value === undefined ? { noResult: true } : { result: value }) : undefined;
          const { config, session } = setup(chain);
          const ruling = await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }));
          const deadline = await readLoserDeadline(config, session, 1, deadlineInput());
          expect(allowed.has(ruling.status)).toBe(true);
          expect(allowed.has(deadline.status)).toBe(true);
          if (ruling.status === "applied" && !ruling.sameAsCourt)
            expect(["confirmed", "not-confirmed", "unknown", "unreadable", "error"]).toContain(ruling.reason.status);
          runs++;
        }
      }
    expect(runs).toBe(methods.length * (junk.length + 1) * 2);
  });

  it("a log without its block number or with data that is not a word gives no value", async () => {
    const [noBlock, badData] = junk.slice(-2);
    for (const answer of [noBlock, badData]) {
      const chain = appealChain();
      chain.override = (m) => (m === "eth_getLogs" ? { result: answer } : undefined);
      const { config, session } = setup(chain);
      expect(["unreadable", "error"]).toContain((await readExecutedRuling(config, session, 1, executed())).status);
    }
  });

  it("ignores well-formed logs outside the requested blocks, of another address, or with other topics", async () => {
    const chain = appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 4, 2)] });
    const others = [
      rulingLog(chain.latest + 5, 1),
      rawLog(CLONE_TARGET, EXECUTION_BLOCK + 4, [TOPICS.Ruling, word(ARBITRATORS[1]), word(7)], word(1), 1),
      rulingLog(EXECUTION_BLOCK + 4, 1, { disputeId: 8, logIndex: 2 }),
      rawLog(ARBITRABLE, EXECUTION_BLOCK + 4, [TOPICS.Ruling], word(1), 3),
    ];
    // A provider that answers every log search with these logs too.
    chain.override = (method, params) => {
      if (method !== "eth_getLogs") return undefined;
      const filter = params[0] as { fromBlock: string; toBlock: string };
      const inRange = chain.logs.filter(
        (log) =>
          Number(log.blockNumber) >= Number(filter.fromBlock) && Number(log.blockNumber) <= Number(filter.toBlock),
      );
      return { result: [...inRange, ...others] };
    };
    const { config, session } = setup(chain);
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toMatchObject({
      applied: 2n,
      source: "chain",
    });
  });

  it("a log whose address or topics are missing or malformed is an error, never left out (D-57)", async () => {
    const base = rawLog(ARBITRABLE, EXECUTION_BLOCK + 3, [TOPICS.Ruling, word(ARBITRATORS[1]), word(7)], word(1), 1);
    const without = (field: string) => Object.fromEntries(Object.entries(base).filter(([key]) => key !== field));
    const malformed: unknown[] = [
      without("address"),
      { ...base, address: "0x12" },
      { ...base, address: 7 },
      without("topics"),
      { ...base, topics: "x" },
      { ...base, topics: [TOPICS.Ruling, null, word(7)] },
      { ...base, topics: [TOPICS.Ruling, "0x01", word(7)] },
    ];
    for (const log of malformed)
      for (const answer of [[log], [rulingLog(EXECUTION_BLOCK + 4, 2), log]]) {
        const chain = appealChain();
        chain.override = (method) => (method === "eth_getLogs" ? { result: answer } : undefined);
        const { config, session } = setup(chain);
        expect([
          log,
          answer.length,
          await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n })),
        ]).toEqual([log, answer.length, { status: "error", kind: "rpc" }]);
      }
  });

  it("a block header answered for another block is an error, never a date for the asked block", async () => {
    const chain = appealChain({ logs: [rulingLog(EXECUTION_BLOCK + 4, 2)] });
    chain.override = (method, params) =>
      method === "eth_getBlockByNumber" && params[0] !== "latest"
        ? {
            result: {
              number: `0x${(EXECUTION_BLOCK + 5).toString(16)}`,
              timestamp: `0x${(T0 + 12 * (EXECUTION_BLOCK + 5)).toString(16)}`,
            },
          }
        : undefined;
    const { config, session } = setup(chain);
    expect(await readExecutedRuling(config, session, 1, executed({ courtRuling: 2n }))).toEqual({
      status: "error",
      kind: "rpc",
    });
  });

  it("a garbage input resolves too", async () => {
    const { config, session } = setup(appealChain());
    const garbage = { disputeId: 7n, dispute: {} as never, courtRuling: 0n, lastRound: 0n };
    expect(await readExecutedRuling(config, session, 1, garbage)).toEqual({ status: "not-execution-period" });
    expect(await readLoserDeadline(config, session, 1, { ...deadlineInput(), dispute: {} as never })).toEqual({
      status: "not-appeal-period",
    });
  });
});

describe("the topics", () => {
  it("are the ERC-792 Ruling and the funding events' hashes", () => {
    expect(TOPICS.Ruling).toBe(keccak256(new TextEncoder().encode("Ruling(address,uint256,uint256)")));
    expect(timestampOf(appealChain(), 1)).toBe(T0 + 12);
  });
});
