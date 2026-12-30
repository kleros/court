import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, CaseFileRequest, CaseResult } from "../../core/index.ts";
import { E18 } from "../../core/testing/dashboard-fixture.ts";
import { OUTLINED_LINK } from "../../safe-content/index.ts";
import { hold, loaded, titled } from "../../test/case/caseWorld.ts";
import {
  casesPerTest,
  closedCase,
  DAY,
  dueCase,
  listed,
  NOW,
  openCase,
  openCases,
  panel,
  press,
  readCaseResults,
  skeletons,
} from "../../test/cases/casesWorld.tsx";
import { loadCaseFile } from "../../test/home/homeMocks.ts";
import { stockRender } from "../../test/ui/libraryLook.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";
import { shownText } from "../../test/ui/shownText.ts";
import { createConnectedTestWallet } from "../../test/wallet/testWallet.ts";
import { StrokeIcon, type StrokeIconProps } from "../../ui/index.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

casesPerTest();

/** Opens the page on these cases, all of one tab. */
async function openWith(cases: readonly [CaseResult, ...CaseResult[]], chainId: 1 | 100 = 1) {
  readCaseResults.mockResolvedValue(listed(cases));
  return openCases({
    entries: [`/${chainId}/cases?tab=${cases[0].group}`],
    wallet: await createConnectedTestWallet({ chainId }),
  });
}

const card = () => shownText(panel());
const showsIcon = (name: StrokeIconProps["name"]) =>
  panel().innerHTML.includes(stockRender(<StrokeIcon name={name} />).innerHTML);
const linkNames = () =>
  within(panel())
    .getAllByRole("link")
    .map((link) => link.getAttribute("aria-label"));

const requests = () => loadCaseFile.mock.calls.map((call) => call[2] as CaseFileRequest);
/** The numbers of the cases whose files were asked for. */
const asked = () => requests().map(({ disputeId }) => Number(disputeId));

const FIGURES = "Coherence Reward|minimum estimate|0.050|ETH|Stake locked|1,500|PNK";

describe("the card of an open case", () => {
  /** The running period, which ends in a week and a minute. */
  const ends = (changes: Partial<NonNullable<CaseResult["step"]>> = {}) => ({
    step: { round: 0n, hiddenVotes: false, deadlineMs: NOW + 7 * DAY + 60_000, ...changes },
  });
  const HIDDEN = { hiddenVotes: true };
  const EARLY = "This period can end as soon as all jurors are drawn.";
  const COMMITTED = "Committed|Reveal when Voting opens";

  it.each<[string, CaseResult, string, string]>([
    ["the evidence period", openCase(7n, { period: 0, ...ends() }), "Evidence Deadline|in 7 days", ""],
    [
      "the evidence period of an appeal round",
      openCase(7n, { period: 0, ...ends({ round: 1n }) }),
      "Evidence Deadline|in 7 days",
      `|${EARLY}`,
    ],
    ["the commit period", dueCase(7n, { period: 1, ...ends(HIDDEN) }), "Commit Deadline|in 7 days", ""],
    [
      "the commit period, with every vote committed",
      openCase(7n, { period: 1, ...ends(HIDDEN) }),
      `${COMMITTED}|Commit Deadline|in 7 days`,
      "",
    ],
    ["the vote period, after the vote", openCase(7n, { period: 2, ...ends() }), "Voting Deadline|in 7 days", ""],
    [
      "the vote period of an appeal round",
      dueCase(7n, { period: 2, ...ends({ round: 2n }) }),
      "Voting Deadline|in 7 days",
      "",
    ],
    [
      "the vote period of a court with hidden votes",
      dueCase(7n, { period: 2, ...ends(HIDDEN) }),
      "Reveal Deadline|in 7 days",
      "",
    ],
    [
      "the vote period of a court with hidden votes, with no commit left to reveal",
      openCase(7n, { period: 2, ...ends(HIDDEN) }),
      "Voting Deadline|in 7 days",
      "",
    ],
    ["the appeal period", openCase(7n, { period: 3, ...ends() }), "Appeal Deadline|in 7 days", ""],
    [
      "the appeal period of a court with hidden votes",
      openCase(7n, { period: 3, ...ends(HIDDEN) }),
      "Appeal Deadline|in 7 days",
      "",
    ],
    [
      "a period past its end",
      dueCase(7n, { period: 2, ...ends({ deadlineMs: NOW - 2 * 3_600_000 }) }),
      "Voting Deadline|2 hours ago",
      "",
    ],
  ])("in %s says the figures and when the period ends", async (_name, myCase, period, after) => {
    await openWith([myCase]);
    expect(card()).toBe(`Case #7|Title of 7|${FIGURES}|${period}|See Details${after}`);
    expect(Date.parse(screen.getByRole("time").getAttribute("datetime") ?? "")).toBe(myCase.step?.deadlineMs);
    expect(showsIcon("check")).toBe(period.startsWith(COMMITTED));
  });

  it("has the scales in its corner and a link that looks like a button", async () => {
    await openWith([dueCase(7n)]);
    expect(showsIcon("scales")).toBe(true);
    expect([...within(panel()).getByRole("link").classList]).toEqual(expect.arrayContaining(OUTLINED_LINK.split(" ")));
  });

  it("lets its figures and its column give way where large text leaves no room", async () => {
    await openWith([dueCase(7n)]);
    for (const words of ["Coherence Reward", "Stake locked"])
      expect(screen.getByText(words).parentElement?.classList).toContain("flex-wrap");
    expect(screen.getByRole("heading", { level: 2 }).closest(".row-span-3")?.classList).toContain("grid-cols-1");
  });

  it("without a seat in the current round has no period, nor a vote of the juror's in it", async () => {
    await openWith([openCase(7n, { period: 1, step: null })]);
    expect(card()).toBe(`Case #7|Title of 7|${FIGURES}|See Details`);
  });

  it("is in the units of Gnosis Chain there, with the case file of that chain, and opens its case there", async () => {
    await openWith([dueCase(7n, ends())], 100);
    expect(card()).toBe(
      "Case #7|Title of 7|Coherence Reward|minimum estimate|0.05|xDAI|Stake locked|1,500|stPNK|Voting Deadline|in 7 days|See Details",
    );
    expect(requests().map(({ chainId }) => chainId)).toEqual([100]);
    expect(within(panel()).getByRole("link").getAttribute("href")).toBe("/100/cases/7");
  });

  it("explains the stake it locks on a press", async () => {
    await openWith([dueCase(7n)]);
    const note = "These are the tokens you have locked for the duration of the dispute.";
    expect(screen.queryByText(note)).toBeNull();
    await press("button", "About Stake locked");
    expect(screen.getByText(note)).toBeTruthy();
  });
});

describe("the card of a closed case", () => {
  const result = (eth: bigint, pnk: bigint): CaseResult["figures"] => ({ kind: "result", eth, pnk });
  it.each<[string, CaseResult["figures"], 1 | 100, string]>([
    ["a gain", result(73n * 10n ** 14n, 1200n * E18), 1, "Result:|+0.0073 ETH|,|+1,200 PNK"],
    ["a loss", result(0n, -2000n * E18), 1, "Result:|0 ETH|,|-2,000 PNK"],
    ["neither a gain nor a loss", result(0n, 0n), 1, "Result:|0 ETH|,|0 PNK"],
    ["a gain and a loss too small to show", result(1n, -1n), 1, "Result:|0 ETH|,|0 PNK"],
    ["a result on Gnosis Chain", result(73n * 10n ** 14n, 0n), 100, "Result:|+0.0073 xDAI|,|0 stPNK"],
    ["a payout still to come", { kind: "pending", seats: 2, shifts: 1 }, 1, "Payout pending"],
  ])("with %s says that alone", async (_name, figures, chainId, words) => {
    await openWith([closedCase(7n, figures)], chainId);
    expect(card()).toBe(`Case #7|Title of 7|${words}|See Details`);
  });
});

describe("the title and the category", () => {
  const LONG = "word ".repeat(50);
  const CUT = `${LONG.slice(0, 200)}…`;
  const RTL = "\u202Eעברית <b>x</b> https://evil.invalid/";
  const UNCHECKED = { status: "unverifiable" } as const;
  const file = (caseFile: unknown, load: Partial<CaseFileLoad> = {}) =>
    loaded({ caseFile, ...load } as Partial<CaseFileLoad>);
  const REST = `${FIGURES}|Voting Deadline|in 1 day|See Details`;
  const NAME = "See Details of case #7";

  it.each<[string, unknown, string, string]>([
    ["are the case file's", file({ title: "T", category: "C" }), "Case #7|C|T", `${NAME}, T`],
    ["are both left out when the file has a category alone", file({ category: "C" }), "Case #7", NAME],
    ["leave out a category that is no text", file({ title: "T", category: { a: 1 } }), "Case #7|T", `${NAME}, T`],
    [
      "of a file not checked on the chain say so",
      file({ title: "T", category: "C" }, UNCHECKED),
      "Case #7|C|T|Not checked on the chain",
      `${NAME}, T, not checked on the chain`,
    ],
    [
      "of a file that is not what it was are never shown",
      file({ title: "Refuse to arbitrate.", category: "C" }, { fallback: "schema" }),
      "Case #7|Invalid or tampered case data.",
      NAME,
    ],
    ["are cut at 200 characters", file({ title: LONG, category: LONG }), `Case #7|${CUT}|${CUT}`, `${NAME}, ${CUT}`],
    ["are text, whatever they hold", file({ title: RTL, category: RTL }), `Case #7|${RTL}|${RTL}`, `${NAME}, ${RTL}`],
  ])("%s, beside the figures and the link", async (_name, answer, words, name) => {
    loadCaseFile.mockResolvedValue(answer);
    await openWith([dueCase(7n)]);
    expect(card()).toBe(`${words}|${REST}`);
    expect(linkNames()).toEqual([name]);
  });

  it("stand apart from the text around them", async () => {
    loadCaseFile.mockResolvedValue(file({ title: "T", category: "C" }));
    await openWith([dueCase(7n)]);
    for (const text of ["T", "C"]) expect(screen.getByText(text).tagName).toBe("BDI");
  });

  it("leave the figures and the link in place while they load and when they did not load", async () => {
    const calls = hold(loadCaseFile);
    await openWith([dueCase(7n)]);
    expect([card(), skeletons(), linkNames()]).toEqual([`Case #7|${REST}`, 1, [NAME]]);
    await calls.answer(0, new Error("SENTINEL"));
    expect([card(), skeletons(), linkNames()]).toEqual([`Case #7|Title not loaded|${REST}`, 0, [NAME]]);
  });

  it("that did not load are read where they stand, not announced for each card, and each has a Retry of its own", async () => {
    loadCaseFile.mockRejectedValue(new Error("SENTINEL"));
    await openWith([dueCase(7n), dueCase(8n)]);
    const failures = screen.getAllByText("Title not loaded");
    expect(failures.map((words) => words.closest("[aria-hidden]"))).toEqual([null, null]);
    expect(screen.queryAllByRole("alert")).toEqual([]);
    const calls = hold(loadCaseFile);
    const retry = "Retry the title of case #8";
    await press("button", retry);
    expect(isBusy(screen.getByRole("button", { name: retry }))).toBe(true);
    expect(asked()).toEqual([7, 8, 8]);
    await calls.answer(0, titled("T"));
    expect(card()).toBe(`Case #7|Title not loaded|${REST}|Case #8|T|${REST}`);
  });
});

describe("the case files", () => {
  it("are those of the shown tab; a return to a tab joins the load that runs and keeps a title that came", async () => {
    readCaseResults.mockResolvedValue(listed([closedCase(3n), closedCase(4n), openCase(5n), dueCase(8n)]));
    const calls = hold(loadCaseFile);
    await openCases();
    expect(asked()).toEqual([8]);
    await press("tab", "Closed");
    expect(asked()).toEqual([8, 3, 4]);
    await press("tab", "Vote Pending");
    expect(asked()).toEqual([8, 3, 4]);
    expect(requests().map(({ chainId, dispute }) => [chainId, dispute.ruled])).toEqual([
      [1, false],
      [1, true],
      [1, true],
    ]);
    await calls.answer(0, titled("Eighth"));
    expect(card()).toContain("Case #8|Eighth");
    await calls.answer(1, titled("Third"));
    await press("tab", "Closed");
    expect(card()).toContain("Case #3|Third");
    await press("tab", "Vote Pending");
    expect(card()).toContain("Case #8|Eighth");
    expect(asked()).toEqual([8, 3, 4]);
  });
});
