import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hold, pass } from "../../test/case/caseWorld.ts";
import { amount } from "../../test/courts/courtWorld.ts";
import { card, dashboard, FAILED, homePerTest, openHome, rewards, text } from "../../test/home/homeWorld.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

homePerTest();

const shown = () => text("Coherence Rewards");

describe("the totals", () => {
  it.each<[string, 1 | 100, string, string, string]>([
    ["what the juror earned", 1, "1.23456", "45678.9", "1.235|ETH|Total|45,678|PNK"],
    ["the units of Gnosis", 100, "48", "2200", "48.00|xDAI|Total|2,200|stPNK"],
    ["a loss", 1, "0.0049", "-1333.9", "0.005|ETH|Total|-1,333|PNK"],
    ["zeros for a juror without a reward", 1, "0", "0", "0.000|ETH|Total|0|PNK"],
  ])("are %s", async (_name, chainId, coin, token, all) => {
    dashboard.readRewards.mockResolvedValue(rewards(amount(coin), amount(token)));
    await openHome({ chainId });
    expect(shown()).toBe(`Coherence Rewards|Total|${all}`);
  });
});

it("moves a total that does not fit beside the other under it, so none loses a digit or its unit", async () => {
  await openHome();
  const totals = card("Coherence Rewards").querySelector("dl");
  expect(totals?.classList).toContain("flex-wrap");
  for (const total of totals?.children ?? []) expect(total.classList).toContain("min-w-max");
});

describe("the read", () => {
  it("shows no figure while it runs, then the failure, which stays while it runs again", async () => {
    const calls = hold(dashboard.readRewards);
    await openHome();
    expect(shown()).toBe("Coherence Rewards|Total|Total");
    await calls.answer(0, FAILED);
    expect(shown()).toBe("Coherence Rewards|Your rewards could not load.");
    const retry = within(card("Coherence Rewards")).getByRole("button", { name: "Retry rewards" });
    retry.focus();
    fireEvent.click(retry);
    await pass(0);
    expect(shown()).toBe("Coherence Rewards|Your rewards could not load.");
    expect(document.activeElement).toBe(retry);
    expect(isBusy(retry)).toBe(true);
    await calls.answer(1, rewards(1n, amount("7")));
    expect(shown()).toBe("Coherence Rewards|Total|0.000|ETH|Total|7|PNK");
  });
});
