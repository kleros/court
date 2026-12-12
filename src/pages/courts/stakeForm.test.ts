import { describe, expect, it, vi } from "vitest";
import { chainName, courtChainIds, nativeCoin, stakeTokenId, STAKING_PHASE } from "../../core/index.ts";
import { E18, stakingRead } from "../../core/testing/staking-fixture.ts";
import { capWhilePaused, fieldBlock, prefillText, review, showsTip } from "./stakeForm.ts";
import {
  belowMin,
  contractWallet,
  pressLabel,
  queuedDropped,
  requestedChange,
  switchLabel,
  tipAdvice,
  tipRisk,
  title,
  unknownCourt,
} from "./stakeWindowWords.ts";

const COURT = 7n;
const pnk = (whole: bigint, wei = 0n) => whole * E18 + wei;
const GENERATING = 1;
const DRAWING = 2;

describe("prefillText", () => {
  it("caps the recommendation at what is available, floors it at 0, then cuts it to whole tokens, as plain digits", () => {
    // Recommended: available - 2,000 = 6,000.5; under the cap; cut to 6000.
    expect(prefillText(stakingRead({ balance: pnk(8_000n, E18 / 2n), applied: [], courts: [COURT] }), COURT)).toBe(
      "6000",
    );
    // Below the min: the amount that reaches it (4,000) is above what is available, so the cap gives 1000.
    expect(
      prefillText(stakingRead({ balance: pnk(1_000n), applied: [], courts: [COURT], minStake: pnk(4_000n) }), COURT),
    ).toBe("1000");
    expect(prefillText(stakingRead({ balance: pnk(80_579n), applied: [], courts: [COURT] }), COURT)).toBe("78579");
  });

  it("opens empty for every 0 suggestion: none free, 2,000 or less free with the min met, under 1 token after the cut", () => {
    const staked: [bigint, bigint][] = [[COURT, pnk(5_000n)]];
    const cases = [
      stakingRead({ balance: pnk(5_000n), applied: staked }),
      stakingRead({ balance: pnk(4_000n), applied: staked }),
      stakingRead({ balance: pnk(7_000n), applied: staked }),
      stakingRead({ balance: pnk(5_500n), applied: staked }),
      stakingRead({ balance: (E18 * 9n) / 10n, applied: [], courts: [COURT] }),
      stakingRead({ balance: pnk(7_000n, E18 / 2n), applied: staked }),
    ];
    for (const read of cases) expect(prefillText(read, COURT)).toBe("");
  });

  it("reads the court's view stake and the view total, not the applied ones", () => {
    // Applied 1,000 here; the queue-inclusive view has 3,000 here and 9,000 in all; the min is 4,000.
    const read = stakingRead({
      balance: pnk(10_000n),
      applied: [[COURT, pnk(1_000n)]],
      view: [[COURT, pnk(3_000n)]],
      viewStaked: pnk(9_000n),
      minStake: pnk(4_000n),
    });
    // Available = 10,000 - 9,000 = 1,000; to the min = 4,000 - 3,000 = 1,000.
    expect(prefillText(read, COURT)).toBe("1000");
  });
});

describe("showsTip", () => {
  // Recommended 7,000 (the min of an empty court), 8,000.5 available.
  const read = stakingRead({ balance: pnk(8_000n, E18 / 2n), applied: [], courts: [COURT], minStake: pnk(7_000n) });

  it("shows for an exact change above the recommendation and within what is available", () => {
    expect(showsTip(pnk(7_000n), read, COURT)).toBe(false);
    expect(showsTip(pnk(7_000n, E18 / 2n), read, COURT)).toBe(true);
    expect(showsTip(pnk(8_000n, E18 / 2n), read, COURT)).toBe(true);
  });

  it("does not show one wei over what is available", () => {
    expect(showsTip(pnk(8_000n, E18 / 2n + 1n), read, COURT)).toBe(false);
    const carry = stakingRead({ balance: pnk(8_001n) - 1n, applied: [], courts: [COURT], minStake: pnk(7_000n) });
    expect(showsTip(pnk(8_001n), carry, COURT)).toBe(false);
  });
});

describe("capWhilePaused", () => {
  const four: [bigint, bigint][] = [
    [1n, pnk(2_000n)],
    [2n, pnk(2_000n)],
    [3n, pnk(2_000n)],
    [4n, pnk(2_000n)],
  ];
  const paused = (phase: number, applied = four, view = applied) =>
    stakingRead({ phase, balance: pnk(100_000n), applied, view, courts: [COURT] });

  it("holds outside the staking phase for a new court when the applied list is full", () => {
    expect(capWhilePaused(paused(GENERATING), COURT, pnk(2_000n))).toBe(true);
    expect(capWhilePaused(paused(DRAWING), COURT, pnk(2_000n))).toBe(true);
  });

  it("does not hold for a court already applied, with 3 applied, in the staking phase, or with only the view full", () => {
    expect(capWhilePaused(paused(GENERATING), 4n, pnk(3_000n))).toBe(false);
    expect(capWhilePaused(paused(GENERATING, four.slice(0, 3)), COURT, pnk(2_000n))).toBe(false);
    expect(capWhilePaused(paused(STAKING_PHASE), COURT, pnk(2_000n))).toBe(false);
    expect(capWhilePaused(paused(GENERATING, four.slice(0, 3), four), COURT, pnk(2_000n))).toBe(false);
  });
});

describe("review and fieldBlock", () => {
  const read = stakingRead({
    balance: pnk(70_000n),
    applied: [[COURT, pnk(67_637n, (E18 * 3n) / 4n)]],
    minStake: pnk(4_000n),
  });

  it("gives the rule's message for a text the rule blocks, and none for an empty field", () => {
    expect(fieldBlock(review("1,5", read, COURT, "PNK"), read, COURT, "PNK")).toMatch(/^Don't use ","/);
    expect(fieldBlock(review("", read, COURT, "PNK"), read, COURT, "PNK")).toBeUndefined();
  });

  it("names newStakeFrom's errors: more than the stake here, a sum over the range", () => {
    expect(fieldBlock(review("-70000", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "You can unstake at most 67,637.75 PNK from this court.",
    );
    expect(fieldBlock(review("340282366920938463463.374607431768211455", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "That amount is too large.",
    );
  });

  it("names checkStake's blocks: below the min (with Unstake All only for a decrease), balance, available", () => {
    expect(fieldBlock(review("-64000", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "Below the min stake (4,000 PNK). To leave this court, use Unstake All.",
    );
    expect(review("-67637.75", read, COURT, "PNK")).toMatchObject({ kind: "stake", newStake: 0n, check: { ok: true } });
    expect(fieldBlock(review("5000", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "Your PNK balance is too low for this stake.",
    );
    const paused = { ...read, phase: GENERATING };
    expect(fieldBlock(review("5000", paused, COURT, "PNK"), paused, COURT, "PNK")).toBe(
      "You only have 2,362.25 PNK available to stake.",
    );
  });

  it("reviews a missing court as a court block whatever the text", () => {
    const missing = stakingRead({ balance: pnk(1_000n), applied: [], missing: [COURT] });
    for (const text of ["100", "", "1,5"]) {
      const reviewed = review(text, missing, COURT, "PNK");
      expect(reviewed).toMatchObject({ kind: "court", check: { ok: false, blockedBy: "unknown-court" } });
      expect(fieldBlock(reviewed, missing, COURT, "PNK")).toBeUndefined();
    }
  });
});

describe("the window's words", () => {
  it("name each chain's stake token, native coin and name", () => {
    const seen = courtChainIds.map((chainId) => [
      title(stakeTokenId(chainId), "Humanity Court"),
      contractWallet(nativeCoin(chainId)),
      switchLabel(chainId),
      unknownCourt(chainId),
    ]);
    expect(seen.map(([first]) => first)).toEqual(
      courtChainIds.map((chainId) =>
        chainId === 100 || chainId === 10200 ? "Stake stPNK in Humanity Court" : "Stake PNK in Humanity Court",
      ),
    );
    expect(seen.map(([, contract]) => contract?.split(" ")[7])).toEqual(
      courtChainIds.map((chainId) => nativeCoin(chainId)),
    );
    expect(seen.map(([, , switchTo, unknown]) => [switchTo, unknown])).toEqual(
      courtChainIds.map((chainId) => [
        `Switch to ${chainName(chainId)}`,
        `This court does not exist on ${chainName(chainId)}.`,
      ]),
    );
    expect(switchLabel(100)).toBe("Switch to Gnosis Chain");
    expect(contractWallet("ETH")).toBe(
      "This is a contract wallet. Rewards in ETH can fail to reach it, and the court then skips that payment.",
    );
    expect(tipRisk("stPNK")).toContain("all the stPNK you have");
    expect(tipAdvice("stPNK").bold).toBe("2,000 unstaked stPNK");
  });

  it("group the Tip's amount in the browser's locale", () => {
    const RealNumberFormat = Intl.NumberFormat;
    vi.spyOn(Intl, "NumberFormat").mockImplementation(function (_locales, options) {
      return new RealNumberFormat("de-DE", options);
    } as typeof Intl.NumberFormat);
    try {
      expect(tipAdvice("PNK").bold).toBe("2.000 unstaked PNK");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("writes every typed decimal in labels and changes, trailing zeros aside", () => {
    expect(pressLabel(pnk(1_500n), "PNK")).toBe("Stake 1,500 PNK");
    expect(pressLabel(-pnk(500n), "PNK")).toBe("Unstake 500 PNK");
    expect(pressLabel(0n, "PNK")).toBe("Stake 0 PNK");
    expect(pressLabel(1n, "PNK")).toBe("Stake 0.000000000000000001 PNK");
    expect(pressLabel(pnk(1_500n, E18 / 8n), "stPNK")).toBe("Stake 1,500.125 stPNK");
    expect(pressLabel(undefined, "PNK")).toBe("Stake");
    expect(requestedChange(pnk(80_579n), "PNK")).toBe("Requested change: +80,579 PNK");
    expect(requestedChange(-E18 / 2n, "PNK")).toBe("Requested change: -0.5 PNK");
    expect(requestedChange(0n, "PNK")).toBe("Requested change: 0 PNK");
  });

  it("gives below-min its second sentence only for a decrease, and each queued drop its reason", () => {
    expect(belowMin(pnk(4_000n), "PNK", pnk(1_000n))).toBe("Below the min stake (4,000 PNK).");
    expect(belowMin(pnk(4_000n), "PNK", 0n)).toBe("Below the min stake (4,000 PNK).");
    expect(queuedDropped("Oracle Court", pnk(2_000n), "PNK", "min", false)).toBe(
      "If nothing changes before the queue runs, your queued request for Oracle Court (2,000 PNK) will be dropped then: it is below that court's min stake.",
    );
    expect(queuedDropped("Oracle Court", pnk(2_000n), "PNK", "cap", true)).toBe(
      "If nothing changes before the queue runs, this request makes your queued request for Oracle Court (2,000 PNK) be dropped then: you would be in more than 4 courts.",
    );
    expect(queuedDropped("Oracle Court", pnk(2_000n), "stPNK", "balance", false)).toMatch(
      /: your stPNK balance is too low\.$/,
    );
  });
});
