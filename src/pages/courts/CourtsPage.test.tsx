import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { stakingRead } from "../../core/testing/staking-fixture.ts";
import { rendered } from "../../test/stake/amounts.ts";
import { core, mocks, reports } from "../../test/courts/coreMocks.ts";
import {
  amount,
  courtWorldPerTest,
  gnosisTokens,
  installCourtWorld,
  loaded,
  openConnected,
  openWithoutWallet,
  policyUri,
  SENTINEL,
  TOKENS_FAILED,
} from "../../test/courts/courtWorld.ts";
import { renderRouting, settle, urlOf } from "../../test/routing/renderRouting.tsx";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { describeConnect } from "../../test/shell/connectSuite.tsx";
import { framedRoutes } from "../../test/shell/framedRoutes.tsx";
import { hideLoadingText, isBusy, isReady, textHidden, withText } from "../../test/ui/loadingButtons.ts";
import { colourClasses, stockColours, stockRender } from "../../test/ui/libraryLook.tsx";
import { createTestWallet, TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { StatusBadge, StrokeIcon } from "../../ui/index.ts";
import type { ConnectResult, WalletConnect } from "../../wallet/index.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/courts/coreMocks.ts")).mockedCore(await importOriginal<object>()),
);

vi.mock("../../shell/sentry.ts", async (importOriginal) =>
  (await import("../../test/courts/coreMocks.ts")).mockedSentry(await importOriginal<object>()),
);

const world = courtWorldPerTest();

const page = () => within(screen.getByRole("main"));
const band = () => page().getByRole("group", { name: "Your PNK" });
/** The band's staked total and its Queued mark, as one text, or undefined while the total has no mark. */
const bandMarked = () => within(band()).queryByText("Queued")?.parentElement?.textContent;
/** The failure titles a card or the list can show, which the library's AlertMessage draws as h2 too. */
const FAILURE_TITLES = new Set([
  "The court could not be shown.",
  "The court policy could not load.",
  "Your courts could not load.",
]);
/** The court cards' names, in order: every h2 of the page but the failure titles. */
const cards = () =>
  page()
    .queryAllByRole("heading", { level: 2 })
    .filter((heading) => !FAILURE_TITLES.has(heading.textContent ?? ""));
const ME = TEST_ACCOUNT.toLowerCase();

const personalReads = () =>
  [core.readJurorCourts, core.readCourtCardStake, core.readPnkBalance, core.getBalance].reduce(
    (count, read) => count + read.mock.calls.length,
    0,
  );

describeConnect("Connect Wallet on the Courts page's prompt", {
  control: () => page().getByRole("button", { name: /^Connect/ }),
  queryControl: () =>
    within(screen.getByRole("main", { hidden: true })).queryByRole("button", { name: /^Connect/, hidden: true }),
  path: "/1/courts",
  movedTo: "/100/courts",
  drawnWhileWaiting: false,
  reportEmbedded: reports.embedded,
});

describe("the Courts page without a wallet", () => {
  it("shows one prompt to connect in place of the band and the list, and reads nothing personal", async () => {
    openWithoutWallet("/1/courts");
    await settle();
    expect(page().getByText("Connect your wallet")).toBeTruthy();
    expect(
      page().getByText("Connect your wallet").previousElementSibling?.querySelector("path")?.getAttribute("d"),
    ).toBe(
      stockRender(<StrokeIcon name="wallet" />)
        .querySelector("path")
        ?.getAttribute("d"),
    );
    expect(page().getByRole("button", { name: "Connect Wallet" })).toBeTruthy();
    expect(page().queryByRole("group", { name: "Your PNK" })).toBeNull();
    expect(cards()).toEqual([]);
    expect(page().queryByText("You have not joined any courts yet")).toBeNull();
    expect(personalReads()).toBe(0);
  });

  it("names its chain in the head", async () => {
    openWithoutWallet("/100/courts");
    await settle();
    expect(page().getByRole("heading", { level: 1, name: "Courts" })).toBeTruthy();
    expect(page().getByText("Gnosis Chain")).toBeTruthy();
    expect(page().getByText("Select courts and stake PNK")).toBeTruthy();
  });
});

/** The Courts page without a wallet, its Connect opening the wallet window through `open`. */
async function openPrompt(open: WalletConnect["open"]) {
  renderRouting(framedRoutes(), {
    config: createTestWallet().config,
    entries: ["/1/courts"],
    wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
  });
  await settle();
}

describe("the connect prompt", () => {
  it("says to connect a wallet and presses Connect Wallet", async () => {
    const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
    await openPrompt(open);
    expect(page().getByText("Connect your wallet")).toBeTruthy();
    fireEvent.click(page().getByRole("button", { name: "Connect Wallet" }));
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("shows the Connect busy as Connecting, not pressable", async () => {
    await openPrompt(() => new Promise<ConnectResult>(() => undefined));
    fireEvent.click(page().getByRole("button", { name: "Connect Wallet" }));
    expect(page().getByRole("button", { name: "Connecting" }).hasAttribute("disabled")).toBe(true);
  });

  it("drawn while the header's Connect is already opening, shows Connecting, not pressable", async () => {
    const open = vi.fn<WalletConnect["open"]>(() => new Promise<ConnectResult>(() => undefined));
    const view = renderRouting(framedRoutes(), {
      config: createTestWallet().config,
      entries: ["/1/cases"],
      wallet: { connect: { open, hasEmbeddedWallet: () => Promise.resolve(false) } },
    });
    await settle();
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Connect Wallet" }));
    await act(async () => {
      await view.navigate()("/1/courts");
    });
    await settle();
    const prompt = page().getByRole("button", { name: "Connecting" });
    expect(prompt.hasAttribute("disabled")).toBe(true);
    fireEvent.click(prompt);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the Courts page with a juror", () => {
  it("shows the band's figures and the juror's courts in slot order, in Mainnet's units and digits", async () => {
    await openConnected("/1/courts");
    await waitFor(() => expect(within(band()).getByText("287,936")).toBeTruthy());
    expect(band().textContent).toContain("1.2346ETH");
    expect(band().textContent).toContain("205,356PNK");
    expect(band().textContent).toContain("4,000PNK");
    await waitFor(() =>
      expect(cards().map((card) => card.textContent)).toEqual(["Token Listing", "Corte General en Español"]),
    );
    await waitFor(() => expect(screen.getByRole("main").textContent).toContain("66,719PNK"));
    const text = screen.getByRole("main").textContent;
    expect(text).toContain("71,000PNK");
    expect(text).toContain("0.005ETH");
    expect(text).toContain("0.026ETH");
  });

  it("shows stPNK and xDAI with two decimals on Gnosis", async () => {
    await openConnected("/100/courts", 100);
    await waitFor(() => expect(cards().map((card) => card.textContent)).toEqual(["Gnosis Curation", "Gnosis General"]));
    const text = screen.getByRole("main").textContent;
    expect(band().textContent).toContain("1,000stPNK");
    expect(band().textContent).toContain("1.23xDAI");
    expect(page().getByRole("button", { name: "Buy PNK" })).toBeTruthy();
    expect(text).toContain("0.00xDAI");
    expect(text).toContain("0.01xDAI");
  });

  it.each([
    [10200, "xDAI"],
    [11155111, "sETH"],
  ])("names the native currency on chain %i %s, with no Buy PNK", async (chainId, symbol) => {
    await openConnected(`/${String(chainId)}/courts`, chainId);
    await waitFor(() => expect(band().textContent).toContain(symbol));
    expect(page().queryByRole("button", { name: "Buy PNK" })).toBeNull();
    expect(page().getByRole("button", { name: "Join a Court" })).toBeTruthy();
  });

  it("puts the staked amount to 10 decimals and the locked amount with both sentences in the band's help marks", async () => {
    await openConnected("/1/courts");
    const staked = await screen.findByRole("button", { name: "About Staked" });
    expect(staked.getAttribute("aria-description")).toBe(
      rendered("205,356.1234567891 PNK The more you stake, the higher your chances of being drawn as a juror."),
    );
    expect(screen.getByRole("button", { name: "About Locked" }).getAttribute("aria-description")).toBe(
      rendered(
        "4,000 PNK These PNK are locked in active disputes for potential redistribution. PNK is locked when you are drawn in a case and unlocked once the case is executed after its final ruling.",
      ),
    );
  });

  it("shows a whole staked amount in the Staked help mark with no decimals", async () => {
    world().chains[1]?.jurors.set(ME, {
      courtIds: [3n, 2n],
      stakedTokens: amount("460275"),
      appliedStakedTokens: amount("460275"),
      lockedTokens: 0n,
    });
    await openConnected("/1/courts");
    const staked = await screen.findByRole("button", { name: "About Staked" });
    expect(staked.getAttribute("aria-description")).toBe(
      rendered("460,275 PNK The more you stake, the higher your chances of being drawn as a juror."),
    );
  });

  it("says a juror with no court has joined none yet, with no band and no read of its balances", async () => {
    world().chains[1]?.jurors.set(ME, { courtIds: [], stakedTokens: 0n, appliedStakedTokens: 0n, lockedTokens: 0n });
    await openConnected("/1/courts");
    expect(await page().findByText("You have not joined any courts yet")).toBeTruthy();
    expect(
      page().getByText("Click “Join a Court” above to stake PNK and start earning rewards as a juror."),
    ).toBeTruthy();
    expect(page().queryByRole("group", { name: "Your PNK" })).toBeNull();
    // The balances belong to the band, so nothing on the page shows them.
    expect([core.readPnkBalance, core.getBalance].map((read) => read.mock.calls.length)).toEqual([0, 0]);
  });

  it("shows skeletons, never the empty words, while the juror read is out", async () => {
    core.readJurorCourts.mockImplementation(() => new Promise(() => undefined));
    await openConnected("/1/courts");
    expect(page().queryByText("You have not joined any courts yet")).toBeNull();
    expect(page().queryByText("Connect your wallet")).toBeNull();
    expect(screen.getByRole("main").querySelectorAll('[aria-hidden="true"].animate-pulse').length).toBeGreaterThan(0);
  });

  it("shows one failure block with Retry in place of the band and the list when the juror read fails", async () => {
    core.readJurorCourts.mockRejectedValueOnce(new Error(SENTINEL));
    await openConnected("/1/courts");
    expect(await page().findByText("Your courts could not load.")).toBeTruthy();
    expect(page().queryByRole("group", { name: "Your PNK" })).toBeNull();
    expect(page().queryByText("You have not joined any courts yet")).toBeNull();
    expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
    expect(screen.getByRole("main").textContent).not.toMatch(/\b0\s?PNK/);
    fireEvent.click(page().getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(cards()).toHaveLength(2));
  });

  /** The wallet face's figure slots: the staked token's balance, then the native balance. */
  const slots = () => [...(band().children[0]?.children[1]?.children ?? [])] as HTMLElement[];
  /** The band's failure titles, one per alert. */
  const alerts = () =>
    within(band())
      .queryAllByRole("alert")
      .map((alert) => alert.textContent);
  /** The band's Retry buttons, each named by the read it reads again. */
  const retries = () => within(band()).queryAllByRole("button", { name: /^Retry/ });

  it.each([
    {
      failed: "the native balance on Mainnet",
      path: "/1/courts",
      chainId: 1,
      read: core.getBalance,
      other: core.readPnkBalance,
      slot: 1,
      words: "ETH not loaded",
      title: "ETH balance not loaded",
      retry: "Retry ETH balance",
      kept: "287,936PNK",
    },
    {
      failed: "the PNK balance on Mainnet",
      path: "/1/courts",
      chainId: 1,
      read: core.readPnkBalance,
      other: core.getBalance,
      slot: 0,
      words: "PNK not loaded",
      title: "PNK balance not loaded",
      retry: "Retry PNK balance",
      kept: "1.2346ETH",
    },
    {
      failed: "the native balance on Gnosis",
      path: "/100/courts",
      chainId: 100,
      read: core.getBalance,
      other: core.readPnkBalance,
      slot: 1,
      words: "xDAI not loaded",
      title: "xDAI balance not loaded",
      retry: "Retry xDAI balance",
      kept: "1,000stPNK",
    },
    {
      failed: "the stPNK balance on Gnosis",
      path: "/100/courts",
      chainId: 100,
      read: core.readPnkBalance,
      other: core.getBalance,
      slot: 0,
      words: "stPNK not loaded",
      title: "stPNK balance not loaded",
      retry: "Retry stPNK balance",
      kept: "1.23xDAI",
    },
  ])(
    "shows $failed failed in its figure's slot: its words, one alert with its title and a Retry that reads it alone again",
    async ({ path, chainId, read, other, slot, words, title, retry, kept }) => {
      read.mockRejectedValue(new Error(SENTINEL));
      await openConnected(path, chainId);
      await waitFor(() => expect(alerts()).toEqual([title]));
      const figure = slots()[slot] as HTMLElement;
      expect(within(figure).getByRole("alert").textContent).toBe(title);
      expect(within(figure).getByText(words)).toBeTruthy();
      expect(retries()).toEqual([within(figure).getByRole("button", { name: retry })]);
      expect(band().textContent).toContain(kept);
      // No failure block: the library's block draws its title as a heading and a Retry named only Retry.
      expect(within(band()).queryAllByRole("heading")).toEqual([]);
      expect(within(band()).queryByRole("button", { name: "Retry" })).toBeNull();
      expect(figure.textContent).not.toMatch(/\b0\b/);
      expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
      const before = { read: read.mock.calls.length, other: other.mock.calls.length };
      fireEvent.click(within(figure).getByRole("button", { name: retry }));
      await settle();
      expect(read.mock.calls).toHaveLength(before.read + 1);
      expect(other.mock.calls).toHaveLength(before.other);
    },
  );

  it.each([
    { chain: "Mainnet", path: "/1/courts", chainId: 1, titles: ["PNK balance not loaded", "ETH balance not loaded"] },
    {
      chain: "Gnosis",
      path: "/100/courts",
      chainId: 100,
      titles: ["stPNK balance not loaded", "xDAI balance not loaded"],
    },
  ])(
    "shows both balances failed on $chain as one Not loaded and one Retry that reads both again, each read's title in its own alert",
    async ({ path, chainId, titles }) => {
      core.readPnkBalance.mockRejectedValue(new Error(SENTINEL));
      core.getBalance.mockRejectedValue(new Error(SENTINEL));
      await openConnected(path, chainId);
      await waitFor(() => expect(alerts()).toEqual(titles));
      expect(slots()).toHaveLength(1);
      const figure = slots()[0] as HTMLElement;
      expect(
        within(figure)
          .getAllByRole("alert")
          .map((alert) => [alert.textContent, alert.classList.contains("sr-only")]),
      ).toEqual(titles.map((title) => [title, true]));
      expect(band().textContent).not.toContain("Balances not loaded");
      expect(within(figure).getByText("Not loaded")).toBeTruthy();
      expect(retries()).toEqual([within(figure).getByRole("button", { name: "Retry both balances" })]);
      expect(within(band()).queryAllByRole("heading")).toEqual([]);
      expect(band().textContent).not.toMatch(/\b0\b/);
      expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
      const before = { pnk: core.readPnkBalance.mock.calls.length, native: core.getBalance.mock.calls.length };
      fireEvent.click(within(figure).getByRole("button", { name: "Retry both balances" }));
      await settle();
      expect(core.readPnkBalance.mock.calls).toHaveLength(before.pnk + 1);
      expect(core.getBalance.mock.calls).toHaveLength(before.native + 1);
      // Both reads failed again: their errors' text still shows nowhere.
      expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
    },
  );

  it("reaches a failed balance's Retry with Tab and reads it again with Enter", async () => {
    core.readPnkBalance.mockRejectedValue(new Error(SENTINEL));
    await openConnected("/1/courts");
    await waitFor(() => expect(retries()).toHaveLength(1));
    const retry = within(band()).getByRole("button", { name: "Retry PNK balance" });
    const user = userEvent.setup();
    for (let step = 0; step < 40 && document.activeElement !== retry; step += 1) await user.tab();
    expect(document.activeElement).toBe(retry);
    const before = core.readPnkBalance.mock.calls.length;
    await user.keyboard("{Enter}");
    await settle();
    expect(core.readPnkBalance.mock.calls).toHaveLength(before + 1);
  });

  /** The breakpoint from which the band stands its faces side by side, from its one flex-nowrap class. */
  const sideBySideFrom = () =>
    band()
      .className.split(/\s+/)
      .filter((name) => name.endsWith(":flex-nowrap"));

  it.each([
    { failed: "the native balance", reads: [core.getBalance] },
    { failed: "the PNK balance", reads: [core.readPnkBalance] },
    { failed: "both balances", reads: [core.readPnkBalance, core.getBalance] },
  ])("stands the band's faces side by side from 900 px when $failed failed", async ({ reads }) => {
    for (const read of reads) read.mockRejectedValue(new Error(SENTINEL));
    await openConnected("/1/courts");
    await waitFor(() => expect(band().textContent).toMatch(/not loaded/i));
    expect(sideBySideFrom()).toEqual(["lg:flex-nowrap"]);
  });

  it("stands the band's faces side by side from 900 px when both balances load", async () => {
    await openConnected("/1/courts");
    await waitFor(() => expect(within(band()).getByText("287,936")).toBeTruthy());
    expect(sideBySideFrom()).toEqual(["lg:flex-nowrap"]);
  });

  it("names a court whose policy could not be downloaded Court #<id>, with Retry", async () => {
    core.loadPolicy.mockImplementation((_config: unknown, uri: string) =>
      uri === world().chains[1]?.courts.get(3n)?.uri
        ? Promise.resolve({ policy: {}, problems: [], error: SENTINEL })
        : Promise.resolve(world().policies.get(uri)),
    );
    await openConnected("/1/courts");
    await waitFor(() =>
      expect(cards().map((card) => card.textContent)).toEqual(["Court #3", "Corte General en Español"]),
    );
    expect(page().getByText("The court policy could not load.")).toBeTruthy();
    expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
  });

  it("names a court whose policy address could not be read Court #<id>, with Retry that reads it again", async () => {
    mocks.readPolicyUri.mockImplementation((_config, chainId, courtId) =>
      courtId === 3n
        ? Promise.reject(new Error(SENTINEL))
        : Promise.resolve(world().chains[chainId]?.courts.get(courtId)?.uri ?? ""),
    );
    await openConnected("/1/courts");
    await waitFor(() =>
      expect(cards().map((card) => card.textContent)).toEqual(["Court #3", "Corte General en Español"]),
    );
    expect(page().getByText("The court policy could not load.")).toBeTruthy();
    expect(screen.getByRole("main").textContent).not.toContain(SENTINEL);
    installCourtWorld(mocks, world);
    fireEvent.click(page().getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(cards().map((card) => card.textContent)).toEqual(["Token Listing", "Corte General en Español"]),
    );
    expect(page().queryByText("The court policy could not load.")).toBeNull();
  });

  it("keeps a court's loaded name when the read of its policy address fails on a refetch", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openConnected("/1/courts");
    await waitFor(() =>
      expect(cards().map((card) => card.textContent)).toEqual(["Token Listing", "Corte General en Español"]),
    );
    mocks.readPolicyUri.mockRejectedValue(new Error(SENTINEL));
    const reads = mocks.readPolicyUri.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await settle();
    expect(mocks.readPolicyUri.mock.calls.length).toBeGreaterThan(reads);
    expect(cards().map((card) => card.textContent)).toEqual(["Token Listing", "Corte General en Español"]);
    expect(page().queryByText("The court policy could not load.")).toBeNull();
  });

  it("names a court with a broken policy file Invalid Court Data, and one with none Court #<id>", async () => {
    world().policies.set(world().chains[1]?.courts.get(3n)?.uri ?? "", {
      policy: "not an object",
      problems: [{ problem: "not an object" }],
    });
    const spanish = world().chains[1]?.courts.get(2n);
    if (spanish !== undefined) world().chains[1]?.courts.set(2n, { ...spanish, uri: "" });
    await openConnected("/1/courts");
    await waitFor(() => expect(cards().map((card) => card.textContent)).toEqual(["Invalid Court Data", "Court #2"]));
  });

  it("draws Unstake All and Stake on each card beside its Court Details link", async () => {
    await openConnected("/1/courts");
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(page().getAllByRole("button", { name: "Unstake All" })).toHaveLength(2);
    expect(page().getAllByRole("button", { name: "Stake" })).toHaveLength(2);
    expect(page().getByRole("link", { name: "Court Details: Token Listing" })).toBeTruthy();
    expect(page().getByRole("link", { name: "Court Details: Corte General en Español" })).toBeTruthy();
  });

  it("shows a change to the connected account's stake in a court within 60 s while the page is visible", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openConnected("/1/courts");
    await waitFor(() => expect(screen.getByRole("main").textContent).toContain("66,719PNK"));
    world().chains[1]?.stakes.set(`${ME} 3`, amount("70000"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(screen.getByRole("main").textContent).toContain("70,000PNK"));
  });
});

describe("the Courts page's figures that cannot be read again", () => {
  const STALE = "This page could not refresh. What you see may be out of date.";
  /** The page's reads, by what they show, with how many one minute makes for the world's two courts. */
  const READS = [
    ["the juror's courts and totals", core.readJurorCourts, 1],
    ["the PNK balance", core.readPnkBalance, 1],
    ["the native balance", core.getBalance, 1],
    ["the courts' stakes", core.readCourtCardStake, 2],
    ["the courts' rewards", core.readCourtParams, 2],
    ["the courts' policy addresses", core.readPolicyUri, 2],
  ] as const;
  const counts = () => READS.map(([, read]) => read.mock.calls.length);
  const minute = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await settle();
  };
  const open = async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openConnected("/1/courts");
    await waitFor(() => expect(screen.getByRole("main").textContent).toContain("66,719PNK"));
    await waitFor(() => expect(cards().map((card) => card.textContent)).toContain("Token Listing"));
  };

  it("are read once each a minute, with no line while they answer", async () => {
    await open();
    const before = counts();
    await minute();
    expect(counts().map((count, index) => count - (before[index] as number))).toEqual(READS.map(([, , each]) => each));
    expect(page().queryByText(STALE)).toBeNull();
  });

  it.each(READS)(
    "stay under a line that says so, whose Retry reads what failed alone: %s",
    async (_what, read, each) => {
      await open();
      const shown = screen.getByRole("main").textContent ?? "";
      read.mockRejectedValue(new Error(SENTINEL));
      await minute();
      expect(screen.getByRole("main").textContent).toBe(`Warning: ${STALE}Retry${shown}`);
      installCourtWorld(mocks, world);
      const before = counts();
      fireEvent.click(page().getByRole("button", { name: "Retry" }));
      await settle();
      expect(counts().map((count, index) => count - (before[index] as number))).toEqual(
        READS.map(([, other]) => (other === read ? each : 0)),
      );
      expect(screen.getByRole("main").textContent).toBe(shown);
    },
  );

  it("have no such line while they were never read: each says so in its own place", async () => {
    core.readCourtCardStake.mockRejectedValue(new Error(SENTINEL));
    await openConnected("/1/courts");
    await waitFor(() => expect(page().getAllByText("Stake not loaded")).toHaveLength(2));
    expect(page().queryByText(STALE)).toBeNull();
  });
});

describe("the Courts page's actions", () => {
  it("goes to Buy PNK and to Join a Court on the page's chain, each a new history entry", async () => {
    const view = openWithoutWallet("/1/courts");
    await settle();
    fireEvent.click(page().getByRole("button", { name: "Buy PNK" }));
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/tokens", action: "PUSH" });
    act(() => {
      void view.navigate()(-1);
    });
    await settle();
    fireEvent.click(page().getByRole("button", { name: "Join a Court" }));
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/courts/join", action: "PUSH" });
  });

  for (const [chainId, card, courtId, name, policyText, term] of [
    [1, 1, 2, "Corte General en Español", "Casos en español.", "VotesHidden"],
    [100, 0, 1, "Gnosis Curation", "Curation on Gnosis.", "stPNK"],
  ] as const)
    it(`opens Join a Court on card ${String(card + 1)}'s own court and chain (${String(chainId)}), its terms and its policy`, async () => {
      installMarkdownWorker();
      world().policies.set(
        policyUri("m2"),
        loaded({ name: "Corte General en Español", description: "Casos en español." }),
      );
      const { view } = await openConnected(`/${String(chainId)}/courts`, chainId);
      await waitFor(() => expect(cards()).toHaveLength(2));
      await userEvent.setup().click(page().getAllByRole("link", { name: /^Court Details: / })[card] as HTMLElement);
      await settle();
      expect(urlOf(view.current())).toBe(`/${String(chainId)}/courts/join?court=${String(courtId)}`);
      await waitFor(() => expect(page().getByRole("button", { name: new RegExp(name) })).toBeTruthy());
      await waitFor(() => expect(screen.getByRole("main").querySelector("dl")?.textContent).toContain(term));
      expect(await page().findByText(policyText)).toBeTruthy();
    });

  it("names each card's Court Details link by its court, so a list of the page's links tells them apart", async () => {
    await openConnected("/1/courts");
    await waitFor(() => expect(cards()).toHaveLength(2));
    await waitFor(() =>
      expect(page().getByRole("link", { name: "Court Details: Token Listing" }).getAttribute("href")).toBe(
        "/1/courts/join?court=3",
      ),
    );
    expect(page().getByRole("link", { name: "Court Details: Corte General en Español" }).getAttribute("href")).toBe(
      "/1/courts/join?court=2",
    );
  });

  it("opens Join a Court on a card's court from its Court Details link, and Back returns to Courts", async () => {
    installMarkdownWorker();
    const { view } = await openConnected("/1/courts");
    await waitFor(() => expect(cards()).toHaveLength(2));
    const [details] = page().getAllByRole("link", { name: /^Court Details: / });
    expect(details?.getAttribute("href")).toBe("/1/courts/join?court=3");
    await userEvent.setup().click(details as HTMLElement);
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/courts/join", search: "?court=3", action: "PUSH" });
    expect(await page().findByRole("heading", { level: 1, name: "Join a Court" })).toBeTruthy();
    await waitFor(() => expect(page().getByRole("button", { name: /Token Listing/ })).toBeTruthy());
    act(() => {
      void view.navigate()(-1);
    });
    await settle();
    expect(urlOf(view.current())).toBe("/1/courts");
    expect(page().getByRole("heading", { level: 1, name: "Courts" })).toBeTruthy();
  });
});

describe("the Courts page's sections", () => {
  it("shows a card that fails to draw as its own failure, keeps the head and the other cards, and reports once", async () => {
    const unprintable = {
      toString() {
        throw new Error(SENTINEL);
      },
    };
    core.readCourtCardStake.mockImplementation(
      (_config: unknown, _chainId: number, _account: string, courtId: bigint) =>
        courtId === 3n
          ? Promise.resolve({ view: unprintable, applied: unprintable, phase: 0 })
          : Promise.resolve({ view: amount("71000"), applied: amount("71000"), phase: 0 }),
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await openConnected("/1/courts");
    expect(await page().findByText("The court could not be shown.")).toBeTruthy();
    await waitFor(() => expect(cards().map((card) => card.textContent)).toEqual(["Corte General en Español"]));
    expect(page().getByRole("heading", { level: 1, name: "Courts" })).toBeTruthy();
    expect(reports.render).toHaveBeenCalledTimes(1);
  });
});

describe("the Courts page under the switch dialog", () => {
  it("keeps the page's chain's courts after Switch, the wallet then on it", async () => {
    const { view } = await openConnected("/1/courts", 100);
    fireEvent.click(screen.getByRole("button", { name: "Switch wallet to Ethereum Mainnet" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(urlOf(view.current())).toBe("/1/courts");
    await waitFor(() =>
      expect(cards().map((card) => card.textContent)).toEqual(["Token Listing", "Corte General en Español"]),
    );
    expect(band().textContent).toContain("ETH");
  });

  it("shows the page's chain's courts and figures, then the wallet's chain's after Close", async () => {
    const { view } = await openConnected("/1/courts", 100);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() =>
      expect(
        within(screen.getByRole("main", { hidden: true }))
          .queryAllByRole("heading", { level: 2, hidden: true })
          .map((card) => card.textContent)
          .filter((name) => !FAILURE_TITLES.has(name ?? "")),
      ).toEqual(["Token Listing", "Corte General en Español"]),
    );
    expect(screen.getByRole("main", { hidden: true }).textContent).toContain("Ethereum Mainnet");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(urlOf(view.current())).toBe("/100/courts");
    await waitFor(() => expect(cards().map((card) => card.textContent)).toEqual(["Gnosis Curation", "Gnosis General"]));
    expect(band().textContent).toContain("stPNK");
    expect(page().getByText("Gnosis Chain")).toBeTruthy();
  });
});

/** A card's Stake, by the card's court name; the page's cards in slot order. */
async function stakeOn(name: string) {
  await waitFor(() => expect(cards().map((card) => card.textContent)).toContain(name));
  const index = cards().findIndex((card) => card.textContent === name);
  return page().getAllByRole("button", { name: "Stake" })[index] as HTMLElement;
}

describe("a card's Stake", () => {
  it("opens the stake window on the card's court on Gnosis when the account holds stPNK", async () => {
    await openConnected("/100/courts", 100);
    fireEvent.click(await stakeOn("Gnosis General"));
    expect(await screen.findByRole("heading", { name: "Stake stPNK in Gnosis General" })).toBeTruthy();
    expect(core.readTokens).toHaveBeenCalledWith(expect.anything(), 100, TEST_ACCOUNT);
    expect(core.readStaking).toHaveBeenCalledWith(expect.anything(), 100, TEST_ACCOUNT, 0n);
  });

  it("opens the window on stPNK while the account's availability is negative", async () => {
    core.readTokens.mockResolvedValue({
      ok: true,
      read: gnosisTokens(TEST_ACCOUNT, { xPNK: 0n, stPNK: amount("100") }, { stakedTokens: amount("1500") }),
    });
    await openConnected("/100/courts", 100);
    fireEvent.click(await stakeOn("Gnosis Curation"));
    expect(await screen.findByRole("heading", { name: "Stake stPNK in Gnosis Curation" })).toBeTruthy();
  });

  it.each([
    ["xPNK and no stPNK", { xPNK: amount("5"), stPNK: 0n }],
    ["no PNK at all", { xPNK: 0n, stPNK: 0n }],
  ])("goes to Tokens with %s, never to the window or a send", async (_case, balances) => {
    world().chains[100]?.tokens?.set(ME, balances);
    const { view } = await openConnected("/100/courts", 100);
    const stake = await stakeOn("Gnosis Curation");
    await waitFor(() => expect(isReady(stake)).toBe(true));
    fireEvent.click(stake);
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/100/tokens", action: "PUSH" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(core.readStaking).not.toHaveBeenCalled();
    expect(core.sendStake).not.toHaveBeenCalled();
  });

  it("shows Stake busy while the balances load, and a press then opens nothing, before or after they load", async () => {
    let answer: (value: unknown) => void = () => undefined;
    core.readTokens.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { view } = await openConnected("/100/courts", 100);
    const stake = await stakeOn("Gnosis Curation");
    expect(isBusy(stake)).toBe(true);
    fireEvent.click(stake);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      answer({ ok: true, read: gnosisTokens(TEST_ACCOUNT, { xPNK: 0n, stPNK: amount("1000") }) });
    });
    await waitFor(() => expect(isReady(stake)).toBe(true));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.current().pathname).toBe("/100/courts");
  });

  it("keeps each Stake's name while the balances load, when the library hides its text", async () => {
    core.readTokens.mockImplementation(() => new Promise(() => undefined));
    const rule = hideLoadingText();
    try {
      await openConnected("/100/courts", 100);
      await waitFor(() =>
        expect(cards().map((card) => card.textContent)).toEqual(["Gnosis Curation", "Gnosis General"]),
      );
      const loading = withText(page().getAllByRole("button"), "Stake");
      expect(loading).toHaveLength(2);
      for (const button of loading) expect(textHidden(button)).toBe(true);
      const named = page().getAllByRole("button", { name: "Stake" });
      expect(named).toHaveLength(2);
      expect(named[0]).toBe(loading[0]);
      expect(named[1]).toBe(loading[1]);
    } finally {
      rule.remove();
    }
  });

  it("shows a failed balance read under the pressed card only, opens nothing, and reads again on Retry", async () => {
    world().chains[100]?.tokens?.delete(ME);
    await openConnected("/100/courts", 100);
    const stake = await stakeOn("Gnosis General");
    await waitFor(() => expect(isReady(stake)).toBe(true));
    expect(page().queryByText(TOKENS_FAILED)).toBeNull();
    fireEvent.click(stake);
    await waitFor(() => expect(page().getAllByText(TOKENS_FAILED)).not.toHaveLength(0));
    const actions = stake.parentElement?.parentElement as HTMLElement;
    expect(within(actions).getAllByText(TOKENS_FAILED)).toHaveLength(page().getAllByText(TOKENS_FAILED).length);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(core.readStaking).not.toHaveBeenCalled();
    world().chains[100]?.tokens?.set(ME, { xPNK: 0n, stPNK: amount("1000") });
    fireEvent.click(within(actions).getByRole("button", { name: "Retry token balances" }));
    await waitFor(() => expect(page().queryByText(TOKENS_FAILED)).toBeNull());
    fireEvent.click(stake);
    expect(await screen.findByRole("heading", { name: "Stake stPNK in Gnosis General" })).toBeTruthy();
  });

  it("opens the window with no token read on Ethereum", async () => {
    await openConnected("/1/courts");
    fireEvent.click(await stakeOn("Token Listing"));
    expect(await screen.findByRole("heading", { name: "Stake PNK in Token Listing" })).toBeTruthy();
    expect(core.readStaking).toHaveBeenCalledWith(expect.anything(), 1, TEST_ACCOUNT, 3n);
    expect(core.readTokens).not.toHaveBeenCalled();
  });

  it("opens the window with no token read on Chiado, where no balance and no stake block an increase", async () => {
    core.readStaking.mockResolvedValue({
      ok: true,
      read: { ...stakingRead({ balance: 0n, applied: [], courts: [1n] }), chainId: 10200, account: TEST_ACCOUNT },
    });
    await openConnected("/10200/courts", 10200);
    fireEvent.click(await stakeOn("Gnosis Curation"));
    const window = within(await screen.findByRole("dialog"));
    const field = await window.findByRole<HTMLInputElement>("textbox", { name: "stPNK" });
    fireEvent.change(field, { target: { value: "1000" } });
    expect(await window.findByText("Your stPNK balance is too low for this stake.")).toBeTruthy();
    const stake = window.getByRole("button", { name: "Stake" });
    expect(stake.hasAttribute("disabled")).toBe(true);
    fireEvent.click(stake);
    await settle();
    expect(core.sendStake).not.toHaveBeenCalled();
    expect(core.readTokens).not.toHaveBeenCalled();
  });
});

/** A card's parts by its court's name, once its name shows: the card, its Current Stake value and its Unstake All. */
async function cardOf(name: string) {
  await waitFor(() => expect(cards().map((card) => card.textContent)).toContain(name));
  const index = cards().findIndex((card) => card.textContent === name);
  const unstake = page().getAllByRole("button", { name: "Unstake All" })[index] as HTMLElement;
  let card = cards()[index] as HTMLElement;
  while (!card.contains(unstake)) card = card.parentElement as HTMLElement;
  const figure = within(card).getByText("Current Stake").nextElementSibling as HTMLElement;
  return { card, figure, unstake };
}

/** Token Listing's reason line when its 66,719.9 PNK are only in the queue. */
const STILL_QUEUED =
  "Your stake in this court is still in the queue (66,719.9 PNK). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.";
const NOTHING_TO_UNSTAKE = "You have no stake in this court now, so unstaking changes nothing.";

describe("a card's stake that is not the applied stake, and its Unstake All", () => {
  it("shows no Queued mark and keeps Unstake All on when the applied stake is the one shown", async () => {
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await waitFor(() => expect(listing.figure.textContent).toBe("66,719PNK"));
    expect(within(listing.card).queryByText("Queued")).toBeNull();
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(page().queryByText(/changes nothing/)).toBeNull();
  });

  it("marks a stake only in the queue Queued and turns Unstake All off, with the reason under the buttons, while staking is open", async () => {
    world().chains[1]?.applied.set(`${ME} 3`, 0n);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    const reason = await within(listing.card).findByText(STILL_QUEUED);
    // The figure is the shown stake, as without the mark, and the mark is the library's neutral badge.
    expect(listing.figure.textContent).toBe("66,719PNKQueued");
    const badge = within(listing.figure).getByText("Queued");
    expect(colourClasses(badge)).toEqual(stockColours(<StatusBadge tone="neutral">Queued</StatusBadge>));
    // A native disabled button whose accessible description is the reason line.
    expect(listing.unstake.hasAttribute("disabled")).toBe(true);
    expect(listing.unstake.getAttribute("aria-describedby")).toBe(reason.id);
    expect(within(listing.card).getByRole("button", { name: "Unstake All", description: rendered(STILL_QUEUED) })).toBe(
      listing.unstake,
    );
    fireEvent.click(listing.unstake);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(core.readStaking).not.toHaveBeenCalled();
    // The other card is not touched.
    const corte = await cardOf("Corte General en Español");
    expect(within(corte.card).queryByText("Queued")).toBeNull();
    expect(corte.unstake.hasAttribute("disabled")).toBe(false);
    expect(within(corte.card).queryByText(/changes nothing/)).toBeNull();
  });

  it("marks a stake only in the queue Queued and keeps Unstake All on while staking is paused", async () => {
    const mainnet = world().chains[1];
    mainnet?.applied.set(`${ME} 3`, 0n);
    if (mainnet !== undefined) mainnet.phase = 1;
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await waitFor(() => expect(listing.figure.textContent).toBe("66,719PNKQueued"));
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(page().queryByText(/changes nothing/)).toBeNull();
    fireEvent.click(listing.unstake);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("marks a queued change to an applied stake Queued and keeps Unstake All on while staking is open", async () => {
    world().chains[1]?.applied.set(`${ME} 3`, amount("50000"));
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await waitFor(() => expect(listing.figure.textContent).toBe("66,719PNKQueued"));
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(page().queryByText(/changes nothing/)).toBeNull();
  });

  it("says there is nothing to unstake, with Unstake All off, when the card's court shows no stake at all while staking is open", async () => {
    world().chains[1]?.stakes.set(`${ME} 3`, 0n);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    const reason = await within(listing.card).findByText(NOTHING_TO_UNSTAKE);
    expect(listing.figure.textContent).toBe("0PNK");
    expect(listing.unstake.hasAttribute("disabled")).toBe(true);
    expect(listing.unstake.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("shows no mark and keeps Unstake All on when the card's read fails", async () => {
    world().chains[1]?.stakes.delete(`${ME} 3`);
    world().chains[1]?.applied.set(`${ME} 3`, 0n);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    expect(await within(listing.card).findByText("Stake not loaded")).toBeTruthy();
    expect(within(listing.card).queryByText("Queued")).toBeNull();
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(page().queryByText(/changes nothing/)).toBeNull();
    expect(screen.queryByText(SENTINEL)).toBeNull();
  });

  it("keeps the loaded figure and its mark, with the queued change's note unchanged in place of the reason, and turns Unstake All back on when a refetch of a stake only in the queue fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    world().chains[1]?.applied.set(`${ME} 3`, 0n);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await within(listing.card).findByText(STILL_QUEUED);
    expect(listing.unstake.hasAttribute("disabled")).toBe(true);
    // The next live read fails: the card keeps what it loaded.
    world().chains[1]?.stakes.delete(`${ME} 3`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(listing.unstake.hasAttribute("disabled")).toBe(false));
    expect(within(listing.card).queryByText(STILL_QUEUED)).toBeNull();
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(listing.figure.textContent).toBe("66,719PNKQueued");
    // The marked figure keeps its note as it was, which describes no button.
    expect(lineUnder(listing.unstake)?.textContent).toBe(rendered(QUEUED_JOIN));
    expect(mocks.readCourtCardStake.mock.calls.filter(([, , , courtId]) => courtId === 3n).length).toBeGreaterThan(1);
  });
});

/** Token Listing's line when its exit is queued while 66,719.9 PNK still apply there. */
const EXIT_QUEUED =
  "Unstaking from this court is queued. Until the queue runs, your 66,719.9 PNK stay staked here and you can still be drawn.";

/** The world with Token Listing's exit queued: the read shows 0, 66,719.9 PNK still applied, in `phase`. */
function queuedExit(phase: number) {
  const mainnet = world().chains[1];
  if (mainnet === undefined) throw new Error("no Mainnet");
  mainnet.stakes.set(`${ME} 3`, 0n);
  mainnet.applied.set(`${ME} 3`, amount("66719.9"));
  mainnet.phase = phase;
}

describe("a card whose exit is queued", () => {
  it("shows the stake 0 marked Queued, says the stake still applies until the queue runs, and keeps Unstake All on while staking is open", async () => {
    queuedExit(0);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    const line = await within(listing.card).findByText(EXIT_QUEUED);
    expect(listing.figure.textContent).toBe("0PNKQueued");
    // A note, not a reason: Unstake All applies the exit now.
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(line.id).not.toBe("");
    expect(page().queryByText(/changes nothing/)).toBeNull();
    fireEvent.click(listing.unstake);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it.each([
    ["the generating phase", 1],
    ["the drawing phase", 2],
  ])("turns Unstake All off with the same line as its reason while staking is paused: %s", async (_name, phase) => {
    queuedExit(phase);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    const line = await within(listing.card).findByText(EXIT_QUEUED);
    expect(listing.figure.textContent).toBe("0PNKQueued");
    expect(listing.unstake.hasAttribute("disabled")).toBe(true);
    expect(listing.unstake.getAttribute("aria-describedby")).toBe(line.id);
    expect(within(listing.card).getByRole("button", { name: "Unstake All", description: rendered(EXIT_QUEUED) })).toBe(
      listing.unstake,
    );
    expect(page().queryByText(/changes nothing/)).toBeNull();
    fireEvent.click(listing.unstake);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(core.readStaking).not.toHaveBeenCalled();
  });

  it("keeps the mark and the line unchanged but turns Unstake All back on, the line then a note, when a refetch fails while staking is paused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    queuedExit(1);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await within(listing.card).findByText(EXIT_QUEUED);
    expect(listing.unstake.hasAttribute("disabled")).toBe(true);
    // The next live read fails: the card keeps what it loaded.
    world().chains[1]?.stakes.delete(`${ME} 3`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(listing.unstake.hasAttribute("disabled")).toBe(false));
    expect(lineUnder(listing.unstake)?.textContent).toBe(rendered(EXIT_QUEUED));
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(listing.figure.textContent).toBe("0PNKQueued");
  });

  it("keeps Unstake All on, with no line and no mark, while the card's read is out", async () => {
    queuedExit(1);
    mocks.readCourtCardStake.mockImplementation(() => new Promise(() => undefined));
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await settle();
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
    expect(within(listing.card).queryByText("Queued")).toBeNull();
    expect(page().queryByText(EXIT_QUEUED)).toBeNull();
  });

  it("says there is nothing to unstake, with Unstake All off, when the card's court has no stake at all while staking is paused", async () => {
    const mainnet = world().chains[1];
    mainnet?.stakes.set(`${ME} 3`, 0n);
    if (mainnet !== undefined) mainnet.phase = 1;
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    const reason = await within(listing.card).findByText(NOTHING_TO_UNSTAKE);
    expect(listing.figure.textContent).toBe("0PNK");
    expect(listing.unstake.hasAttribute("disabled")).toBe(true);
    expect(listing.unstake.getAttribute("aria-describedby")).toBe(reason.id);
  });
});

describe("the band's staked total", () => {
  it("marks the staked total Queued, as the library's neutral badge, while the applied total is another", async () => {
    // Token Listing's 66,719.9 leave in the queue: 71,000 after it, 137,719.9 applied now.
    queuedExit(0);
    world().chains[1]?.jurors.set(ME, {
      courtIds: [3n, 2n],
      stakedTokens: amount("71000"),
      appliedStakedTokens: amount("137719.9"),
      lockedTokens: 0n,
    });
    await openConnected("/1/courts");
    await waitFor(() => expect(bandMarked()).toBe("71,000PNKQueued"));
    const badge = within(band()).getByText("Queued");
    expect(colourClasses(badge)).toEqual(stockColours(<StatusBadge tone="neutral">Queued</StatusBadge>));
    // The help mark still gives the shown total.
    expect(screen.getByRole("button", { name: "About Staked" }).getAttribute("aria-description")).toBe(
      rendered("71,000 PNK The more you stake, the higher your chances of being drawn as a juror."),
    );
  });

  it("shows no mark when the applied total is the shown one", async () => {
    await openConnected("/1/courts");
    await waitFor(() => expect(band().textContent).toContain("205,356PNK"));
    expect(within(band()).queryByText("Queued")).toBeNull();
  });

  it("shows the band and the card, never the words for no court, for a juror whose only court's exit is queued", async () => {
    queuedExit(1);
    world().chains[1]?.jurors.set(ME, {
      courtIds: [3n],
      stakedTokens: 0n,
      appliedStakedTokens: amount("66719.9"),
      lockedTokens: 0n,
    });
    await openConnected("/1/courts");
    await waitFor(() => expect(cards().map((card) => card.textContent)).toEqual(["Token Listing"]));
    expect(page().queryByText("You have not joined any courts yet")).toBeNull();
    await waitFor(() => expect(bandMarked()).toBe("0PNKQueued"));
  });

  it("marks the staked total Queued while the applied total is below it", async () => {
    // Both courts' stakes only in the queue: the shown total is their sum, 66,719.9 + 71,000 PNK, and none applies.
    const mainnet = world().chains[1];
    mainnet?.applied.set(`${ME} 3`, 0n);
    mainnet?.applied.set(`${ME} 2`, 0n);
    mainnet?.jurors.set(ME, {
      courtIds: [3n, 2n],
      stakedTokens: amount("137719.9"),
      appliedStakedTokens: 0n,
      lockedTokens: 0n,
    });
    await openConnected("/1/courts");
    await waitFor(() => expect(bandMarked()).toBe("137,719PNKQueued"));
  });
});

/**
 * The one line under a card's buttons, or null: the paragraph right after the row its Unstake All sits in. Fails when
 * anything else under the buttons has text, so a second line cannot hide behind the first.
 */
function lineUnder(unstake: HTMLElement) {
  const row = unstake.parentElement as HTMLElement;
  expect(within(row).getByRole("button", { name: "Stake" })).toBeDefined();
  const after = row.nextElementSibling;
  const line = after?.tagName === "P" ? after : null;
  expect(row.parentElement?.textContent).toBe(`${row.textContent ?? ""}${line?.textContent ?? ""}`);
  return line;
}

/** Token Listing's notes while 66,719.9 PNK are shown after the queue: none, 50,000 or 100,000 PNK apply now. */
const QUEUED_JOIN = "Staking 66,719.9 PNK in this court is queued. Until the queue runs, you have no stake here.";
const QUEUED_RAISE =
  "Staking 16,719.9 PNK more in this court is queued. Until the queue runs, your stake here stays 50,000 PNK.";
const QUEUED_DECREASE =
  "Unstaking 33,280.1 PNK from this court is queued. Until the queue runs, your stake here stays 100,000 PNK.";

/** Token Listing shown at `view` after the queue, `applied` now, in `phase`. */
function listingAt(view: bigint, applied: bigint, phase: number) {
  const mainnet = world().chains[1];
  if (mainnet === undefined) throw new Error("no Mainnet");
  mainnet.stakes.set(`${ME} 3`, view);
  mainnet.applied.set(`${ME} 3`, applied);
  mainnet.phase = phase;
}

describe("the one line under a card's buttons", () => {
  const SHOWN = amount("66719.9");
  it.each([
    ["the applied stake is the shown one, staking open", SHOWN, SHOWN, 0, "66,719PNK", null, false],
    ["the applied stake is the shown one, staking paused", SHOWN, SHOWN, 1, "66,719PNK", null, false],
    ["a stake only in the queue, staking open", SHOWN, 0n, 0, "66,719PNKQueued", STILL_QUEUED, true],
    ["a stake only in the queue, generating", SHOWN, 0n, 1, "66,719PNKQueued", QUEUED_JOIN, false],
    ["a stake only in the queue, drawing", SHOWN, 0n, 2, "66,719PNKQueued", QUEUED_JOIN, false],
    ["a queued exit, staking open", 0n, SHOWN, 0, "0PNKQueued", EXIT_QUEUED, false],
    ["a queued exit, staking paused", 0n, SHOWN, 1, "0PNKQueued", EXIT_QUEUED, true],
    ["a queued exit, drawing", 0n, SHOWN, 2, "0PNKQueued", EXIT_QUEUED, true],
    ["a queued raise, staking open", SHOWN, amount("50000"), 0, "66,719PNKQueued", QUEUED_RAISE, false],
    ["a queued raise, generating", SHOWN, amount("50000"), 1, "66,719PNKQueued", QUEUED_RAISE, false],
    ["a queued raise, drawing", SHOWN, amount("50000"), 2, "66,719PNKQueued", QUEUED_RAISE, false],
    ["a queued decrease, staking open", SHOWN, amount("100000"), 0, "66,719PNKQueued", QUEUED_DECREASE, false],
    ["a queued decrease, generating", SHOWN, amount("100000"), 1, "66,719PNKQueued", QUEUED_DECREASE, false],
    ["a queued decrease, drawing", SHOWN, amount("100000"), 2, "66,719PNKQueued", QUEUED_DECREASE, false],
    ["no stake at all, staking open", 0n, 0n, 0, "0PNK", NOTHING_TO_UNSTAKE, true],
    ["no stake at all, staking paused", 0n, 0n, 1, "0PNK", NOTHING_TO_UNSTAKE, true],
  ] as const)("%s", async (_name, view, applied, phase, figure, words, off) => {
    listingAt(view, applied, phase);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await waitFor(() => expect(listing.figure.textContent).toBe(figure));
    const line = lineUnder(listing.unstake);
    expect(line?.textContent ?? null).toBe(words === null ? null : rendered(words));
    expect(listing.unstake.hasAttribute("disabled")).toBe(off);
    // Only a reason describes Unstake All; a note describes no button.
    expect(listing.unstake.getAttribute("aria-describedby")).toBe(off ? (line?.id ?? "no line") : null);
    if (words === null) expect(within(listing.card).queryByText(/queue|changes nothing/)).toBeNull();
    // The other card, its applied stake the shown one, has no line.
    const corte = await cardOf("Corte General en Español");
    expect(lineUnder(corte.unstake)).toBeNull();
  });

  it.each([
    ["a queued join", SHOWN, 0n],
    ["a queued raise", SHOWN, amount("50000")],
    ["a queued decrease", SHOWN, amount("100000")],
    ["a queued exit", 0n, SHOWN],
  ] as const)(
    "keeps each amount on %s's line with its unit: a no-break space between them, never a plain one",
    async (_name, view, applied) => {
      listingAt(view, applied, 1);
      await openConnected("/1/courts");
      const listing = await cardOf("Token Listing");
      await waitFor(() => expect(lineUnder(listing.unstake)).not.toBeNull());
      const text = lineUnder(listing.unstake)?.textContent ?? "";
      // A raise or a decrease names the amount queued and the stake that stays; a join or an exit names one amount.
      expect(text.match(/\d\u00A0PNK/g)?.length).toBe(view > 0n && applied > 0n ? 2 : 1);
      expect(text).not.toMatch(/\d PNK/);
    },
  );

  it("keeps a queued change's note unchanged with its marked figure when a refetch fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listingAt(amount("66719.9"), amount("100000"), 1);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await within(listing.card).findByText(QUEUED_DECREASE);
    world().chains[1]?.stakes.delete(`${ME} 3`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() =>
      expect(mocks.readCourtCardStake.mock.calls.filter(([, , , courtId]) => courtId === 3n).length).toBeGreaterThan(1),
    );
    await settle();
    expect(lineUnder(listing.unstake)?.textContent).toBe(rendered(QUEUED_DECREASE));
    expect(listing.figure.textContent).toBe("66,719PNKQueued");
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
  });

  it("shows no line and no mark for a queued change while the card's read is out", async () => {
    listingAt(amount("66719.9"), amount("100000"), 1);
    mocks.readCourtCardStake.mockImplementation(() => new Promise(() => undefined));
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    await settle();
    expect(lineUnder(listing.unstake)).toBeNull();
    expect(within(listing.card).queryByText("Queued")).toBeNull();
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
  });

  it("shows no line and no mark for a queued change when the card's read fails with nothing loaded", async () => {
    listingAt(amount("66719.9"), amount("100000"), 1);
    world().chains[1]?.stakes.delete(`${ME} 3`);
    await openConnected("/1/courts");
    const listing = await cardOf("Token Listing");
    expect(await within(listing.card).findByText("Stake not loaded")).toBeTruthy();
    expect(lineUnder(listing.unstake)).toBeNull();
    expect(within(listing.card).queryByText("Queued")).toBeNull();
    expect(listing.unstake.hasAttribute("disabled")).toBe(false);
    expect(listing.unstake.getAttribute("aria-describedby")).toBeNull();
  });
});

describe("a figure and its Queued mark", () => {
  it("sit in a span with no div inside the band's figure span, the same look as the card's", async () => {
    listingAt(amount("66719.9"), amount("100000"), 0);
    world().chains[1]?.jurors.set(ME, {
      courtIds: [3n, 2n],
      stakedTokens: amount("71000"),
      appliedStakedTokens: amount("137719.9"),
      lockedTokens: 0n,
    });
    await openConnected("/1/courts");
    await waitFor(() => expect(bandMarked()).toBe("71,000PNKQueued"));
    const bandMark = within(band()).getByText("Queued").parentElement as HTMLElement;
    // The band's face draws its figure in a span: everything from it to the mark is a span, and nothing in it a div.
    const face = bandMark.closest("span.text-xl");
    expect(face).not.toBeNull();
    expect(face?.querySelector("div")).toBeNull();
    expect(bandMark.tagName).toBe("SPAN");
    // The card's figure and mark: the same span, with the same classes.
    const listing = await cardOf("Token Listing");
    await waitFor(() => expect(listing.figure.textContent).toBe("66,719PNKQueued"));
    const cardMark = within(listing.figure).getByText("Queued").parentElement as HTMLElement;
    expect(cardMark.tagName).toBe("SPAN");
    expect(listing.figure.querySelector("div")).toBeNull();
    expect(cardMark.className).toBe(bandMark.className);
    expect(cardMark.className.split(" ").sort()).toEqual(["flex", "flex-wrap", "gap-2", "items-center"]);
  });
});
