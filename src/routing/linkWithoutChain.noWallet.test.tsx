import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { openWithNothingStored, type Visit } from "../test/routing/walletRequests.ts";

describe("/courts opened with nothing stored in a browser without a wallet", () => {
  let visit: Visit;

  beforeAll(async () => {
    visit = await openWithNothingStored("/courts", "none");
  });

  it("shows Courts on Ethereum Mainnet without waiting for wagmi's check of the installed wallets, and keeps it", () => {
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
});
