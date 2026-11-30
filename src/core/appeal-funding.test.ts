// @vitest-environment node
import {
  decodeAbiParameters,
  encodeAbiParameters,
  parseAbi,
  toFunctionSelector,
  type AbiFunction,
  type Address,
  type Hex,
} from "viem";
import { describe, expect, it } from "vitest";
import type { Family } from "./appeal-families.ts";
import { FUNDING_FRAGMENTS, FUNDING_READERS, pohV2Slots } from "./appeal-funding.ts";
import { createRpc, readFailure } from "./appeal-rpc.ts";
import { appealOracle } from "./testing/appeal-oracle.ts";
import { appealConfig, fakeClock, replayTransport } from "./testing/appeal-fixture.ts";

// The 13 funding readers on the oracle's vectors (master's readers, src/temp/appeal-display-reads.js, origin/master
// 6df637a, run under ethers 5.7.2 on a stub chain): each vector replays the recorded requests in order, so ours must
// send the same requests (method and parameters) and reach the same funded rulings, or the same failed check as
// unreadable `unexpected` with its name. Named classes (each counted below):
// - non-canonical: an eth_call answer that is not the canonical encoding of what it decodes to is unreadable: a bool
//   word of 2, a uint8 word of 0x103, an address word with bits above 160, an answer a word short.
// - error kinds: a call that reverts (after the same retries) is an `rpc` error; a log search refused at the smallest
//   window is a `range` error; a request count above 2^53 − 1 is unreadable `unexpected`.

const ARBITRABLE = appealOracle.meta.addresses.arbitrable as Address;

type Row = (typeof appealOracle.readers)[number];

async function runOurs(row: Row) {
  const replay = replayTransport(row.requests, "sequence");
  const config = appealConfig(replay.transport);
  const chainId = row.input.chainId as 1 | 100;
  const rpc = createRpc(config, chainId, fakeClock());
  const reader = FUNDING_READERS[row.family as Family];
  if (reader === undefined) throw new Error(`no reader for ${row.family}`);
  let outcome: { funded: string[] } | ReturnType<typeof readFailure>;
  try {
    const funded = await reader({
      rpc,
      arbitrable: ARBITRABLE,
      arbitrator: (appealOracle.meta.addresses.arbitrator as Record<string, Address>)[String(chainId)] as Address,
      disputeId: BigInt(row.input.disputeId),
      lastRound: BigInt(row.input.lastRound),
      executionBlock: row.input.executionBlock,
    });
    outcome = { funded: funded.map(String) };
  } catch (error) {
    outcome = readFailure(error);
  }
  return { outcome, replay };
}

/** Vector -> [the recorded outcome is a funded list (else a failure), our unreadable reason, the function]. */
const NON_CANONICAL: Record<string, [boolean, string, string]> = {
  "curateLight: hasPaid word 2 (not a canonical bool)": [true, "undecodable-answer", "getRoundInfo"],
  "curatePermanent: item status word 0x103 (not a canonical uint8)": [true, "non-canonical-answer", "items"],
  "linguo: arbitrator word with bits above the address": [false, "non-canonical-answer", "arbitrator"],
  "curateLight: round answer one word short": [false, "undecodable-answer", "getRoundInfo"],
};

describe("the funding readers on the oracle vectors", () => {
  it("send the recorded requests and reach the recorded funded rulings or the same failed check, on every vector", async () => {
    const counts = { funded: 0, unexpected: 0, rpc: 0, range: 0, overflow: 0, nonCanonical: 0 };
    expect(appealOracle.readers.length).toBe(105);
    const families = new Set(appealOracle.readers.map((row) => row.family));
    expect(families.size).toBe(13);
    for (const row of appealOracle.readers) {
      const { outcome, replay } = await runOurs(row);
      const label = { name: row.name };
      expect({ ...label, mismatches: replay.mismatches }).toEqual({ ...label, mismatches: [] });
      const recorded = row.outcome as { funded?: string[]; unexpected?: string; failed?: string };
      const named = NON_CANONICAL[row.name];
      if (named !== undefined) {
        const [recordedFunded, reason, what] = named;
        expect({ ...label, recordedFunded: recorded.funded !== undefined }).toEqual({ ...label, recordedFunded });
        expect({ ...label, outcome }).toEqual({ ...label, outcome: { status: "unreadable", reason, what } });
        counts.nonCanonical++;
      } else if (recorded.funded !== undefined) {
        expect({ ...label, outcome }).toEqual({ ...label, outcome: { funded: recorded.funded } });
        counts.funded++;
      } else if (recorded.unexpected !== undefined) {
        expect({ ...label, outcome }).toEqual({
          ...label,
          outcome: { status: "unreadable", reason: "unexpected", what: recorded.unexpected },
        });
        counts.unexpected++;
      } else if (recorded.failed === "reverted") {
        expect({ ...label, outcome }).toEqual({ ...label, outcome: { status: "error", kind: "rpc" } });
        counts.rpc++;
      } else if (recorded.failed === "range") {
        expect({ ...label, outcome }).toEqual({ ...label, outcome: { status: "error", kind: "range" } });
        counts.range++;
      } else if (recorded.failed === "count") {
        expect({ ...label, outcome }).toEqual({
          ...label,
          outcome: { status: "unreadable", reason: "unexpected", what: "requests" },
        });
        counts.overflow++;
      } else throw new Error(`unclassified recorded outcome for ${row.name}: ${JSON.stringify(recorded)}`);
      // The same requests in the same order: every recorded one was sent, nothing more (a named difference stops at
      // the answer it cannot read, so it sends a part of the recorded requests).
      if (named === undefined)
        expect({ ...label, sent: replay.sent.length }).toEqual({ ...label, sent: row.requests.length });
      else expect(replay.sent.length).toBeLessThanOrEqual(row.requests.length);
    }
    expect(counts).toEqual({ funded: 40, unexpected: 57, rpc: 2, range: 1, overflow: 1, nonCanonical: 4 });
  });
});

describe("text outputs", () => {
  it("a T2CR token whose name, ticker or symbol bytes are not UTF-8 text is read as its bytes: the recorded funded list", async () => {
    const row = appealOracle.readers.find(
      (candidate) => candidate.name === "t2crTokens: requester alone funded",
    ) as Row;
    const getTokenInfo = parseAbi(FUNDING_FRAGMENTS.t2crTokens as readonly string[]).find(
      (item): item is AbiFunction => item.type === "function" && item.name === "getTokenInfo",
    ) as AbiFunction;
    // The same outputs with each string as bytes (the same encoding), to write bytes that are not UTF-8.
    const asBytes = getTokenInfo.outputs.map((output) => ({ ...output, type: output.type.replace("string", "bytes") }));
    const selector = toFunctionSelector(getTokenInfo);
    const at = row.requests.findIndex((text) => {
      const { params } = JSON.parse(text) as { params: [{ data: string }] };
      return params[0].data.startsWith(selector);
    });
    const recorded = JSON.parse(row.requests[at] as string) as { answer: { result: Hex } };
    const values = [...decodeAbiParameters(asBytes, recorded.answer.result)];
    expect(values[5]).toBeGreaterThan(0n);
    let runs = 0;
    for (const text of ["0x546fff6b656e", "0xefbbbf546f6b656e", "0x80", "0x41e282"] as const)
      for (const position of [0, 1, 3]) {
        const changed = [...values];
        changed[position] = text;
        const answer = { ...recorded, answer: { result: encodeAbiParameters(asBytes, changed as never) } };
        const requests = row.requests.map((request, index) => (index === at ? JSON.stringify(answer) : request));
        const { outcome, replay } = await runOurs({ ...row, requests });
        expect({ text, position, outcome, mismatches: replay.mismatches, sent: replay.sent.length }).toEqual({
          text,
          position,
          outcome: { funded: (row.outcome as { funded: string[] }).funded },
          mismatches: [],
          sent: row.requests.length,
        });
        runs++;
      }
    expect(runs).toBe(12);
  });
});

describe("the reader fragments", () => {
  it("match the oracle's: the same functions, selectors and output types in the same order, per family", () => {
    const families = Object.keys(FUNDING_FRAGMENTS);
    expect(families).toEqual(Object.keys(appealOracle.fragments).filter((key) => key !== "loserMultiplier"));
    for (const family of families) {
      const abi = parseAbi(FUNDING_FRAGMENTS[family as keyof typeof FUNDING_FRAGMENTS] as readonly string[]);
      const ours = abi
        .filter((item): item is AbiFunction => item.type === "function")
        .map((fn) => ({ name: fn.name, selector: toFunctionSelector(fn), outputs: fn.outputs.map((o) => o.type) }));
      expect({ family, ours }).toEqual({
        family,
        ours: appealOracle.fragments[family as keyof typeof appealOracle.fragments],
      });
    }
    expect(Object.keys(FUNDING_READERS).sort()).toEqual([...families].sort());
  });
  it("include loserAppealPeriodMultiplier() with the oracle's selector", () => {
    const [fn] = parseAbi(["function loserAppealPeriodMultiplier() view returns (uint256)"]);
    expect(toFunctionSelector(fn)).toBe(appealOracle.fragments.loserMultiplier[0]?.selector);
  });
});

describe("pohV2Slots", () => {
  it("are the slots of Gnosis 1045 as read on chain", () => {
    const humanity = pohV2Slots.humanity("0x7ab05e1aae85e115c1c15c38de416ecc5e28df20");
    const request = pohV2Slots.request(humanity, 0n);
    const challenge = pohV2Slots.challenge(request, 0n);
    const round = pohV2Slots.round(challenge, 1n);
    expect([humanity, request, challenge, round].map((slot) => `0x${slot.toString(16).padStart(64, "0")}`)).toEqual([
      "0x9a93d4803b21a92324cd2df002944680dd09f70b81f40961d0e1a91e414bc438",
      "0x1b2537861c1f97faa436a7f33258be372e378b9ff724264998cdea93bbc11474",
      "0x57b761e690f116d1eb3de8df020972b6cf358e8daeb11c3fe4acbc026eb1b5e1",
      "0x50fd72320093deb6068b5ce734a879d9ba04dd443b2cc34e701ec5c2589e7629",
    ]);
  });
  it("match every oracle row", () => {
    for (const row of appealOracle.pure.pohV2Slots) {
      const humanity = pohV2Slots.humanity(row.humanityId);
      const request = pohV2Slots.request(humanity, BigInt(row.requestId));
      const challenge = pohV2Slots.challenge(request, BigInt(row.challengeId));
      const round = pohV2Slots.round(challenge, BigInt(row.roundId));
      expect([row, [humanity, request, challenge, round].map(String)]).toEqual([row, row.slots]);
    }
  });
});
