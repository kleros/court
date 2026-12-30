import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { openWithNothingStored, READ_METHODS, type Visit } from "../test/routing/walletRequests.ts";

describe("/cases/5 opened with nothing stored and a browser wallet on Gnosis Chain that already allows the site", () => {
  let visit: Visit;

  beforeAll(async () => {
    visit = await openWithNothingStored("/cases/5", "authorised");
  });

  it("shows the switch dialog only, on Ethereum Mainnet's case 5; Close shows case 5 on the wallet's chain, saying it is another case, asking the wallet nothing", async () => {
    expect(visit.shown).toEqual([
      { url: "/cases/5", status: "connecting", main: null },
      {
        url: "/1/cases/5",
        status: "connecting",
        main: "Case DetailsEthereum MainnetCase #5|EvidenceDispute History",
      },
    ]);
    expect(screen.getByRole("dialog").textContent).toContain(
      "This page shows Ethereum Mainnet. Your wallet is on Gnosis Chain.",
    );
    expect(screen.queryByRole("main")).toBeNull();
    const asked = visit.browserWallet?.methods.length;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(window.location.pathname).toBe("/100/cases/5");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("main").textContent).toContain(
      "This is case 5 on Gnosis Chain. It is a different case from case 5 on Ethereum Mainnet.",
    );
    expect(visit.browserWallet?.methods.length).toBe(asked);
    expect(visit.browserWallet?.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });
});
