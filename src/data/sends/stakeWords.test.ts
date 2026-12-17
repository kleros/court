// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chainName } from "../../core/index.ts";
import { JUROR } from "../../core/testing/staking-fixture.ts";
import type { SendEntry, SendResult, StakeResultCode } from "./outcomes.ts";
import { BASE_CHANGED, stakeLabel, stakeResultWords, type StakeTone } from "./stakeWords.ts";

const FORMAT = { amount: (value: bigint) => `${String(value)} PNK`, account: (account: string) => `short(${account})` };

const entry = (fields: Partial<SendEntry> = {}): SendEntry => ({
  id: "send-1",
  family: "stake",
  origin: "o",
  chainId: 1,
  account: JUROR,
  court: 7n,
  label: "General Court",
  value: 1500n,
  base: 500n,
  phase: "settled",
  ...fields,
});

const result = (code: StakeResultCode, fields: Partial<SendResult> = {}): SendResult => ({
  code,
  delivery: "origin",
  otherAccount: false,
  dismissed: false,
  ...fields,
});

/** Every code: its tone and whether its hash shows with it. A new code fails the type check here until it is listed. */
const LOOKS: Record<StakeResultCode, { readonly tone: StakeTone; readonly transaction: boolean }> = {
  applied: { tone: "success", transaction: true },
  queued: { tone: "info", transaction: true },
  unknown: { tone: "warning", transaction: true },
  reverted: { tone: "error", transaction: true },
  "pending-hash": { tone: "warning", transaction: true },
  "pending-nohash": { tone: "warning", transaction: false },
  "timeout-read": { tone: "warning", transaction: false },
  "timeout-request": { tone: "warning", transaction: false },
  "late-waiting": { tone: "info", transaction: true },
  rejected: { tone: "info", transaction: false },
  failed: { tone: "error", transaction: false },
  "wrong-account": { tone: "error", transaction: false },
  "wrong-chain": { tone: "error", transaction: false },
  "read-failed": { tone: "error", transaction: false },
  blocked: { tone: "warning", transaction: false },
  changed: { tone: "warning", transaction: false },
  "base-changed": { tone: "warning", transaction: false },
  "in-flight": { tone: "warning", transaction: false },
};

describe("stakeResultWords", () => {
  it("gives every code its tone and the hash line only for a result about a transaction, and shares words only within a group of codes", () => {
    // Codes that end in the same state and the same next step share one text.
    const GROUPS: readonly (readonly StakeResultCode[])[] = [
      ["unknown", "pending-nohash", "failed"],
      ["timeout-read", "read-failed"],
      ["blocked", "changed"],
    ];
    const texts = new Map<string, StakeResultCode[]>();
    for (const [code, look] of Object.entries(LOOKS) as [StakeResultCode, (typeof LOOKS)[StakeResultCode]][]) {
      const words = stakeResultWords(entry(), result(code), "origin", FORMAT);
      expect({ tone: words.tone, transaction: words.transaction }, code).toEqual(look);
      expect(words.text, code).not.toBe("");
      texts.set(words.text, [...(texts.get(words.text) ?? []), code]);
    }
    const shared = [...texts.values()].filter((codes) => codes.length > 1);
    expect(shared).toEqual(GROUPS);
  });

  it("words the shared results as the text set has them: queued, failed, could not tell, not sent, still processing", () => {
    const words = (code: StakeResultCode) => stakeResultWords(entry(), result(code), "origin", FORMAT).text;
    expect(words("queued")).toBe(
      "Request queued. Staking was paused, so it applies when the queue runs, if it is still valid then.",
    );
    expect(words("reverted")).toBe("The transaction failed. It did not change your stake. You can try again.");
    expect(words("failed")).toBe(
      "The app could not tell whether your stake changed. Check your wallet's activity, then your stake in this court, before you change it again.",
    );
    expect(words("read-failed")).toBe(
      "The app could not finish its checks before sending, so nothing was sent. You can try again.",
    );
    expect(words("in-flight")).toBe(
      "Your last request is still being processed. You can send another once it finishes.",
    );
  });

  it("states a stake set in the same words for any value and either account", () => {
    const words = (fields: Partial<SendEntry>, otherAccount: boolean) =>
      stakeResultWords(entry(fields), result("applied", { otherAccount }), "toast", FORMAT).text;
    expect(words({}, false)).toBe("Stake set. The stake in General Court is now 1500 PNK.");
    expect(words({}, true)).toBe("Stake set. The stake in General Court is now 1500 PNK.");
    expect(words({ value: 0n }, false)).toBe("Stake set. The stake in General Court is now 0 PNK.");
    expect(words({ value: 0n }, true)).toBe("Stake set. The stake in General Court is now 0 PNK.");
  });

  it("names the press control: Stake in the stake window, Yes in Unstake All's confirm", () => {
    const words = (base: bigint | undefined) =>
      stakeResultWords(entry({ base }), result("wrong-chain"), "origin", FORMAT).text;
    expect(words(500n)).toMatch(/, then press Stake again\.$/);
    expect(words(undefined)).toMatch(/, then press Yes again\.$/);
  });

  it("names the send's account in a toast and asks for no press there, since a toast has no Stake or Yes beside it", () => {
    expect(stakeResultWords(entry(), result("wrong-account"), "toast", FORMAT).text).toBe(
      `Your wallet was not on account short(${JUROR}), so nothing was sent.`,
    );
  });

  it("names the chain in a wrong-chain toast and asks for no press there", () => {
    const text = stakeResultWords(entry(), result("wrong-chain"), "toast", FORMAT).text;
    expect(text).toBe(`Your wallet was not on ${chainName(1)}, so nothing was sent.`);
    expect(text).not.toMatch(/press/i);
  });

  it("asks for a review of the window only on the surface that shows it, never in a toast", () => {
    for (const code of ["blocked", "changed"] as const) {
      expect(stakeResultWords(entry(), result(code), "origin", FORMAT).text, code).toBe(
        "Something changed since you opened this, so nothing was sent. Review what the window shows now.",
      );
      expect(stakeResultWords(entry(), result(code), "toast", FORMAT).text, code).toBe(
        "Something changed since you opened this, so nothing was sent.",
      );
    }
  });

  it("words a refusal on a moved stake in a toast as nothing sent, with no amount to check", () => {
    expect(stakeResultWords(entry(), result("base-changed"), "origin", FORMAT).text).toBe(BASE_CHANGED);
    const toast = stakeResultWords(entry(), result("base-changed"), "toast", FORMAT).text;
    expect(toast).toBe("Something changed since you opened this, so nothing was sent.");
    expect(toast).not.toMatch(/Check the amount|Review/);
  });

  it("asks for the send's account and chain by name when the wallet is on another one", () => {
    expect(stakeResultWords(entry(), result("wrong-account"), "origin", FORMAT).text).toBe(
      `Your wallet was not on account short(${JUROR}), so nothing was sent. Switch it to account short(${JUROR}), then press Stake again.`,
    );
    expect(stakeResultWords(entry(), result("wrong-chain"), "origin", FORMAT).text).toBe(
      `Your wallet was not on ${chainName(1)}, so nothing was sent. Switch it to ${chainName(1)}, then press Stake again.`,
    );
  });
});

describe("stakeLabel", () => {
  it("names the court and chain, and the account only when the wallet showed another one at the result", () => {
    const own = stakeLabel(entry(), result("applied"), FORMAT);
    expect(own).toMatch(/^General Court on \S/);
    expect(stakeLabel(entry(), result("applied", { otherAccount: true }), FORMAT)).toBe(
      `${own}, account short(${JUROR})`,
    );
  });
});
