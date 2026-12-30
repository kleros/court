// @vitest-environment node
import { getAddress, http, toFunctionSelector, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { CourtChainId } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import {
  Period,
  disputeExists,
  holdsDispute,
  isRoundTallyFinal,
  periodDeadline,
  readAccountVoteSlots,
  readCurrentRuling,
  readDispute,
  readDisputeRounds,
  readVote,
  readVoteCounter,
  showPassPeriod,
} from "./dispute.ts";
import {
  MULTICALL3,
  addresses,
  calldata,
  fixtureConfig,
  words,
  type Answer,
  type Call,
  type Word,
} from "./testing/rpc-fixture.ts";

const E18 = 10n ** 18n;
const MAX_UINT = 2n ** 256n - 1n;
const arbitrable = "0x00000000000000000000000000000000000ab1e0";
const alice = "0x00000000000000000000000000000000000a11ce";
const bob = "0x0000000000000000000000000000000000000b0b";
const carol = "0x00000000000000000000000000000000000ca201";
const commit = `0x${"ab".repeat(32)}` as const;
const zeroCommit = `0x${"00".repeat(32)}` as const;

/** disputes(uint256): the public getter of struct Dispute without its arrays (KlerosLiquid.sol:78-97), 8 static
 * words: uint96 subcourtID, address arbitrated, uint numberOfChoices, uint8 period, uint lastPeriodChange,
 * uint drawsInRound, uint commitsInRound, bool ruled. */
function disputesAnswer(chainId: 1 | 100, id: bigint, fields: readonly Word[]): Answer {
  return {
    chainId,
    to: addresses[chainId].klerosLiquid,
    data: calldata("disputes(uint256)", id),
    result: words(...fields),
  };
}

/** Head of offsets, then each uint[] as length + items. */
function uintArrays(...arrays: readonly (readonly Word[])[]): Word[] {
  const head: Word[] = [];
  const tail: Word[] = [];
  let offset = 32 * arrays.length;
  for (const array of arrays) {
    head.push(offset);
    tail.push(array.length, ...array);
    offset += 32 * (1 + array.length);
  }
  return [...head, ...tail];
}

/** getVote(uint256,uint256,uint256): (address account, bytes32 commit, uint choice, bool voted). */
function voteAnswer(
  id: bigint,
  appeal: number,
  voteID: number,
  account: `0x${string}`,
  vote: Partial<{ commit: `0x${string}`; choice: bigint; voted: boolean }> = {},
): Answer {
  return {
    chainId: 1,
    to: addresses[1].klerosLiquid,
    data: calldata("getVote(uint256,uint256,uint256)", id, appeal, voteID),
    result: words(account, vote.commit ?? zeroCommit, vote.choice ?? 0n, vote.voted ?? false),
  };
}

/** getVoteCounter(uint256,uint256): (uint winningChoice, uint[] counts, bool tied); the array starts after the 3 head
 * words, at 0x60. */
function voteCounterAnswer(
  id: bigint,
  appeal: number,
  winningChoice: bigint,
  counts: readonly Word[],
  tied: boolean,
): Answer {
  return {
    chainId: 1,
    to: addresses[1].klerosLiquid,
    data: calldata("getVoteCounter(uint256,uint256)", id, appeal),
    result: words(winningChoice, 0x60, tied, counts.length, ...counts),
  };
}

describe("readDispute", () => {
  it("decodes the 8 fields of disputes(id) in contract order", async () => {
    const { config, calls } = fixtureConfig([
      disputesAnswer(1, 1042n, [19, arbitrable, 2, 3, 1792413010, 3, 3, false]),
    ]);
    expect(await readDispute(config, 1, 1042n)).toEqual({
      subcourtID: 19n,
      arbitrated: getAddress(arbitrable),
      numberOfChoices: 2n,
      period: Period.appeal,
      lastPeriodChange: 1792413010n,
      drawsInRound: 3n,
      commitsInRound: 3n,
      ruled: false,
    });
    expect(calls).toHaveLength(1);
  });

  it("keeps a huge numberOfChoices exact and reads xKlerosLiquid on chain 100", async () => {
    const { config, calls } = fixtureConfig([
      disputesAnswer(100, 302n, [0, arbitrable, 2n ** 128n - 1n, 4, 1600000000, 500, 0, true]),
    ]);
    const dispute = await readDispute(config, 100, 302n);
    expect(dispute.numberOfChoices).toBe(2n ** 128n - 1n);
    expect(dispute.period).toBe(Period.execution);
    expect(dispute.ruled).toBe(true);
    expect(calls[0]?.to?.toLowerCase()).toBe(addresses[100].klerosLiquid);
  });
});

/** Fields of a dispute as the contract stores it, and of an id the mapping holds no dispute for. */
const DISPUTE = [2, arbitrable, 2, 4, 1552817736, 7, 0, true] as const;
const EMPTY = [0, zeroAddress, 0, 0, 0, 0, 0, false] as const;

/** The fixture with the two test networks configured too, on the same made-up addresses. */
function everyChain(answers: readonly Answer[]) {
  const { config, calls } = fixtureConfig(answers);
  const chains: CourtConfig = {
    ...config,
    rpcUrls: { ...config.rpcUrls, 10200: "https://rpc.invalid/10200", 11155111: "https://rpc.invalid/11155111" },
    contracts: { ...addresses, 10200: addresses[100], 11155111: addresses[1] },
  };
  return { config: chains, calls };
}

describe("holdsDispute", () => {
  const read = async (chainId: CourtChainId, fields: readonly Word[]) => {
    const to = chainId === 1 || chainId === 11155111 ? addresses[1].klerosLiquid : addresses[100].klerosLiquid;
    const { config, calls } = everyChain([
      { chainId, to, data: calldata("disputes(uint256)", 1048), result: words(...fields) },
    ]);
    const dispute = await readDispute(config, chainId, 1048n, { blockNumber: 77n });
    return { holds: () => holdsDispute(chainId, dispute), calls };
  };

  it("is true for a dispute read on any chain", async () => {
    for (const chainId of [1, 100, 10200, 11155111] as const) expect((await read(chainId, DISPUTE)).holds()).toBe(true);
  });

  it("is false for zeros on Gnosis, with no request after the read", async () => {
    const { holds, calls } = await read(100, EMPTY);
    expect(holds()).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("throws for zeros on every other chain, so they are neither a dispute nor a missing one", async () => {
    for (const chainId of [1, 10200, 11155111] as const) {
      const { holds } = await read(chainId, EMPTY);
      expect(holds).toThrow(`Chain ${chainId} answered an empty dispute`);
    }
  });
});

describe("disputeExists", () => {
  const at = { blockNumber: 77n };
  const good = (id: bigint) => disputesAnswer(1, id, DISPUTE);
  const withResult = (id: bigint, result: Hex): Answer => ({ ...good(id), result });
  const cut = words(...DISPUTE).slice(0, 2 + 2 * 64) as Hex;

  it("on Ethereum sends disputes(0) and disputes(id), failures allowed, in one Multicall3 call at the block", async () => {
    const { config, calls } = fixtureConfig([good(0n), good(1684n)]);
    expect(await disputeExists(config, 1, 1684n, at)).toBe(true);
    // aggregate3((address target, bool allowFailure, bytes callData)[]), word by word.
    const inner = (id: bigint) =>
      words(addresses[1].klerosLiquid, true, 0x60, 0x24).slice(2) +
      calldata("disputes(uint256)", id).slice(2).padEnd(128, "0");
    const data =
      toFunctionSelector("aggregate3((address,bool,bytes)[])") +
      words(0x20, 2, 0x40, 0x100).slice(2) +
      inner(0n) +
      inner(1684n);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ chainId: 1, method: "eth_call", to: MULTICALL3, data, block: "0x4d" });
  });

  it("on Ethereum is false when dispute 0 reads and the id's call fails", async () => {
    const { config, calls } = fixtureConfig([good(0n)]);
    expect(await disputeExists(config, 1, 1685n, at)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  const unclear: [string, readonly Answer[]][] = [
    ["both calls fail", []],
    ["dispute 0 fails and the id reads", [good(1685n)]],
    ["dispute 0 succeeds with no data and the id fails", [withResult(0n, "0x")]],
    ["dispute 0 succeeds with cut data and the id fails", [withResult(0n, cut)]],
    ["dispute 0 is zeros and the id fails", [disputesAnswer(1, 0n, EMPTY)]],
    ["the id succeeds with no data", [good(0n), withResult(1685n, "0x")]],
    ["the id succeeds with cut data", [good(0n), withResult(1685n, cut)]],
    ["the id is zeros", [good(0n), disputesAnswer(1, 1685n, EMPTY)]],
  ];
  it.each(unclear)("on Ethereum rejects when %s", async (_name, answers) => {
    await expect(disputeExists(fixtureConfig(answers).config, 1, 1685n, at)).rejects.toThrow();
  });

  /** An aggregate3 answer of dispute 0 alone. */
  const oneEntry = words(0x20, 1, 0x20, true, 0x40, 0x100, ...DISPUTE);
  /** Dispute 0 read and the id failed, with a third answer nothing asked for. */
  const threeEntries = words(
    ...[0x20, 3, 0x60, 0x1c0, 0x220],
    ...[true, 0x40, 0x100, ...DISPUTE],
    ...[false, 0x40, 0],
    ...[true, 0x40, 0x100, ...DISPUTE],
  );
  /** Both calls failed, though dispute 0 came with a dispute's data. */
  const failedWithData = words(0x20, 2, 0x40, 0x1a0, false, 0x40, 0x100, ...DISPUTE, false, 0x40, 0);
  /** Dispute 0 read and the id failed, cut inside the first entry. */
  const cutAnswer = words(0x20, 2, 0x40, 0x1a0, true, 0x40, 0x100, 2);
  const answer = (body: object) => () => Response.json({ jsonrpc: "2.0", id: 1, ...body });
  const refused: [string, (signal: AbortSignal | null | undefined) => Response | Promise<Response>][] = [
    ["HTTP 429", () => new Response("slow down", { status: 429 })],
    [
      "no answer in time",
      (signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
    ],
    ["a block the node does not have", answer({ error: { code: -32000, message: "header not found" } })],
    ["no data", answer({ result: "0x" })],
    ["null", answer({ result: null })],
    ["a cut answer", answer({ result: cutAnswer })],
    ["one entry for two calls", answer({ result: oneEntry })],
    ["three entries for two calls", answer({ result: threeEntries })],
    ["dispute 0 marked as failed, with data that decodes", answer({ result: failedWithData })],
    ["text that is not JSON", () => new Response("<html>")],
  ];
  it.each(refused)("on Ethereum rejects when the call gets %s", async (_name, respond) => {
    const config: CourtConfig = {
      rpcUrls: { 1: "https://rpc.invalid/1" },
      contracts: addresses,
      transport: (url) =>
        http(url, { retryCount: 0, timeout: 20, fetchFn: async (_url, init) => respond(init?.signal) }),
    };
    await expect(disputeExists(config, 1, 1685n, at)).rejects.toThrow();
  });

  it("on Gnosis reads disputes(id) alone at the block: true with a creator, false for zeros, rejects when it fails", async () => {
    const answers = [disputesAnswer(100, 1047n, DISPUTE), disputesAnswer(100, 1048n, EMPTY)];
    for (const [id, exists] of [
      [1047n, true],
      [1048n, false],
    ] as const) {
      const { config, calls } = fixtureConfig(answers);
      expect(await disputeExists(config, 100, id, at)).toBe(exists);
      expect(calls).toEqual([
        {
          chainId: 100,
          method: "eth_call",
          to: addresses[100].klerosLiquid,
          data: calldata("disputes(uint256)", id),
          block: "0x4d",
        },
      ]);
    }
    await expect(disputeExists(fixtureConfig([]).config, 100, 1048n, at)).rejects.toThrow();
  });

  it("on Sepolia and Chiado rejects with no request", async () => {
    for (const chainId of [10200, 11155111] as const) {
      const { config, calls } = everyChain([]);
      await expect(disputeExists(config, chainId, 1n, at)).rejects.toThrow(`chain ${chainId}`);
      expect(calls).toHaveLength(0);
    }
  });
});

describe("readDisputeRounds", () => {
  it("decodes the six per-round arrays of getDispute(id)", async () => {
    const { config } = fixtureConfig([
      {
        chainId: 1,
        to: addresses[1].klerosLiquid,
        data: calldata("getDispute(uint256)", 456),
        result: words(
          ...uintArrays(
            [3, 7, 15, 31],
            [620n * E18, 620n * E18, 1240n * E18, 1240n * E18],
            [75n * 10n ** 15n, 175n * 10n ** 15n, 375n * 10n ** 15n, 775n * 10n ** 15n],
            [3, 7, 15, 31],
            [3, 7, 15, 0],
            [0, 1240n * E18, 0, 0],
          ),
        ),
      },
    ]);
    expect(await readDisputeRounds(config, 1, 456n)).toEqual({
      votesLengths: [3n, 7n, 15n, 31n],
      tokensAtStakePerJuror: [620n * E18, 620n * E18, 1240n * E18, 1240n * E18],
      totalFeesForJurors: [75n * 10n ** 15n, 175n * 10n ** 15n, 375n * 10n ** 15n, 775n * 10n ** 15n],
      votesInEachRound: [3n, 7n, 15n, 31n],
      repartitionsInEachRound: [3n, 7n, 15n, 0n],
      penaltiesInEachRound: [0n, 1240n * E18, 0n, 0n],
    });
  });
});

describe("readCurrentRuling", () => {
  it("returns the ruling as an exact bigint (Answered Too Soon = 2^256 - 1)", async () => {
    const { config } = fixtureConfig([
      {
        chainId: 1,
        to: addresses[1].klerosLiquid,
        data: calldata("currentRuling(uint256)", 1657),
        result: words(MAX_UINT),
      },
    ]);
    expect(await readCurrentRuling(config, 1, 1657n)).toBe(MAX_UINT);
  });

  it("reads at the block it is given, else at the latest", async () => {
    const ruling = (value: bigint) => ({
      chainId: 1,
      to: addresses[1].klerosLiquid,
      data: calldata("currentRuling(uint256)", 1680),
      result: words(value),
    });
    const { config, calls } = fixtureConfig([{ ...ruling(1n), block: 77n }, ruling(0n)]);
    expect(await readCurrentRuling(config, 1, 1680n, { blockNumber: 77n })).toBe(1n);
    expect(await readCurrentRuling(config, 1, 1680n)).toBe(0n);
    expect(calls.map((call) => call.block)).toEqual(["0x4d", "latest"]);
  });
});

describe("readVote", () => {
  it("decodes getVote(id, appeal, voteID)", async () => {
    const { config } = fixtureConfig([voteAnswer(1680n, 0, 2, alice, { commit, choice: 1n, voted: true })]);
    expect(await readVote(config, 1, 1680n, 0n, 2n)).toEqual({
      account: getAddress(alice),
      commit,
      choice: 1n,
      voted: true,
    });
  });
});

/** The getVote reads a slot read carried, in order, across its Multicall3 bundles. */
const innerReads = (calls: readonly Call[]) => calls.flatMap((call) => call.inner ?? []);
const bundles = (calls: readonly Call[]) => calls.filter((call) => call.inner !== undefined);
const getVoteData = (id: bigint, appeal: number, voteIDs: readonly number[]) =>
  voteIDs.map((voteID) => ({
    to: addresses[1].klerosLiquid,
    data: calldata("getVote(uint256,uint256,uint256)", id, appeal, voteID),
  }));

describe("readAccountVoteSlots", () => {
  // D-15: the getVote reads go out in Multicall3 aggregate3 bundles at one block.
  // Dispute 456, rounds of 3 and 7 slots. Round 1 is the current round, still drawing: slots 4-6 hold the zero
  // address (drawJurors fills slots in order, KlerosLiquid.sol:478-504).
  const id = 456n;
  const votesLengths = [3n, 7n];
  const answers = [
    voteAnswer(id, 0, 0, alice, { choice: 2n, voted: true }),
    voteAnswer(id, 0, 1, bob, { choice: 1n, voted: true }),
    voteAnswer(id, 0, 2, alice, { choice: 2n, voted: true }),
    voteAnswer(id, 1, 0, carol),
    voteAnswer(id, 1, 1, alice, { commit }),
    voteAnswer(id, 1, 2, bob),
    voteAnswer(id, 1, 3, alice),
    voteAnswer(id, 1, 4, zeroAddress),
    voteAnswer(id, 1, 5, zeroAddress),
    voteAnswer(id, 1, 6, zeroAddress),
  ];
  const alicesCurrent = [
    { appeal: 1n, voteID: 1n, account: getAddress(alice), commit, choice: 0n, voted: false },
    { appeal: 1n, voteID: 3n, account: getAddress(alice), commit: zeroCommit, choice: 0n, voted: false },
  ];

  it('"current" reads every slot of the last round once, in one bundle at one block, and keeps the account\'s', async () => {
    const { config, calls } = fixtureConfig(answers, { blockNumber: 0x1234n });
    expect(await readAccountVoteSlots(config, 1, id, alice, votesLengths, "current")).toEqual(alicesCurrent);
    expect(calls.map((call) => call.method)).toEqual(["eth_blockNumber", "eth_call"]);
    expect(calls[1]).toMatchObject({ to: MULTICALL3, block: "0x1234" });
    expect(innerReads(calls)).toEqual(getVoteData(id, 1, [0, 1, 2, 3, 4, 5, 6]));
  });

  it("reads a 63-slot round in 7 bundles of at most 10 getVote reads, every bundle at the same block", async () => {
    const big = Array.from({ length: 63 }, (_, voteID) => voteAnswer(id, 2, voteID, voteID % 20 === 7 ? alice : bob));
    const { config, calls } = fixtureConfig(big, { blockNumber: 0x99n });
    const slots = await readAccountVoteSlots(config, 1, id, alice, [3n, 7n, 63n], "current");
    expect(slots.map((slot) => slot.voteID)).toEqual([7n, 27n, 47n]);
    expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
    expect(bundles(calls).map((call) => call.inner?.length)).toEqual([10, 10, 10, 10, 10, 10, 3]);
    expect(bundles(calls).every((call) => call.block === "0x99")).toBe(true);
    expect(innerReads(calls)).toEqual(
      getVoteData(
        id,
        2,
        Array.from({ length: 63 }, (_, voteID) => voteID),
      ),
    );
  });

  it("reads at the block it is given, with no block number request", async () => {
    const { config, calls } = fixtureConfig(answers);
    expect(await readAccountVoteSlots(config, 1, id, alice, votesLengths, "current", { blockNumber: 77n })).toEqual(
      alicesCurrent,
    );
    expect(calls.map((call) => [call.method, call.block])).toEqual([["eth_call", "0x4d"]]);
  });

  it('"all" reads every slot of every round: the sum of votesLengths', async () => {
    const { config, calls } = fixtureConfig(answers);
    expect(await readAccountVoteSlots(config, 1, id, alice, votesLengths, "all")).toEqual([
      { appeal: 0n, voteID: 0n, account: getAddress(alice), commit: zeroCommit, choice: 2n, voted: true },
      { appeal: 0n, voteID: 2n, account: getAddress(alice), commit: zeroCommit, choice: 2n, voted: true },
      ...alicesCurrent,
    ]);
    expect(innerReads(calls)).toEqual([...getVoteData(id, 0, [0, 1, 2]), ...getVoteData(id, 1, [0, 1, 2, 3, 4, 5, 6])]);
  });

  it("matches the account in any letter case", async () => {
    const { config } = fixtureConfig(answers);
    const checksummed = await readAccountVoteSlots(config, 1, id, getAddress(alice), votesLengths, "current");
    const upper = await readAccountVoteSlots(
      config,
      1,
      id,
      `0x${alice.slice(2).toUpperCase()}`,
      votesLengths,
      "current",
    );
    expect(checksummed).toEqual(alicesCurrent);
    expect(upper).toEqual(alicesCurrent);
  });

  it("reads every slot whatever the account holds: one slot, or none", async () => {
    const { config, calls } = fixtureConfig(answers);
    expect(await readAccountVoteSlots(config, 1, id, carol, votesLengths, "all")).toEqual([
      { appeal: 1n, voteID: 0n, account: getAddress(carol), commit: zeroCommit, choice: 0n, voted: false },
    ]);
    expect(
      await readAccountVoteSlots(config, 1, id, "0x00000000000000000000000000000000000d0d0e", votesLengths, "all"),
    ).toEqual([]);
    expect(innerReads(calls)).toHaveLength(20);
  });

  it("never matches the zero address (undrawn slots hold it) and sends nothing for it", async () => {
    const { config, calls } = fixtureConfig(answers);
    expect(await readAccountVoteSlots(config, 1, id, zeroAddress, votesLengths, "current")).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("rejects a value that is not an address before any read", async () => {
    const { config, calls } = fixtureConfig(answers);
    await expect(readAccountVoteSlots(config, 1, id, "0x1234", votesLengths, "current")).rejects.toThrow(
      "Not an address: 0x1234",
    );
    expect(calls).toHaveLength(0);
  });

  it("rejects as a whole when one slot cannot be read, never returning a shorter list", async () => {
    const withoutSlot5 = answers.filter(
      (answer) => answer.data !== calldata("getVote(uint256,uint256,uint256)", id, 1, 5),
    );
    const { config } = fixtureConfig(withoutSlot5);
    await expect(readAccountVoteSlots(config, 1, id, alice, votesLengths, "current")).rejects.toThrow();
  });

  it("rejects as a whole when one bundle fails, though the other bundles answered", async () => {
    const big = Array.from({ length: 63 }, (_, voteID) => voteAnswer(id, 2, voteID, alice));
    const { config, calls } = fixtureConfig(big, { failAggregate: (index) => index === 3 });
    await expect(readAccountVoteSlots(config, 1, id, alice, [3n, 7n, 63n], "current")).rejects.toThrow();
    expect(bundles(calls)).toHaveLength(7);
  });
});

describe("isRoundTallyFinal", () => {
  it("is final for earlier rounds, and for the current round from the appeal period on", () => {
    expect(isRoundTallyFinal(0n, 1n, Period.evidence)).toBe(true);
    expect(isRoundTallyFinal(1n, 1n, Period.vote)).toBe(false);
    expect(isRoundTallyFinal(1n, 1n, Period.commit)).toBe(false);
    expect(isRoundTallyFinal(1n, 1n, Period.appeal)).toBe(true);
    expect(isRoundTallyFinal(1n, 1n, Period.execution)).toBe(true);
  });
});

describe("readVoteCounter", () => {
  const id = 1325n;
  const answers = [voteCounterAnswer(id, 0, 1n, [0, 1, 0], false), voteCounterAnswer(id, 1, 0n, [0, 1, 1], true)];

  it("reads a final round's counter", async () => {
    const { config, calls } = fixtureConfig(answers);
    expect(await readVoteCounter(config, 1, id, 0n, { numberOfChoices: 2n, period: Period.vote }, 1n)).toEqual({
      winningChoice: 1n,
      counts: [0n, 1n, 0n],
      tied: false,
    });
    expect(await readVoteCounter(config, 1, id, 1n, { numberOfChoices: 2n, period: Period.appeal }, 1n)).toEqual({
      winningChoice: 0n,
      counts: [0n, 1n, 1n],
      tied: true,
    });
    expect(calls).toHaveLength(2);
  });

  it("reads at the block it is given, else at the latest", async () => {
    const dispute = { numberOfChoices: 2n, period: Period.appeal };
    const { config, calls } = fixtureConfig([
      { ...voteCounterAnswer(id, 0, 1n, [0, 1, 0], false), block: 77n },
      voteCounterAnswer(id, 0, 2n, [0, 1, 2], false),
    ]);
    expect((await readVoteCounter(config, 1, id, 0n, dispute, 0n, { blockNumber: 77n }))?.winningChoice).toBe(1n);
    expect((await readVoteCounter(config, 1, id, 0n, dispute, 0n))?.winningChoice).toBe(2n);
    expect(calls.map((call) => call.block)).toEqual(["0x4d", "latest"]);
  });

  it("sends nothing for the current round before the appeal period", async () => {
    const { config, calls } = fixtureConfig(answers);
    expect(await readVoteCounter(config, 1, id, 1n, { numberOfChoices: 2n, period: Period.vote }, 1n)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("sends nothing above 512 choices, where getVoteCounter would revert, and reads at exactly 512", async () => {
    const { config, calls } = fixtureConfig([voteCounterAnswer(id, 0, 1n, [0, 1], false)]);
    const final = { period: Period.execution } as const;
    expect(await readVoteCounter(config, 1, id, 0n, { ...final, numberOfChoices: 513n }, 0n)).toBeUndefined();
    expect(await readVoteCounter(config, 1, id, 0n, { ...final, numberOfChoices: MAX_UINT }, 0n)).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect((await readVoteCounter(config, 1, id, 0n, { ...final, numberOfChoices: 512n }, 0n))?.counts).toEqual([
      0n,
      1n,
    ]);
    expect(calls).toHaveLength(1);
  });
});

describe("periodDeadline", () => {
  const timesPerPeriod = [280800n, 583200n, 583200n, 388800n] as const;
  const lastPeriodChange = 1792413010n;

  it("is (lastPeriodChange + timesPerPeriod[period]) * 1000 ms in periods 0-3", () => {
    // Sums done by hand: 1792413010 + 280800, + 583200, + 583200, + 388800.
    const expected = [1792693810000, 1792996210000, 1792996210000, 1792801810000];
    for (const period of [0, 1, 2, 3])
      expect(periodDeadline({ period, lastPeriodChange }, timesPerPeriod)).toBe(expected[period]);
  });

  it("is null in the execution period", () => {
    expect(periodDeadline({ period: Period.execution, lastPeriodChange }, timesPerPeriod)).toBeNull();
  });
});

describe("showPassPeriod", () => {
  const timesPerPeriod = [100n, 200n, 300n, 400n] as const;
  const commitPeriod = { period: Period.commit, lastPeriodChange: 1_000_000n, ruled: false };

  it("turns true only when more than timesPerPeriod[period] + 3600 s have passed, on whole seconds", () => {
    // 1_000_000 + 200 + 3600 = 1_003_800: equal is not enough, and 999 ms do not make a second.
    expect(showPassPeriod(commitPeriod, timesPerPeriod, 1_003_800_000)).toBe(false);
    expect(showPassPeriod(commitPeriod, timesPerPeriod, 1_003_800_999)).toBe(false);
    expect(showPassPeriod(commitPeriod, timesPerPeriod, 1_003_801_000)).toBe(true);
    expect(showPassPeriod({ ...commitPeriod, period: Period.evidence }, timesPerPeriod, 1_003_701_000)).toBe(true);
  });

  it("is always true in the execution period (Execute Ruling) and false once ruled", () => {
    const execution = { period: Period.execution, lastPeriodChange: 1_000_000n, ruled: false };
    expect(showPassPeriod(execution, timesPerPeriod, 1_000_000_000)).toBe(true);
    expect(showPassPeriod({ ...execution, ruled: true }, timesPerPeriod, 9_000_000_000)).toBe(false);
  });
});
