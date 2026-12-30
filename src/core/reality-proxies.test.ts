import { sha256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { KNOWN_QUESTION_ROWS, REGISTRY_SNAPSHOT_BLOCKS, knownQuestion } from "./reality-known-questions.ts";
import { REALITY_PROXIES, getRealityProxy } from "./reality-proxies.ts";

// The digest below was computed from the previous app's own files (commit 5e0e313: src/temp/reality-proxies.js and
// src/temp/reality-known-questions.js, evaluated as written) with node's sha256 over the same canonical JSON; this test
// rebuilds the previous app's shapes (known keys "<chain>:<proxy>:<dispute id>") from the court's modules and hashes
// them with another sha256 implementation (viem's). Equal digests = every field equal.
const MASTER_DIGEST = "0xca0e5553968502ee90c7cdb5311d85c3eba52c6ed293f93a3f2673f7e4a33121";

const sorted = (value: unknown): unknown =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
      )
    : value;

describe("Reality registry", () => {
  it("equals the previous app's registry, snapshot blocks and known questions, field for field", () => {
    const known = Object.fromEntries(
      KNOWN_QUESTION_ROWS.map(({ chainId, proxy, disputeId, questionId, questionBlock, templateId }) => [
        `${chainId}:${proxy}:${disputeId}`,
        { questionId, questionBlock, templateId },
      ]),
    );
    const canonical = JSON.stringify(
      sorted({ proxies: REALITY_PROXIES, snapshotBlocks: REGISTRY_SNAPSHOT_BLOCKS, known }),
    );
    expect(Object.keys(REALITY_PROXIES)).toHaveLength(31);
    expect(KNOWN_QUESTION_ROWS).toHaveLength(46);
    expect(new Set(Object.keys(known)).size).toBe(46);
    expect(sha256(toBytes(canonical))).toBe(MASTER_DIGEST);
  });

  it("keys every entry by its own lowercase proxy on chains 1, 100 and 11155111 only (P61)", () => {
    for (const [key, entry] of Object.entries(REALITY_PROXIES)) {
      const [chain, proxy] = key.split(":");
      expect(proxy).toBe(entry.proxy);
      expect(entry.proxy).toBe(entry.proxy.toLowerCase());
      expect(entry.reality).toBe(entry.reality.toLowerCase());
      expect(["1", "100", "11155111"]).toContain(chain);
    }
    for (const row of KNOWN_QUESTION_ROWS) expect(getRealityProxy(row.chainId, row.proxy)?.proxy).toBe(row.proxy);
  });

  it("getRealityProxy: any letter case of the arbitrable, the arbitrator chain's entry only", () => {
    const proxy = "0xF72CfD1B34a91A64f9A98537fe63FBaB7530AdcA";
    expect(getRealityProxy(1, proxy)?.reality).toBe("0x5b7dd1e86623548af054a4985f7fc8ccbb554e2c");
    expect(getRealityProxy(1, proxy.toLowerCase())).toBe(getRealityProxy(1, proxy));
    expect(getRealityProxy(100, proxy)).toBeUndefined();
    expect(getRealityProxy(1, "0x0000000000000000000000000000000000000001")).toBeUndefined();
    expect(getRealityProxy(1, undefined)).toBeUndefined();
    expect(getRealityProxy(1, "__proto__")).toBeUndefined();
  });

  it("finds the Sepolia proxy whose Reality.eth is on chain 97, and the known questions of 468 and mainnet 1687", () => {
    const proxy = "0x9f58f9bF79f6E82C0737f69a7f0F2ee7e5d788a0";
    const entry = getRealityProxy(11155111, proxy);
    expect(entry?.realityChainId).toBe(97);
    expect(getRealityProxy(97, proxy)).toBeUndefined();
    expect(entry && knownQuestion(11155111, entry.proxy, 468n)?.questionId).toBe(
      "0xb61caeea88f73b8ac137724fa01676c80f2422d66c2c765361a7648f6fdf6308",
    );
    expect(knownQuestion(1, "0xf72cfd1b34a91a64f9a98537fe63fbab7530adca", 1687n)?.questionId).toBe(
      "0x682aacd3f33c6f1df6b92121b3ec68deed63d15c825c5b57a5ce483504e9e1cb",
    );
  });

  it("finds the Base USDC proxy on Mainnet alone, in any letter case", () => {
    const proxy = "0x66b796B2b0b811b9a2Ae6960546AC2806C158800";
    for (const written of [proxy, proxy.toLowerCase(), `0x${proxy.slice(2).toUpperCase()}`])
      expect(getRealityProxy(1, written)).toMatchObject({
        realityChainId: 8453,
        reality: "0xfa4fcbb87e21ab77ccdfa4d513247dea2be95321",
      });
    for (const chainId of [100, 8453, 11155111]) expect(getRealityProxy(chainId, proxy)).toBeUndefined();
  });

  it("knownQuestion: by chain, lowercase proxy and dispute id", () => {
    const row = KNOWN_QUESTION_ROWS[0];
    expect(row).toBeDefined();
    if (row === undefined) return;
    expect(knownQuestion(row.chainId, row.proxy, row.disputeId)).toBe(row);
    expect(knownQuestion(row.chainId, row.proxy, row.disputeId + 100000n)).toBeUndefined();
    expect(knownQuestion(100, row.proxy, row.disputeId)).toBeUndefined();
  });
});
