import { screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import type { EmailConfirmationOutcome } from "../core/index.ts";
import { openWithNothingStored, READ_METHODS, type Visit } from "../test/routing/walletRequests.ts";
import { createAppRoutes, startEmailConfirmation, type EmailConfirmationPageProps, type PageProps } from "./index.ts";

const ADDRESS = "0x000000000000000000000000000000000000c0Fe";
const TOKEN = "sentinel-token-7e2a";

let runs = 0;
const run = () => {
  runs += 1;
  return Promise.resolve<EmailConfirmationOutcome>({ outcome: "failed" });
};
const started: (Promise<EmailConfirmationOutcome> | undefined)[] = [];

/** A confirmation page that starts the confirmation when it mounts, as the real page will. */
function EmailConfirmation({ chainLabel, entryId }: EmailConfirmationPageProps) {
  useEffect(() => {
    started.push(startEmailConfirmation(entryId, run));
  }, [entryId]);
  return (
    <main>
      <h1>Confirming</h1>
      <p>{chainLabel}</p>
    </main>
  );
}

function Plain({ chainLabel }: PageProps) {
  return (
    <main>
      <h1>Other page</h1>
      <p>{chainLabel}</p>
    </main>
  );
}

const Routes = createAppRoutes({
  Home: Plain,
  EmailConfirmation,
  Courts: Plain,
  JoinCourt: Plain,
  Cases: Plain,
  Case: Plain,
  Tokens: Plain,
  ConvertPnk: Plain,
});

describe("an email confirmation link at / opened with nothing stored and a browser wallet on Gnosis Chain that already allows the site", () => {
  let visit: Visit;

  beforeAll(async () => {
    visit = await openWithNothingStored(
      `/#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`,
      "authorised",
      { Routes },
    );
  });

  it("shows the confirmation on Ethereum Mainnet while wagmi checks the wallet, then on the wallet's chain, without the dialog", () => {
    expect(visit.shown).toEqual([
      { url: "/", status: "connecting", main: null },
      { url: "/1/", status: "connecting", main: "ConfirmingEthereum Mainnet" },
      { url: "/100/", status: "connected", main: "ConfirmingGnosis Chain" },
    ]);
    expect(screen.getByRole("main").textContent).toBe("ConfirmingGnosis Chain");
    expect(visit.dialogsAdded()).toBe(0);
  });

  it("keeps the entry's marker, holding neither the address nor the token in the URL or the history entry", () => {
    const state = JSON.stringify(window.history.state);
    expect(typeof (window.history.state as { usr?: { emailConfirmation?: unknown } }).usr?.emailConfirmation).toBe(
      "string",
    );
    expect(state).not.toContain(TOKEN);
    expect(state.toLowerCase()).not.toContain(ADDRESS.toLowerCase());
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.href.toLowerCase()).not.toContain(ADDRESS.toLowerCase());
  });

  it("starts the confirmation once", () => {
    expect(runs).toBe(1);
    expect(started.length).toBeGreaterThan(0);
    for (const promise of started) expect(promise).toBe(started[0]);
  });

  it("asks the wallet only methods of the read set, so nothing prompts", () => {
    expect(visit.browserWallet?.methods.filter((method) => !READ_METHODS.has(method))).toEqual([]);
  });
});
