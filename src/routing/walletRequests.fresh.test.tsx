import { screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { openWithNothingStored, READ_METHODS, type Visit } from "../test/routing/walletRequests.ts";

describe("a first visit with a browser wallet installed on Ethereum Mainnet: the app opened at /100/courts", () => {
  let visit: Visit;
  let page = "";

  beforeAll(async () => {
    visit = await openWithNothingStored("/100/courts", "not authorised", { walletChains: [1, 100] });
    page = (await screen.findByRole("main")).textContent;
  });

  it("asks the wallet only methods of the read set, so nothing prompts", () => {
    expect(visit.browserWallet?.methods.length).toBeGreaterThan(0);
    expect(visit.browserWallet?.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });

  it("shows Courts on Gnosis Chain", () => {
    expect(page).toBe(
      "CourtsGnosis ChainSelect courts and stake PNKBuy PNKJoin a CourtConnect your walletConnect Wallet",
    );
    expect(window.location.pathname).toBe("/100/courts");
  });
});
