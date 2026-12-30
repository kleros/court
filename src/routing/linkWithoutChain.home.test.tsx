import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { openWithNothingStored, READ_METHODS, type Visit } from "../test/routing/walletRequests.ts";

/** The page while its reads run: every card with its place, and no prompt to connect. */
const reading = (chain: string) =>
  `My Dashboard${chain}Buy PNKStaking Rewards ↗See CourtsOngoing CasesCasesVote PendingActiveClosedCourtsNotificationsAllDrawsPayoutsAppealsStill to vote onCoherence RewardsTotalTotal%Voting Performance`;

describe("/ opened with nothing stored and a browser wallet on Gnosis Chain that already allows the site", () => {
  let visit: Visit;

  beforeAll(async () => {
    visit = await openWithNothingStored("/", "authorised");
  });

  it("shows Home on Ethereum Mainnet while wagmi checks the wallet, then on the wallet's chain", () => {
    expect(visit.shown).toEqual([
      { url: "/", status: "connecting", main: null },
      { url: "/1/", status: "connecting", main: reading("Ethereum Mainnet") },
      { url: "/100/", status: "connected", main: reading("Gnosis Chain") },
    ]);
    expect(screen.getByRole("main").textContent?.startsWith("My DashboardGnosis Chain")).toBe(true);
  });

  it("never adds the switch dialog", () => {
    expect(visit.dialogsAdded()).toBe(0);
  });

  it("asks the wallet only methods of the read set, so nothing prompts", () => {
    expect(visit.browserWallet?.methods.length).toBeGreaterThan(0);
    expect(visit.browserWallet?.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });
});
