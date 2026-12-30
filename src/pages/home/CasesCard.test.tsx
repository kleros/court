import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hold, pass } from "../../test/case/caseWorld.ts";
import { card, counts, dashboard, FAILED, homePerTest, NOW, openHome, text } from "../../test/home/homeWorld.tsx";
import { urlOf } from "../../test/routing/renderRouting.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

homePerTest();

const DAY = 86_400_000;
const shown = () => text("Cases");
const inCard = () => within(card("Cases"));
const heading = () => screen.getByRole("heading", { level: 2, name: /^Cases/ }).textContent;

describe("the counts", () => {
  it("are the contract's, their sum in the tab and said with the title", async () => {
    dashboard.readCasesCard.mockResolvedValue(counts({ total: 280, votePending: 2, active: 3, closed: 275 }));
    await openHome();
    expect(shown()).toBe("280|Cases|280|Vote Pending|2|Active|3|Closed|275");
    expect(inCard().getAllByText("280")[0]?.closest("[aria-hidden=true]")).not.toBeNull();
    expect(heading()).toBe("Cases 280");
  });

  it.each([
    [99, "text-xl"],
    [100, "text-base"],
  ])("of %i in all stand in the tab as %s, which three digits fit", async (total, size) => {
    dashboard.readCasesCard.mockResolvedValue(counts({ total }));
    await openHome();
    expect(inCard().getAllByText(`${total}`)[0]?.classList).toContain(size);
  });

  it("are zeros for a juror without a case", async () => {
    dashboard.readCasesCard.mockResolvedValue(counts({ total: 0, votePending: 0, active: 0, closed: 0 }));
    await openHome();
    expect(shown()).toBe("0|Cases|0|Vote Pending|0|Active|0|Closed|0");
  });

  it("each open My Cases on their tab", async () => {
    const view = await openHome({ chainId: 100 });
    expect(
      inCard()
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Vote Pending", "/100/cases?tab=vote-pending"],
      ["Active", "/100/cases?tab=active"],
      ["Closed", "/100/cases?tab=closed"],
    ]);
    fireEvent.click(inCard().getByRole("link", { name: "Closed" }));
    await pass(0);
    expect(urlOf(view.current())).toBe("/100/cases?tab=closed");
  });
});

describe("the next voting deadline", () => {
  it("shows how far away it is, with its whole date", async () => {
    dashboard.readCasesCard.mockResolvedValue(counts({ nextDeadlineMs: NOW + 3 * DAY + 5000 }));
    await openHome();
    expect(shown()).toContain("|Closed|1|Next voting deadline|in 3 days");
    const time = inCard().getByText("in 3 days");
    expect(time.tagName).toBe("TIME");
    expect(time.getAttribute("datetime")).toBe("2027-01-18T08:00:05.000Z");
    expect(time.getAttribute("title")).toBe(
      new Date("2027-01-18T08:00:05.000Z").toLocaleString("en", { dateStyle: "full", timeStyle: "medium" }),
    );
  });

  it("counts down in its last minute, between the reads", async () => {
    dashboard.readCasesCard.mockResolvedValue(counts({ nextDeadlineMs: NOW + 55_500 }));
    await openHome();
    const reads = dashboard.readCasesCard.mock.calls.length;
    for (const left of ["in 45 seconds", "in 35 seconds", "in 25 seconds", "in 15 seconds", "in 5 seconds"]) {
      await pass(10_000);
      expect(shown()).toMatch(new RegExp(`\\|${left}$`));
    }
    expect(dashboard.readCasesCard).toHaveBeenCalledTimes(reads);
  });

  it("is left out without one", async () => {
    await openHome();
    expect(shown()).toBe("5|Cases|5|Vote Pending|2|Active|2|Closed|1");
  });

  it("when it passes is read at once, told as past while that read fails, and left out once none is ahead", async () => {
    dashboard.readCasesCard
      .mockResolvedValueOnce(counts({ nextDeadlineMs: NOW + 30_000 }))
      .mockResolvedValueOnce(FAILED)
      .mockResolvedValue(counts());
    await openHome();
    expect(shown()).toContain("|in 29 seconds");
    const reads = dashboard.readCasesCard.mock.calls.length;
    await pass(30_000);
    expect(dashboard.readCasesCard).toHaveBeenCalledTimes(reads + 1);
    expect(shown()).toMatch(/\|\d+ seconds ago$/);
    await pass(60_000);
    expect(shown()).toBe("5|Cases|5|Vote Pending|2|Active|2|Closed|1");
  });
});

describe("the read", () => {
  it("shows no figure while it runs, then the failure, which stays while it runs again", async () => {
    const calls = hold(dashboard.readCasesCard);
    await openHome();
    expect(shown()).toBe("Cases|Vote Pending|Active|Closed");
    expect(heading()).toBe("Cases");
    await calls.answer(0, FAILED);
    expect(shown()).toBe("Cases|Your cases could not load.");
    const retry = inCard().getByRole("button", { name: "Retry cases" });
    retry.focus();
    fireEvent.click(retry);
    await pass(0);
    expect(shown()).toBe("Cases|Your cases could not load.");
    expect(document.activeElement).toBe(retry);
    expect(isBusy(retry)).toBe(true);
    await calls.answer(1, counts());
    expect(shown()).toBe("5|Cases|5|Vote Pending|2|Active|2|Closed|1");
  });
});
