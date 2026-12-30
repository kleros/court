import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { hold, pass, titled } from "../../test/case/caseWorld.ts";
import { core, reports } from "../../test/courts/coreMocks.ts";
import { amount, policyUri } from "../../test/courts/courtWorld.ts";
import { loadCaseFile, readApy } from "../../test/home/homeMocks.ts";
import {
  apy,
  appealed,
  card,
  counts,
  dashboard,
  FAILED,
  homePerTest,
  list,
  notifications,
  notified,
  NOW,
  openCase,
  openHome,
  performance,
  rewards,
  text,
  titleOf,
  TITLES,
  titles,
  type Title,
} from "../../test/home/homeWorld.tsx";
import { urlOf } from "../../test/routing/renderRouting.tsx";
import { setViewportWidth } from "../../test/viewport.ts";
import {
  createConnectedTestWallet,
  createTestWallet,
  OTHER_ACCOUNT,
  TEST_ACCOUNT,
} from "../../test/wallet/testWallet.ts";
import type { StrokeIconProps } from "../../ui/index.ts";
import type { WalletConnect } from "../../wallet/index.ts";

/** The icon that cannot be drawn. */
const broken = vi.hoisted(() => ({ icon: undefined as StrokeIconProps["name"] | undefined }));

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

vi.mock("../../ui/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../ui/index.ts")>();
  function StrokeIcon(props: StrokeIconProps) {
    if (props.name === broken.icon) throw new Error("broken");
    return <original.StrokeIcon {...props} />;
  }
  return { ...original, StrokeIcon };
});

const world = homePerTest();
afterEach(() => {
  act(() => onlineManager.setOnline(true));
  broken.icon = undefined;
});

const PROMPT = "Connect your wallet";
/** The cards from 900 px: the left column, then the right one. */
const COLUMNS = ["Ongoing Cases", "Courts", "Notifications", "Cases", "Coherence Rewards", "Voting Performance"];
/** Every card is its head alone, that of Courts with the APY, and nothing but the APY was read. */
const onlyHeads = () => {
  for (const title of TITLES) {
    expect(text(title)).toBe(
      { Courts: "Courts|8.86% APY", "Voting Performance": `%|${title}` }[title as string] ?? title,
    );
    // The place of a figure that loads has no text.
    expect(card(title).querySelectorAll(".divide-y > div")).toHaveLength(0);
  }
  expect(within(card("Notifications")).queryAllByRole("button")).toEqual([]);
  for (const read of [...Object.values(dashboard), ...Object.values(notifications), ...Object.values(core)])
    expect(read).not.toHaveBeenCalled();
};
const button = (name: string) => screen.queryByRole("button", { name });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0);
};

describe("the page's head", () => {
  it("names the page and the chain it shows", async () => {
    await openHome({ chainId: 100 });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("My Dashboard");
    expect(screen.getByText("Gnosis Chain")).toBeTruthy();
  });

  // Without a wallet: the app moves from another chain's Buy PNK to the wallet's, which would hide a wrong link.
  it.each([
    [100, "Buy PNK", "/100/tokens"],
    [100, "See Courts", "/100/courts"],
    [1, "See Courts", "/1/courts"],
  ] as const)("on chain %i, %s opens %s", async (chainId, name, to) => {
    const view = await openHome({ chainId, wallet: "none" });
    await press(name);
    expect(urlOf(view.current())).toBe(to);
  });

  it("has no Buy PNK on a test network", async () => {
    await openHome({ chainId: 10200 });
    expect(button("See Courts")).toBeTruthy();
    expect(button("Buy PNK")).toBeNull();
  });

  it("has Staking Rewards as a real link to another site, in a new tab, without an arrow", async () => {
    await openHome();
    const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Staking Rewards" });
    expect(link.getAttribute("href")).toBe("https://rewards.kleros.io/staking-rewards");
    expect(link.target).toBe("_blank");
    expect(link.rel.split(" ").sort()).toEqual(["noopener", "noreferrer"]);
    // The kit's arrow is the link's one span.
    expect(link.querySelectorAll("span")).toHaveLength(1);
    expect(link.className).toContain("[&>span:last-child]:hidden");
  });
});

describe("without a wallet", () => {
  it("shows one prompt before the cards, which keep their heads only", async () => {
    await openHome({ wallet: "none" });
    expect(screen.getAllByText(PROMPT)).toHaveLength(1);
    expect(
      screen.getByText(PROMPT).compareDocumentPosition(card("Ongoing Cases")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(button("Connect Wallet")).toBeTruthy();
    onlyHeads();
  });

  it.each([1, 100] as const)("opens the wallet window on chain %i of the page", async (chainId) => {
    const open = vi.fn<WalletConnect["open"]>(() => Promise.resolve({ ok: true }));
    await openHome({ chainId, wallet: "none", open });
    await press("Connect Wallet");
    expect(open.mock.calls).toEqual([[chainId]]);
  });

  it("shows no prompt while a wallet connected before is being restored, and one when there is none", async () => {
    const wallet = createTestWallet();
    let answer!: (authorised: boolean) => void;
    vi.spyOn(wallet.connector, "isAuthorized").mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
    );
    await openHome({ wallet, reconnectOnMount: true });
    expect(titles()).toEqual(COLUMNS);
    expect(screen.queryByText(PROMPT)).toBeNull();
    // The skeletons' rows, without a count or a figure.
    expect(card("Ongoing Cases").querySelectorAll(".divide-y > div")).toHaveLength(1);
    expect(card("Cases").querySelectorAll(".divide-y > div")).toHaveLength(3);
    expect(card("Courts").querySelectorAll(".divide-y > div")).toHaveLength(2);
    // The filter, which works, and five rows.
    expect(card("Notifications").querySelectorAll(".divide-y > div")).toHaveLength(6);
    expect(card("Coherence Rewards").querySelectorAll("dd")).toHaveLength(2);
    expect(card("Voting Performance").querySelectorAll(".divide-y > div")).toHaveLength(1);
    for (const title of TITLES) expect(text(title).replace("8.86% APY", "")).not.toMatch(/\d|You /);
    act(() => {
      answer(false);
    });
    await pass(0);
    expect(screen.getAllByText(PROMPT)).toHaveLength(1);
  });

  it("shows no prompt to a connected wallet", async () => {
    await openHome();
    expect(titles()).toEqual(COLUMNS);
    expect(screen.queryByText(PROMPT)).toBeNull();
  });
});

describe("a wallet on a chain without the court", () => {
  it("gets neither the prompt nor its reads", async () => {
    await openHome({ wallet: await createConnectedTestWallet({ chainId: 137 }), unrouted: true });
    expect(screen.queryByText(PROMPT)).toBeNull();
    onlyHeads();
  });
});

describe("the order of the cards", () => {
  it.each([
    [899, TITLES],
    [900, COLUMNS],
  ])("at %i px is the one the eye reads", async (width, order) => {
    setViewportWidth(width);
    await openHome();
    expect(titles()).toEqual(order);
  });

  // CSS hides the arrow, which the kit's link always has.
  const HEAD = ["Buy PNK", "Staking Rewards ↗", "See Courts"];
  const ONGOING = ["Case #12, Title of 12", "Case #9, Title of 9"];
  const COUNTS = ["Vote Pending", "Active", "Closed"];
  const COURTS = ["About the APY", "Token Listing", "Corte General en Español"];
  const EVENTS = [
    "Mark all as read",
    ...["All", "Draws", "Payouts", "Appeals", "Still to vote on"],
    "Case #7 has been appealed.",
  ];
  it.each([
    [768, [...HEAD, ...ONGOING, ...COUNTS, ...COURTS, ...EVENTS]],
    [1024, [...HEAD, ...ONGOING, ...COURTS, ...EVENTS, ...COUNTS]],
  ])("at %i px is the one the Tab key goes, through every link and button", async (width, order) => {
    notifications.readNotifications.mockResolvedValue(notified([appealed(7)]));
    setViewportWidth(width);
    await openHome();
    // The page's reads are over; the key press waits on the real clock.
    vi.useRealTimers();
    const user = userEvent.setup();
    const reached: (string | null | undefined)[] = [];
    for (await user.tab(); document.activeElement !== document.body; await user.tab())
      reached.push(document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent);
    expect(reached).toEqual(order);
  });

  it("is that of two columns on a tablet, with the two lists across both, and of two to one from 900 px", async () => {
    setViewportWidth(768);
    await openHome();
    expect(card("Cases").parentElement?.classList).toContain("sm:grid-cols-2");
    expect(TITLES.filter((title) => card(title).classList.contains("sm:col-span-2"))).toEqual([
      "Ongoing Cases",
      "Notifications",
    ]);
    setViewportWidth(900);
    const [left, right] = [card("Courts").parentElement, card("Cases").parentElement];
    expect(left?.parentElement?.classList).toContain("grid-cols-3");
    expect(right?.parentElement).toBe(left?.parentElement);
    expect([left, right].map((column) => column?.classList.contains("col-span-2"))).toEqual([true, false]);
  });
});

describe("a card that cannot be drawn", () => {
  // Voting Performance has no icon to break.
  it.each<[Title, StrokeIconProps["name"]]>([
    ["Ongoing Cases", "gavel"],
    ["Courts", "scales"],
    ["Notifications", "bell"],
    ["Cases", "folder"],
    ["Coherence Rewards", "award"],
  ])("(%s) says so in its place, reports it once, and leaves the others", async (title, icon) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    broken.icon = icon;
    // Without a wallet each tab shows its icon, and there is no row to show one.
    await openHome({ wallet: "none" });
    const failure = "This part of your dashboard could not be shown.";
    expect(titles()).toEqual(COLUMNS.map((each) => (each === title ? failure : each)));
    expect(reports.render).toHaveBeenCalledTimes(1);
    broken.icon = undefined;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }));
    await pass(0);
    expect(titles()).toEqual(COLUMNS);
  });
});

type Opened = Awaited<ReturnType<typeof openHome>>;

interface PageRead {
  readonly name: string;
  readonly read: Mock;
  /** The n-th of its answers, and what of it stands on the page: an amount without its unit, which differs by chain. */
  readonly answer: (n: number) => unknown;
  readonly mark: (n: number) => string;
  /** The cards it feeds, and the Retry of one of them. */
  readonly feeds: readonly Title[];
  readonly retry: string;
  /** What brings the next read, when it is not the next minute. */
  readonly again?: (view: Opened) => Promise<void>;
  /** Whether its answer is an account's alone. */
  readonly everybodys?: boolean;
  /** How a read of it fails, when it is not core's result that says so. */
  readonly failure?: unknown;
}

/** What the read of an account's courts gives for one court. */
const courtsOf = (courtId: bigint) => ({
  courtIds: [courtId],
  stakedTokens: 0n,
  appliedStakedTokens: 0n,
  lockedTokens: 0n,
});
const DOWN = new Error("down");
const revisit = async (view: Opened) => {
  await view.go("/1/courts");
  await view.go("/1/");
};

const READS: readonly PageRead[] = [
  {
    name: "the cases",
    read: dashboard.readCasesCard,
    answer: (n) => counts({ total: 100 + n }),
    mark: (n) => `Cases ${100 + n}`,
    feeds: ["Cases", "Ongoing Cases"],
    retry: "Retry cases",
  },
  {
    name: "the list of the courts",
    read: core.readJurorCourts,
    answer: (n) => courtsOf([3n, 2n, 1n][n - 1] as bigint),
    mark: (n) => ["Token Listing", "Corte General en Español", "Blockchain"][n - 1] as string,
    feeds: ["Courts"],
    retry: "Retry courts",
    failure: DOWN,
  },
  {
    name: "the stake in a court",
    read: core.readCourtCardStake,
    answer: (n) => ({ view: amount(`${n}234`), applied: amount(`${n}234`), phase: 0 }),
    mark: (n) => `${n},234`,
    feeds: ["Courts"],
    retry: "Retry the stake in Corte General en Español",
    failure: DOWN,
  },
  {
    name: "the name of a court",
    read: core.readPolicyUri,
    answer: (n) => policyUri(["m0", "m1", "m3"][n - 1] as string),
    mark: (n) => ["General Court", "Blockchain", "Token Listing"][n - 1] as string,
    feeds: ["Courts"],
    retry: "Retry court names",
    everybodys: true,
    failure: DOWN,
  },
  {
    name: "the notifications",
    read: notifications.readNotifications,
    answer: (n) => notified([appealed(100 + n)]),
    mark: (n) => `Case #${100 + n} has been appealed.`,
    feeds: ["Notifications"],
    retry: "Retry notifications",
    failure: { status: "error", kind: "rpc", rows: [] },
  },
  {
    name: "the rewards",
    read: dashboard.readRewards,
    answer: (n) => rewards(0n, amount(`${n}234`)),
    mark: (n) => `${n},234`,
    feeds: ["Coherence Rewards"],
    retry: "Retry rewards",
  },
  {
    name: "the voting performance",
    read: dashboard.readVotingPerformance,
    answer: (n) => performance(10 + n),
    mark: (n) => `${10 + n}%`,
    feeds: ["Voting Performance"],
    retry: "Retry voting performance",
  },
  {
    name: "the APY",
    read: readApy,
    answer: (n) => apy(100 + n),
    mark: (n) => `${100 + n}.00% APY`,
    feeds: ["Courts"],
    retry: "Retry the APY",
    again: revisit,
    everybodys: true,
    failure: { status: "unavailable", chainId: 1, reason: "read-failed" },
  },
];

const NOTICE = "This page could not refresh. What you see may be out of date.";
const pageText = () => screen.getByRole("main").textContent ?? "";
const allTexts = () => Object.fromEntries(TITLES.map((title) => [title, text(title)]));

const DEADLINE = NOW + 90 * 60_000;

describe("the two cards of the cases", () => {
  it.each([
    [dashboard.readCasesCard, "Retry cases"],
    [dashboard.readOngoingCases, "Retry ongoing cases"],
  ])("fail and are read again together", async (read, retry) => {
    read.mockResolvedValue(FAILED);
    await openHome();
    expect(text("Ongoing Cases")).toBe("Ongoing Cases|Your ongoing cases could not load.");
    expect(text("Cases")).toBe("Cases|Your cases could not load.");
    await press(retry);
    expect(dashboard.readCasesCard).toHaveBeenCalledTimes(2);
    expect(dashboard.readOngoingCases).toHaveBeenCalledTimes(2);
  });

  it("keep a case to vote on while a later answer lacks the juror's seat in its appeal round, and say so", async () => {
    const answer = (counted: unknown, ongoing: unknown) => {
      dashboard.readCasesCard.mockResolvedValue(counted);
      dashboard.readOngoingCases.mockResolvedValue(ongoing);
    };
    const whole = [counts({ nextDeadlineMs: DEADLINE }), list([openCase(12n, { deadlineMs: DEADLINE })])] as const;
    answer(...whole);
    await openHome();
    const before = allTexts();
    expect(before["Ongoing Cases"]).toBe("Ongoing Cases|1|Case #12|Voting|Title of 12");
    expect(before.Cases).toBe("5|Cases|5|Vote Pending|2|Active|2|Closed|1|Next voting deadline|in 1 hour");
    answer(
      counts({ votePending: 1, active: 3 }, 8),
      list([openCase(12n, { stage: "appealed", action: null, deadlineMs: DEADLINE })]),
    );
    await pass(60_000);
    expect(allTexts()).toEqual(before);
    expect(card("Ongoing Cases").querySelector(".bg-klerosUIComponentsVioletPurple")).not.toBeNull();
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    answer(...whole);
    await pass(60_000);
    expect(allTexts()).toEqual(before);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

/** How often each read was asked for. */
const asked = () => Object.fromEntries(READS.map(({ name, read }) => [name, read.mock.calls.length]));

describe("a browser that lost its connection", () => {
  it("keeps the figures and says once that they may be old, until a read answers again", async () => {
    await openHome();
    const before = allTexts();
    act(() => onlineManager.setOnline(false));
    await pass(60_000);
    expect(allTexts()).toEqual(before);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    act(() => onlineManager.setOnline(true));
    await pass(0);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("still says only once that the notifications could not load", async () => {
    notifications.readNotifications.mockResolvedValue({ status: "error", kind: "rpc", rows: [appealed(7)] });
    await openHome();
    act(() => onlineManager.setOnline(false));
    await press("Retry notifications");
    expect(text("Notifications")).toMatch(/^Notifications\|Your notifications could not load\./);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Retry/ })).toHaveLength(1);
  });
});

describe.each(READS)("$name", ({ name, read, answer, mark, feeds, retry, again, everybodys, failure = FAILED }) => {
  beforeEach(() => {
    // One court for each account on each chain, so a read of a court is one read.
    for (const [chainId, court] of [
      [1, 2n],
      [100, 1n],
    ] as const)
      for (const account of [TEST_ACCOUNT, OTHER_ACCOUNT])
        world().chains[chainId]?.jurors.set(account.toLowerCase(), courtsOf(court));
  });

  it("when it fails leaves the other cards whole, and its Retry reads only that", async () => {
    const whole = await openHome();
    const before = allTexts();
    whole.unmount();
    const calls = hold(read);
    await openHome();
    await calls.answer(0, failure);
    for (const title of TITLES)
      if (!feeds.includes(title)) expect(text(title)).toBe(before[title]);
      else expect(text(title)).toMatch(/could not load\.|not loaded/i);
    expect(pageText()).not.toContain(NOTICE);
    const once = asked();
    await press(retry);
    expect(asked()).toEqual({ ...once, [name]: (once[name] ?? 0) + 1 });
  });

  it("when it fails later keeps what it showed, says so once, and is read again by that notice", async () => {
    const calls = hold(read);
    const view = await openHome();
    await calls.answer(0, answer(1));
    const before = allTexts();
    expect(pageText()).toContain(mark(1));
    await (again === undefined ? pass(60_000) : again(view));
    await calls.answer(1, failure);
    expect(allTexts()).toEqual(before);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    const once = asked();
    await press("Retry");
    expect(asked()).toEqual({ ...once, [name]: (once[name] ?? 0) + 1 });
    await calls.answer(2, answer(2));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(pageText()).toContain(mark(2));
    expect(pageText()).not.toContain(mark(1));
  });

  it("never shows another account's or chain's answer, also after a change there and back while it reads", async () => {
    const changes = [
      [
        (view: Opened) => view.wallet.changeAccount([OTHER_ACCOUNT]),
        (view: Opened) => view.wallet.changeAccount([TEST_ACCOUNT]),
      ],
      [(view: Opened) => view.wallet.changeChain(100), (view: Opened) => view.wallet.changeChain(1)],
    ] as const;
    // What is everybody's is one for all accounts.
    for (const [away, back] of everybodys === true ? changes.slice(1) : changes) {
      const calls = hold(read);
      const view = await openHome();
      const change = async (to: (view: Opened) => void) => {
        act(() => to(view));
        await pass(0);
      };
      const loading = text(feeds[0] as Title);
      await change(away);
      await calls.answer(0, answer(1));
      expect(pageText()).not.toContain(mark(1));
      await change(back);
      expect(text(feeds[0] as Title)).toBe(loading);
      expect(calls.count()).toBe(3);
      await calls.answer(1, answer(2));
      expect(pageText()).not.toContain(mark(2));
      await calls.answer(2, answer(3));
      expect(pageText()).toContain(mark(3));
      await change(away);
      expect(pageText()).not.toContain(mark(3));
      view.unmount();
    }
  });
});

describe("a window that crosses 900 px", () => {
  it("keeps every figure and reads nothing again, but at most a title that is not settled", async () => {
    dashboard.readOngoingCases.mockImplementation(async () => list([openCase(7n), openCase(8n)]));
    loadCaseFile.mockImplementation(
      titleOf(({ disputeId }) => titled(`T${disputeId}`, disputeId === 8n ? { status: "unverifiable" } : {})),
    );
    await openHome();
    const all = allTexts();
    const others = () => ({
      ...asked(),
      open: dashboard.readOngoingCases.mock.calls.length,
      names: core.loadPolicy.mock.calls.length,
      settledTitles: loadCaseFile.mock.calls.filter(([, , { disputeId }]) => disputeId === 7n).length,
    });
    const before = others();
    for (const width of [768, 1440]) {
      setViewportWidth(width);
      await pass(0);
      expect(titles()).toEqual(width === 768 ? TITLES : COLUMNS);
      expect(allTexts()).toEqual(all);
      expect(others()).toEqual(before);
    }
  });
});

describe("the notifications' filter, open list and page", () => {
  const inCard = () => within(card("Notifications"));
  const pressIn = async (name: string) => {
    fireEvent.click(inCard().getByRole("button", { name }));
    await pass(0);
  };
  const state = () => [
    inCard()
      .getAllByRole("button", { pressed: true })
      .map((tag) => tag.textContent),
    inCard().queryByRole("button", { name: "Show fewer" }) !== null,
    inCard().queryByRole("navigation")?.textContent,
  ];
  const OPENED = [["Appeals"], true, "21–40 of 47"];

  /** The page with a long list, open on the second page of its appeals. */
  async function openSecondPage() {
    notifications.readNotifications.mockImplementation(async (_chain, _account, { pages }) =>
      notified(
        Array.from({ length: Math.min(47, pages * 20) }, (_, index) => appealed(index + 1)),
        { unread: 47, more: pages < 3 },
      ),
    );
    const view = await openHome();
    await pressIn("Appeals");
    await pressIn("Show all");
    fireEvent.click(within(inCard().getByRole("navigation")).getAllByRole("button")[1] as HTMLElement);
    await pass(0);
    expect(state()).toEqual(OPENED);
    return view;
  }

  it("stay when the window crosses 900 px, and nothing is read", async () => {
    await openSecondPage();
    const before = notifications.readNotifications.mock.calls.length;
    for (const width of [768, 1440]) {
      setViewportWidth(width);
      await pass(0);
      expect(state()).toEqual(OPENED);
    }
    expect(notifications.readNotifications).toHaveBeenCalledTimes(before);
  });

  it("start anew for another account and another chain, also on the way back", async () => {
    for (const [away, back] of [
      [
        (view: Opened) => view.wallet.changeAccount([OTHER_ACCOUNT]),
        (view: Opened) => view.wallet.changeAccount([TEST_ACCOUNT]),
      ],
      [(view: Opened) => view.wallet.changeChain(100), (view: Opened) => view.wallet.changeChain(1)],
      // The page stays, behind the dialog that asks for the switch.
      [(view: Opened) => view.navigate()("/100/"), (view: Opened) => view.navigate()("/1/")],
    ] as const) {
      const view = await openSecondPage();
      for (const change of [away, back]) {
        notifications.readNotifications.mockClear();
        act(() => void change(view));
        await pass(0);
        expect(notifications.readNotifications.mock.calls.map(([, , asked]) => asked)).toEqual([
          { signal: expect.any(AbortSignal) as unknown, filter: "all", pages: 1 },
        ]);
      }
      expect(state()).toEqual([["All"], false, undefined]);
      view.unmount();
    }
  });
});
