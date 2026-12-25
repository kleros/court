import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { openWithNothingStored, READ_METHODS, type Visit } from "../test/routing/walletRequests.ts";

describe("/courts opened with nothing stored and a browser wallet that does not allow the site yet", () => {
  let visit: Visit;

  beforeAll(async () => {
    visit = await openWithNothingStored("/courts", "not authorised");
  });

  it("shows Courts on Ethereum Mainnet without waiting for wagmi's check of the wallet, and keeps it", () => {
    expect(visit.shown).toEqual([
      { url: "/courts", status: "connecting", main: null },
      {
        url: "/1/courts",
        status: "connecting",
        main: "CourtsEthereum MainnetSelect courts and stake PNKBuy PNKJoin a Court",
      },
    ]);
    expect(screen.getByRole("main").textContent).toBe(
      "CourtsEthereum MainnetSelect courts and stake PNKBuy PNKJoin a CourtConnect your walletConnect Wallet",
    );
    expect(visit.dialogsAdded()).toBe(0);
  });

  it("asks the wallet only methods of the read set, so nothing prompts", () => {
    expect(visit.browserWallet?.methods.length).toBeGreaterThan(0);
    expect(visit.browserWallet?.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });
});
