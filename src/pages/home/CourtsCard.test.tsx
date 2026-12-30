import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ApyUnavailableReason } from "../../core/index.ts";
import { hold, pass } from "../../test/case/caseWorld.ts";
import { core } from "../../test/courts/coreMocks.ts";
import { amount, loaded, policyUri } from "../../test/courts/courtWorld.ts";
import { readApy } from "../../test/home/homeMocks.ts";
import { apy, card, homePerTest, openHome, text } from "../../test/home/homeWorld.tsx";
import { urlOf } from "../../test/routing/renderRouting.tsx";
import { isBusy } from "../../test/ui/loadingButtons.ts";
import { TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";

vi.mock("../../core/index.ts", async (importOriginal) =>
  (await import("../../test/home/homeMocks.ts")).mockedHomeCore(await importOriginal<object>()),
);

const world = homePerTest();

const ME = TEST_ACCOUNT.toLowerCase();
const HEAD = "2|Courts|2|8.86% APY";
const shown = () => text("Courts");
const inCard = () => within(card("Courts"));
const retry = (name: string) => inCard().getByRole("button", { name });
const press = async (name: string) => {
  fireEvent.click(retry(name));
  await pass(0);
};
const links = () =>
  inCard()
    .queryAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
const chainOf = (chainId: number) => {
  const chain = world().chains[chainId];
  if (chain === undefined) throw new Error("No such chain in the world");
  return chain;
};
/** The juror's courts on Mainnet become these. */
const holds = (...courtIds: bigint[]) => {
  const juror = chainOf(1).jurors.get(ME);
  if (juror !== undefined) chainOf(1).jurors.set(ME, { ...juror, courtIds });
};

describe("the rows", () => {
  it.each([
    [
      1,
      "Token Listing|66,719|PNK|Corte General en Español|71,000|PNK",
      [
        ["Token Listing", "/1/courts/join?court=3"],
        ["Corte General en Español", "/1/courts/join?court=2"],
      ],
    ],
    [
      100,
      "Gnosis Curation|1,000|stPNK|Gnosis General|500|stPNK",
      [
        ["Gnosis Curation", "/100/courts/join?court=1"],
        ["Gnosis General", "/100/courts/join?court=0"],
      ],
    ],
  ] as const)(
    "on chain %i are the juror's courts with their whole stake and its unit, each opening its court",
    async (chainId, rows, courts) => {
      const view = await openHome({ chainId });
      expect(shown()).toBe(`${HEAD}|${rows}`);
      expect(links()).toEqual(courts);
      fireEvent.click(inCard().getByRole("link", { name: courts[0][0] }));
      await pass(0);
      expect(urlOf(view.current())).toBe(courts[0][1]);
    },
  );

  it("mark a stake that the contract does not apply yet, a queued exit's 0 too, until it does", async () => {
    chainOf(1).stakes.set(`${ME} 3`, 0n);
    chainOf(1).applied.set(`${ME} 3`, amount("66719.9"));
    chainOf(1).applied.set(`${ME} 2`, amount("50000"));
    await openHome();
    expect(shown()).toBe(`${HEAD}|Token Listing|0|PNK|Queued|Corte General en Español|71,000|PNK|Queued`);
    chainOf(1).applied.set(`${ME} 2`, amount("71000"));
    holds(2n);
    await pass(60_000);
    expect(shown()).toBe("1|Courts|1|8.86% APY|Corte General en Español|71,000|PNK");
  });

  it("keep two courts with one name apart", async () => {
    const warned = vi.spyOn(console, "error");
    world().policies.set(policyUri("m3"), loaded({ name: "Corte General en Español" }));
    await openHome();
    expect(shown()).toBe(`${HEAD}|Corte General en Español|66,719|PNK|Corte General en Español|71,000|PNK`);
    expect(warned).not.toHaveBeenCalled();
  });

  it("are none for a juror without a stake, said in words", async () => {
    holds();
    await openHome();
    expect(shown()).toBe("0|Courts|0|8.86% APY|You are not staked in any courts.");
  });
});

describe("the list's read", () => {
  it("shows two rows' places while it runs, also after a failure, never that there is none", async () => {
    const calls = hold(core.readJurorCourts);
    await openHome();
    const places = () => card("Courts").querySelectorAll(".divide-y > div").length;
    expect(shown()).toBe("Courts|8.86% APY");
    expect(places()).toBe(2);
    await calls.answer(0, new Error("down"));
    expect(shown()).toBe("Courts|8.86% APY|Your courts could not load.");
    await press("Retry courts");
    expect(calls.count()).toBe(2);
    expect(shown()).toBe("Courts|8.86% APY");
    expect(places()).toBe(2);
    await calls.answer(1, chainOf(1).jurors.get(ME));
    expect(shown()).toBe(`${HEAD}|Token Listing|66,719|PNK|Corte General en Español|71,000|PNK`);
  });
});

describe("a court's stake", () => {
  it("shows nothing of its own while it loads, and a Retry when it did not load, beside whole rows", async () => {
    const calls = hold(core.readCourtCardStake);
    await openHome();
    expect(shown()).toBe(`${HEAD}|Token Listing|Corte General en Español`);
    await calls.answer(1, { view: amount("71000"), applied: amount("71000"), phase: 0 });
    await calls.answer(0, new Error("down"));
    expect(shown()).toBe(`${HEAD}|Token Listing|Not loaded|Corte General en Español|71,000|PNK`);
    expect(inCard().getByRole("alert").textContent).toBe("Stake not loaded");
    expect(retry("Retry the stake in Token Listing").closest("a")).toBeNull();
    await press("Retry the stake in Token Listing");
    expect(calls.count()).toBe(3);
    await calls.answer(2, { view: amount("5.9"), applied: amount("5.9"), phase: 0 });
    expect(shown()).toBe(`${HEAD}|Token Listing|5|PNK|Corte General en Español|71,000|PNK`);
  });
});

describe("the courts' names", () => {
  it("show nothing of their own while they load, and the courts' numbers with one Retry when they did not", async () => {
    const calls = hold(core.loadPolicy);
    await openHome();
    expect(shown()).toBe(`${HEAD}|66,719|PNK|71,000|PNK`);
    await calls.answer(0, new Error("down"));
    await calls.answer(1, new Error("down"));
    expect(shown()).toBe(`${HEAD}|Court #3|66,719|PNK|Court #2|71,000|PNK|Some court names could not load.`);
    expect(links().map(([name]) => name)).toEqual(["Court #3", "Court #2"]);
    await press("Retry court names");
    expect(calls.count()).toBe(4);
    await calls.answer(2, loaded({ name: "First" }));
    await calls.answer(3, loaded({ name: "Second" }));
    expect(shown()).toBe(`${HEAD}|First|66,719|PNK|Second|71,000|PNK`);
  });
});

describe("the APY", () => {
  it("is explained by its button", async () => {
    await openHome();
    await press("About the APY");
    expect(shown()).toContain("8.86% APY|The current rate. Subject to change depending on total staked amount.|");
  });

  it.each<ApyUnavailableReason>(["unsupported-chain", "no-month-file", "low-total-staked", "out-of-range"])(
    "is said to be unavailable for %s, without a Retry",
    async (reason) => {
      readApy.mockResolvedValue({ status: "unavailable", chainId: 1, reason });
      await openHome();
      expect(shown()).toMatch(/^2\|Courts\|2\|APY unavailable\|/);
      expect(inCard().queryByRole("button")).toBeNull();
    },
  );

  it("shows nothing while it loads, then that it did not, which stays while it is read again", async () => {
    const calls = hold(readApy);
    await openHome();
    expect(shown()).toMatch(/^2\|Courts\|2\|Token/);
    await calls.answer(0, { status: "unavailable", chainId: 1, reason: "read-failed" });
    expect(shown()).toMatch(/^2\|Courts\|2\|APY not loaded\|Token/);
    await press("Retry the APY");
    expect(isBusy(retry("Retry the APY"))).toBe(true);
    await calls.answer(1, apy(0));
    expect(shown()).toMatch(/^2\|Courts\|2\|0\.00% APY\|Token/);
  });
});
