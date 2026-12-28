import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad } from "../../core/index.ts";
import { ARBITRABLE, courtAnswers } from "../../core/testing/dashboard-fixture.ts";
import { calldata, words, type Answer } from "../../core/testing/rpc-fixture.ts";
import { calls, LENGTHS, loaded, MINUTE, OPENED, pass, PERIOD_START, world } from "../../test/case/caseWorld.ts";
import { BINDING, ruled, voted } from "../../test/case/decidedCase.ts";
import { courts, openCase, serve } from "../../test/case/openCase.tsx";
import { deferred } from "../../test/deferred.ts";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>(),
  /** Made-up code of a contract that gives the losing side the share it names. */
  shareCode: "0x6001",
}));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../core/appeal-families.ts", async (importOriginal) => {
  const { keccak256 } = await import("viem");
  const code = { [keccak256(core.shareCode as `0x${string}`)]: "disputeResolver" };
  return {
    ...(await importOriginal<typeof import("../../core/appeal-families.ts")>()),
    RECOGNISED_CODE: { 1: { code, cloneTargets: {}, proxies: {} } },
  };
});
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

const SHARE = "loserAppealPeriodMultiplier()";
const LINE = "Losing side appeal deadline: ";
const UNTIL = " The winning side has until the period ends.";
const LESS_TIME = "The losing side may have less time to fund an appeal than the full period.";

const share = (basisPoints: bigint): Answer => ({
  chainId: 1,
  to: ARBITRABLE,
  data: calldata(SHARE),
  result: words(basisPoints),
});

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
  serve();
  core.loadCaseFile.mockReset().mockResolvedValue(loaded({ binding: BINDING }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A case whose contract gives the losing side half of the appeal period, 4 hours long and begun 10 minutes ago. */
function sharing(answers = ruled(1n), basisPoints = 5_000n) {
  const w = world([...courts(), ...answers, share(basisPoints)]);
  w.node.code = core.shareCode;
  return w;
}
const appeal = () => document.querySelector('ol > li[aria-current="step"]');
/** What the running period says under its time, once. */
function line() {
  const face = appeal()?.cloneNode(true) as Element | undefined;
  for (const each of face?.querySelectorAll(".sr-only") ?? []) each.remove();
  return face?.textContent?.replace(/^.*?m(?=\D)/, "");
}
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0);
};

describe("the losing side's time to fund an appeal", () => {
  it("is a skeleton while it is read, then counts down without a wallet, and is concluded at its end", async () => {
    const w = sharing();
    const held = deferred<undefined>();
    w.node.before = (request) => (calls(SHARE, request) ? held.promise : undefined);
    await openCase(w);
    expect(screen.getByText("Connect your wallet")).toBeTruthy();
    expect(appeal()?.textContent).toBe("4 Appeal00d 03h 49m");
    expect(appeal()?.querySelector(".animate-pulse")).not.toBeNull();
    held.resolve(undefined);
    await pass(0);
    expect(appeal()?.textContent).toBe(`4 Appeal00d 03h 49m${LINE}00d 01h 49m.${UNTIL}`);
    await pass(30 * MINUTE);
    expect(appeal()?.textContent).toBe(`4 Appeal00d 03h 19m${LINE}00d 01h 19m.${UNTIL}`);
    await pass(80 * MINUTE);
    expect(appeal()?.textContent).toBe(`4 Appeal00d 01h 59m${LINE}concluded.${UNTIL}`);
  });

  it("is gone when the period's time is over", async () => {
    await openCase(sharing());
    await pass((PERIOD_START + LENGTHS[3]) * 1000 - Date.now());
    expect(appeal()?.textContent).toBe("4 AppealWaiting for the next period");
  });

  it("follows the share of the contract, read each minute, and stays when a later read fails", async () => {
    const w = sharing();
    await openCase(w);
    w.set(courts(), ruled(1n), [share(7_500n)]);
    await pass(MINUTE);
    expect(line()).toBe(`${LINE}00d 02h 48m.${UNTIL}`);
    w.node.before = (request) => {
      if (calls(SHARE, request)) throw new Error("down");
    };
    await pass(MINUTE + 10_000);
    expect(document.body.textContent).toContain("This page could not refresh. What you see may be out of date.");
    expect(line()).toBe(`${LINE}00d 02h 47m.${UNTIL}`);
  });

  it("may be less for a contract the app does not know, without Retry", async () => {
    await openCase(world([...courts(), ...ruled(1n)]));
    expect(line()).toBe(LESS_TIME);
    expect(appeal()?.querySelector("button")).toBeNull();
  });

  it("may be less when the share could not be read, until Retry", async () => {
    const w = sharing();
    w.node.before = (request) => {
      if (calls(SHARE, request)) throw new Error("down");
    };
    await openCase(w);
    await pass(10_000);
    expect(line()).toBe(LESS_TIME);
    expect(appeal()?.querySelector("[role=alert]")?.textContent).toBe(LESS_TIME);
    w.node.before = undefined;
    await press("Retry losing side appeal deadline");
    expect(line()).toBe(`${LINE}00d 01h 49m.${UNTIL}`);
  });

  it("stands in a face of the full width on a phone, in a court with the Commit period and in one without", async () => {
    const wide = () =>
      [...document.querySelectorAll("ol > li")].map((step) => step.classList.contains("col-span-full"));
    // The two faces of a pair are equally wide when the running one is not among them.
    const halves = () => document.querySelector("ol")?.classList.contains("grid-cols-2");
    await openCase(sharing());
    expect(wide()).toEqual([true, false, false, true]);
    expect(halves()).toBe(true);
    document.body.replaceChildren();
    const open = ruled(1n, { subcourtID: 0n, rounds: [voted(1n, 1n)] });
    await openCase(sharing([...open, ...courtAnswers(1, 0n, false, LENGTHS)]));
    expect(wide()).toEqual([false, false, true]);
    expect(halves()).toBe(true);
  });
});
