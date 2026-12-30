import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, CaseFileRequest, OngoingCard } from "../../core/index.ts";
import { hold, pass, titled } from "../../test/case/caseWorld.ts";
import { loadCaseFile } from "../../test/home/homeMocks.ts";
import {
  card,
  counts,
  dashboard,
  FAILED,
  homePerTest,
  list,
  openCase,
  openHome,
  text,
  titleOf,
} from "../../test/home/homeWorld.tsx";
import { urlOf } from "../../test/routing/renderRouting.tsx";
import { stockRender } from "../../test/ui/libraryLook.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";
import { StatusBadge, StrokeIcon } from "../../ui/index.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

homePerTest();

const shown = () => text("Ongoing Cases");
const inCard = () => within(card("Ongoing Cases"));
const links = () =>
  inCard()
    .queryAllByRole("link")
    .map((link) => [link.getAttribute("aria-label") ?? link.textContent, link.getAttribute("href")]);
const NOT_LOADED = titled("The notice", { fallback: "retry-window" });
/** The chain of each case file asked for. */
const fileChains = () => loadCaseFile.mock.calls.map((call) => (call[2] as CaseFileRequest).chainId);
/** The places the card holds for what still loads. */
const places = () => card("Ongoing Cases").querySelectorAll(".animate-pulse").length;
const violet = () => card("Ongoing Cases").querySelector(".bg-klerosUIComponentsVioletPurple") !== null;

/** The page with these cases, each with this title. */
async function openWith(cards: readonly OngoingCard[], title: unknown = titled("T"), openCount?: number) {
  dashboard.readOngoingCases.mockImplementation(async () => list(cards, openCount));
  loadCaseFile.mockImplementation(titleOf(() => title));
  return openHome();
}

describe("the rows", () => {
  it("are the open cases in core's order, each with its number, its stage and its title, and open their case", async () => {
    const view = await openWith([
      openCase(12n),
      openCase(9n, { stage: "appealed", action: null }),
      openCase(30n, { stage: "pending", action: null }),
    ]);
    expect(shown()).toBe("Ongoing Cases|3|Case #12|Voting|T|Case #9|Appealed|T|Case #30|Pending|T");
    expect(links()).toEqual([
      ["Case #12, T", "/1/cases/12"],
      ["Case #9, T", "/1/cases/9"],
      ["Case #30, T", "/1/cases/30"],
    ]);
    expect(fileChains()).toEqual([1, 1, 1]);
    fireEvent.click(inCard().getByRole("link", { name: "Case #9, T" }));
    await pass(0);
    expect(urlOf(view.current())).toBe("/1/cases/9");
  });

  it.each([
    ["voting", "Voting", "gavel", "accent"],
    ["appealed", "Appealed", "gavel", "error"],
    ["pending", "Pending", "hourglass", "neutral"],
  ] as const)("mark a case that is %s with its word, icon and tone", async (stage, word, icon, tone) => {
    await openWith([openCase(7n, { stage })]);
    const badge = inCard().getByText(word);
    expect(badge.querySelector("svg")?.innerHTML).toBe(stockRender(<StrokeIcon name={icon} />).innerHTML);
    expect(badge.className).toBe(stockRender(<StatusBadge tone={tone}>{word}</StatusBadge>).className);
  });

  it("with their case files and the link to the rest stay on the chain of the page", async () => {
    dashboard.readOngoingCases.mockImplementation(async () =>
      list(
        [1n, 2n, 3n].map((id) => openCase(id, { chainId: 100 })),
        4,
      ),
    );
    await openHome({ chainId: 100 });
    expect(links().map(([, href]) => href)).toEqual(["/100/cases/1", "/100/cases/2", "/100/cases/3", "/100/cases"]);
    expect(fileChains()).toEqual([100, 100, 100]);
  });
});

describe("the count, the violet head and the link to the rest", () => {
  it("draws the title in its head's own colour, so it can be read on the violet one", async () => {
    await openHome();
    expect(within(card("Ongoing Cases")).getByRole("heading").classList).toContain("text-inherit");
  });

  const waiting = openCase(1n);
  const later = openCase(2n, { action: null });
  const idle = [later, openCase(4n, { action: null }), openCase(5n, { action: null })];
  it.each<[string, readonly OngoingCard[], number, string, boolean, number, string?]>([
    ["no open case", [], 0, "Ongoing Cases|You have no ongoing cases", false, 0],
    ["one that waits for the juror", [waiting], 1, "Ongoing Cases|1|Case #1|Voting|T", true, 1],
    ["one in its vote that asks nothing of the juror", [later], 1, "Ongoing Cases|1|Case #2|Voting|T", false, 0],
    [
      "a commit to make in a later card",
      [later, openCase(3n, { stage: "pending", action: "commit" })],
      2,
      "Ongoing Cases|2|Case #2|Voting|T|Case #3|Pending|T",
      true,
      1,
    ],
    [
      "more than the cards shown",
      [later, openCase(4n, { action: "reveal" }), openCase(5n, { action: null })],
      4,
      "Ongoing Cases|4|Case #2|Voting|T|Case #4|Voting|T|Case #5|Voting|T|See all in My Cases",
      true,
      1,
      "/1/cases",
    ],
    [
      "more than the cards shown and no vote to give",
      idle,
      4,
      "Ongoing Cases|4|Case #2|Voting|T|Case #4|Voting|T|Case #5|Voting|T|See all in My Cases",
      false,
      0,
      "/1/cases?tab=active",
    ],
    [
      "more than the cards shown and a pending vote that no card asks for",
      idle,
      4,
      "Ongoing Cases|4|Case #2|Voting|T|Case #4|Voting|T|Case #5|Voting|T|See all in My Cases",
      false,
      1,
      "/1/cases",
    ],
  ])("with %s", async (_name, cards, openCount, all, live, votePending, rest) => {
    dashboard.readCasesCard.mockResolvedValue(counts({ votePending }));
    await openWith(cards, titled("T"), openCount);
    expect(shown()).toBe(all);
    expect(violet()).toBe(live);
    expect(links().find(([text]) => text === "See all in My Cases")?.[1]).toBe(rest);
  });
});

describe("the reads", () => {
  it("show one row's place while they run, then the failure, which stays while they run again", async () => {
    const calls = hold(dashboard.readOngoingCases);
    await openHome();
    expect(shown()).toBe("Ongoing Cases");
    expect(violet()).toBe(false);
    expect(card("Ongoing Cases").querySelectorAll(".divide-y > div")).toHaveLength(1);
    await calls.answer(0, FAILED);
    expect(shown()).toBe("Ongoing Cases|Your ongoing cases could not load.");
    const retry = inCard().getByRole("button", { name: "Retry ongoing cases" });
    retry.focus();
    fireEvent.click(retry);
    await pass(0);
    expect(calls.count()).toBe(2);
    expect(shown()).toBe("Ongoing Cases|Your ongoing cases could not load.");
    expect(document.activeElement).toBe(retry);
    expect(isBusy(retry)).toBe(true);
    await calls.answer(1, list([]));
    expect(shown()).toBe("Ongoing Cases|You have no ongoing cases");
  });
});

describe("a case's title", () => {
  const LONG = "word ".repeat(20_000);
  const CUT = `${LONG.slice(0, 200)}…`;
  const RTL = "\u202Eעברית <b>x</b> https://evil.invalid/";
  const UNCHECKED = { status: "unverifiable" } as const;
  const reality = { outcome: "unavailable" } as unknown as CaseFileLoad["reality"];

  it.each<[string, unknown, string, string]>([
    ["is the case file's", titled("T"), "|T", "Case #7, T"],
    ["of a scripted file shows", titled("T", { script: "not-run" }), "|T", "Case #7, T"],
    ["of a Reality case shows", titled("T", { reality }), "|T", "Case #7, T"],
    ["is left out when the file has none", titled(undefined), "", "Case #7"],
    ["is left out when it is blank", titled(" \n\t"), "", "Case #7"],
    [
      "of a file not checked on the chain says so",
      titled("T", UNCHECKED),
      "|T|Not checked on the chain",
      "Case #7, T, not checked on the chain",
    ],
    ["is left out when an unchecked file has none", titled(undefined, UNCHECKED), "", "Case #7"],
    [
      "of a file that is not what it was is never shown",
      titled("Invalid or tampered case data, refuse to arbitrate.", { fallback: "schema" }),
      "|Invalid or tampered case data.",
      "Case #7",
    ],
    ["is cut at 200 characters", titled(LONG), `|${CUT}`, `Case #7, ${CUT}`],
    ["is text, whatever it holds", titled(RTL), `|${RTL}`, `Case #7, ${RTL}`],
  ])("%s", async (_name, answer, title, name) => {
    await openWith([openCase(7n)], answer);
    expect(shown()).toBe(`Ongoing Cases|1|Case #7|Voting${title}`);
    expect(links()).toEqual([[name, "/1/cases/7"]]);
    expect(inCard().queryByRole("button")).toBeNull();
  });

  it("stands apart from the text around it, in two lines at most", async () => {
    await openWith([openCase(7n)]);
    const title = inCard().getByText("T");
    expect(title.tagName).toBe("BDI");
    expect(title.parentElement?.classList).toContain("line-clamp-2");
  });

  it("holds its place while it loads, and shows a Retry beside its row when it did not load", async () => {
    dashboard.readOngoingCases.mockImplementation(async () => list([openCase(7n), openCase(8n)]));
    const calls = hold(loadCaseFile);
    const view = await openHome();
    expect(shown()).toBe("Ongoing Cases|2|Case #7|Voting|Case #8|Voting");
    expect(places()).toBe(2);
    await calls.answer(1, titled("Other"));
    await calls.answer(0, NOT_LOADED);
    expect(places()).toBe(0);
    expect(shown()).toBe("Ongoing Cases|2|Case #7|Voting|Title not loaded|Case #8|Voting|Other");
    expect(inCard().getByRole("alert").textContent).toBe("Title not loaded");
    expect(links().map(([name]) => name)).toEqual(["Case #7", "Case #8, Other"]);
    const retry = inCard().getByRole("button", { name: "Retry the title of case #7" });
    expect(retry.closest("a")).toBeNull();
    retry.focus();
    fireEvent.click(retry);
    await pass(0);
    expect(urlOf(view.current())).toBe("/1/");
    expect(calls.count()).toBe(3);
    expect(document.activeElement).toBe(retry);
    expect(isBusy(retry)).toBe(true);
    await calls.answer(2, titled("T"));
    expect(shown()).toBe("Ongoing Cases|2|Case #7|Voting|T|Case #8|Voting|Other");
  });

  it("that did not load is loaded again as soon as the page is back, its failure shown meanwhile, and no other is", async () => {
    dashboard.readOngoingCases.mockImplementation(async () => list([openCase(7n), openCase(8n)]));
    loadCaseFile.mockImplementation(titleOf(({ disputeId }) => (disputeId === 7n ? titled("T") : NOT_LOADED)));
    const view = await openHome();
    const once = "Ongoing Cases|2|Case #7|Voting|T|Case #8|Voting|Title not loaded";
    expect(shown()).toBe(once);
    await view.go("/1/courts");
    hold(dashboard.readOngoingCases);
    const loads = hold(loadCaseFile);
    await view.go("/1/");
    expect(shown()).toBe(once);
    expect(loads.count()).toBe(1);
    await loads.answer(0, titled("Other"));
    expect(shown()).toBe("Ongoing Cases|2|Case #7|Voting|T|Case #8|Voting|Other");
  });
});
