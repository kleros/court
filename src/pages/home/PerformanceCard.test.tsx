import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hold, pass } from "../../test/case/caseWorld.ts";
import {
  card,
  dashboard,
  FAILED,
  homePerTest,
  openHome,
  performance as voted,
  text,
} from "../../test/home/homeWorld.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

homePerTest();

const shown = () => text("Voting Performance");
const inCard = () => within(card("Voting Performance"));
const ring = () => inCard().queryByRole("progressbar");
/** What the ring says to a screen reader. */
const said = () => ["aria-label", "aria-valuenow", "aria-valuetext"].map((name) => ring()?.getAttribute(name));

describe("the share of coherent rounds", () => {
  it.each([
    [14.000000000000002, 50, "14"],
    [0, 1, "0"],
  ])("%d, over %i counted, is given to the ring whole", async (percent, countedRounds, whole) => {
    dashboard.readVotingPerformance.mockResolvedValue(voted(percent, countedRounds));
    await openHome();
    expect(said()).toEqual(["Rounds coherent", whole, `${whole}%`]);
  });

  it("stands in the ring, its words beside it", async () => {
    dashboard.readVotingPerformance.mockResolvedValue(voted(66.66666666666667));
    await openHome();
    expect(ring()?.querySelector("text")?.textContent).toBe("67%");
    expect(shown()).toBe("%|Voting Performance|67|%|Rounds coherent");
  });

  it("is said in words, not as 0 %, before any round counts", async () => {
    dashboard.readVotingPerformance.mockResolvedValue(voted(0, 0));
    await openHome();
    expect(shown()).toBe("%|Voting Performance|No rounds counted yet");
    expect(ring()).toBeNull();
  });

  it("is not shown, without a Retry, when core cannot tell it", async () => {
    dashboard.readVotingPerformance.mockResolvedValue({ status: "unreadable", reason: "too-many-seats" });
    await openHome();
    expect(shown()).toBe("%|Voting Performance|Your voting performance could not load.");
    expect(inCard().queryByRole("button")).toBeNull();
  });
});

describe("the read", () => {
  it("shows no share while it runs, then the failure, which stays while it runs again", async () => {
    const calls = hold(dashboard.readVotingPerformance);
    await openHome();
    expect(shown()).toBe("%|Voting Performance");
    expect(ring()).toBeNull();
    await calls.answer(0, FAILED);
    expect(shown()).toBe("%|Voting Performance|Your voting performance could not load.");
    const retry = inCard().getByRole("button", { name: "Retry voting performance" });
    retry.focus();
    fireEvent.click(retry);
    await pass(0);
    expect(shown()).toBe("%|Voting Performance|Your voting performance could not load.");
    expect(document.activeElement).toBe(retry);
    expect(isBusy(retry)).toBe(true);
    await calls.answer(1, voted(50));
    expect(shown()).toBe("%|Voting Performance|50|%|Rounds coherent");
  });
});
