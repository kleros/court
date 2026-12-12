import { sha256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { KNOWN_QUESTION_ROWS, REGISTRY_SNAPSHOT_BLOCKS, knownQuestion } from "./reality-known-questions.ts";
import { REALITY_PROXIES, getRealityProxy } from "./reality-proxies.ts";

// The digest below was computed from the previous app's own files (commit 6df637a: src/temp/reality-proxies.js and
// src/temp/reality-known-questions.js, evaluated as written) with node's sha256 over the same canonical JSON; this test
// rebuilds the previous app's shapes (known keys "<chain>:<proxy>:<dispute id>") from the court's modules and hashes
// them with another sha256 implementation (viem's). Equal digests = every field equal.
const MASTER_DIGEST = "0xbbfa8d788dcec91dfd5c4567713676148693cf0bd69fe251f8c0297991cbf0c9";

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
    expect(Object.keys(REALITY_PROXIES)).toHaveLength(29);
    expect(KNOWN_QUESTION_ROWS).toHaveLength(44);
    expect(new Set(Object.keys(known)).size).toBe(44);
    expect(sha256(toBytes(canonical))).toBe(MASTER_DIGEST);
  });

  it("keys every entry by its own lowercase proxy on chains 1 and 100 only (P61)", () => {
    for (const [key, entry] of Object.entries(REALITY_PROXIES)) {
      const [chain, proxy] = key.split(":");
      expect(proxy).toBe(entry.proxy);
      expect(entry.proxy).toBe(entry.proxy.toLowerCase());
      expect(entry.reality).toBe(entry.reality.toLowerCase());
      expect(["1", "100"]).toContain(chain);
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

  it("knownQuestion: by chain, lowercase proxy and dispute id", () => {
    const row = KNOWN_QUESTION_ROWS[0];
    expect(row).toBeDefined();
    if (row === undefined) return;
    expect(knownQuestion(row.chainId, row.proxy, row.disputeId)).toBe(row);
    expect(knownQuestion(row.chainId, row.proxy, row.disputeId + 100000n)).toBeUndefined();
    expect(knownQuestion(100, row.proxy, row.disputeId)).toBeUndefined();
  });
});
