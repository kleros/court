// @vitest-environment node
import { describe, expect, it } from "vitest";
import { JUROR } from "../../core/testing/staking-fixture.ts";
import type { SendEntry, SendResult, StakeResultCode } from "./outcomes.ts";
import { stakeLabel, stakeResultWords, type StakeTone } from "./stakeWords.ts";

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
  it("gives every code one text, its tone, and the hash line only for a result about a transaction", () => {
    const texts = new Set<string>();
    for (const [code, look] of Object.entries(LOOKS) as [StakeResultCode, (typeof LOOKS)[StakeResultCode]][]) {
      const words = stakeResultWords(entry(), result(code), "origin", FORMAT);
      expect({ tone: words.tone, transaction: words.transaction }, code).toEqual(look);
      expect(words.text, code).not.toBe("");
      texts.add(words.text);
    }
    expect(texts.size).toBe(Object.keys(LOOKS).length);
  });

  it("states the stake set, for the current account and for another one, and leaving a court at 0", () => {
    const words = (fields: Partial<SendEntry>, otherAccount: boolean) =>
      stakeResultWords(entry(fields), result("applied", { otherAccount }), "toast", FORMAT).text;
    expect(words({}, false)).toBe("Stake set. Your stake in General Court is now 1500 PNK.");
    expect(words({}, true)).toBe("Stake set: 1500 PNK in General Court.");
    expect(words({ value: 0n }, false)).toBe("You left General Court. Your stake there is now 0 PNK.");
    expect(words({ value: 0n }, true)).toBe("Left General Court: the stake there is now 0 PNK.");
  });

  it("names the press control: Stake in the stake window, Yes in Unstake All's confirm", () => {
    const words = (base: bigint | undefined) =>
      stakeResultWords(entry({ base }), result("timeout-read"), "origin", FORMAT).text;
    expect(words(500n)).toBe("Your wallet did not answer for 5 minutes, so nothing was sent. Press Stake again.");
    expect(words(undefined)).toBe("Your wallet did not answer for 5 minutes, so nothing was sent. Press Yes again.");
  });

  it("points to the details below only on the surface that shows them, never in a toast", () => {
    expect(stakeResultWords(entry(), result("changed"), "origin", FORMAT).text).toBe(
      "Something changed since you opened this, so nothing was sent. Check the details below and press Stake again.",
    );
    expect(stakeResultWords(entry(), result("changed"), "toast", FORMAT).text).toBe(
      "Something changed since you opened this, so nothing was sent.",
    );
  });

  it("asks for the send's account and chain by name when the wallet is on another one", () => {
    expect(stakeResultWords(entry(), result("wrong-account"), "origin", FORMAT).text).toBe(
      `Your wallet is on another account, so nothing was sent. Switch back to short(${JUROR}) and press Stake again.`,
    );
    expect(stakeResultWords(entry(), result("wrong-chain"), "origin", FORMAT).text).toMatch(
      /^Your wallet is on another network, so nothing was sent\. Switch it to .+, then press Stake again\.$/,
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
