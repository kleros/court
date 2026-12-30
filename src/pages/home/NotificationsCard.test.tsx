import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationRow, NotificationsResult } from "../../core/index.ts";
import { appealLog } from "../../core/testing/notification-fixture.ts";
import { memoryStorage } from "../../core/testing/appeal-fixture.ts";
import { hold, pass } from "../../test/case/caseWorld.ts";
import {
  appealed,
  card,
  homePerTest,
  notifications,
  notified,
  NOW,
  openHome,
  text,
} from "../../test/home/homeWorld.tsx";
import { dispute, draw, LONG_AGO, notificationWorld, payouts, SETTLED } from "../../test/home/notificationWorld.ts";
import { urlOf } from "../../test/routing/renderRouting.tsx";
import { stockRender } from "../../test/ui/libraryLook.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";
import { OTHER_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { StrokeIcon } from "../../ui/index.ts";
import { CaseResult } from "../../widgets/index.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

homePerTest();

const read = notifications.readNotifications;
const shown = () => text("Notifications");
const inCard = () => within(card("Notifications"));
const links = () => inCard().queryAllByRole("link");
/** The cases of the rows on the page, in order. */
const cases = () => links().map((link) => Number(/#(\d+)/.exec(link.textContent ?? "")?.[1]));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const button = (name: string) => inCard().queryByRole("button", { name });
const press = async (name: string) => {
  fireEvent.click(inCard().getByRole("button", { name }));
  await pass(0);
};
const pager = () => inCard().queryByRole("navigation", { name: "Notification pages" });
/** The pager's two arrows, which have no names. */
const arrow = (which: "back" | "next") =>
  within(pager() as HTMLElement).getAllByRole("button")[which === "back" ? 0 : 1] as HTMLElement;
const turn = async (which: "back" | "next") => {
  fireEvent.click(arrow(which));
  await pass(0);
};
/** The appeals of cases 1 to `count`. */
const appeals = (count: number) => range(1, count).map((id) => appealed(id));
const MARK_ALL = "Mark all as read";
const REFUSED = "Could not be marked as read: this browser does not let the site store data.";
const NOTICE = "This page could not refresh. What you see may be out of date.";
const failed = (rows: readonly NotificationRow[]) =>
  ({
    status: "error",
    kind: "rpc",
    chainId: 1,
    account: appealed(1).account,
    filter: "all",
    pages: 1,
    rows,
  }) satisfies NotificationsResult;

describe("a row", () => {
  // Amounts are written as in a browser set to English, whatever the machine is set to.
  beforeEach(() => {
    const { NumberFormat } = Intl;
    vi.spyOn(Intl, "NumberFormat").mockImplementation(function (_locales, options) {
      return new NumberFormat("en-US", options);
    } as typeof Intl.NumberFormat);
  });

  const drawn = (changes: object = {}): NotificationRow => ({
    ...appealed(7),
    kind: "draw",
    round: 0n,
    seats: 1,
    voting: "open",
    unchecked: false,
    ...changes,
  });
  const paid = (ethAmount: bigint, tokenAmount: bigint, chainId: 1 | 100 = 1): NotificationRow => ({
    ...appealed(7),
    chainId,
    kind: "payout",
    round: 0n,
    ethAmount,
    tokenAmount,
    lastBlockNumber: 7,
    blocks: [7],
  });
  const E18 = 10n ** 18n;

  it.each<[string, NotificationRow, string]>([
    ["a draw", drawn(), "Congratulations! You have been drawn as a juror on case #7."],
    ["an appeal", appealed(7), "Case #7 has been appealed."],
    ["a payout", paid(4_900_000_000_000_000n, 1_333n * E18), "Case #7 was executed. ETH: +0.0049, PNK: +1,333."],
    [
      "a large one, grouped",
      paid(12_345n * E18, 1_234_567n * E18),
      "Case #7 was executed. ETH: +12,345, PNK: +1,234,567.",
    ],
    [
      "one between two figures, cut",
      paid(1_234_550_000_000_000_000n, -1_333_500_000_000_000_000_000n),
      "Case #7 was executed. ETH: +1.2345, PNK: -1,333.",
    ],
    ["a loss that shows as zero", paid(-1n, -1n), "Case #7 was executed. ETH: 0, PNK: 0."],
    ["one on Gnosis", paid(E18, 5n * E18, 100), "Case #7 was executed. xDAI: +1, stPNK: +5."],
  ])("says what happened, and opens its case: %s", async (_name, row, words) => {
    read.mockImplementation(async () => notified([row], { chainId: row.chainId }));
    await openHome({ chainId: row.chainId });
    expect(shown()).toBe(`Notifications|1|unread|${words}|1 day ago`);
    expect(links().map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      [words, `/${row.chainId}/cases/7`],
    ]);
  });

  it("of a payout has the figures of the case's result", async () => {
    const [eth, pnk] = [15_999_990_000_000_000_000n, -2_200_999_990_000_000_000_000n];
    read.mockImplementation(async () => notified([paid(eth, pnk)]));
    await openHome();
    const result = stockRender(<CaseResult chainId={1} figures={{ kind: "result", eth, pnk }} />).textContent;
    expect(result).toBe("+15.9999\u00A0ETH, -2,200\u00A0PNK");
    expect(links()[0]?.textContent).toBe("Case #7 was executed. ETH: +15.9999, PNK: -2,200.");
  });

  it.each([
    ["draw", drawn(), "ballot"],
    ["appeal", appealed(7), "gavel"],
    ["payout", paid(0n, 0n), "scales"],
  ] as const)("of a %s has its icon", async (_kind, row, icon) => {
    read.mockImplementation(async () => notified([row]));
    await openHome();
    expect(links()[0]?.closest(".relative")?.querySelector("svg")?.innerHTML).toBe(
      stockRender(<StrokeIcon name={icon} />).innerHTML,
    );
  });

  it.each([
    [{ voting: "open" }, ""],
    [{ voting: "missed" }, "|Vote missed"],
    [{ voting: "open", unchecked: true }, "|Could not be checked"],
    [{ voting: "missed", unchecked: true }, "|Could not be checked"],
  ])("of a draw with %o is marked %j", async (changes, mark) => {
    read.mockImplementation(async () => notified([drawn(changes)]));
    await openHome();
    expect(shown()).toBe(
      `Notifications|1|unread|Congratulations! You have been drawn as a juror on case #7.${mark}|1 day ago`,
    );
  });

  it("gives its time to machines too, and its whole date to a pointer", async () => {
    read.mockImplementation(async () => notified([appealed(7)]));
    await openHome();
    expect(inCard().getByText("1 day ago").getAttribute("datetime")).toBe(new Date(NOW - 86_400_000).toISOString());
    // A pointer anywhere on the row is over its link, also on the time, so that is where the title is looked up from.
    expect(links()[0]?.closest("[title]")?.getAttribute("title")).toBe(
      new Date("2027-01-14T08:00:00.000Z").toLocaleString("en", { dateStyle: "full", timeStyle: "medium" }),
    );
  });
});

describe("what the card shows", () => {
  const two = [appealed(1), appealed(2)];
  const TWO = "Case #1 has been appealed.|1 day ago|Case #2 has been appealed.|1 day ago";
  const MISSING = "Some appeal notifications may be missing.";
  const FAILURE = "Your notifications could not load.";
  const ALL = [MARK_ALL, "Show all", "Show fewer"];
  const partial = { appealsComplete: false, unreadExact: false };

  it.each<[string, NotificationsResult, string, readonly string[], readonly string[]]>([
    // The answer, the card's text, its buttons while it is collapsed, and those of the open list.
    ["a failed load without a row", failed([]), `|${FAILURE}`, [], ["Show fewer"]],
    ["a failed load that found rows", failed(two), `|${FAILURE}|${TWO}`, [], ["Show fewer"]],
    ["a whole load without a row", notified([]), "|You have no notifications", [], ["Show fewer"]],
    [
      "a load without a row that has more to read",
      notified([], { more: true, unreadExact: false }),
      "|No notifications found so far.",
      ["Show all"],
      ["Show fewer"],
    ],
    [
      "a load without a row that may miss appeals",
      notified([], partial),
      `|${MISSING}|No notifications found so far.`,
      [],
      ["Show fewer"],
    ],
    ["a whole load", notified(two), `|2|unread|${TWO}`, [MARK_ALL], [MARK_ALL, "Show fewer"]],
    [
      "a load that has more to read",
      notified(two, { more: true, unreadExact: false }),
      `|2+|unread|${TWO}`,
      ["Show all"],
      [MARK_ALL, "Show fewer"],
    ],
    ["a load that may miss appeals", notified(two, partial), `|2+|unread|${MISSING}|${TWO}`, [], ["Show fewer"]],
  ])("of %s", async (_name, answer, all, collapsed, open) => {
    const wide = notified(appeals(6));
    read.mockImplementation(async () => answer);
    const view = await openHome();
    const buttons = () => ALL.filter((name) => button(name) !== null);
    expect(shown()).toBe(`Notifications${all}`);
    expect(buttons()).toEqual(collapsed);
    expect(button("Retry notifications") !== null).toBe(answer.status === "error");
    view.unmount();

    // The same answer under an open list: opened on another answer, then this one comes for a longer load.
    read.mockImplementation(async (_chain, _account, { pages }) => (pages === 1 ? wide : answer));
    await openHome();
    await press("Show all");
    expect(shown()).toBe(`Notifications${all}`);
    expect(buttons()).toEqual(open);
  });

  it("is five empty rows until the first answer, with a filter that works", async () => {
    hold(read);
    await openHome();
    expect(shown()).toBe("Notifications");
    expect(card("Notifications").querySelectorAll(".divide-y > div")).toHaveLength(6);
    await press("Draws");
    expect(button("Draws")?.getAttribute("aria-pressed")).toBe("true");
    expect(shown()).toBe("Notifications");
    expect(card("Notifications").querySelectorAll(".divide-y > div")).toHaveLength(6);
  });

  it("says that it could not load when no answer comes", async () => {
    read.mockRejectedValue(new Error("down"));
    await openHome();
    expect(shown()).toBe(`Notifications|${FAILURE}`);
    expect(button("Retry notifications")).not.toBeNull();
  });

  it("keeps a first failure and its rows while the next load runs, then shows what that one found", async () => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, failed(two));
    expect(shown()).toBe(`Notifications|${FAILURE}|${TWO}`);
    expect(screen.queryByText(NOTICE)).toBeNull();
    const retry = button("Retry notifications") as HTMLElement;
    retry.focus();
    await press("Retry notifications");
    expect(shown()).toBe(`Notifications|${FAILURE}|${TWO}`);
    expect(document.activeElement).toBe(retry);
    expect(isBusy(retry)).toBe(true);
    await calls.answer(1, failed([appealed(3)]));
    expect(shown()).toBe(`Notifications|${FAILURE}|Case #3 has been appealed.|1 day ago`);
    await press("Retry notifications");
    await calls.answer(2, notified([]));
    expect(shown()).toBe("Notifications|You have no notifications");
  });

  it.each([
    ["rows", notified(two), `|2|unread|${TWO}`],
    ["rows and the line on appeals", notified(two, partial), `|2+|unread|${MISSING}|${TWO}`],
    ["no row", notified([]), "|You have no notifications"],
  ])("keeps a list of %s when a later load fails, and the page says so", async (_name, answer, all) => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, answer);
    await pass(60_000);
    await calls.answer(1, failed([]));
    expect(shown()).toBe(`Notifications${all}`);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(button(MARK_ALL)).toBeNull();
  });

  it("says that there is none of the kind picked", async () => {
    await openHome();
    await press("Draws");
    expect(shown()).toBe("Notifications|No notifications of this kind.");
  });
});

describe("the filter", () => {
  const FILTERS = ["All", "Draws", "Payouts", "Appeals", "Still to vote on"];
  const pressed = () => FILTERS.filter((name) => button(name)?.getAttribute("aria-pressed") === "true");

  it("is five named toggles of which one is on, each with its own load", async () => {
    await openHome();
    const group = inCard().getByRole("group", { name: "Filter notifications" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((tag) => tag.textContent),
    ).toEqual(FILTERS);
    expect(pressed()).toEqual(["All"]);
    for (const [name, filter] of [
      ["Draws", "draw"],
      ["Payouts", "payout"],
      ["Appeals", "appeal"],
      ["Still to vote on", "to-vote"],
      ["All", "all"],
    ] as const) {
      await press(name);
      expect(pressed()).toEqual([name]);
      expect(read.mock.lastCall?.[2]).toMatchObject({ filter, pages: 1 });
    }
  });

  it("goes to the first page of an open list, and keeps it open", async () => {
    read.mockImplementation(async (_chain, _account, { pages }) =>
      notified(appeals(47).slice(0, pages * 20), { unread: 47, more: pages < 3 }),
    );
    await openHome();
    await press("Show all");
    await turn("next");
    expect(cases()).toEqual(range(21, 40));
    await press("Appeals");
    expect(cases()).toEqual(range(1, 20));
    expect(read.mock.lastCall?.[2]).toMatchObject({ filter: "appeal", pages: 2 });
    expect(button("Show fewer")).toBeTruthy();
    await press("Show fewer");
    await press("All");
    expect(cases()).toEqual(range(1, 5));
  });

  it("tells a screen reader what the count of Still to vote on counts", async () => {
    read.mockImplementation(async () => notified([appealed(1)]));
    await openHome();
    await press("Still to vote on");
    expect(shown()).toBe("Notifications|1|still to vote on|Case #1 has been appealed.|1 day ago");
  });
});

describe("the pages of a long list", () => {
  const ANSWERS = (unread: number, changes: Parameters<typeof notified>[1] = {}) => {
    read.mockImplementation(async (_chain, _account, { pages }) =>
      notified(appeals(Math.min(unread, pages * 20)), { unread, more: pages * 20 < unread, ...changes }),
    );
  };

  it("are twenty rows each and the rest, after the five of the closed list", async () => {
    ANSWERS(47);
    await openHome();
    expect(cases()).toEqual(range(1, 5));
    expect(pager()).toBeNull();
    expect(read.mock.lastCall?.[2]).toMatchObject({ pages: 1 });
    await press("Show all");
    expect(cases()).toEqual(range(1, 20));
    expect(pager()?.textContent).toBe("1–20 of 47");
    expect(read.mock.lastCall?.[2]).toMatchObject({ pages: 2 });
    await turn("next");
    expect(cases()).toEqual(range(21, 40));
    expect(pager()?.textContent).toBe("21–40 of 47");
    await turn("next");
    expect(cases()).toEqual(range(41, 47));
    expect(pager()?.textContent).toBe("41–47 of 47");
    await turn("next");
    expect(cases()).toEqual(range(41, 47));
    await turn("back");
    expect(cases()).toEqual(range(21, 40));
    await press("Show fewer");
    expect(cases()).toEqual(range(1, 5));
    await press("Show all");
    expect(cases()).toEqual(range(1, 20));
  });

  it("say that there may be more", async () => {
    ANSWERS(47, { unreadExact: false });
    await openHome();
    await press("Show all");
    expect(shown()).toMatch(/^Notifications\|47\+\|unread\|/);
    expect(pager()?.textContent).toBe("1–20 of 47+");
  });

  it.each([
    [20, false],
    [21, true],
  ])("of %i rows have a pager: %s", async (count, has) => {
    ANSWERS(count);
    await openHome();
    await press("Show all");
    expect(cases()).toEqual(range(1, 20));
    expect(pager() !== null).toBe(has);
  });

  it.each([
    [5, false],
    [6, true],
  ])("of %i rows open with Show all: %s", async (count, has) => {
    ANSWERS(count);
    await openHome();
    expect(cases()).toEqual(range(1, 5));
    expect(button("Show all") !== null).toBe(has);
  });

  it("never stand empty while a page loads, however fast they are turned", async () => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, notified(appeals(20), { unread: 47, more: true }));
    await press("Show all");
    expect(cases()).toEqual(range(1, 20));
    await turn("next");
    expect(cases()).toEqual(range(1, 20));
    expect(pager()?.textContent).toBe("1–20 of 47");
    // The load of page 2 has page 3's rows too.
    await calls.answer(2, notified(appeals(47), { unread: 47 }));
    expect(cases()).toEqual(range(21, 40));
    await turn("next");
    expect(cases()).toEqual(range(41, 47));
    await turn("back");
    await turn("back");
    expect(cases()).toEqual(range(1, 20));
  });

  it("go to the last one there is when the list shrank", async () => {
    ANSWERS(47);
    await openHome();
    await press("Show all");
    await turn("next");
    await turn("next");
    ANSWERS(25);
    await pass(60_000);
    expect(cases()).toEqual(range(21, 25));
    expect(pager()?.textContent).toBe("21–25 of 25");
  });

  it("show the rows found when one fails to load, by their number", async () => {
    ANSWERS(47);
    await openHome();
    await press("Show all");
    read.mockImplementation(async () => failed(appeals(33)));
    await turn("next");
    expect(cases()).toEqual(range(21, 33));
    expect(pager()?.textContent).toBe("21–33");
    expect(shown()).toMatch(/^Notifications\|Your notifications could not load\.\|/);
    await turn("back");
    expect(cases()).toEqual(range(1, 20));
  });

  it("leave Show fewer as the way back when one fails to load with no row", async () => {
    ANSWERS(47);
    await openHome();
    await press("Show all");
    read.mockImplementation(async () => failed([]));
    await turn("next");
    expect(shown()).toBe("Notifications|Your notifications could not load.");
    read.mockImplementation(() => new Promise(() => undefined));
    await press("Show fewer");
    expect(cases()).toEqual(range(1, 5));
  });

  it("hold every unread row once, also after one was opened", async () => {
    const { session } = notificationWorld(payouts(47));
    const view = await openHome({ chainId: 100, session });
    await press("Show all");
    expect(cases()).toEqual(range(1, 20));
    fireEvent.click(inCard().getByRole("link", { name: /#5 / }));
    await pass(0);
    expect(urlOf(view.current())).toBe("/100/cases/5");
    await view.go("/100/");
    await press("Show all");
    const seen = [cases()];
    for (let page = 2; page <= 3; page++) {
      await turn("next");
      seen.push(cases());
    }
    expect(pager()?.textContent).toBe("41–46 of 46");
    expect(seen.map(({ length }) => length)).toEqual([20, 20, 6]);
    expect(seen.flat()).toEqual(range(1, 47).filter((id) => id !== 5));
  });
});

/** The juror's rows of every kind: a draw to vote in, a payout and an appeal. */
const everyKind = (options: { readonly storage?: ReturnType<typeof memoryStorage> } = {}) =>
  notificationWorld(
    [
      draw(1n, SETTLED - 10),
      ...payouts(1).map((log) => ({ ...log, blockNumber: SETTLED - 20 })),
      draw(4n, LONG_AGO),
      appealLog({ disputeId: 4n, block: SETTLED - 30, tx: 30 }),
    ],
    { disputes: [dispute(1n), dispute(4n)], ...options },
  );

describe("a press on a row", () => {
  /** A press with a key or a button of the mouse; the test's browser opens no tab, so nothing follows it. */
  const click = async (link: HTMLElement, init: MouseEventInit, type = "click") => {
    const stay = (event: Event) => event.preventDefault();
    window.addEventListener(type, stay, { once: true });
    fireEvent(link, new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    await pass(0);
  };

  it("opens the case and marks the row, which is gone on the return", async () => {
    const { session } = everyKind();
    const view = await openHome({ chainId: 100, session });
    expect(shown()).toMatch(/^Notifications\|3\|unread\|/);
    fireEvent.click(inCard().getByRole("link", { name: /appealed/ }));
    await pass(0);
    expect(urlOf(view.current())).toBe("/100/cases/4");
    await view.go("/100/");
    expect(shown()).toMatch(/^Notifications\|2\|unread\|/);
    expect(inCard().queryByRole("link", { name: /appealed/ })).toBeNull();
  });

  it("with Ctrl stays on the page, and the row leaves without an empty card", async () => {
    const world = everyKind();
    const view = await openHome({ chainId: 100, session: world.session });
    const next = world.hold();
    await click(inCard().getByRole("link", { name: /drawn/ }), { ctrlKey: true });
    expect(urlOf(view.current())).toBe("/100/");
    // The payout of the same case and round stays.
    expect(shown()).toMatch(/^Notifications\|2\|unread\|Case #1 was executed/);
    next.release();
    await pass(0);
    await press("Still to vote on");
    expect(shown()).toMatch(/^Notifications\|1\|still to vote on\|Congratulations!/);
  });

  it("with the middle button leaves the row", async () => {
    const { session } = everyKind();
    await openHome({ chainId: 100, session });
    await click(links()[0] as HTMLElement, { button: 1 }, "auxclick");
    expect(shown()).toMatch(/^Notifications\|3\|unread\|/);
  });

  it("opens the case also when the browser stores nothing, and the row stays", async () => {
    const storage = memoryStorage();
    const { session } = everyKind({ storage });
    const view = await openHome({ chainId: 100, session });
    storage.setItem = () => {
      throw new Error("full");
    };
    fireEvent.click(inCard().getByRole("link", { name: /appealed/ }));
    await pass(0);
    expect(urlOf(view.current())).toBe("/100/cases/4");
    await view.go("/100/");
    expect(shown()).toMatch(/^Notifications\|3\|unread\|/);
  });
});

describe("Mark all as read", () => {
  it("empties the list at once, and moves focus to the card's title", async () => {
    const { session, hold: holdReads } = everyKind();
    await openHome({ chainId: 100, session });
    const held = holdReads();
    await press(MARK_ALL);
    expect(shown()).toBe("Notifications|You have no notifications");
    expect(document.activeElement).toBe(inCard().getByRole("heading"));
    held.release();
    await pass(0);
    expect(shown()).toBe("Notifications|You have no notifications");
    await press("Still to vote on");
    expect(shown()).toMatch(/^Notifications\|1\|still to vote on\|Congratulations!/);
    expect(button(MARK_ALL)).toBeNull();
  });

  it("marks the list on the page, by its own head", async () => {
    read.mockImplementation(async () => notified([appealed(1)], { headBlock: 5 }));
    await openHome();
    await press(MARK_ALL);
    expect(notifications.markAllRead.mock.calls).toEqual([[notified([appealed(1)], { headBlock: 5 })]]);
  });

  it("says why nothing was marked, until the list is changed or the mark is kept", async () => {
    read.mockImplementation(async () => notified([appealed(1)]));
    await openHome();
    notifications.markAllRead.mockReturnValue({ status: "error", kind: "storage-write-failed" });
    const all = button(MARK_ALL) as HTMLElement;
    all.focus();
    await press(MARK_ALL);
    const lines = "|Case #1 has been appealed.|1 day ago";
    expect(inCard().getByRole("alert").textContent).toBe(REFUSED);
    expect(shown()).toBe(`Notifications|1|unread${lines}`);
    expect(document.activeElement).toBe(all);
    await press("Appeals");
    expect(inCard().queryByRole("alert")).toBeNull();
    await press("All");
    expect(inCard().queryByRole("alert")).toBeNull();
    await press(MARK_ALL);
    expect(inCard().getByRole("alert")).toBeTruthy();
    notifications.markAllRead.mockReturnValue({ status: "ok" });
    await press(MARK_ALL);
    expect(inCard().queryByRole("alert")).toBeNull();
  });

  it.each([
    [5, true],
    [6, false],
  ])("on a closed list of %i, which shows five, is there: %s", async (count, has) => {
    read.mockImplementation(async () => notified(appeals(count)));
    await openHome();
    expect(button(MARK_ALL) !== null).toBe(has);
  });

  it("shows on an open list, which marks what other pages hold too", async () => {
    read.mockImplementation(async () => notified(appeals(6), { more: true }));
    await openHome();
    expect(button(MARK_ALL)).toBeNull();
    hold(read);
    // Also while the longer load runs: core marks what the held answer covers.
    await press("Show all");
    expect(button(MARK_ALL)).toBeTruthy();
  });

  it("does not show under a filter, whose list is not all there is", async () => {
    read.mockImplementation(async () => notified([appealed(1)]));
    await openHome();
    await press("Appeals");
    expect(cases()).toEqual([1]);
    expect(button(MARK_ALL)).toBeNull();
  });
});

describe("where the view goes", () => {
  let top: number;
  let scrolled: Element[];
  beforeEach(() => {
    top = 0;
    scrolled = [];
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => ({ top }) as DOMRect);
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
    read.mockImplementation(async (_chain, _account, { pages }) =>
      notified(appeals(Math.min(47, pages * 20)), { unread: 47, more: pages < 3 }),
    );
  });
  const focused = () => (document.activeElement as HTMLElement).textContent;

  it("is the new page's first row when the card's top is above the screen", async () => {
    await openHome();
    top = -1;
    await press("Show all");
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]?.contains(inCard().getByRole("heading"))).toBe(true);
    expect(focused()).toBe("Case #1 has been appealed.");
    await turn("next");
    expect(scrolled).toHaveLength(2);
    expect(focused()).toBe("Case #21 has been appealed.");
    await turn("back");
    expect(scrolled).toHaveLength(3);
    expect(focused()).toBe("Case #1 has been appealed.");
  });

  it("is that row also when its page comes later, and only then", async () => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, notified(appeals(20), { unread: 47, more: true }));
    await press("Show all");
    top = -1;
    await turn("next");
    expect(scrolled).toEqual([]);
    await calls.answer(2, notified(appeals(47)));
    expect(scrolled).toHaveLength(1);
    expect(focused()).toBe("Case #21 has been appealed.");
  });

  it("is that row also when the last page is short enough to bring the card's top back by itself", async () => {
    await openHome();
    await press("Show all");
    await turn("next");
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(
      () => ({ top: cases().length === 20 ? -175 : 174 }) as DOMRect,
    );
    await turn("next");
    expect(cases()).toEqual(range(41, 47));
    expect(scrolled).toEqual([]);
    expect(focused()).toBe("Case #41 has been appealed.");
  });

  it("is that row also when the closed list had none, once the longer load brings it", async () => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, notified([], { more: true, unreadExact: false }));
    top = -1;
    await press("Show all");
    expect(scrolled).toEqual([]);
    await calls.answer(1, notified(appeals(20), { unread: 27, more: true }));
    expect(scrolled).toHaveLength(1);
    expect(focused()).toBe("Case #1 has been appealed.");
  });

  it("is the card's top when the page did not load, and nothing moves when it loads later", async () => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, notified(appeals(20), { unread: 47, more: true }));
    await press("Show all");
    top = -1;
    await turn("next");
    await calls.answer(2, failed([]));
    expect(shown()).toBe("Notifications|Your notifications could not load.");
    expect(scrolled).toHaveLength(1);
    const elsewhere = screen.getByRole("button", { name: "See Courts" });
    elsewhere.focus();
    await pass(60_000);
    await calls.answer(3, notified(appeals(47)));
    expect(cases()).toEqual(range(21, 40));
    expect(scrolled).toHaveLength(1);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("is where the reader went while the rows were loading", async () => {
    const calls = hold(read);
    await openHome();
    await calls.answer(0, notified([], { more: true, unreadExact: false }));
    top = -1;
    button("Show all")?.focus();
    await press("Show all");
    const elsewhere = button("Still to vote on");
    elsewhere?.focus();
    await calls.answer(1, notified(appeals(20), { unread: 27, more: true }));
    expect(cases()).toEqual(range(1, 20));
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("is the card's title when closing the list takes the pressed button away", async () => {
    await openHome();
    await press("Show all");
    read.mockImplementation(async () => notified([]));
    await press(MARK_ALL);
    button("Show fewer")?.focus();
    await press("Show fewer");
    expect(shown()).toBe("Notifications|You have no notifications");
    expect(button("Show all")).toBeNull();
    expect(document.activeElement).toBe(inCard().getByRole("heading"));
  });

  it("is the button that closed the list, which then offers to open it", async () => {
    await openHome();
    await press("Show all");
    await turn("next");
    const toggle = button("Show fewer") as HTMLElement;
    toggle.focus();
    top = -1;
    await press("Show fewer");
    expect(scrolled).toHaveLength(1);
    expect(document.activeElement).toBe(toggle);
    expect(focused()).toBe("Show all");
  });

  it("stays where it is while the card's top is on the screen", async () => {
    await openHome();
    const toggle = button("Show all") as HTMLElement;
    toggle.focus();
    await press("Show all");
    expect(document.activeElement).toBe(toggle);
    const next = arrow("next");
    next.focus();
    await turn("next");
    expect(document.activeElement).toBe(next);
    await press("Show fewer");
    expect(scrolled).toEqual([]);
  });

  it("stays where it is for whatever is not a new page", async () => {
    const view = await openHome();
    await press("Show all");
    top = -1;
    await turn("next");
    await turn("next");
    expect(scrolled).toHaveLength(2);
    const at = arrow("next");
    at.focus();
    // The last page has no next one.
    await turn("next");
    expect(document.activeElement).toBe(at);
    // A shorter list, then a filter, another account and a return to the first.
    read.mockImplementation(async () => notified(appeals(25)));
    await pass(60_000);
    expect(cases()).toEqual(range(21, 25));
    expect(document.activeElement).toBe(at);
    await press("Appeals");
    act(() => view.wallet.changeAccount([OTHER_ACCOUNT]));
    await pass(0);
    expect(scrolled).toHaveLength(2);
  });
});
