// @vitest-environment node
import { getAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createCaseFileSession, readBinding } from "./binding.ts";
import type { CourtConfig } from "./config.ts";
import { fakeClock } from "./testing/http-fixture.ts";
import { disputeLog, logChain, metaEvidenceLog } from "./testing/log-fixture.ts";
import { addresses } from "./testing/rpc-fixture.ts";

// Rule 2's local check when decoding a log's data throws instead of rejecting it: the read gives no facts. viem's
// decoder is wrapped so that it throws for one chosen data value; everything else is viem's own.

const failOn = vi.hoisted(() => new Set<string>());

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    decodeAbiParameters: ((...args: Parameters<typeof actual.decodeAbiParameters>) => {
      if (failOn.has(String(args[1]).toLowerCase())) throw new TypeError("decoder fault");
      return actual.decodeAbiParameters(...args);
    }) as typeof actual.decodeAbiParameters,
  };
});

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_C = "QmVkcsYWd22JkG2rq29wQzNeXP5WEZ9vyVrrnhzry5vdHa";

describe("readBinding: a log check that throws", () => {
  it("makes the read unverifiable instead of ignoring the log", async () => {
    const earlier = metaEvidenceLog({
      emitter: ARBITRABLE,
      metaEvidenceId: 3n,
      uri: `/ipfs/${CID_A}`,
      block: 50,
      logIndex: 0,
    });
    const later = metaEvidenceLog({
      emitter: ARBITRABLE,
      metaEvidenceId: 3n,
      uri: `/ipfs/${CID_C}`,
      block: 150,
      logIndex: 0,
    });
    const dispute = disputeLog({
      emitter: ARBITRABLE,
      arbitrator: KL,
      disputeId: 7n,
      metaEvidenceId: 3n,
      evidenceGroupId: 9n,
      block: 200,
      logIndex: 1,
    });
    failOn.add(later.data.toLowerCase());
    const chain = logChain([earlier, later, dispute]);
    const config: CourtConfig = {
      rpcUrls: { 1: "http://rpc.invalid/1" },
      contracts: addresses,
      transport: chain.transport,
    };
    const session = createCaseFileSession({ clock: fakeClock() });
    const read = await readBinding(config, session, 1, 7n, ARBITRABLE, "page");
    expect(read).toMatchObject({ ok: false, reason: "failed" });
    expect(chain.count("eth_getLogs")).toBe(3);
  });
});
