import { describe, expect, it } from "vitest";
import { parsePnkAmount } from "../../core/index.ts";
import { AMOUNT_RULE_CASES, MAX_CASE } from "../../test/stake/amountRuleCases.ts";
import { amountRule } from "./amountRule.ts";

describe("amountRule", () => {
  it.each([...AMOUNT_RULE_CASES, MAX_CASE])("$id: $input gives the rule's verdict, change and message", (each) => {
    const verdict = amountRule(each.input, "PNK");
    if (each.verdict === "send") expect(verdict).toEqual({ ok: true, change: each.changeWei });
    else expect(verdict).toEqual(each.message === "none" ? { ok: false } : { ok: false, message: each.message });
  });

  it("blocks texts core's parser accepts, so the field never sends a text the juror may have meant otherwise", () => {
    for (const text of ["00012", ".5", "1."]) {
      expect(parsePnkAmount(text).ok).toBe(true);
      expect(amountRule(text, "PNK").ok).toBe(false);
    }
  });

  it("names the chain's stake token in the messages that name one (steps 8, 9 and 10)", () => {
    expect(amountRule("05", "stPNK")).toEqual({ ok: false, message: "05 can mean 0.5 or 5 stPNK. Type 0.5 or 5." });
    expect(amountRule("1.500", "stPNK")).toEqual({
      ok: false,
      message: "1.500 can mean 1.5 or 1500 stPNK. Type 1.5 or 1500.",
    });
    expect(amountRule("0.0000000000000000001", "stPNK")).toEqual({
      ok: false,
      message: "stPNK amounts have at most 18 decimals.",
    });
  });
});
