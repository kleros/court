// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readApy, type ApyFetch, type ApyUnavailableReason } from "./apy.ts";
import type { CourtConfig } from "./config.ts";
import { apyOracle } from "./testing/apy-oracle.ts";
import { addresses, calldata, fixtureConfig, words } from "./testing/rpc-fixture.ts";

// The previous app's APY rule run by its own code (testing/apy-oracle.ts) against ours on the same inputs, with the
// same injected clock: ours is the previous app's figure to the last bit, or `unavailable` with the vector's reason
// (T29#3, D-57).

interface Vector {
  readonly name: string;
  readonly chainId: 1 | 100;
  readonly clock: number;
  readonly manifest: string;
  readonly files: Readonly<Record<string, unknown>>;
  readonly board: Readonly<Record<string, unknown>>;
  readonly totalSupply?: string;
  readonly expect?: ApyUnavailableReason;
  readonly master: {
    readonly value: number | null;
    readonly shown: string | null;
    readonly totalSupplyCalls: number;
  };
}

const oracle = apyOracle as unknown as {
  readonly meta: { readonly GATEWAY: string; readonly BOARD: Readonly<Record<"1" | "100", string>> };
  readonly files: Readonly<Record<string, unknown>>;
  readonly manifests: Readonly<Record<string, unknown>>;
  readonly vectors: readonly Vector[];
};

function run(vector: Vector) {
  const files = { ...oracle.files, ...vector.files };
  const answer = (body: unknown) => {
    if (body === undefined || body === "network-error") return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve({
      ok: true,
      json: async () => (body === "not-json" ? JSON.parse("<html>") : body),
    });
  };
  const fetch: ApyFetch = (url) => {
    if (url === oracle.meta.BOARD[1]) return answer(vector.board[1]);
    if (url === oracle.meta.BOARD[100]) return answer(vector.board[100]);
    return answer(files[url.slice(`${oracle.meta.GATEWAY}/ipfs/`.length)]);
  };
  const supply =
    vector.totalSupply === undefined
      ? []
      : [
          {
            chainId: 1,
            to: addresses[1].pinakion,
            data: calldata("totalSupply()"),
            result: words(BigInt(vector.totalSupply)),
          },
        ];
  const { config: base, calls } = fixtureConfig(supply);
  const config: CourtConfig = { ...base, ipfsGateway: oracle.meta.GATEWAY, klerosboardUrls: oracle.meta.BOARD };
  const result = readApy(config, vector.chainId, {
    fetch,
    clock: { now: () => vector.clock },
    manifest: oracle.manifests[vector.manifest],
  });
  return { result, calls };
}

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("the global fetch is never used in these tests");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("APY against the previous app's code", () => {
  it("has vectors of both kinds", () => {
    expect(oracle.vectors.filter((vector) => vector.expect === undefined).length).toBeGreaterThan(5);
    expect(oracle.vectors.filter((vector) => vector.expect !== undefined).length).toBeGreaterThan(5);
  });

  for (const vector of oracle.vectors.filter((v) => v.expect === undefined))
    it(`gives the previous app's figure to the last bit: ${vector.name}`, async () => {
      const { result, calls } = run(vector);
      const value = vector.master.value as number;
      expect(await result).toEqual({ status: "ok", chainId: vector.chainId, percent: value });
      expect(`${value.toFixed(2)}% APY`).toBe(vector.master.shown);
      expect(calls.filter((call) => call.method === "eth_call")).toHaveLength(
        vector.master.totalSupplyCalls > 0 ? 1 : 0,
      );
    });

  for (const vector of oracle.vectors.filter((v) => v.expect !== undefined))
    it(`is unavailable (${vector.expect}): ${vector.name}`, async () => {
      const { result } = run(vector);
      expect(await result).toEqual({ status: "unavailable", chainId: vector.chainId, reason: vector.expect });
      const value = vector.master.value;
      const inBounds = typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000;
      if (vector.expect === "out-of-range") expect(inBounds).toBe(false);
      // D-57: a total staked that could not be read is never counted as a value.
      else if (vector.expect === "read-failed" && vector.master.shown !== null) expect(inBounds).toBe(true);
      else expect(vector.master.shown).toBeNull();
    });
});
