import { describe, expect, it } from "vitest";
import { parsePnkAmount } from "../../core/index.ts";
import { rendered } from "../../test/stake/amounts.ts";
import { AMOUNT_RULE_CASES, MAX_CASE } from "../../test/stake/amountRuleCases.ts";
import { amountRule } from "./amountRule.ts";

describe("amountRule", () => {
  it.each([...AMOUNT_RULE_CASES, MAX_CASE])("$id: $input gives the rule's verdict, change and message", (each) => {
    const verdict = amountRule(each.input, "PNK");
    if (each.verdict === "send") expect(verdict).toEqual({ ok: true, change: each.changeWei });
    else
      expect(verdict).toEqual(each.message === "none" ? { ok: false } : { ok: false, message: rendered(each.message) });
  });

  it("blocks texts core's parser accepts, so the field never sends a text the juror may have meant otherwise", () => {
    for (const text of ["00012", ".5", "1."]) {
      expect(parsePnkAmount(text).ok).toBe(true);
      expect(amountRule(text, "PNK").ok).toBe(false);
    }
  });

  it("gives a comma the format line even beside a space, and a space alone the space line", () => {
    const format = 'Type the amount with one "." for decimals, and "-" in front to unstake, as in 1500.5.';
    for (const text of ["1, 5", "1 ,5", " 1,500"])
      expect(amountRule(text, "PNK")).toEqual({ ok: false, message: format });
    expect(amountRule("1 5", "PNK")).toEqual({ ok: false, message: "Type the amount without spaces, as in 1500.5." });
  });

  it("names the chain's stake token in the messages that name one", () => {
    expect(amountRule("05", "stPNK")).toEqual({
      ok: false,
      message: rendered("05 can mean 0.5 or 5 stPNK. Type 0.5 or 5."),
    });
    expect(amountRule("1.500", "stPNK")).toEqual({
      ok: false,
      message: rendered("1.500 can mean 1.5 or 1500 stPNK. Type 1.5 or 1500."),
    });
    expect(amountRule("0.0000000000000000001", "stPNK")).toEqual({
      ok: false,
      message: "stPNK amounts have at most 18 decimals.",
    });
  });

  it("keeps the whole reading with its token in both two-readings messages: a no-break space between them, never a plain one", () => {
    for (const [text, whole] of [
      ["05", "5"],
      ["1.500", "1500"],
    ] as const)
      for (const unit of ["PNK", "stPNK"]) {
        const verdict = amountRule(text, unit);
        const message = verdict.ok ? "" : (verdict.message ?? "");
        expect(message).toContain(`${whole}\u00A0${unit}.`);
        expect(message).not.toMatch(/\d (st)?PNK/);
      }
  });
});
