import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../../AppRoutes.tsx";
import type { CaseResult } from "../../core/index.ts";
import { hold, pass } from "../../test/case/caseWorld.ts";
import {
  casesPerTest,
  closedCase,
  dueCase,
  FAILED,
  listed,
  NOTICE,
  numbers,
  openCase,
  openCases,
  panel,
  picked,
  press,
  readCaseResults,
  reported,
  skeletons,
} from "../../test/cases/casesWorld.tsx";
import { reports } from "../../test/courts/coreMocks.ts";
import { settle, urlOf } from "../../test/routing/renderRouting.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";
import { shownText } from "../../test/ui/shownText.ts";
import {
  createConnectedTestWallet,
  createTestWallet,
  OTHER_ACCOUNT,
  TEST_ACCOUNT,
} from "../../test/wallet/testWallet.ts";
import type { WalletConnect } from "../../wallet/index.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);
vi.mock("../../shell/sentry.ts", async (importOriginal) =>
  (await import("../../test/courts/coreMocks.ts")).mockedSentry(await importOriginal<object>()),
);

casesPerTest();

const TABS = ["Vote Pending", "In Progress", "Closed"] as const;
const EMPTY = {
  "Vote Pending": "You don’t have any pending cases.",
  "In Progress": "You don’t have any active cases.",
  Closed: "You don’t have any closed cases.",
} as const;
const FAILURE = "Your cases could not load.";
const PROMPT = "Connect your wallet";
const COMMITTED = { period: 1, group: "active" } as const;

/** What `read` gives for each tab, each picked in turn. */
async function inEach<T>(read: () => T): Promise<Record<string, T>> {
  const shown: Record<string, T> = {};
  for (const tab of TABS) {
    await press("tab", tab);
    shown[tab] = read();
  }
  return shown;
}
const retry = () => screen.getByRole("button", { name: "Retry cases" });

describe("the head", () => {
  it("names the page and its chain, and says what the page is for", async () => {
    await openCases();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("My Cases");
    expect(screen.getByText("Ethereum Mainnet")).toBeTruthy();
    expect(screen.getByText("Select a case you have been drawn in, study the evidence, and vote.")).toBeTruthy();
  });
});

describe("the tabs", () => {
  it("are three, and each lists its cases in core's order", async () => {
    readCaseResults.mockResolvedValue(
      listed([closedCase(1n), dueCase(4n), openCase(6n), dueCase(9n), closedCase(12n), openCase(30n)]),
    );
    await openCases();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(TABS);
    expect([...screen.getByRole("tablist", { name: "My Cases" }).classList]).toEqual(
      expect.arrayContaining(["bg-klerosUIComponentsWhiteBackground", "flex-wrap"]),
    );
    expect(await inEach(numbers)).toEqual({
      "Vote Pending": ["Case #4", "Case #9"],
      "In Progress": ["Case #6", "Case #30"],
      Closed: ["Case #1", "Case #12"],
    });
  });

  it("list a case where its latest answer puts it: committed, waiting again for the reveal, then closed", async () => {
    readCaseResults.mockResolvedValue(listed([dueCase(8n, { period: 1 })]));
    await openCases();
    const due = { "Vote Pending": ["Case #8"], "In Progress": [], Closed: [] };
    expect(await inEach(numbers)).toEqual(due);
    for (const [next, places] of [
      [openCase(8n, COMMITTED), { "Vote Pending": [], "In Progress": ["Case #8"], Closed: [] }],
      [dueCase(8n), due],
      [closedCase(8n), { "Vote Pending": [], "In Progress": [], Closed: ["Case #8"] }],
    ] as const) {
      readCaseResults.mockResolvedValue(listed([next]));
      await pass(60_000);
      expect(await inEach(numbers)).toEqual(places);
    }
  });
});

describe("the list of the cases", () => {
  it("shows places without a sentence in each tab while it is first read, then the cases", async () => {
    const calls = hold(readCaseResults);
    await openCases();
    for (const places of Object.values(await inEach(() => [skeletons() > 0, shownText(panel())])))
      expect(places).toEqual([true, ""]);
    await calls.answer(0, listed([dueCase(8n)]));
    expect(skeletons()).toBe(0);
    expect(await inEach(numbers)).toEqual({ "Vote Pending": ["Case #8"], "In Progress": [], Closed: [] });
    expect(calls.count()).toBe(1);
  });

  it("that did not load says so in each tab, its Retry busy while it is read again", async () => {
    const calls = hold(readCaseResults);
    await openCases();
    await calls.answer(0, FAILED);
    const failed = () => [shownText(panel()), numbers(), isBusy(retry())];
    expect(await inEach(failed)).toEqual(Object.fromEntries(TABS.map((tab) => [tab, [FAILURE, [], false]])));
    expect(screen.getByRole("alert").textContent).toBe(FAILURE);
    const pressed = retry();
    pressed.focus();
    await press("button", "Retry cases");
    expect(document.activeElement).toBe(pressed);
    expect(await inEach(failed)).toEqual(Object.fromEntries(TABS.map((tab) => [tab, [FAILURE, [], true]])));
    expect(calls.count()).toBe(2);
    await calls.answer(1, listed([]));
    expect(await inEach(() => shownText(panel()))).toEqual(EMPTY);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it.each<[string, readonly CaseResult[], Record<string, string[]>]>([
    ["no case", [], { "Vote Pending": [], "In Progress": [], Closed: [] }],
    ["cases", [openCase(5n), dueCase(8n)], { "Vote Pending": ["Case #8"], "In Progress": ["Case #5"], Closed: [] }],
  ])(
    "stays as it was after an answer with %s when the next read fails, under a notice",
    async (_name, cases, places) => {
      readCaseResults.mockResolvedValue(listed(cases));
      await openCases();
      expect(screen.queryByText(NOTICE)).toBeNull();
      readCaseResults.mockResolvedValue(FAILED);
      await pass(60_000);
      expect(screen.getAllByText(NOTICE)).toHaveLength(1);
      expect(
        screen.getByText(NOTICE).compareDocumentPosition(screen.getByRole("heading", { level: 1 })) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(await inEach(numbers)).toEqual(places);
      expect(await inEach(() => shownText(panel()).includes(FAILURE))).toEqual({
        "Vote Pending": false,
        "In Progress": false,
        Closed: false,
      });
      readCaseResults.mockResolvedValue(listed(cases));
      await press("button", "Retry");
      expect(screen.queryByText(NOTICE)).toBeNull();
    },
  );
});

describe("a card that cannot be drawn", () => {
  it("says so in its own place, once, is reported once, and leaves the others and the tabs working", async () => {
    // React logs each error it hands to a boundary.
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // No case has a negative number, so no address can be made for this one.
    readCaseResults.mockResolvedValue(listed([dueCase(4n), dueCase(-1n), dueCase(9n), closedCase(12n)]));
    await openCases();
    expect(numbers()).toEqual(["Case #4", "The case could not be shown.", "Case #9"]);
    expect(within(panel()).getAllByRole("link")).toHaveLength(2);
    expect(reported).toHaveBeenCalledTimes(1);
    await press("tab", "Closed");
    expect(numbers()).toEqual(["Case #12"]);
    logged.mockRestore();
  });
});

describe("the page's address in the app", () => {
  it("opens the page on its tab, and the app reports a card that cannot be drawn", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    readCaseResults.mockResolvedValue(listed([closedCase(-1n), closedCase(12n)]));
    await openCases({ entries: ["/1/cases?tab=closed"], Routes: AppRoutes });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("My Cases");
    expect([picked(), numbers()]).toEqual(["Closed", ["The case could not be shown.", "Case #12"]]);
    expect(reports.render).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});

describe("without the juror's account", () => {
  const nothingAsked = () => {
    expect(picked()).toBeUndefined();
    expect(readCaseResults).not.toHaveBeenCalled();
  };

  it.each([1, 100])("asks to connect a wallet, on chain %i of the page", async (chainId) => {
    const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
    await openCases({ entries: [`/${chainId}/cases`], wallet: "none", open });
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(skeletons()).toBe(0);
    nothingAsked();
    await press("button", "Connect Wallet");
    expect(open.mock.calls).toEqual([[chainId]]);
  });

  it("shows places and no prompt while a wallet connected before is being restored", async () => {
    const wallet = createTestWallet();
    let answer!: (authorised: boolean) => void;
    vi.spyOn(wallet.connector, "isAuthorized").mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    await openCases({ wallet, reconnectOnMount: true });
    expect(skeletons()).toBeGreaterThan(0);
    expect(screen.queryByText(PROMPT)).toBeNull();
    nothingAsked();
    act(() => {
      answer(false);
    });
    await pass(0);
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(skeletons()).toBe(0);
  });

  it("shows the head alone while the wallet is on a chain without the court", async () => {
    await openCases({ wallet: await createConnectedTestWallet({ chainId: 137 }), unrouted: true });
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(skeletons()).toBe(0);
    nothingAsked();
  });
});

describe("after a change of the account or the chain", () => {
  const change = async (move: () => void) => {
    act(move);
    await pass(0);
  };

  it.each<[string, (wallet: Awaited<ReturnType<typeof createConnectedTestWallet>>, there: boolean) => void, unknown[]]>(
    [
      ["account", (wallet, there) => wallet.changeAccount([there ? OTHER_ACCOUNT : TEST_ACCOUNT]), [1, OTHER_ACCOUNT]],
      ["chain", (wallet, there) => wallet.changeChain(there ? 100 : 1), [100, TEST_ACCOUNT]],
    ],
  )("of the %s shows nothing of the one before, also when its answer comes late", async (_name, move, second) => {
    const calls = hold(readCaseResults);
    const { wallet } = await openCases({ entries: ["/1/cases?tab=active"] });
    expect(readCaseResults).toHaveBeenLastCalledWith(1, TEST_ACCOUNT);
    await change(() => move(wallet, true));
    expect(readCaseResults).toHaveBeenLastCalledWith(...second);
    await calls.answer(0, listed([openCase(5n)]));
    expect([picked(), numbers(), skeletons() > 0]).toEqual(["In Progress", [], true]);
    await calls.answer(1, listed([openCase(6n)]));
    expect([picked(), numbers()]).toEqual(["In Progress", ["Case #6"]]);
    await change(() => move(wallet, false));
    expect([picked(), numbers(), skeletons() > 0]).toEqual(["In Progress", [], true]);
    await calls.answer(2, listed([openCase(5n)]));
    expect(numbers()).toEqual(["Case #5"]);
  });

  it("asks to connect once the wallet is disconnected", async () => {
    const { wallet } = await openCases();
    expect(numbers()).toEqual(["Case #8"]);
    await act(() => wallet.disconnect());
    await pass(0);
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(picked()).toBeUndefined();
    expect(screen.queryByText("Case #8")).toBeNull();
  });
});

describe("the tab in the address", () => {
  it.each([
    ["", "Vote Pending"],
    ["?tab=closed", "Closed"],
    ["?tab=junk", "Vote Pending"],
  ])("%j opens %s and stays as written", async (search, tab) => {
    const view = await openCases({ entries: [`/1/cases${search}`] });
    expect(picked()).toBe(tab);
    expect(view.seen.map(urlOf)).toEqual([`/1/cases${search}`]);
  });

  it("is the one pressed, on the page's chain, so a reload opens it again", async () => {
    const onGnosis = async (entry: string) =>
      openCases({ entries: [entry], wallet: await createConnectedTestWallet({ chainId: 100 }) });
    const view = await onGnosis("/100/cases");
    for (const [tab, search] of [
      ["Closed", "closed"],
      ["In Progress", "active"],
      ["Vote Pending", "vote-pending"],
      ["Closed", "closed"],
    ] as const) {
      await press("tab", tab);
      expect([picked(), urlOf(view.current())]).toEqual([tab, `/100/cases?tab=${search}`]);
    }
    view.unmount();
    await onGnosis(urlOf(view.current()));
    expect([picked(), numbers()]).toEqual(["Closed", ["Case #3"]]);
  });

  it("is the one a case was opened from after Back, and a pressed tab is no step of Back", async () => {
    const view = await openCases({ entries: ["/1/courts", "/1/cases"] });
    await press("tab", "Closed");
    await press("tab", "In Progress");
    await press("link", "See Details of case #5, Title of 5");
    expect(urlOf(view.current())).toBe("/1/cases/5");
    await view.go(-1);
    expect([picked(), numbers()]).toEqual(["In Progress", ["Case #5"]]);
    await view.go(-1);
    expect(urlOf(view.current())).toBe("/1/courts");
    await view.go(1);
    expect(picked()).toBe("In Progress");
  });

  it("changes the page that is open with it, by a link and by Back and Forward", async () => {
    const view = await openCases({ entries: ["/1/cases?tab=closed"] });
    await view.go("/1/cases?tab=active");
    expect([picked(), numbers()]).toEqual(["In Progress", ["Case #5"]]);
    await view.go(-1);
    expect([picked(), numbers()]).toEqual(["Closed", ["Case #3"]]);
    await view.go(1);
    expect([picked(), numbers()]).toEqual(["In Progress", ["Case #5"]]);
  });
});

describe("by the keyboard", () => {
  it("the arrows pick a tab and Tab goes on into its cases", async () => {
    const view = await openCases();
    // user-event waits on the real clock between two keys.
    vi.useRealTimers();
    const user = userEvent.setup();
    const keys = async (text: string) => {
      await user.keyboard(text);
      await settle();
    };
    act(() => screen.getByRole("tab", { selected: true }).focus());
    for (const [key, tab, search] of [
      ["{ArrowRight}", "In Progress", "active"],
      ["{ArrowRight}", "Closed", "closed"],
      ["{ArrowRight}", "Vote Pending", "vote-pending"],
      ["{ArrowLeft}", "Closed", "closed"],
    ] as const) {
      await keys(key);
      expect([picked(), document.activeElement?.textContent]).toEqual([tab, tab]);
      expect(urlOf(view.current())).toBe(`/1/cases?tab=${search}`);
    }
    await user.tab();
    expect(document.activeElement).toBe(within(panel()).getByRole("link"));
  });

  it("each tab has its focus ring inside itself, because the bar's round corners cut what is outside", async () => {
    await openCases();
    const bar = screen.getByRole("tablist");
    expect([...bar.children]).toEqual(screen.getAllByRole("tab"));
    expect([...bar.classList]).toEqual(
      expect.arrayContaining([
        "*:data-focus-visible:outline-klerosUIComponentsPrimaryText",
        "*:data-focus-visible:outline-2",
        "*:data-focus-visible:-outline-offset-2",
      ]),
    );
  });
});
