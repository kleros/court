// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { planClaim, sendClaim } from "./claim-send.ts";
import {
  CLAIM_MINIMUM,
  claimLeaf,
  createClaimSession,
  readClaims,
  showClaimButton,
  verifyClaimProof,
  type ClaimView,
} from "./claims.ts";
import { createStakeSession } from "./staking-send.ts";
import { claimsSetup, type FileAnswer } from "./testing/claims-fixture.ts";
import { claimsOracle } from "./testing/claims-oracle.ts";
import { fakeClock, recordingWallet } from "./testing/vote-fixture.ts";

// Our claim reads, plan and send against the values the previous app's own code gives on the same files and chain state
// (testing/claims-oracle.ts, generated under web3 1.5.2). A week whose file failed is `unchecked` (never 0), and the
// Claim button rule is exact in wei (see the threshold test).

const FILES = claimsOracle.files as unknown as Record<string, FileAnswer>;

type Slot = "absent" | "unchecked" | { value: { hex: string }; proof: string[] };
interface Scenario {
  name: string;
  chainId: 1 | 100;
  account: Hex;
  entries: readonly string[];
  failing: readonly string[];
  roots: readonly Hex[];
  status: readonly boolean[];
  master: {
    slots: readonly Slot[];
    showButton: boolean;
    totalClaimable?: string;
    totalRewarded?: string;
    claimDisabled?: boolean;
    args?: readonly { week: number; balance: string; merkleProof: readonly string[] }[];
    currentClaimValue?: string;
    calldata?: string;
  };
  verdicts: readonly { inFile: boolean; leaf?: string | null; proofReachesChainRoot?: boolean }[];
}
const SCENARIOS = claimsOracle.scenarios as unknown as readonly Scenario[];

async function readScenario(s: Scenario): Promise<{ view: ClaimView; setup: ReturnType<typeof claimsSetup> }> {
  const files: Record<string, FileAnswer> = { ...FILES };
  for (const entry of s.failing) files[entry] = "network error";
  const setup = claimsSetup(
    [{ chainId: s.chainId, roots: [...s.roots], status: { [s.account]: [...s.status] } }],
    files,
    {
      handle: ({ method }) => (method === "eth_getTransactionReceipt" ? null : undefined),
    },
  );
  const session = createClaimSession({ fetch: setup.served.fetch, manifest: { [s.chainId]: [...s.entries] } });
  const read = await readClaims(session, setup.config, s.chainId, s.account);
  if (!read.ok) throw new Error(`read failed: ${read.error}`);
  return { view: read.view, setup };
}

describe("claims against the oracle's values", () => {
  for (const s of SCENARIOS.filter(({ name, master }) => master.totalClaimable !== undefined && name !== "unseeded")) {
    it(`${s.name}: each week, the totals, the buttons, the plan and the calldata`, async () => {
      const { view, setup } = await readScenario(s);
      view.weeks.forEach((week, index) => {
        const slot = s.master.slots[index];
        if (slot === "absent" || slot === "unchecked") expect([index, week.state]).toEqual([index, slot]);
        else {
          expect([index, week.state]).toEqual([index, s.status[index] ? "claimed" : "unclaimed"]);
          expect(week.amount).toBe(BigInt(slot?.value.hex ?? "0x0"));
          if (week.state === "unclaimed") expect(week.proof).toEqual(slot?.proof.map((p) => p.toLowerCase()));
        }
      });
      expect(view.unclaimed).toBe(BigInt(s.master.totalClaimable ?? "-1"));
      expect(view.totalRewarded).toBe(BigInt(s.master.totalRewarded ?? "-1"));
      expect(showClaimButton({ ok: true, view })).toBe(s.master.showButton);
      expect(view.canClaim).toBe(!s.master.claimDisabled);

      const result = planClaim(view);
      if (!result.ok) throw new Error(result.error);
      const { plan } = result;
      expect(plan.weeks.map(({ week, balance, proof }) => ({ week, balance, proof }))).toEqual(
        (s.master.args ?? []).map(({ week, balance, merkleProof }) => ({
          week,
          balance: BigInt(balance),
          proof: merkleProof.map((p) => p.toLowerCase()),
        })),
      );
      expect(plan.total).toBe(BigInt(s.master.currentClaimValue ?? "-1"));

      const { wallet, log } = recordingWallet(s.account, {
        chainId: async () => s.chainId,
        send: async () => `0x${"ab".repeat(32)}`,
      });
      const session = createStakeSession({
        clock: fakeClock(),
        timing: { confirmTimeoutMs: 2_000, pollIntervalMs: 1_000 },
      });
      await sendClaim(session, setup.config, wallet, plan);
      const sent = log.find(({ method }) => method === "sendTransaction");
      expect(sent && "data" in sent ? sent.data.toLowerCase() : undefined).toBe(s.master.calldata?.toLowerCase());
    });
  }

  it("unseeded: Total Rewarded as the oracle's; Unclaimed and the claim leave out the month whose root is zero (C2)", async () => {
    const s = SCENARIOS.find(({ name }) => name === "unseeded");
    if (s === undefined) throw new Error("no unseeded scenario");
    const { view } = await readScenario(s);
    expect(view.weeks.map(({ state, reason }) => [state, reason])).toEqual([
      ["claimed", undefined],
      ["unclaimed", undefined],
      ["unclaimable", "unseeded"],
    ]);
    const unseeded = BigInt((s.master.slots[2] as Exclude<Slot, string>).value.hex);
    expect(view.totalRewarded).toBe(BigInt(s.master.totalRewarded ?? "-1"));
    expect(view.unclaimed).toBe(BigInt(s.master.totalClaimable ?? "-1") - unseeded);
    const result = planClaim(view);
    if (!result.ok) throw new Error(result.error);
    expect(result.plan.weeks.map(({ week }) => week)).toEqual(
      (s.master.args ?? []).map(({ week }) => week).filter((week) => week !== 2),
    );
    expect(result.plan.total).toBe(BigInt(s.master.currentClaimValue ?? "-1") - unseeded);
    expect(result.plan.unclaimable).toEqual([{ week: 2, entry: s.entries[2], reason: "unseeded", amount: unseeded }]);
  });

  it("finds an entry where the oracle's load finds one, for every file that passes the pre-check", async () => {
    for (const s of SCENARIOS) {
      const { view } = await readScenario(s);
      view.weeks.forEach((week, index) => {
        const slot = s.master.slots[index];
        if (week.state === "claimed" || week.state === "unclaimed") {
          expect(typeof slot).toBe("object");
          expect(week.amount).toBe(BigInt((slot as Exclude<Slot, string>).value.hex));
        }
        if (slot === "unchecked") expect(week.state).toBe("unchecked");
      });
    }
  });

  it("computes each leaf and proof verdict as the independent transcription does", () => {
    let checked = 0;
    for (const s of SCENARIOS)
      s.entries.forEach((entry, week) => {
        const verdict = s.verdicts[week];
        const raw = (
          FILES[entry] as { merkleTree?: { claims?: Record<string, { value?: { hex?: string }; proof?: unknown }> } }
        )?.merkleTree?.claims?.[s.account];
        if (!verdict?.inFile || typeof verdict.leaf !== "string" || raw?.value?.hex === undefined) return;
        const value = BigInt(raw.value.hex);
        if (value >= 1n << 256n) return;
        expect(claimLeaf(s.account, value)).toBe(verdict.leaf.toLowerCase());
        const proof = raw.proof;
        if (Array.isArray(proof) && proof.every((p) => typeof p === "string" && /^0x[0-9a-fA-F]{64}$/.test(p))) {
          expect(verifyClaimProof(proof as Hex[], s.roots[week] as Hex, claimLeaf(s.account, value))).toBe(
            verdict.proofReachesChainRoot,
          );
          checked++;
        }
      });
    expect(checked).toBe(26);
  });

  it("computes the leaf of every entry of every file, and whether its proof reaches the file's root, as the transcription does", () => {
    const checks = claimsOracle.leafChecks;
    expect(checks.length).toBeGreaterThan(200);
    for (const { entry, account, value, leaf, reachesFileRoot } of checks) {
      const file = FILES[entry] as { merkleTree: { root: Hex; claims: Record<string, { proof: Hex[] }> } };
      const ours = claimLeaf(account as Hex, BigInt(value));
      expect([entry, account, ours]).toEqual([entry, account, leaf.toLowerCase()]);
      const proof = file.merkleTree.claims[account]?.proof ?? [];
      expect([entry, account, verifyClaimProof(proof, file.merkleTree.root, ours)]).toEqual([
        entry,
        account,
        reachesFileRoot,
      ]);
    }
    expect(checks.some(({ reachesFileRoot }) => !reachesFileRoot)).toBe(true);
  });
});

describe("the Claim button against the oracle's rule (C12)", () => {
  it(`agrees with the oracle's rule everywhere except from ${claimsOracle.firstEnabledWei} wei up to 0.5 PNK, where only the oracle's rule enables it`, async () => {
    const first = BigInt(claimsOracle.firstEnabledWei);
    expect(CLAIM_MINIMUM - first).toBe(27n);
    for (const threshold of claimsOracle.thresholds) {
      const wei = BigInt(threshold.wei);
      const ours = wei >= CLAIM_MINIMUM;
      const inBand = wei >= first && wei < CLAIM_MINIMUM;
      expect([wei, ours]).toEqual([wei, inBand ? !threshold.enabled : threshold.enabled]);
    }
    expect(claimsOracle.allClaimedDisabled).toBe(true);
  });
});
