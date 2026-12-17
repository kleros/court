import { describe, expect, it, vi } from "vitest";
import {
  baseMoved,
  chainName,
  courtChainIds,
  createStakeSession,
  nativeCoin,
  planStake,
  readStaking,
  sendStake,
  stakeTokenId,
  STAKING_PHASE,
  type StakingRead,
} from "../../core/index.ts";
import { fixtureConfig } from "../../core/testing/rpc-fixture.ts";
import {
  E18,
  JUROR,
  setStakeData,
  stakingChain,
  stakingRead,
  stakingSpec,
} from "../../core/testing/staking-fixture.ts";
import { fakeClock, recordingWallet, rejection } from "../../core/testing/vote-fixture.ts";
import { pnk } from "../../test/stake/amounts.ts";
import { capWhilePaused, fieldBlock, prefillText, review, sendableOf, showsTip } from "./stakeForm.ts";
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
} from "./stakeWindowWords.ts";

const COURT = 7n;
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

  it("counts from the applied stake and total while staking is open, and from the queue-inclusive ones while it is paused", () => {
    // Applied 1,000 here and in all; the queue-inclusive stake is 3,000 here and 9,000 in all; the min is 4,000.
    const total = (phase: number) =>
      stakingRead({
        phase,
        balance: pnk(10_000n),
        applied: [[COURT, pnk(1_000n)]],
        view: [[COURT, pnk(3_000n)]],
        viewStaked: pnk(9_000n),
        minStake: pnk(4_000n),
      });
    // Open: available = 10,000 - 1,000 = 9,000, and 9,000 - 2,000 is more than the 3,000 to the min.
    expect(prefillText(total(STAKING_PHASE), COURT)).toBe("7000");
    // Paused: available = 10,000 - 9,000 = 1,000; to the min = 4,000 - 3,000 = 1,000.
    expect(prefillText(total(GENERATING), COURT)).toBe("1000");
    // Court 7's same stakes with no other court, so the queue-inclusive total is 3,000; a min of 5,000 and 6,000 in
    // the wallet: the amount to the min decides.
    const toMin = (phase: number) =>
      stakingRead({
        phase,
        balance: pnk(6_000n),
        applied: [[COURT, pnk(1_000n)]],
        view: [[COURT, pnk(3_000n)]],
        minStake: pnk(5_000n),
      });
    // Open: to the min = 5,000 - 1,000 = 4,000, within the 5,000 available.
    expect(prefillText(toMin(STAKING_PHASE), COURT)).toBe("4000");
    // Paused: to the min = 5,000 - 3,000 = 2,000, within the 3,000 available.
    expect(prefillText(toMin(DRAWING), COURT)).toBe("2000");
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
    expect(fieldBlock(review("1,5", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      'Type the amount with one "." for decimals, and "-" in front to unstake, as in 1500.5.',
    );
    expect(fieldBlock(review("", read, COURT, "PNK"), read, COURT, "PNK")).toBeUndefined();
  });

  it("names newStakeFrom's errors: more than the stake here, a sum over the range", () => {
    expect(fieldBlock(review("-70000", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "You can unstake at most 67,637.75\u00A0PNK from this court.",
    );
    expect(fieldBlock(review("340282366920938463463.374607431768211455", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "That amount is too large.",
    );
  });

  it("names checkStake's blocks: below the min (with Unstake All only for a decrease), balance, available", () => {
    expect(fieldBlock(review("-64000", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "Below the min stake (4,000\u00A0PNK). To leave this court, use Unstake All.",
    );
    expect(review("-67637.75", read, COURT, "PNK")).toMatchObject({ kind: "stake", newStake: 0n, check: { ok: true } });
    expect(fieldBlock(review("5000", read, COURT, "PNK"), read, COURT, "PNK")).toBe(
      "Your PNK balance is too low for this stake.",
    );
    const paused = { ...read, phase: GENERATING };
    expect(fieldBlock(review("5000", paused, COURT, "PNK"), paused, COURT, "PNK")).toBe(
      "You only have 2,362.25\u00A0PNK available to stake.",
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

/** Court 8's applied stake beside court 7's, so the applied and queue-inclusive totals differ as court 7's stakes do. */
const EIGHT: [bigint, bigint] = [8n, pnk(3_000n)];
const STILL_QUEUED =
  "Your stake in this court is still in the queue (80,000 PNK). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.";

/** Court 7 at `applied` now and at `view` once the juror's one queued request for it (value `view`) runs; min 3,000. */
const queuedHere = (applied: bigint, view: bigint, phase = STAKING_PHASE) =>
  stakingRead({
    phase,
    balance: pnk(500_000n),
    applied: applied === 0n ? [EIGHT] : [[COURT, applied], EIGHT],
    view: [[COURT, view], EIGHT],
    own: [[1091n, COURT, view]],
    courts: [COURT],
    minStake: pnk(3_000n),
  });

describe("the stake a typed change counts from, by phase", () => {
  it("is the applied stake while staking is open: the new stake, the limit, the block and the queued warning", () => {
    const raise = queuedHere(pnk(4_000n), pnk(6_000n));
    expect(review("-1000", raise, COURT, "PNK")).toMatchObject({
      kind: "stake",
      change: -pnk(1_000n),
      base: pnk(4_000n),
      newStake: pnk(3_000n),
      check: { ok: true, queued: false, warnings: [{ kind: "overwritten-by-queued", finalStake: pnk(6_000n) }] },
    });
    // Below the min from the applied 4,000, which Unstake All would remove now.
    expect(fieldBlock(review("-2000", raise, COURT, "PNK"), raise, COURT, "PNK")).toBe(
      "Below the min stake (3,000 PNK). To leave this court, use Unstake All.",
    );
    expect(review("1000", queuedHere(pnk(6_000n), pnk(4_000n)), COURT, "PNK")).toMatchObject({
      kind: "stake",
      base: pnk(6_000n),
      newStake: pnk(7_000n),
      check: { ok: true, warnings: [{ kind: "overwritten-by-queued", finalStake: pnk(4_000n) }] },
    });
    // The exit is queued and 4,000 still apply.
    const exit = queuedHere(pnk(4_000n), 0n);
    expect(fieldBlock(review("-4000.5", exit, COURT, "PNK"), exit, COURT, "PNK")).toBe(
      "You can unstake at most 4,000 PNK from this court.",
    );
    expect(review("-1", exit, COURT, "PNK")).toMatchObject({
      kind: "stake",
      base: pnk(4_000n),
      newStake: pnk(3_999n),
      check: { ok: true, warnings: [{ kind: "overwritten-by-queued", finalStake: 0n }] },
    });
    // All 4,000 leave now; the queued exit then sets 0 again, so it overwrites nothing.
    const all = review("-4000", exit, COURT, "PNK");
    expect(all).toMatchObject({ kind: "stake", base: pnk(4_000n), newStake: 0n, check: { ok: true, warnings: [] } });
    expect(fieldBlock(all, exit, COURT, "PNK")).toBeUndefined();
  });

  it("is the queue-inclusive stake while staking is paused, in both paused phases", () => {
    for (const phase of [GENERATING, DRAWING]) {
      expect(review("-1000", queuedHere(pnk(4_000n), pnk(6_000n), phase), COURT, "PNK")).toMatchObject({
        kind: "stake",
        base: pnk(6_000n),
        newStake: pnk(5_000n),
        check: { ok: true, queued: true },
      });
      const exit = queuedHere(pnk(4_000n), 0n, phase);
      expect(fieldBlock(review("-1", exit, COURT, "PNK"), exit, COURT, "PNK")).toBe(
        "You can unstake at most 0 PNK from this court.",
      );
      const join = queuedHere(0n, pnk(80_000n), phase);
      expect(review("-80000", join, COURT, "PNK")).toMatchObject({ kind: "stake", newStake: 0n, check: { ok: true } });
      expect(fieldBlock(review("-79000", join, COURT, "PNK"), join, COURT, "PNK")).toBe(
        "Below the min stake (3,000 PNK). To leave this court, use Unstake All.",
      );
      const none = stakingRead({ phase, balance: pnk(500_000n), applied: [], courts: [COURT] });
      expect(fieldBlock(review("-5", none, COURT, "PNK"), none, COURT, "PNK")).toBe(
        "You can unstake at most 0 PNK from this court.",
      );
      expect(review("0", none, COURT, "PNK")).toMatchObject({ kind: "stake", newStake: 0n, check: { ok: true } });
    }
  });

  it("keeps Stake off with Unstake All's words for a press that changes nothing now, while staking is open", () => {
    // Applied 0 and a queued join of 80,000: setStake(7, 0) changes nothing now, which is why Unstake All is off.
    const join = queuedHere(0n, pnk(80_000n));
    for (const text of ["-80000", "-79000", "-80001", "-0.5", "0", "-0"]) {
      const reviewed = review(text, join, COURT, "PNK");
      expect(reviewed, text).toEqual({ kind: "text", message: STILL_QUEUED });
      expect(fieldBlock(reviewed, join, COURT, "PNK"), text).toBe(STILL_QUEUED);
    }
    // A decrease that would end below the min is the same press: no line names the Unstake All that is off.
    const small = queuedHere(0n, pnk(6_000n));
    expect(fieldBlock(review("-4000", small, COURT, "PNK"), small, COURT, "PNK")).toBe(
      "Your stake in this court is still in the queue (6,000 PNK). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.",
    );
    // A raise applies now; the queued join then sets 80,000.
    expect(review("3000", join, COURT, "PNK")).toMatchObject({
      kind: "stake",
      base: 0n,
      newStake: pnk(3_000n),
      check: { ok: true, warnings: [{ kind: "overwritten-by-queued", finalStake: pnk(80_000n) }] },
    });
    // No stake now and none queued.
    const none = stakingRead({ balance: pnk(500_000n), applied: [], courts: [COURT] });
    for (const text of ["0", "-5"])
      expect(review(text, none, COURT, "PNK"), text).toEqual({
        kind: "text",
        message: "You have no stake in this court now, so unstaking changes nothing.",
      });
  });
});

describe("a typed change of 0", () => {
  const ZEROS = ["0", "-0", "00", "0.00"];

  /** Every zero text on `read` shows `base` -> `base` with `line` (none when undefined), and no press sends it. */
  function off(read: StakingRead, base: bigint, line?: string) {
    for (const text of ZEROS) {
      const reviewed = review(text, read, COURT, "PNK");
      expect(reviewed, text).toMatchObject({ kind: "stake", change: 0n, base, newStake: base });
      expect(sendableOf(reviewed), text).toBeUndefined();
      expect(fieldBlock(reviewed, read, COURT, "PNK"), text).toBe(line);
    }
  }

  it("is off while staking is open, on the stake that applies, with no line", () => {
    off(stakingRead({ balance: pnk(500_000n), applied: [[COURT, pnk(5_000n)]] }), pnk(5_000n));
    // A queued raise and a queued exit: the change counts from the 4,000 that apply now.
    off(queuedHere(pnk(4_000n), pnk(6_000n)), pnk(4_000n));
    off(queuedHere(pnk(4_000n), 0n), pnk(4_000n));
  });

  it("is off while staking is paused, on a queue-inclusive stake above 0 or of 0, with no line", () => {
    for (const phase of [GENERATING, DRAWING]) {
      off(stakingRead({ phase, balance: pnk(500_000n), applied: [[COURT, pnk(5_000n)]] }), pnk(5_000n));
      off(queuedHere(pnk(4_000n), pnk(6_000n), phase), pnk(6_000n));
      off(queuedHere(0n, pnk(80_000n), phase), pnk(80_000n));
      off(queuedHere(pnk(4_000n), 0n, phase), 0n);
      off(stakingRead({ phase, balance: pnk(500_000n), applied: [], courts: [COURT] }), 0n);
    }
  });

  it("keeps the line another rule gives: Unstake All's words on no stake that applies, the min under a raised min", () => {
    const none = stakingRead({ balance: pnk(500_000n), applied: [], courts: [COURT] });
    for (const text of ZEROS) {
      const join = review(text, queuedHere(0n, pnk(80_000n)), COURT, "PNK");
      expect(join, text).toEqual({ kind: "text", message: STILL_QUEUED });
      expect(sendableOf(join), text).toBeUndefined();
      expect(review(text, none, COURT, "PNK"), text).toEqual({
        kind: "text",
        message: "You have no stake in this court now, so unstaking changes nothing.",
      });
    }
    for (const phase of [STAKING_PHASE, GENERATING, DRAWING]) {
      const raised = stakingRead({
        phase,
        balance: pnk(500_000n),
        applied: [[COURT, pnk(3_000n)]],
        minStake: pnk(4_000n),
      });
      off(raised, pnk(3_000n), "Below the min stake (4,000\u00A0PNK).");
    }
  });

  it("lets a press send a change next to 0: one wei, one token up, one token down", () => {
    const reads: [StakingRead, bigint][] = [
      [stakingRead({ balance: pnk(500_000n), applied: [[COURT, pnk(5_000n)]] }), pnk(5_000n)],
      [queuedHere(pnk(4_000n), pnk(6_000n)), pnk(4_000n)],
      [queuedHere(pnk(4_000n), pnk(6_000n), GENERATING), pnk(6_000n)],
      [queuedHere(pnk(4_000n), pnk(6_000n), DRAWING), pnk(6_000n)],
    ];
    for (const [read, base] of reads)
      for (const [text, change] of [
        ["0.000000000000000001", 1n],
        ["1", E18],
        ["-1", -E18],
      ] as const)
        expect(sendableOf(review(text, read, COURT, "PNK")), text).toMatchObject({ change, newStake: base + change });
  });
});

describe("a typed change sent while a queued request for the court has not run", () => {
  /** queuedHere as a chain. */
  function chainOf(applied: bigint, view: bigint) {
    const spec = stakingSpec(1, applied === 0n ? [EIGHT] : [[COURT, applied], EIGHT], {
      courts: [COURT],
      minStake: pnk(3_000n),
      balance: pnk(500_000n),
    });
    spec.viewSlots = view === 0n ? [9n, 0n, 0n, 0n] : [COURT + 1n, 9n, 0n, 0n];
    spec.viewStakes = [[COURT, view], EIGHT];
    spec.viewStaked = view + EIGHT[1];
    spec.last = spec.next;
    spec.queue = [[spec.next, JUROR, COURT, view]];
    return stakingChain(spec);
  }

  /** Reviews `text` on a read of `chain`, plans its new stake typed on the base, runs `between`, then sends; the wallet
   * rejects every request it gets. */
  async function press(chain: ReturnType<typeof chainOf>, text: string, between?: () => void) {
    const { config } = fixtureConfig(chain.answers, { blockNumber: 0x100n });
    const session = createStakeSession({
      clock: fakeClock(),
      timing: { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 },
    });
    const read = await readStaking(config, 1, JUROR, COURT);
    if (!read.ok) throw new Error(`read failed: ${read.error}`);
    const reviewed = review(text, read.read, COURT, "PNK");
    if (reviewed.kind !== "stake") throw new Error(`not a stake: ${reviewed.kind}`);
    const planned = planStake(read.read, COURT, reviewed.newStake, { base: true });
    if (!planned.ok) throw new Error(`blocked: ${planned.check.blockedBy ?? ""}`);
    between?.();
    const { wallet, log } = recordingWallet(JUROR, { send: () => Promise.reject(rejection()) });
    const result = await sendStake(session, config, wallet, planned.plan);
    const sent = log.flatMap((entry) => (entry.method === "sendTransaction" ? [entry.data] : []));
    return { plan: planned.plan, result, sent };
  }

  it("sends the applied stake plus the change while staking is open, the queue-inclusive one plus it while paused", async () => {
    const raise = await press(chainOf(pnk(4_000n), pnk(6_000n)), "-1000");
    expect([raise.plan.base, raise.plan.value]).toEqual([pnk(4_000n), pnk(3_000n)]);
    expect(raise.sent).toEqual([setStakeData(COURT, pnk(3_000n))]);
    expect((await press(chainOf(pnk(6_000n), pnk(4_000n)), "1000")).sent).toEqual([setStakeData(COURT, pnk(7_000n))]);
    expect((await press(chainOf(pnk(4_000n), 0n), "-4000")).sent).toEqual([setStakeData(COURT, 0n)]);
    for (const phase of [GENERATING, DRAWING]) {
      const paused = chainOf(pnk(4_000n), pnk(6_000n));
      paused.spec.phase = phase;
      paused.refresh();
      const queued = await press(paused, "-1000");
      expect([queued.plan.base, queued.plan.value], String(phase)).toEqual([pnk(6_000n), pnk(5_000n)]);
      expect(queued.sent, String(phase)).toEqual([setStakeData(COURT, pnk(5_000n))]);
    }
  });

  it("sends nothing when the applied stake moved between the plan and the press, the queue unchanged", async () => {
    for (const moved of [pnk(5_000n), 0n]) {
      const chain = chainOf(pnk(4_000n), pnk(6_000n));
      const { result, sent } = await press(chain, "-1000", () => {
        chain.spec.applied = moved === 0n ? [EIGHT] : [[COURT, moved], EIGHT];
        chain.refresh();
      });
      expect(result, String(moved)).toMatchObject({ ok: false, error: "state-changed" });
      expect(sent, String(moved)).toEqual([]);
    }
  });

  it("sends nothing when staking opened and the queue ran between the plan and the press, the base amount equal", async () => {
    const chain = chainOf(pnk(4_000n), pnk(6_000n));
    chain.spec.phase = DRAWING;
    chain.refresh();
    const { plan, result, sent } = await press(chain, "-1000", () => {
      chain.spec.phase = STAKING_PHASE;
      chain.spec.applied = [[COURT, pnk(6_000n)], EIGHT];
      chain.spec.next += 1n;
      chain.spec.queue = [];
      chain.refresh();
    });
    expect(plan.base).toBe(pnk(6_000n));
    // The stake it counts from is the same 6,000; the check's queued flag refuses the press.
    expect(result).toMatchObject({ ok: false, error: "state-changed", check: { ok: true, queued: false } });
    expect(!result.ok && result.state?.ok && baseMoved(plan, result.state.read)).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("the window's words", () => {
  it("name each chain's stake token, native coin and name", () => {
    const seen = courtChainIds.map((chainId) => [
      title(stakeTokenId(chainId), "Humanity Court"),
      contractWallet(nativeCoin(chainId)),
      switchLabel(chainId),
    ]);
    expect(seen.map(([first]) => first)).toEqual(
      courtChainIds.map((chainId) =>
        chainId === 100 || chainId === 10200 ? "Stake stPNK in Humanity Court" : "Stake PNK in Humanity Court",
      ),
    );
    expect(seen.map(([, contract]) => contract?.split(" ")[7])).toEqual(
      courtChainIds.map((chainId) => nativeCoin(chainId)),
    );
    expect(seen.map(([, , switchTo]) => switchTo)).toEqual(
      courtChainIds.map((chainId) => `Switch to ${chainName(chainId)}`),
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
    expect(pressLabel(pnk(1_500n), "PNK")).toBe("Stake 1,500\u00A0PNK");
    expect(pressLabel(-pnk(500n), "PNK")).toBe("Unstake 500\u00A0PNK");
    expect(pressLabel(0n, "PNK")).toBe("Stake 0\u00A0PNK");
    expect(pressLabel(1n, "PNK")).toBe("Stake 0.000000000000000001\u00A0PNK");
    expect(pressLabel(pnk(1_500n, E18 / 8n), "stPNK")).toBe("Stake 1,500.125\u00A0stPNK");
    expect(pressLabel(undefined, "PNK")).toBe("Stake");
    expect(requestedChange(pnk(80_579n), "PNK")).toBe("Requested change: +80,579\u00A0PNK");
    expect(requestedChange(-E18 / 2n, "PNK")).toBe("Requested change: -0.5\u00A0PNK");
    expect(requestedChange(0n, "PNK")).toBe("Requested change: 0\u00A0PNK");
  });

  it("gives below-min its second sentence only for a decrease, and each queued drop its reason", () => {
    expect(belowMin(pnk(4_000n), "PNK", pnk(1_000n))).toBe("Below the min stake (4,000\u00A0PNK).");
    expect(belowMin(pnk(4_000n), "PNK", 0n)).toBe("Below the min stake (4,000\u00A0PNK).");
    expect(queuedDropped("Oracle Court", pnk(2_000n), "PNK", "min", false)).toBe(
      "If nothing changes before the queue runs, your queued request for Oracle Court (2,000\u00A0PNK) will be dropped then: it is below that court's min stake.",
    );
    expect(queuedDropped("Oracle Court", pnk(2_000n), "PNK", "cap", true)).toBe(
      "If nothing changes before the queue runs, this request makes your queued request for Oracle Court (2,000\u00A0PNK) be dropped then: you would be in more than 4 courts.",
    );
    expect(queuedDropped("Oracle Court", pnk(2_000n), "stPNK", "balance", false)).toMatch(
      /: your stPNK balance is too low\.$/,
    );
  });
});
