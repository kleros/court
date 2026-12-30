import { describe, expect, it } from "vitest";
import { queryKey } from "./queryKeys.ts";

describe("query keys", () => {
  it("carry the kind, the chain, the lowercased account and the ids, bigints as decimal text", () => {
    expect(queryKey("pnk-balance", 100, "0xAbC", 2n ** 70n, 3)).toEqual([
      "court",
      "pnk-balance",
      100,
      "0xabc",
      "1180591620717411303424",
      3,
    ]);
  });

  it("name no account as none", () => {
    expect(queryKey("native-balance", 1, undefined)).toEqual(["court", "native-balance", 1, "none"]);
  });

  it("differ by account, chain and kind", () => {
    const keys = [
      queryKey("native-balance", 1, "0xa"),
      queryKey("native-balance", 1, "0xb"),
      queryKey("native-balance", 100, "0xa"),
      queryKey("pnk-balance", 1, "0xa"),
    ].map((key) => JSON.stringify(key));
    expect(new Set(keys).size).toBe(4);
  });
});
