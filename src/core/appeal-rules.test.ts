// @vitest-environment node
import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { FAMILIES, RECOGNISED_CODE, type Family } from "./appeal-families.ts";
import {
  appliedRuling,
  cloneTarget,
  familyOf,
  isReasonConfirmed,
  isRecognisedProxy,
  loserDeadline,
} from "./appeal-rules.ts";
import { appealOracle } from "./testing/appeal-oracle.ts";
import { word } from "./testing/appeal-fixture.ts";

// Vectors ported from master's src/helpers/appeal-display.test.js (origin/master 6df637a; disputes, rulings and appeal
// periods there are real), and the oracle's rows from master's own module under web3 1.5.2. Named differences:
// - C13: rulings and times are bigint; a deadline above 2^53 − 1 is exact (the oracle marks those rows `aboveSafe`).
// - C4: master's decisionLines (the box's sentences) and hasRulingOptions are not ported here: the page words the box
//   from the facts the reads return.

const MAX_UINT = (1n << 256n) - 1n;

describe("the recognition table", () => {
  it("equals the generated source tables byte for byte as JSON (C16): 17 families and 49 entries", () => {
    expect(JSON.stringify(FAMILIES)).toBe(appealOracle.recognition.families);
    expect(JSON.stringify(RECOGNISED_CODE)).toBe(appealOracle.recognition.recognisedCode);
    expect(Object.keys(FAMILIES)).toHaveLength(17);
    const entries = Object.values(RECOGNISED_CODE).reduce(
      (n, chain) =>
        n +
        Object.keys(chain?.code ?? {}).length +
        Object.keys(chain?.cloneTargets ?? {}).length +
        Object.keys(chain?.proxies ?? {}).length,
      0,
    );
    expect(entries).toBe(49);
    expect(appealOracle.recognition.entries).toBe(49);
    expect(Object.keys(RECOGNISED_CODE)).toEqual(["1", "100"]);
  });
});

describe("appliedRuling", () => {
  it("is the value of the Ruling logs when there is exactly one", () => {
    expect(appliedRuling([word(2)])).toEqual({ ok: true, applied: 2n });
    expect(appliedRuling([word(1), word(1)])).toEqual({ ok: true, applied: 1n });
    expect(appliedRuling([word(MAX_UINT)])).toEqual({ ok: true, applied: MAX_UINT });
  });
  it("is unreadable with no log, different values or malformed data", () => {
    expect(appliedRuling([])).toEqual({ ok: false, reason: "no-ruling-log" });
    expect(appliedRuling([word(1), word(2)])).toEqual({ ok: false, reason: "several-values" });
    expect(appliedRuling(["0x02"])).toEqual({ ok: false, reason: "malformed-data" });
    expect(appliedRuling([null, 7, undefined, {}])).toEqual({ ok: false, reason: "malformed-data" });
  });
  it("gives the oracle row's value, or no value where it has none", () => {
    expect(appealOracle.pure.appliedRuling.length).toBe(18);
    for (const row of appealOracle.pure.appliedRuling) {
      const ours = appliedRuling(row.data);
      expect([row.data, ours.ok ? ours.applied.toString() : null]).toEqual([row.data, row.applied]);
    }
  });
});

describe("isReasonConfirmed", () => {
  it("needs the applied ruling to be the only one fully funded", () => {
    expect(isReasonConfirmed([2n], 2n)).toBe(true);
    expect(isReasonConfirmed([MAX_UINT], MAX_UINT)).toBe(true);
    expect(isReasonConfirmed([], 2n)).toBe(false);
    expect(isReasonConfirmed([1n], 2n)).toBe(false);
    expect(isReasonConfirmed([1n, 2n], 2n)).toBe(false);
  });
  it("matches every oracle row", () => {
    for (const row of appealOracle.pure.isReasonConfirmed)
      expect([row, isReasonConfirmed(row.funded.map(BigInt), BigInt(row.applied))]).toEqual([row, row.confirmed]);
  });
});

describe("familyOf", () => {
  it("recognises exact code on its chain only", () => {
    // Mainnet PoH v1 0xc5e9ddeb.
    const pohV1 = "0x83ef5a6f14314b2bb6a5d5bdb0b76b8f12913c3f7c7d4107239ca20db7f58504";
    expect(familyOf(1, { codeHash: pohV1 })).toBe("pohV1");
    expect(familyOf(100, { codeHash: pohV1 })).toBeUndefined();
    expect(familyOf(1, { codeHash: `0x${"ab".repeat(32)}` })).toBeUndefined();
    expect(familyOf(11155111, { codeHash: pohV1 })).toBeUndefined();
  });
  it("recognises Curate light clones by their target's code", () => {
    const cloneTargetCodeHash = "0x4e4fa06e2921a8b7bdf0536317fd3a50b4b59d672d10d2dc5c45d4fae5f95e0c";
    expect(familyOf(100, { cloneTargetCodeHash })).toBe("curateLight");
    expect(familyOf(1, { cloneTargetCodeHash })).toBe("curateLight");
    expect(familyOf(100, { codeHash: cloneTargetCodeHash })).toBeUndefined();
  });
  it("recognises PoH v2 only while its proxy points to the implementation read", () => {
    const codeHash = "0xf221c7a2a59560e24da34a541d83c39a66c173b88b66810a3509f6972333f6b2";
    expect(isRecognisedProxy(100, codeHash)).toBe(true);
    expect(familyOf(100, { codeHash, implementation: "0x85b88e38fb6cbc8059009902f76c47f902373f52" })).toBe("pohV2");
    expect(familyOf(100, { codeHash, implementation: "0x0000000000000000000000000000000000000001" })).toBeUndefined();
  });
  it("never answers an inherited property name", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(familyOf(1, { codeHash: name })).toBeUndefined();
      expect(familyOf(1, { cloneTargetCodeHash: name })).toBeUndefined();
      expect(isRecognisedProxy(1, name)).toBe(false);
    }
  });
  it("matches every oracle row (every table entry, on every chain, proxies with and without their implementation)", () => {
    expect(appealOracle.pure.familyOf.length).toBeGreaterThan(200);
    for (const row of appealOracle.pure.familyOf) {
      const { family, chainId, ...code } = row as {
        family: string | null;
        chainId: number;
        codeHash?: string;
        cloneTargetCodeHash?: string;
        implementation?: string;
      };
      expect([row, familyOf(chainId, code) ?? null]).toEqual([row, family]);
    }
  });
});

describe("cloneTarget", () => {
  const target = "1111111111111111111111111111111111111111";
  it("reads the target of an exact EIP-1167 clone", () => {
    expect(cloneTarget(`0x363d3d373d3d3d363d73${target}5af43d82803e903d91602b57fd5bf3`)).toBe(`0x${target}`);
  });
  it("ignores any other code", () => {
    expect(cloneTarget(`0x363d3d373d3d3d363d73${target}5af43d82803e903d91602b57fd5bf300`)).toBeUndefined();
    expect(cloneTarget("0x")).toBeUndefined();
    expect(cloneTarget(undefined)).toBeUndefined();
    expect(cloneTarget(42)).toBeUndefined();
  });
  it("matches every oracle row", () => {
    for (const row of appealOracle.pure.cloneTarget)
      expect([row.code, cloneTarget(row.code) ?? null]).toEqual([row.code, row.target]);
  });
  it("hashes code with keccak256 of its bytes", () => {
    expect(keccak256("0x")).toBe("0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  });
});

describe("loserDeadline", () => {
  const rules = (family: Family, overrides: Partial<Parameters<typeof loserDeadline>[0]> = {}) =>
    loserDeadline({ family, courtRuling: 2n, lastPeriodChange: 0n, appealPeriodTime: 0n, ...overrides });

  it("is half the appeal period on Curate, PoH and the Reality single-chain proxies", () => {
    // Mainnet 1100 (Curate classic), court ruled 2.
    expect(rules("curateClassic", { lastPeriodChange: 1643684591n, appealPeriodTime: 302400n })).toBe(1643835791n);
    // Gnosis 1049 (PoH v2), court ruled 2.
    expect(rules("pohV2", { lastPeriodChange: 1793079005n, appealPeriodTime: 194400n })).toBe(1793176205n);
    // Mainnet 1680 (Reality single-chain), a tie: every answer but Refuse to Arbitrate has the deadline.
    expect(
      rules("realitySingleChain", { courtRuling: 0n, lastPeriodChange: 1791597047n, appealPeriodTime: 388800n }),
    ).toBe(1791791447n);
  });
  it("uses the live multiplier of the Dispute Resolver and cross-chain Reality proxies", () => {
    // Mainnet 1347 (cross-chain Reality, 50%).
    const dispute = { courtRuling: 1n, lastPeriodChange: 1669539647n, appealPeriodTime: 388800n };
    expect(rules("realityCrossChain", { ...dispute, multiplier: 5000n })).toBe(1669734047n);
    // Gnosis 104 (Dispute Resolver, 50%).
    expect(
      rules("disputeResolver", {
        multiplier: 5000n,
        courtRuling: 1n,
        lastPeriodChange: 1687128135n,
        appealPeriodTime: 216000n,
      }),
    ).toBe(1687236135n);
    expect(rules("realityCrossChain", { ...dispute, multiplier: 10000n })).toBeNull();
    expect(rules("realityCrossChain", { ...dispute, multiplier: MAX_UINT })).toBeNull();
  });
  it("is null when every side has the same time", () => {
    const dispute = { courtRuling: 0n, lastPeriodChange: 1641583983n, appealPeriodTime: 302400n };
    // Mainnet 1070 (Curate light), a tie.
    expect(rules("curateLight", dispute)).toBeNull();
    expect(rules("governor", dispute)).toBeNull();
    for (const family of ["binaryProxy2019", "escrowV1", "realityNoAppeal", "binaryProxyMinimal"] as const)
      expect(rules(family, { ...dispute, courtRuling: 2n })).toBeNull();
  });
  it("keeps the deadline of a ruling-0 case on the rta-winner families (every ruling but 0 has it)", () => {
    expect(rules("disputeResolver", { courtRuling: 0n, multiplier: 5000n, appealPeriodTime: 100n })).toBe(50n);
    expect(rules("realityCrossChain", { courtRuling: 0n, multiplier: 2500n, appealPeriodTime: 101n })).toBe(25n);
  });
  it("C13: a deadline past 2^53 − 1 is exact", () => {
    expect(rules("curateLight", { lastPeriodChange: 9007199254740993n, appealPeriodTime: 3n })).toBe(9007199254740994n);
  });
  it("refuses a multiplier family read without its multiplier", () => {
    expect(() => rules("disputeResolver")).toThrow(TypeError);
  });
  it("matches every oracle row, and is exact on the rows above 2^53 − 1 (C13)", () => {
    const counts = { same: 0, exactAboveSafe: 0 };
    expect(appealOracle.pure.loserDeadline.length).toBe(744);
    for (const row of appealOracle.pure.loserDeadline) {
      const [family, multiplier, courtRuling, lastPeriodChange, appealPeriodTime, recorded] = row as [
        Family,
        string | null,
        string,
        string,
        string,
        string | null | { aboveSafe: true },
      ];
      const ours = loserDeadline({
        family,
        multiplier: multiplier === null ? undefined : BigInt(multiplier),
        courtRuling: BigInt(courtRuling),
        lastPeriodChange: BigInt(lastPeriodChange),
        appealPeriodTime: BigInt(appealPeriodTime),
      });
      if (recorded !== null && typeof recorded === "object") {
        expect(recorded.aboveSafe).toBe(true);
        expect(ours !== null && ours > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
        const share = FAMILIES[family].loserWindow === "half" ? 5000n : BigInt(multiplier as string);
        expect(ours).toBe(BigInt(lastPeriodChange) + (BigInt(appealPeriodTime) * share) / 10000n);
        counts.exactAboveSafe++;
      } else {
        expect([row, ours === null ? null : ours.toString()]).toEqual([row, recorded]);
        counts.same++;
      }
    }
    expect(counts.same + counts.exactAboveSafe).toBe(744);
    expect(counts.exactAboveSafe).toBeGreaterThan(0);
  });
});
