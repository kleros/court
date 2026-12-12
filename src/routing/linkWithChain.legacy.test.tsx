import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { openWithNothingStored, READ_METHODS, type Visit } from "../test/routing/walletRequests.ts";

describe("/courts?requiredChainId=1 opened with nothing stored and a browser wallet on Gnosis Chain that already allows the site", () => {
  let visit: Visit;

  beforeAll(async () => {
    visit = await openWithNothingStored("/courts?requiredChainId=1", "authorised");
  });

  it("shows Courts on Ethereum Mainnet, the chain the parameter names, under the switch dialog", () => {
    expect(visit.shown).toEqual([
      { url: "/courts?requiredChainId=1", status: "connecting", main: null },
      {
        url: "/1/courts",
        status: "connecting",
        main: "CourtsEthereum MainnetSelect courts and stake PNKBuy PNKJoin a Court",
      },
    ]);
    expect(screen.getByRole("dialog").textContent).toContain(
      "This page shows Ethereum Mainnet. Your wallet is on Gnosis Chain.",
    );
    expect(window.location.pathname).toBe("/1/courts");
  });

  it("asks the wallet only methods of the read set, so nothing prompts", () => {
    expect(visit.browserWallet?.methods.length).toBeGreaterThan(0);
    expect(visit.browserWallet?.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });
});
