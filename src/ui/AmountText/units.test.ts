import { describe, expect, it } from "vitest";
import { nativeUnit } from "./units.ts";

describe("the native unit", () => {
  it.each([
    [1, { symbol: "ETH", balanceDigits: 4, rewardDigits: 3 }],
    [11155111, { symbol: "sETH", balanceDigits: 4, rewardDigits: 3 }],
    [100, { symbol: "xDAI", balanceDigits: 2, rewardDigits: 2 }],
    [10200, { symbol: "xDAI", balanceDigits: 2, rewardDigits: 2 }],
  ] as const)("of chain %i", (chainId, unit) => {
    expect(nativeUnit(chainId)).toEqual(unit);
  });
});
