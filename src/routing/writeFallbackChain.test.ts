import { describe, expect, it } from "vitest";
import { testStorage } from "../test/routing/renderRouting.tsx";
import { storedFallbackChain, writeFallbackChain } from "./fallbackChain.ts";

const KEY = "@@kleros/court/fallback-chain-id";

describe("writing the chain a later visit without a wallet opens on", () => {
  it("stores the chain under the key returning users hold", () => {
    const storage = testStorage({ [KEY]: "1" });
    writeFallbackChain(storage, 100);
    expect(storage.items.get(KEY)).toBe("100");
    expect(storedFallbackChain(storage)).toBe(100);
  });

  it("never throws when storage throws or is missing", () => {
    expect(() => writeFallbackChain(testStorage({}, true), 100)).not.toThrow();
    expect(() => writeFallbackChain(undefined, 100)).not.toThrow();
  });
});
