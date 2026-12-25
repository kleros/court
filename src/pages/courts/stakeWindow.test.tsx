import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import type { StakingRead, StakingReadResult } from "../../core/index.ts";
import { addresses, calldata, words } from "../../core/testing/rpc-fixture.ts";
import {
  E18,
  JUROR,
  setStakeData,
  stakeSetLog,
  stakingSpec,
  type StakingSpec,
} from "../../core/testing/staking-fixture.ts";
import { rejection } from "../../core/testing/vote-fixture.ts";
import type { SendSubject } from "../../data/index.ts";
import { queryKey } from "../../data/queryKeys.ts";
import { ToastHost } from "../../shell/ToastHost.tsx";
import { applies, mined, RECEIPT_BLOCK, sendCount, stakeServices, txHash } from "../../test/data/stakeServices.tsx";
import { pnk, rendered } from "../../test/stake/amounts.ts";
import { AMOUNT_RULE_CASES, MAX_CASE, type AmountRuleCase } from "../../test/stake/amountRuleCases.ts";
import {
  colourClasses,
  expectStockWarningNote,
  inheritedToneText,
  nearestInk,
  receiptAround,
  stockColours,
} from "../../test/ui/libraryLook.tsx";
import { hideLoadingText, isBusy, textHidden, withText } from "../../test/ui/loadingButtons.ts";
import { stubOfflineFetch } from "../../test/wallet/appKitEnvironment.ts";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet } from "../../test/wallet/testWallet.ts";
import { InfoCard } from "../../ui/index.ts";
import { useNetworkSwitch, type SwitchResult } from "../../wallet/index.ts";
import { CourtStakeWindow } from "./stakeWindow.tsx";

const reads = vi.hoisted(() => ({
  /** Court 7's policy: its name, no name, a broken file, a failing download, one that never ends, or one held. */
  policy: { name: "Humanity Court" } as
    { name: string } | "nameless" | "broken" | "failing" | "pending" | Promise<{ name: string }>,
  contract: false,
  /** A staking read the test answers itself, once. */
  heldStaking: undefined as Promise<StakingReadResult> | undefined,
}));

vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  return {
    ...original,
    readPolicyUri: (_config: unknown, _chainId: number, court: bigint) =>
      Promise.resolve(`/ipfs/Qm${court.toString().padEnd(44, "p")}/policy.json`),
    // Court 8 is the Oracle Court; court 7's policy is the test's.
    loadPolicy: (_config: unknown, uri: string) => {
      if (uri.startsWith("/ipfs/Qm8")) return Promise.resolve({ policy: { name: "Oracle Court" }, problems: [] });
      const { policy } = reads;
      if (policy === "pending") return new Promise(() => undefined);
      if (policy instanceof Promise) return policy.then((named) => ({ policy: named, problems: [] }));
      if (policy === "failing") return Promise.reject(new Error("download failed"));
      if (policy === "broken") return Promise.resolve({ policy: "x", problems: [{ problem: "not an object" }] });
      return Promise.resolve({ policy: policy === "nameless" ? {} : policy, problems: [] });
    },
    isContractWallet: () => Promise.resolve(reads.contract),
    readStaking: (...args: Parameters<typeof original.readStaking>) => {
      const held = reads.heldStaking;
      reads.heldStaking = undefined;
      return held ?? original.readStaking(...args);
    },
  };
});

const COURT = 7n;
const FOUR_COURTS: [bigint, bigint][] = [1n, 2n, 3n, 4n].map((court) => [court, pnk(2_000n)]);
const THREE_COURTS: [bigint, bigint][] = [1n, 2n, 3n].map((court) => [court, pnk(2_000n)]);
const QUEUE_UNKNOWN_WORDS =
  "The queue holds too many requests for the app to check, so it cannot tell what happens to your requests when the queue runs.";

/** The spec with one request of the juror's queued: `value` for `court`. */
function queuedRequest(spec: StakingSpec, court: bigint, value: bigint): StakingSpec {
  spec.last = 1091n;
  spec.queue = [[1091n, JUROR, court, value]];
  return spec;
}

/** The spec with more pending requests than the read scans, so the juror's own are not known. */
function unscanned(spec: StakingSpec): StakingSpec {
  spec.next = 1n;
  spec.last = 5_000n;
  return spec;
}

const EIGHT: [bigint, bigint] = [8n, pnk(3_000n)];
/**
 * Court 7 at `applied` now and at `view` once the juror's one queued request for it (value `view`) runs, beside 3,000
 * applied in court 8; min 3,000; 500,000 PNK in the wallet.
 */
function queuedHere(applied: bigint, view: bigint, phase = 0): StakingSpec {
  const spec = stakingSpec(1, applied === 0n ? [EIGHT] : [[COURT, applied], EIGHT], {
    courts: [COURT],
    minStake: pnk(3_000n),
    balance: pnk(500_000n),
    phase,
  });
  spec.viewSlots = view === 0n ? [9n, 0n, 0n, 0n] : [COURT + 1n, 9n, 0n, 0n];
  spec.viewStakes = [[COURT, view], EIGHT];
  spec.viewStaked = view + EIGHT[1];
  return queuedRequest(spec, COURT, view);
}
const KL = addresses[1].klerosLiquid;
/** The world for the rule's cases: 5,000 staked here over a 1,000 min, 100,000 free, so every case that sends can. */
const BASE = pnk(5_000n);

type Setup = ReturnType<typeof stakeServices>;

beforeEach(() => {
  vi.useRealTimers();
  reads.policy = { name: "Humanity Court" };
  reads.contract = false;
  reads.heldStaking = undefined;
});

/** The window on a court (default 7) for the services' chain and juror, as its opener renders it. */
function open(
  t: Setup,
  options: {
    switchTo?: (chainId: number) => Promise<SwitchResult>;
    switching?: boolean;
    host?: boolean;
    court?: bigint;
  } = {},
) {
  const onClose = vi.fn();
  const switchTo = vi.fn(options.switchTo ?? (() => Promise.resolve<SwitchResult>({ ok: true })));
  const view = render(
    <>
      {options.host === true ? <ToastHost /> : null}
      <CourtStakeWindow
        bound={{ chainId: t.chain.spec.chainId, account: JUROR, court: options.court ?? COURT }}
        onClose={onClose}
        switching={options.switching ?? false}
        switchTo={switchTo}
      />
    </>,
    { wrapper: t.Wrapper },
  );
  return { ...view, onClose };
}

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /PNK$/ });
const stake = () => screen.getByRole("button", { name: /^(Stake|Unstake)\b/ });
const sends = (t: Setup) => sendCount(t.log);
/** The stake line as read: the arrow is hidden and "becomes" is for assistive tech, so it shows as "->". */
const readback = () => screen.getByText(/^Your stake here:/).textContent?.replace("→becomes", "->");

/** Waits for the window's first fresh figures, with the field filled. */
async function ready() {
  await screen.findByRole("textbox", { name: /PNK$/ });
  await waitFor(() => {
    expect(screen.queryByText("Checking the latest figures...")).toBeNull();
  });
}

/** Puts the case's text in the field the way the case says, from the text the case starts from. */
async function enter(
  user: ReturnType<typeof userEvent.setup>,
  each: Pick<AmountRuleCase, "input" | "how" | "before">,
  paste: boolean,
) {
  await user.clear(field());
  if (each.before !== undefined) await user.type(field(), each.before);
  if (each.how === "clear") {
    await user.clear(field());
    return;
  }
  if (each.before !== undefined) await user.clear(field());
  if (paste) {
    await user.click(field());
    await user.paste(each.input);
  } else await user.type(field(), each.input);
}

/** The wallet keeps every transaction request open and records it. */
function holdingSends(requests: { readonly data: string }[]) {
  return {
    send: (request: { readonly data: string }) => {
      requests.push(request);
      return heldAnswer().promise;
    },
  };
}

/**
 * The refusal line is the app's own line, not a library part: its words and its mark are each in the Warning colour
 * by their own nearest colour class, so neither is set apart from the line's colour.
 */
function expectRefusalInWarning(words: Element) {
  const line = words.closest('[role="alert"]') as Element;
  const mark = line.querySelector("svg");
  expect(mark, "the refusal's mark").not.toBeNull();
  expect(nearestInk(words, line), "the refusal's words").toEqual(["text-klerosUIComponentsWarning"]);
  expect(nearestInk(mark as Element, line), "the refusal's mark").toEqual(["text-klerosUIComponentsWarning"]);
}

/** The window shows a changed or blocked result: its receipt under the court's label, and no base line. */
async function expectCheckRefused() {
  expect(await screen.findByText("Humanity Court on Ethereum Mainnet")).toBeDefined();
  expect(screen.getByText("Something changed since you opened this, so nothing was sent.")).toBeDefined();
  expect(screen.getByText("Review what the window shows now.")).toBeDefined();
  expect(screen.queryByText("Your stake changed. Check the amount and press again.")).toBeNull();
}

/**
 * After a refused press, with an amount Stake can send: once the figures are fresh, only the hold keeps Stake off, so
 * a press sends nothing; after the hold one press sends.
 */
async function sendsOnlyAfterHold(t: Setup, user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => {
    expect(screen.queryByText("Checking the latest figures...")).toBeNull();
  });
  expect(stake()).toHaveProperty("disabled", true);
  await user.click(stake());
  expect(sends(t)).toBe(0);
  await waitFor(
    () => {
      expect(stake()).toHaveProperty("disabled", false);
    },
    { timeout: 3_000 },
  );
  expect(sends(t)).toBe(0);
  await user.click(stake());
  await waitFor(() => {
    expect(sends(t)).toBe(1);
  });
}

/** Opens the window on `spec`, waits for its figures, and types `text`. */
async function typed(spec: StakingSpec, text: string, requests: { readonly data: string }[] = []) {
  const t = stakeServices(spec, holdingSends(requests));
  open(t);
  await ready();
  const user = userEvent.setup();
  await user.clear(field());
  await user.type(field(), text);
  return { t, user };
}

describe("the stake window's field, through every case of the amount rule", () => {
  // The rule accepts a change of 0, and the window keeps Stake off for it: its press would set the stake to itself.
  const modes = AMOUNT_RULE_CASES.flatMap((each) =>
    (each.how === "clear" ? [false] : [false, true]).flatMap((paste) =>
      (["click", "Enter"] as const).map((press) => ({
        ...each,
        verdict: each.changeWei === 0n ? ("off" as const) : each.verdict,
        paste,
        press,
      })),
    ),
  );

  it.each(modes)("$id ($input): $verdict, pasted: $paste, by $press", async (each) => {
    const requests: { readonly data: string }[] = [];
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends(requests));
    open(t);
    await ready();
    const user = userEvent.setup();
    await enter(user, each, each.paste);
    if (each.press === "click") await user.click(stake());
    else await user.type(field(), "{Enter}");
    expect(field().value).toBe(each.input);
    if (each.verdict === "send") {
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      expect(requests[0]?.data).toBe(setStakeData(COURT, BASE + (each.changeWei ?? 0n)));
    } else {
      await act(() => Promise.resolve());
      expect(sends(t)).toBe(0);
      expect(stake()).toHaveProperty("disabled", true);
      expect(stake().textContent).toBe("Stake");
      if (each.message !== "none") expect(screen.getByText(each.message)).toBeDefined();
      if (each.verdict === "off") expect(readback()).toBe(rendered("Your stake here: 5,000 -> 5,000 PNK"));
    }
  });

  it("takes the full keyboard: the field asks for no keypad", async () => {
    open(stakeServices(stakingSpec(1, [[COURT, BASE]])));
    await ready();
    expect(field().hasAttribute("inputmode")).toBe(false);
  });

  it("sends the largest change the rule accepts on a stake of 0", async () => {
    const requests: { readonly data: string }[] = [];
    const spec = stakingSpec(1, [], { courts: [COURT], minStake: 0n });
    spec.balance = MAX_CASE.changeWei ?? 0n;
    const t = stakeServices(spec, holdingSends(requests));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), MAX_CASE.input);
    await user.click(stake());
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, MAX_CASE.changeWei ?? 0n));
  });

  it("keeps the text through blur and idle, and judges the messages' token on Gnosis", async () => {
    const t = stakeServices(stakingSpec(100, [[COURT, BASE]]));
    open(t);
    await ready();
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "stPNK" });
    // The field's own timers run on the test's clock as well as the real one: idle well past the 3 s after which a
    // reformatting field would rewrite its text.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      const idle = userEvent.setup();
      await idle.clear(input);
      await idle.type(input, "1.500");
      await idle.tab();
      expect(input.value).toBe("1.500");
      await act(() => vi.advanceTimersByTimeAsync(10_000));
    } finally {
      vi.useRealTimers();
    }
    expect(input.value).toBe("1.500");
    expect(screen.getByText("1.500 can mean 1.5 or 1500 stPNK. Type 1.5 or 1500.")).toBeDefined();
    const user = userEvent.setup();
    await user.clear(input);
    await user.type(input, "1500");
    expect(screen.getByRole("button", { name: "Stake 1,500\u00A0stPNK" })).toBeDefined();
  });
});

describe("the stake window's figures and prefill", () => {
  it("loads with no field, fills once from the first figures, and a refresh never moves the text", async () => {
    let answer!: (result: StakingReadResult) => void;
    reads.heldStaking = new Promise((resolve) => {
      answer = resolve;
    });
    const spec = stakingSpec(1, [[COURT, BASE]]);
    const t = stakeServices(spec);
    open(t);
    await waitFor(() => {
      expect(reads.heldStaking).toBeUndefined();
    });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(stake()).toHaveProperty("disabled", true);
    const first = await import("../../core/index.ts").then((core) => core.readStaking(t.config, 1, JUROR, COURT));
    await act(async () => {
      answer(first);
      await Promise.resolve();
    });
    // 100,000 free: the recommendation is 98,000.
    await waitFor(() => {
      expect(field().value).toBe("98000");
    });
    spec.balance += pnk(50_000n);
    t.chain.refresh();
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      expect(screen.getByText("150,000")).toBeDefined();
    });
    expect(field().value).toBe("98000");
  });

  it("opens empty with no PNK free: placeholder 0, Stake disabled, nothing sent by a press or Enter", async () => {
    const spec = stakingSpec(1, [[COURT, BASE]]);
    spec.balance = BASE;
    const t = stakeServices(spec);
    open(t);
    await ready();
    expect(field().value).toBe("");
    expect(field().placeholder).toBe("0");
    expect(screen.getByText("Enter a negative value to unstake.")).toBeDefined();
    expect(screen.getByText("(PNK in your wallet - PNK already staked)")).toBeDefined();
    const user = userEvent.setup();
    await user.click(stake());
    await user.type(field(), "{Enter}");
    expect(sends(t)).toBe(0);
    await user.click(field());
    await user.keyboard("{Home}1.500");
    expect(screen.getByText("1.500 can mean 1.5 or 1500 PNK. Type 1.5 or 1500.")).toBeDefined();
    expect(stake().textContent).toBe("Stake");
    expect(sends(t)).toBe(0);
  });

  it("prefills what is available below the min, with the stake line and the min message alone", async () => {
    const spec = stakingSpec(1, [], { courts: [COURT], minStake: pnk(4_000n) });
    spec.balance = pnk(1_000n);
    const t = stakeServices(spec);
    open(t);
    await ready();
    expect(field().value).toBe("1000");
    expect(readback()).toBe(rendered("Your stake here: 0 -> 1,000 PNK"));
    expect(screen.getByText("Below the min stake (4,000 PNK).")).toBeDefined();
    expect(stake().textContent).toBe("Stake");
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("keeps the stake line's new stake with its unit: a no-break space between them, never a plain one", async () => {
    const spec = stakingSpec(1, [], { courts: [COURT], minStake: pnk(4_000n) });
    spec.balance = pnk(1_000n);
    open(stakeServices(spec));
    await ready();
    const line = readback() ?? "";
    expect(line).toMatch(/\d\u00A0PNK$/);
    expect(line).not.toMatch(/\d PNK/);
  });

  it("shows an exact decrease below the min with Unstake All named, and a typed 0 under a raised min", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, pnk(67_637n, (E18 * 3n) / 4n)]], { minStake: pnk(4_000n) }));
    const first = open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "-64000");
    expect(readback()).toBe(rendered("Your stake here: 67,637.75 -> 3,637.75 PNK"));
    expect(screen.getByText("Below the min stake (4,000 PNK). To leave this court, use Unstake All.")).toBeDefined();
    await user.clear(field());
    await user.type(field(), "-500");
    expect(readback()).toBe(rendered("Your stake here: 67,637.75 -> 67,137.75 PNK"));
    expect(screen.getByRole("button", { name: "Unstake 500\u00A0PNK" })).toBeDefined();
    await user.clear(field());
    await user.type(field(), "1500.125");
    expect(screen.getByRole("button", { name: "Stake 1,500.125\u00A0PNK" })).toBeDefined();
    expect(readback()).toBe(rendered("Your stake here: 67,637.75 -> 69,137.875 PNK"));

    first.unmount();
    open(stakeServices(stakingSpec(1, [[COURT, pnk(3_000n)]], { minStake: pnk(4_000n) })));
    await ready();
    await user.clear(field());
    await user.type(field(), "0");
    expect(readback()).toBe(rendered("Your stake here: 3,000 -> 3,000 PNK"));
    expect(screen.getByText("Below the min stake (4,000 PNK).")).toBeDefined();
    expect(stake().textContent).toBe("Stake");
  });

  it("shows the Tip above the recommendation and within what is available, and closes it", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    open(t);
    await ready();
    expect(screen.queryByText("Tip")).toBeNull();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "98000.5");
    expect(screen.getByText("Tip")).toBeDefined();
    expect(screen.getByText("2,000 unstaked PNK")).toBeDefined();
    const tip = screen.getByText("Tip").closest<HTMLElement>('[role="note"]');
    await user.click(within(tip as HTMLElement).getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Tip")).toBeNull();
  });

  it("uses Court #7 for a nameless policy and keeps Stake enabled", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    reads.policy = "nameless";
    render(
      <CourtStakeWindow
        bound={{ chainId: 1, account: JUROR, court: COURT }}
        onClose={vi.fn()}
        switching={false}
        switchTo={vi.fn()}
      />,
      { wrapper: t.Wrapper },
    );
    await ready();
    expect(await screen.findByRole("heading", { name: "Stake PNK in Court #7" })).toBeDefined();
    expect(stake()).toHaveProperty("disabled", false);
  });

  it("shows three failed figures and no field when the first read fails", async () => {
    reads.heldStaking = Promise.resolve({ ok: false, error: "read-failed" } as StakingReadResult);
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    open(t);
    expect(await screen.findAllByText("PNK not loaded")).toHaveLength(3);
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContain(
      "This court's stake could not be checked.",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("outside the staking phase, warns a juror in 4 courts once, in one card that says the queue can drop the request, and Stake usable", async () => {
    const t = stakeServices(stakingSpec(1, FOUR_COURTS, { phase: 1, courts: [COURT] }));
    open(t);
    await ready();
    const card = screen.getByText(
      "Staking is paused, so this request waits in a queue. A juror can join at most 4 courts. If you are in 4 other courts when the queue reaches this request, it is dropped and the gas is lost.",
    );
    expectStockWarningNote(card);
    expect(screen.getAllByRole("note")).toHaveLength(1);
    expect(stake()).toHaveProperty("disabled", false);
  });

  it.each([
    [
      "in 4 courts with a queued exit that runs first",
      () => queuedRequest(stakingSpec(1, FOUR_COURTS, { phase: 1, courts: [COURT] }), 1n, 0n),
      "Staking is paused, so this request waits in a queue. A juror can join at most 4 courts. Your queued request to leave a court runs first, so this request applies if it is still valid then.",
      "warning",
    ],
    [
      "in 4 courts with the queue not scanned",
      () => unscanned(stakingSpec(1, FOUR_COURTS, { phase: 1, courts: [COURT] })),
      "Staking is paused, so this request waits in a queue. A juror can join at most 4 courts. If you are in 4 other courts when the queue reaches this request, it is dropped and the gas is lost.",
      "warning",
    ],
    [
      // 8,000 staked over a 6,500 balance: after the exit the total would be 7,000.
      "in 4 courts with a queued exit and a balance too low",
      () => queuedRequest(stakingSpec(1, FOUR_COURTS, { phase: 1, courts: [COURT], balance: pnk(6_500n) }), 1n, 0n),
      "Staking is paused, so this request waits in a queue. Your PNK balance is lower than your total stake would be. If that is still so when the queue reaches this request, it is dropped and the gas is lost.",
      "warning",
    ],
    [
      "in 3 courts with a queued request for a 4th",
      () => queuedRequest(stakingSpec(1, THREE_COURTS, { phase: 1, courts: [4n, COURT] }), 4n, pnk(2_000n)),
      "Staking is paused, so this request waits in a queue. A juror can join at most 4 courts. If you are in 4 other courts when the queue reaches this request, it is dropped and the gas is lost.",
      "warning",
    ],
    [
      "in 3 courts with the queue not scanned",
      () => unscanned(stakingSpec(1, THREE_COURTS, { phase: 1, courts: [COURT] })),
      "Staking is paused, so this request waits in a queue. It applies when the queue runs, if it is still valid then.",
      "info",
    ],
  ] as const)(
    "outside the staking phase, shows one forecast card by what the queue would do: %s",
    async (name, spec, forecast, tone) => {
      open(stakeServices(spec()));
      await ready();
      const user = userEvent.setup();
      await user.clear(field());
      await user.type(field(), "1000");
      const card = await screen.findByText(forecast);
      if (tone === "warning") expectStockWarningNote(card);
      else
        expect(colourClasses(card.closest('[role="note"]') as Element)).toEqual(
          stockColours(<InfoCard>words</InfoCard>),
        );
      expect(screen.getAllByText(/^Staking is paused, so this request waits in a queue\./)).toHaveLength(1);
      const unknown = screen.queryByText(QUEUE_UNKNOWN_WORDS);
      if (name.endsWith("not scanned")) {
        // The unscanned queue is its own card, never a paragraph of the forecast's.
        expectStockWarningNote(unknown as HTMLElement);
        expect(unknown?.closest('[role="note"]')).not.toBe(card.closest('[role="note"]'));
        expect(screen.getAllByRole("note")).toHaveLength(2);
      } else {
        expect(unknown).toBeNull();
        expect(screen.getAllByRole("note")).toHaveLength(1);
      }
      expect(screen.getByRole("button", { name: "Stake 1,000\u00A0PNK" })).toHaveProperty("disabled", false);
    },
  );

  it("outside the staking phase, warns that the queue would drop the request, with Stake usable", async () => {
    // A balance below the stake: an increase is sendable, and the queue drops it unless the balance grows first.
    const t = stakeServices(stakingSpec(1, [[COURT, pnk(80_000n)]], { phase: 1, balance: pnk(78_000n) }));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "1000");
    expectStockWarningNote(
      await screen.findByText(
        "Staking is paused, so this request waits in a queue. Your PNK balance is lower than your total stake would be. If that is still so when the queue reaches this request, it is dropped and the gas is lost.",
      ),
    );
    expect(screen.getByRole("button", { name: "Stake 1,000\u00A0PNK" })).toHaveProperty("disabled", false);
  });

  it("outside the staking phase, says a request for a court with room waits in the queue", async () => {
    const t = stakeServices(stakingSpec(1, THREE_COURTS, { phase: 2, courts: [COURT] }));
    open(t);
    await ready();
    expect(
      screen.getByText(
        "Staking is paused, so this request waits in a queue. It applies when the queue runs, if it is still valid then.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/A juror can join at most 4 courts/)).toBeNull();
  });

  it("names a contract wallet's reward coin", async () => {
    const t = stakeServices(stakingSpec(100, [[COURT, BASE]]));
    reads.contract = true;
    open(t);
    expect(
      await screen.findByText(
        "This is a contract wallet. Rewards in xDAI can fail to reach it, and the court then skips that payment.",
      ),
    ).toBeDefined();
    reads.contract = false;
  });
});

describe("the stake window's press-time check", () => {
  /** A field text the window never showed, put in the input with no input event, as a script could. */
  const write = (text: string) => {
    field().value = text;
  };
  const presses = {
    click: (user: ReturnType<typeof userEvent.setup>) => user.click(stake()),
    touch: (user: ReturnType<typeof userEvent.setup>) => user.pointer({ keys: "[TouchA]", target: stake() }),
    Enter: (user: ReturnType<typeof userEvent.setup>) => user.type(field(), "{Enter}", { skipClick: true }),
    Space: async (user: ReturnType<typeof userEvent.setup>) => {
      stake().focus();
      await user.keyboard(" ");
    },
    submit: () => {
      fireEvent.submit(field().form as HTMLFormElement);
      return Promise.resolve();
    },
  };

  it.each(Object.keys(presses) as (keyof typeof presses)[])(
    "refuses a text it did not show (%s), shows it with Stake disabled and plain through the hold, then sends it",
    async (how) => {
      const requests: { readonly data: string }[] = [];
      const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends(requests));
      open(t);
      await ready();
      const user = userEvent.setup();
      // Focus first: an input that re-renders on focus takes back React's text, as a browser undoes such a write.
      if (how === "Enter") act(() => field().focus());
      write("999");
      await presses[how](user);
      expect(sends(t)).toBe(0);
      expectRefusalInWarning(screen.getByText("Check the amount and press again."));
      expect(readback()).toBe(rendered("Your stake here: 5,000 -> 5,999 PNK"));
      // A disabled Stake names no change.
      expect(screen.getByRole("button", { name: "Stake" })).toHaveProperty("disabled", true);
      await waitFor(
        () => {
          expect(screen.getByRole("button", { name: "Stake 999\u00A0PNK" })).toHaveProperty("disabled", false);
        },
        { timeout: 2_000 },
      );
      await user.click(stake());
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      expect(requests[0]?.data).toBe(setStakeData(COURT, BASE + pnk(999n)));
    },
  );

  it("refuses a press with a composition open, and a double click after a refusal sends nothing", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
    open(t);
    await ready();
    const user = userEvent.setup();
    fireEvent.compositionStart(field());
    await user.click(stake());
    expect(screen.getByText("Check the amount and press again.")).toBeDefined();
    fireEvent.compositionEnd(field());
    write("1234");
    await user.dblClick(stake());
    expect(sends(t)).toBe(0);
  });

  it("sends nothing on a submit event sent straight to the form 900 ms into the hold, and once after it", async () => {
    const requests: { readonly data: string }[] = [];
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends(requests));
    open(t);
    await ready();
    const form = field().form as HTMLFormElement;
    // The hold's timer runs on the test's clock, so its length is measured exactly.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      write("999");
      fireEvent.submit(form);
      expect(screen.getByText("Check the amount and press again.")).toBeDefined();
      // The window now shows the text the input holds, with fresh figures: only the hold refuses these submits.
      expect(field().value).toBe("999");
      fireEvent.submit(form);
      await act(() => vi.advanceTimersByTimeAsync(900));
      expect(stake()).toHaveProperty("disabled", true);
      fireEvent.submit(form);
      await act(() => vi.advanceTimersByTimeAsync(99));
      expect(screen.queryByText("Checking the latest figures...")).toBeNull();
      expect(stake()).toHaveProperty("disabled", true);
      await act(() => vi.advanceTimersByTimeAsync(1));
    } finally {
      vi.useRealTimers();
    }
    expect(stake()).toHaveProperty("disabled", false);
    expect(sends(t)).toBe(0);
    fireEvent.submit(form);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, BASE + pnk(999n)));
  });

  it("clears the line on an edit and keeps Stake disabled through the hold", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
    open(t);
    await ready();
    const user = userEvent.setup();
    write("777");
    await user.click(stake());
    await user.type(field(), "1");
    expect(screen.queryByText("Check the amount and press again.")).toBeNull();
    expect(stake()).toHaveProperty("disabled", true);
    await user.click(stake());
    expect(sends(t)).toBe(0);
  });

  it("refuses a blocked text it did not show with the block's message alone", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
    open(t);
    await ready();
    const user = userEvent.setup();
    write("1,5");
    await user.click(stake());
    expect(sends(t)).toBe(0);
    expect(screen.queryByText("Check the amount and press again.")).toBeNull();
    expect(
      screen.getByText('Type the amount with one "." for decimals, and "-" in front to unstake, as in 1500.5.'),
    ).toBeDefined();
  });

  it.each([
    ["typing", async (user: ReturnType<typeof userEvent.setup>) => user.type(field(), "1500")],
    [
      "pasting",
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(field());
        await user.paste("1500");
      },
    ],
    [
      "Backspace, select-all and retyping",
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.type(field(), "15009{Backspace}");
        await user.tripleClick(field());
        await user.keyboard("1500");
      },
    ],
  ])("never refuses its own %s", async (_name, edit) => {
    const requests: { readonly data: string }[] = [];
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends(requests));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await edit(user);
    await user.click(screen.getByRole("button", { name: "Stake 1,500\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, BASE + pnk(1_500n)));
    expect(screen.queryByText("Check the amount and press again.")).toBeNull();
  });

  it("sends the untouched prefill once and shows wallet progress without the open-request notice", async () => {
    const requests: { readonly data: string }[] = [];
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends(requests));
    open(t);
    await ready();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, BASE + pnk(98_000n)));
    expect(screen.getByText("Waiting for your wallet. Answer or reject the request there.")).toBeDefined();
    expect(screen.queryByText("A request is still open in your wallet. Answer or reject it there.")).toBeNull();
    expect(stake().textContent).toContain("Stake");
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("refuses a press whose stake moved with one line and no result, then sends the change on the new stake", async () => {
    const requests: { readonly data: string }[] = [];
    const spec = stakingSpec(1, [[COURT, BASE]]);
    const t = stakeServices(spec, holdingSends(requests));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "1000");
    const moved = pnk(5_500n);
    spec.applied = [[COURT, moved]];
    spec.viewStakes = [[COURT, moved]];
    spec.viewStaked = moved;
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Stake 1,000\u00A0PNK" }));
    expectRefusalInWarning(await screen.findByText("Your stake changed. Check the amount and press again."));
    expect(sends(t)).toBe(0);
    expect(screen.getAllByText(/Your stake changed/)).toHaveLength(1);
    expect(screen.queryByText("Humanity Court on Ethereum Mainnet")).toBeNull();
    await waitFor(() => {
      expect(readback()).toBe(rendered("Your stake here: 5,500 -> 6,500 PNK"));
    });
    await sendsOnlyAfterHold(t, user);
    expect(requests[0]?.data).toBe(setStakeData(COURT, moved + pnk(1_000n)));
  });
});

describe("the stake window's press when the stake or staking phase changes", () => {
  /** The juror's stake here becomes `moved` (applied and view), with `balance` in the wallet. */
  function move(t: Setup, moved: bigint, balance: bigint) {
    const { spec } = t.chain;
    spec.applied = [[COURT, moved]];
    spec.viewStakes = [[COURT, moved]];
    spec.viewStaked = moved;
    spec.balance = balance;
    t.chain.refresh();
  }

  it("an exit typed on 5,000 when the stake rose to 5,500: the redrawn 500 is below the min, shown alone", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "-5000");
    move(t, pnk(5_500n), pnk(105_500n));
    await user.click(screen.getByRole("button", { name: "Unstake 5,000\u00A0PNK" }));
    expect(
      await screen.findByText("Below the min stake (1,000 PNK). To leave this court, use Unstake All."),
    ).toBeDefined();
    expect(screen.queryByText("Your stake changed. Check the amount and press again.")).toBeNull();
    expect(screen.queryByText("Humanity Court on Ethereum Mainnet")).toBeNull();
    expect(readback()).toBe(rendered("Your stake here: 5,500 -> 500 PNK"));
    expect(stake()).toHaveProperty("disabled", true);
    expect(sends(t)).toBe(0);
  });

  it("a block found on a moved stake is the same refusal: one line when the redrawn amount can be sent", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "1000");
    // 6,000 asked is over the new balance; the change on the new stake, 5,000, is within it.
    move(t, pnk(4_000n), pnk(5_500n));
    await user.click(screen.getByRole("button", { name: "Stake 1,000\u00A0PNK" }));
    expect(await screen.findByText("Your stake changed. Check the amount and press again.")).toBeDefined();
    expect(screen.queryByText("Humanity Court on Ethereum Mainnet")).toBeNull();
    await waitFor(() => {
      expect(readback()).toBe(rendered("Your stake here: 4,000 -> 5,000 PNK"));
    });
    expect(sends(t)).toBe(0);
  });

  it("a block found when only staking opened, the stake it counts from equal, is no moved stake: the blocked result and the block", async () => {
    const t = stakeServices(stakingSpec(1, FOUR_COURTS, { phase: 1, courts: [COURT] }), holdingSends([]));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "2000");
    // Queued while paused, a fifth court only risks the cap; once staking is open the cap blocks it.
    t.chain.spec.phase = 0;
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Stake 2,000\u00A0PNK" }));
    await expectCheckRefused();
    expect(
      await screen.findByText(
        "You're already in 4 courts, the most a juror can join. Leave one of them before you stake in this court.",
      ),
    ).toBeDefined();
    expect(readback()).toBe(rendered("Your stake here: 0 -> 2,000 PNK"));
    expect(stake().textContent).toBe("Stake");
    expect(stake()).toHaveProperty("disabled", true);
    expect(sends(t)).toBe(0);
  });

  it("refuses a press when staking paused and the stake did not move: the changed result, no send while held, then the queued change", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(
      stakingSpec(1, [[COURT, pnk(4_000n)]], { balance: pnk(500_000n), minStake: pnk(3_000n) }),
      "-1000",
      requests,
    );
    t.chain.spec.phase = 1;
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Unstake 1,000\u00A0PNK" }));
    await expectCheckRefused();
    expect(sends(t)).toBe(0);
    expect(
      await screen.findByText(
        "Staking is paused, so this request waits in a queue. It applies when the queue runs, if it is still valid then.",
      ),
    ).toBeDefined();
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 3,000 PNK"));
    await sendsOnlyAfterHold(t, user);
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(3_000n)));
  });
});

describe("the stake window on a court with a queued request that has not run", () => {
  /** A figure's amount by its label, without its unit. */
  const figure = (label: string) => screen.getByText(label).nextElementSibling?.textContent?.replace(/PNK$/, "");
  const overwrittenTo = (amount: string) =>
    `You have a queued request for this court. It runs later: if nothing changes before the queue runs, it then sets your stake in this court to ${amount} PNK.`;
  const STILL_QUEUED =
    "Your stake in this court is still in the queue (80,000 PNK). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.";

  it("counts a change from the applied stake while staking is open: a queued raise", async () => {
    const requests: { readonly data: string }[] = [];
    const t = stakeServices(queuedHere(pnk(4_000n), pnk(6_000n)), holdingSends(requests));
    open(t);
    await ready();
    expect(figure("Available to Stake")).toBe("493,000");
    expect(figure("Total Staked")).toBe("7,000");
    // 493,000 available - 2,000.
    expect(field().value).toBe("491000");
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "-1000");
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 3,000 PNK"));
    expect(await screen.findByText(overwrittenTo("6,000"))).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Unstake 1,000 PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(3_000n)));
  });

  it("counts a change from the applied stake while staking is open: a queued decrease", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(6_000n), pnk(4_000n)), "1000", requests);
    expect(figure("Total Staked")).toBe("9,000");
    expect(readback()).toBe(rendered("Your stake here: 6,000 -> 7,000 PNK"));
    expect(await screen.findByText(overwrittenTo("4,000"))).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Stake 1,000 PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(7_000n)));
  });

  it("keeps Stake off with Unstake All's words on a queued join, for every press that changes nothing now", async () => {
    const { t, user } = await typed(queuedHere(0n, pnk(80_000n)), "-80000");
    expect(figure("Available to Stake")).toBe("497,000");
    expect(figure("Total Staked")).toBe("3,000");
    for (const text of ["-80000", "-1000", "0"]) {
      await user.clear(field());
      await user.type(field(), text);
      expect(screen.getByText(STILL_QUEUED)).toBeDefined();
      expect(screen.queryByText(/at most|Below the min|Unstake All/)).toBeNull();
      expect(screen.queryByText(/^Your stake here:/)).toBeNull();
      expect(stake().textContent).toBe("Stake");
      expect(stake()).toHaveProperty("disabled", true);
      await user.type(field(), "{Enter}");
      await user.click(stake());
      expect(sends(t)).toBe(0);
    }
    await user.clear(field());
    await user.type(field(), "3000");
    expect(readback()).toBe(rendered("Your stake here: 0 -> 3,000 PNK"));
    expect(screen.getByRole("button", { name: "Stake 3,000 PNK" })).toBeDefined();
    expect(await screen.findByText(overwrittenTo("80,000"))).toBeDefined();
  });

  it("counts a decrease on a queued exit from the applied stake, up to that stake", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(4_000n), 0n), "-1", requests);
    expect(figure("Total Staked")).toBe("7,000");
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 3,999 PNK"));
    expect(screen.getByRole("button", { name: "Unstake 1 PNK" })).toBeDefined();
    expect(await screen.findByText(overwrittenTo("0"))).toBeDefined();
    await user.clear(field());
    await user.type(field(), "-5000");
    expect(screen.getByText("You can unstake at most 4,000 PNK from this court.")).toBeDefined();
    expect(stake().textContent).toBe("Stake");
    // All of it leaves now; the queued exit sets 0 again later, so no warning says it overwrites this.
    await user.clear(field());
    await user.type(field(), "-4000");
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 0 PNK"));
    expect(screen.queryByText(/^You have a queued request for this court\./)).toBeNull();
    expect(screen.queryByText(/at most|Below the min|Unstaking from this court is queued/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Unstake 4,000\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, 0n));
  });

  it("counts a change from the queue-inclusive stake while staking is paused", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n), 1), "-1000", requests);
    expect(figure("Available to Stake")).toBe("491,000");
    expect(figure("Total Staked")).toBe("9,000");
    expect(readback()).toBe(rendered("Your stake here: 6,000 -> 5,000 PNK"));
    expect(
      screen.getByText(
        "Staking is paused, so this request waits in a queue. It applies when the queue runs, if it is still valid then.",
      ),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Unstake 1,000 PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(5_000n)));
  });

  it("sends a queued exit from a queued join while staking is paused", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(0n, pnk(80_000n), 1), "-80000", requests);
    expect(readback()).toBe(rendered("Your stake here: 80,000 -> 0 PNK"));
    expect(screen.queryByText(STILL_QUEUED)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Unstake 80,000\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, 0n));
  });

  it("refuses a press whose applied stake moved with the queue unchanged: the base line, no send, the new stake", async () => {
    const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n)), "-1000");
    t.chain.spec.applied = [[COURT, pnk(5_000n)], EIGHT];
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Unstake 1,000 PNK" }));
    expect(await screen.findByText("Your stake changed. Check the amount and press again.")).toBeDefined();
    expect(screen.queryByText("Humanity Court on Ethereum Mainnet")).toBeNull();
    await waitFor(() => {
      expect(readback()).toBe(rendered("Your stake here: 5,000 -> 4,000 PNK"));
    });
    expect(sends(t)).toBe(0);
  });

  it.each([
    ["staking paused", 0, 1, "Your stake here: 6,000 -> 5,000 PNK"],
    ["staking opened", 1, 0, "Your stake here: 4,000 -> 3,000 PNK"],
  ])(
    "refuses a press when %s between the plan and the press: the base line, no send, the new stake",
    async (_, from, to, redrawn) => {
      const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n), from), "-1000");
      t.chain.spec.phase = to;
      t.chain.refresh();
      await user.click(screen.getByRole("button", { name: "Unstake 1,000 PNK" }));
      expect(await screen.findByText("Your stake changed. Check the amount and press again.")).toBeDefined();
      expect(screen.queryByText("Humanity Court on Ethereum Mainnet")).toBeNull();
      await waitFor(() => {
        expect(readback()).toBe(rendered(redrawn));
      });
      expect(sends(t)).toBe(0);
    },
  );

  it("refuses a double click when staking opened and the queue ran, the stake it counts from equal: the changed result, then the change sent now", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n), 2), "-1000", requests);
    expect(readback()).toBe(rendered("Your stake here: 6,000 -> 5,000 PNK"));
    // Staking opens and the queue runs: the applied stake is now the 6,000 the change was typed on.
    const { spec } = t.chain;
    spec.phase = 0;
    spec.applied = [[COURT, pnk(6_000n)], EIGHT];
    spec.next = 1092n;
    spec.queue = [];
    t.chain.refresh();
    await user.dblClick(screen.getByRole("button", { name: "Unstake 1,000\u00A0PNK" }));
    await expectCheckRefused();
    expect(sends(t)).toBe(0);
    await waitFor(() => {
      expect(screen.queryByText(/^Staking is paused/)).toBeNull();
    });
    expect(readback()).toBe(rendered("Your stake here: 6,000 -> 5,000 PNK"));
    expect(screen.queryByText(/^You have a queued request for this court\./)).toBeNull();
    await sendsOnlyAfterHold(t, user);
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(5_000n)));
  });

  it("sends a press when drawing followed generating: the stake it counts from and the queue are the same", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n), 1), "-1000", requests);
    t.chain.spec.phase = 2;
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Unstake 1,000\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(5_000n)));
    expect(screen.queryByText("Your stake changed. Check the amount and press again.")).toBeNull();
  });

  it("shows the changed result, not the base line, when only the queued request's fate moved, and holds Stake", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n)), "1000", requests);
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 5,000 PNK"));
    // With 8,500 the 5,000 still applies; the queued 6,000 after it would need 9,000.
    t.chain.spec.balance = pnk(8_500n);
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Stake 1,000 PNK" }));
    await expectCheckRefused();
    expect(sends(t)).toBe(0);
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 5,000 PNK"));
    await sendsOnlyAfterHold(t, user);
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(5_000n)));
  });

  it("shows the blocked result, not the base line, when the balance fell and the applied stake did not move, and holds Stake", async () => {
    const requests: { readonly data: string }[] = [];
    const { t, user } = await typed(queuedHere(pnk(4_000n), pnk(6_000n)), "1000", requests);
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 5,000 PNK"));
    // 5,000 here needs 8,000 with court 8's 3,000.
    t.chain.spec.balance = pnk(7_000n);
    t.chain.refresh();
    await user.click(screen.getByRole("button", { name: "Stake 1,000 PNK" }));
    await expectCheckRefused();
    expect(await screen.findByText("Your PNK balance is too low for this stake.")).toBeDefined();
    expect(sends(t)).toBe(0);
    // An amount the new balance allows, typed at once: the hold still keeps Stake off.
    fireEvent.change(field(), { target: { value: "-1000" } });
    expect(readback()).toBe(rendered("Your stake here: 4,000 -> 3,000 PNK"));
    await sendsOnlyAfterHold(t, user);
    expect(requests[0]?.data).toBe(setStakeData(COURT, pnk(3_000n)));
  });
});

describe("the stake window with a typed change of 0", () => {
  /** The start of every line the window can show but a result, the readback, the hint and the Tip's body. */
  const LINES =
    /^(Staking is paused|You have a queued request|If nothing changes before the queue runs|The queue holds too many requests|Below the min|You can unstake|Your stake in this court|You have no stake|Unstaking from this court|Check the amount|Your stake changed|Your PNK balance|You only have|You're already in|PNK amounts have|That amount is too large|Type |Start with 0|-?[\d.]+ can mean|This court's stake|These figures could not|Checking the latest figures|Waiting for your wallet|Your wallet answered|Your last request|A request is still open|This is a contract wallet|PNK not loaded|Tip$)/;

  it.each([
    ["staking open, a stake that applies", () => stakingSpec(1, [[COURT, BASE]]), "5,000", "-1", pnk(4_999n)],
    [
      "staking open, a stake that applies, one wei down",
      () => stakingSpec(1, [[COURT, BASE]]),
      "5,000",
      "-0.000000000000000001",
      pnk(4_999n, E18 - 1n),
    ],
    ["staking open, a queued raise", () => queuedHere(pnk(4_000n), pnk(6_000n)), "4,000", "1", pnk(4_001n)],
    [
      "staking open, a queued exit",
      () => queuedHere(pnk(4_000n), 0n),
      "4,000",
      "0.000000000000000001",
      pnk(4_000n, 1n),
    ],
    ["generating, a queued raise", () => queuedHere(pnk(4_000n), pnk(6_000n), 1), "6,000", "-1", pnk(5_999n)],
    ["drawing, a stake that applies", () => stakingSpec(1, [[COURT, BASE]], { phase: 2 }), "5,000", "1", pnk(5_001n)],
    ["generating, a queued exit", () => queuedHere(pnk(4_000n), 0n, 1), "0", "3000", pnk(3_000n)],
    ["drawing, no stake", () => stakingSpec(1, [], { courts: [COURT], phase: 2 }), "0", "1000", pnk(1_000n)],
  ])(
    "%s: Stake off with no line for 0, -0, 00 and 0.00, nothing sent by click, Enter or submit; a change next to 0 sends",
    async (_, spec, amount, next, value) => {
      const requests: { readonly data: string }[] = [];
      const t = stakeServices(spec(), holdingSends(requests));
      open(t);
      await ready();
      const user = userEvent.setup();
      for (const text of ["0", "-0", "00", "0.00"]) {
        await user.clear(field());
        await user.type(field(), text);
        expect(readback(), text).toBe(rendered(`Your stake here: ${amount} -> ${amount} PNK`));
        expect(stake().textContent, text).toBe("Stake");
        expect(stake(), text).toHaveProperty("disabled", true);
        expect(screen.queryAllByText(LINES), text).toEqual([]);
        await user.click(stake());
        await user.type(field(), "{Enter}");
        fireEvent.submit(field().form as HTMLFormElement);
        await act(() => Promise.resolve());
        expect(sends(t), text).toBe(0);
      }
      await user.clear(field());
      await user.type(field(), next);
      await user.click(stake());
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      expect(requests[0]?.data).toBe(setStakeData(COURT, value));
    },
  );

  it("after a script wrote 0 over a text it can send: nothing sent inside the hold, even for 1; after it, Stake off for 0 and 1 sent", async () => {
    const requests: { readonly data: string }[] = [];
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends(requests));
    open(t);
    await ready();
    const form = field().form as HTMLFormElement;
    field().value = "0";
    fireEvent.submit(form);
    expect(field().value).toBe("0");
    expect(readback()).toBe(rendered("Your stake here: 5,000 -> 5,000 PNK"));
    expect(screen.queryAllByText(LINES)).toEqual([]);
    fireEvent.change(field(), { target: { value: "1" } });
    expect(stake()).toHaveProperty("disabled", true);
    fireEvent.submit(form);
    fireEvent.change(field(), { target: { value: "0" } });
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_500)));
    expect(sends(t)).toBe(0);
    expect(stake()).toHaveProperty("disabled", true);
    expect(stake().textContent).toBe("Stake");
    fireEvent.submit(form);
    await userEvent.setup().click(stake());
    await act(() => Promise.resolve());
    expect(sends(t)).toBe(0);
    fireEvent.change(field(), { target: { value: "1" } });
    fireEvent.submit(form);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    expect(requests[0]?.data).toBe(setStakeData(COURT, BASE + pnk(1n)));
  });
});

describe("the stake window's results", () => {
  it("shows an applied result in the window, under its label, once and not as a toast, and clears the field", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => Promise.resolve(txHash(1)) });
    applies(t, txHash(1), COURT, BASE + pnk(98_000n));
    open(t, { host: true });
    await ready();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    const receipt = await screen.findByText("Stake set.");
    expect(receipt).toBeDefined();
    expect(screen.getByText("Humanity Court on Ethereum Mainnet")).toBeDefined();
    expect(screen.getByText("The stake in Humanity Court is now 103,000 PNK.")).toBeDefined();
    expect(screen.getAllByText(/Stake set\./)).toHaveLength(1);
    expect(screen.getByRole("link").getAttribute("href")).toContain(txHash(1));
    expect(field().value).toBe("");
    expect(stake().textContent).toBe("Stake");
    expect(stake()).toHaveProperty("disabled", true);
    expect(screen.queryByText(/balance is too low/)).toBeNull();
  });

  it("clears the field after a queued result", async () => {
    const answer = heldAnswer();
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]], { phase: 1 }), { send: () => answer.promise });
    t.receipts.set(txHash(6), mined([]));
    open(t);
    await ready();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    queuedRequest(t.chain.spec, COURT, BASE + pnk(98_000n));
    t.chain.refresh();
    answer.resolve(txHash(6));
    expect(await screen.findByText(/^Request queued\./)).toBeDefined();
    expect(
      screen.getByText("Staking was paused, so it applies when the queue runs, if it is still valid then."),
    ).toBeDefined();
    expect(field().value).toBe("");
  });

  it("delivers a result to the toast when the window closed before it", async () => {
    const answer = heldAnswer();
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => answer.promise });
    applies(t, txHash(2), COURT, BASE + pnk(98_000n));
    const user = userEvent.setup();
    const host = render(<ToastHost />);
    const view = render(
      <CourtStakeWindow
        bound={{ chainId: 1, account: JUROR, court: COURT }}
        onClose={vi.fn()}
        switching={false}
        switchTo={vi.fn()}
      />,
      { wrapper: t.Wrapper },
    );
    await ready();
    await user.click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    view.unmount();
    answer.resolve(txHash(2));
    expect(await screen.findByText(/Stake set\./)).toBeDefined();
    expect(screen.getAllByText(/Stake set\./)).toHaveLength(1);
    host.unmount();
  });

  it("says why Stake is off in a window opened while the last stake change is still processed, until it ends", async () => {
    const inFlight = "Your last request is still being processed. You can send another once it finishes.";
    const value = BASE + pnk(98_000n);
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => Promise.resolve(txHash(8)) });
    applies(t, txHash(8), COURT, value);
    // The wallet answered; the node holds its answer to the receipt read.
    const receipt = heldAnswer();
    t.receipts.set(txHash(8), receipt.promise);
    const pressed = open(t);
    await ready();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    expect(await screen.findByText("Your wallet answered. Waiting for the transaction to be confirmed.")).toBeDefined();
    // The window that pressed shows its own send's progress instead.
    expect(screen.queryByText(inFlight)).toBeNull();
    pressed.unmount();
    open(t);
    await ready();
    expect(screen.getByText(inFlight)).toBeDefined();
    expect(screen.getByRole("button", { name: "Stake" })).toHaveProperty("disabled", true);
    receipt.resolve(mined([stakeSetLog(KL, JUROR, COURT, value, value)]));
    await waitFor(() => {
      expect(screen.queryByText(inFlight)).toBeNull();
    });
  });

  it("puts the switch in Stake's place after a wrong-chain result: one switch per press, never a resend", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), {
      chainId: () => Promise.resolve(100),
      send: () => Promise.resolve(txHash(3)),
    });
    const switchTo = vi.fn<(chainId: number) => Promise<SwitchResult>>();
    switchTo.mockResolvedValueOnce({ ok: false, reason: "rejected" }).mockResolvedValueOnce({ ok: true });
    open(t, { switchTo });
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    const title = await screen.findByText("Your wallet was not on Ethereum Mainnet, so nothing was sent.");
    const switchButton = screen.getByRole("button", { name: "Switch to Ethereum Mainnet" });
    await user.click(switchButton);
    // The switch's answer is the result's own line, in the Error colour: the nearest colour up to the result.
    const answer = await screen.findByText("The switch did not go through. Press Switch again.");
    expect(nearestInk(answer, receiptAround(title, answer)), "the switch's answer").toEqual([
      "text-klerosUIComponentsError",
    ]);
    await user.click(screen.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Switch to/ })).toBeNull();
    });
    expect(switchTo.mock.calls).toEqual([[1], [1]]);
    expect(screen.queryByText("Your wallet was not on Ethereum Mainnet, so nothing was sent.")).toBeNull();
    expect(sends(t)).toBe(0);
    expect(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" })).toBeDefined();
  });

  it("shows the switch line after a failed switch too, and none for a switch still waiting in the wallet", async () => {
    const LINE = "The switch did not go through. Press Switch again.";
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), {
      chainId: () => Promise.resolve(100),
      send: () => Promise.resolve(txHash(3)),
    });
    const switchTo = vi.fn<(chainId: number) => Promise<SwitchResult>>();
    switchTo
      .mockResolvedValueOnce({ ok: false, reason: "failed" })
      .mockResolvedValueOnce({ ok: false, reason: "pending" });
    open(t, { switchTo });
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    await screen.findByText("Your wallet was not on Ethereum Mainnet, so nothing was sent.");
    await user.click(screen.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
    expect(await screen.findByText(LINE)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
    await waitFor(() => {
      expect(switchTo).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.getByRole("button", { name: "Switch to Ethereum Mainnet" })).toBeDefined();
    expect(sends(t)).toBe(0);
  });

  it("says it checks the latest figures from the press until the wallet request opens", async () => {
    const chain = heldAnswer();
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { ...holdingSends([]), chainId: () => chain.promise });
    open(t);
    await ready();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    const progress = await screen.findByRole("status");
    expect(within(progress).getByText("Checking the latest figures...")).toBeDefined();
    expect(sends(t)).toBe(0);
    chain.resolve(1);
    expect(
      await within(await screen.findByRole("status")).findByText(
        "Waiting for your wallet. Answer or reject the request there.",
      ),
    ).toBeDefined();
  });

  it("names an open wallet request of another surface and keeps Stake disabled", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { sign: () => heldAnswer().promise });
    open(t);
    await ready();
    act(() => {
      void t.wallet.signMessage({ account: JUROR, message: "elsewhere" } as Parameters<typeof t.wallet.signMessage>[0]);
    });
    expect(await screen.findByText("A request is still open in your wallet. Answer or reject it there.")).toBeDefined();
    expect(stake()).toHaveProperty("disabled", true);
    expect(stake().textContent).toBe("Stake");
  });

  it("closes on Back, the X, Escape and a press outside, without a send", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    const view = open(t);
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.keyboard("{Escape}");
    const underlay = screen.getByRole("dialog").closest(".react-aria-Modal")?.parentElement;
    if (!(underlay instanceof HTMLElement)) throw new Error("no modal underlay");
    await user.click(underlay);
    expect(view.onClose).toHaveBeenCalledTimes(4);
    expect(sends(t)).toBe(0);
  });
});

describe("the stake window's other drawn states", () => {
  const NOT_CHECKED = "This court's stake could not be checked.";
  const CHECKING = "Checking the latest figures...";
  /** Every alert's text: a failure line's sentence is announced by its own alert. */
  const alerts = () => screen.queryAllByRole("alert").map((alert) => alert.textContent);
  const minStake = () => screen.getByText("Min Stake").nextElementSibling?.textContent;
  const withoutCourt = (read: StakingRead): StakingRead => ({
    ...read,
    courts: read.courts.filter((entry) => entry.court !== COURT),
  });

  /** The window's next read answers this read of the fixture's, changed by `edit`. */
  async function holdEdited(t: Setup, edit: (read: StakingRead) => StakingRead) {
    const core = await import("../../core/index.ts");
    const result = await core.readStaking(t.config, 1, JUROR, COURT);
    if (!result.ok) throw new Error("fixture read failed");
    reads.heldStaking = Promise.resolve({ ...result, read: edit(result.read) });
  }

  it("blocks a court the read does not find, for any text, with the one-line look and Retry, the field kept", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    open(t, { court: 9n });
    await screen.findByRole("textbox", { name: /PNK$/ });
    await waitFor(() => {
      expect(alerts()).toContain(NOT_CHECKED);
    });
    // One line, no error box: the sentence shows once and is announced once, by the line's own alert alone.
    expect(screen.getAllByText(NOT_CHECKED)).toHaveLength(2);
    expect(alerts()).toEqual([NOT_CHECKED]);
    const shown = screen.getAllByText(NOT_CHECKED).filter((each) => each.getAttribute("role") !== "alert");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.closest('[role="alert"]')).toBeNull();
    expect(screen.queryByText(/does not exist/)).toBeNull();
    const user = userEvent.setup();
    await user.clear(field());
    expect(alerts()).toContain(NOT_CHECKED);
    expect(screen.getByRole("button", { name: "Retry staking figures" })).toHaveProperty("disabled", false);
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("recovers on Retry from a read that found no court at a lagging block: Retry busy while it reads, then the figures and Stake", async () => {
    // Court 7 exists from block `created` on; the node answers at an earlier block until it catches up.
    const t = stakeServices(stakingSpec(1, [[1n, BASE]]), holdingSends([]));
    const created = t.node.block + 10n;
    const stakeOf = calldata("stakeOf(address,uint96)", JUROR, COURT);
    t.chain.add(
      {
        chainId: 1,
        to: KL,
        data: calldata("courts(uint256)", COURT),
        result: words(0, false, pnk(2_000n), 0, 0, 0),
        block: created,
      },
      { chainId: 1, to: KL, data: stakeOf, result: words(0) },
      { chainId: 1, to: addresses[1].klerosLiquidExtraViews, data: stakeOf, result: words(0) },
    );
    open(t);
    await screen.findByRole("textbox", { name: /PNK$/ });
    await waitFor(() => {
      expect(alerts()).toContain(NOT_CHECKED);
    });
    expect(minStake()).toBe("-");
    const retry = screen.getByRole("button", { name: "Retry staking figures" });
    const user = userEvent.setup();
    // A Retry while the node still lags reads the same answer: the line stays.
    const before = t.calls.length;
    await user.click(retry);
    await waitFor(() => {
      expect(t.calls.length).toBeGreaterThan(before);
      expect(isBusy(retry)).toBe(false);
    });
    expect(alerts()).toContain(NOT_CHECKED);
    // The node catches up; Retry's read waits until the test lets it go.
    t.node.block = created;
    const land = holdRead(t);
    await user.click(retry);
    await waitFor(() => {
      expect(isBusy(retry)).toBe(true);
    });
    expect(retry).toHaveProperty("disabled", false);
    await land();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Retry staking figures" })).toBeNull();
    });
    expect(alerts()).not.toContain(NOT_CHECKED);
    expect(minStake()).toMatch(/^2,000/);
    await user.clear(field());
    await user.type(field(), "2500");
    expect(screen.getByRole("button", { name: "Stake 2,500\u00A0PNK" })).toHaveProperty("disabled", false);
  });

  it("shows one Retry when a cached answer without the court cannot be refreshed, the busy line alone while Retry reads, then the check line when that read still finds none", async () => {
    const STALE = "These figures could not be refreshed.";
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    t.client.setQueryData(queryKey("staking", 1, JUROR, 9n), { read: await t.shownRead(9n), started: 0 });
    reads.heldStaking = Promise.resolve({ ok: false, error: "read-failed" } as StakingReadResult);
    open(t, { court: 9n });
    await screen.findByRole("textbox", { name: /PNK$/ });
    await waitFor(() => {
      expect(alerts()).toContain(STALE);
    });
    expect(screen.getAllByRole("button", { name: "Retry staking figures" })).toHaveLength(1);
    expect(screen.queryByText(NOT_CHECKED)).toBeNull();
    expect(stake()).toHaveProperty("disabled", true);
    // While Retry's read runs, the busy line is the only line about the figures: no failure line and no Retry.
    const land = holdRead(t, 9n);
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry staking figures" }));
    expect(await screen.findByText(CHECKING)).toBeDefined();
    expect(alerts()).toEqual([]);
    expect(screen.queryAllByRole("button", { name: "Retry staking figures" })).toHaveLength(0);
    expect(stake()).toHaveProperty("disabled", true);
    // Retry's read works and still finds no court: the check line takes the busy line's place, with its own Retry.
    await land();
    await waitFor(() => {
      expect(screen.queryByText(CHECKING)).toBeNull();
    });
    expect(alerts()).toEqual([NOT_CHECKED]);
    const retries = screen.getAllByRole("button", { name: "Retry staking figures" });
    expect(retries).toHaveLength(1);
    expect(isBusy(retries[0] as HTMLElement)).toBe(false);
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("says a failed first load once when the read after a cached answer without the court fails: no stale line beside it", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    const key = queryKey("staking", 1, JUROR, COURT);
    t.client.setQueryData(key, { read: withoutCourt(await t.shownRead(COURT)), started: 0 });
    reads.heldStaking = Promise.resolve({ ok: false, error: "read-failed" } as StakingReadResult);
    open(t);
    await waitFor(() => {
      expect(t.client.getQueryState(key)?.status).toBe("error");
      expect(screen.queryByText(CHECKING)).toBeNull();
    });
    expect(alerts()).toEqual([NOT_CHECKED]);
    expect(screen.queryByText("These figures could not be refreshed.")).toBeNull();
    // The failed figures' own Retry, one per figure, all for this one read.
    expect(screen.getAllByRole("button", { name: "Retry staking figures" })).toHaveLength(3);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("shows a first read without the court as a failed first load, with no field until Retry reads it", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    await holdEdited(t, withoutCourt);
    open(t);
    expect(await screen.findByText("This court's stake could not be checked.")).toBeDefined();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(stake()).toHaveProperty("disabled", true);
    await userEvent.setup().click(screen.getAllByRole("button", { name: "Retry staking figures" })[0] as HTMLElement);
    await ready();
    expect(field().value).toBe("98000");
  });

  it("keeps the field when a later read lacks the court, with the one-line look and Retry", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    open(t);
    await ready();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "1500");
    await holdEdited(t, withoutCourt);
    await act(async () => {
      await t.client.invalidateQueries();
    });
    await waitFor(() => {
      expect(alerts()).toContain(NOT_CHECKED);
    });
    expect(field().value).toBe("1500");
    expect(stake()).toHaveProperty("disabled", true);
    // Retry reads the figures again; this read has the court.
    await user.click(screen.getByRole("button", { name: "Retry staking figures" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Stake 1,500\u00A0PNK" })).toHaveProperty("disabled", false);
    });
    expect(alerts()).not.toContain(NOT_CHECKED);
  });

  it("shows a phase it cannot read as the one-line look with Retry, the field kept", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    await holdEdited(t, (read) => ({ ...read, phase: -1 }));
    open(t);
    await screen.findByRole("textbox", { name: /PNK$/ });
    await waitFor(() => {
      expect(alerts()).toContain(NOT_CHECKED);
    });
    expect(stake()).toHaveProperty("disabled", true);
    // Retry reads the figures again; this read has the phase.
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry staking figures" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" })).toHaveProperty("disabled", false);
    });
    expect(alerts()).not.toContain(NOT_CHECKED);
  });

  /** Holds the window's next read; the returned call answers it with the fixture's read of `court` at that moment. */
  function holdRead(t: Setup, court = COURT): () => Promise<void> {
    let answer!: (result: StakingReadResult) => void;
    reads.heldStaking = new Promise((resolve) => {
      answer = resolve;
    });
    return async () => {
      const core = await import("../../core/index.ts");
      const fresh = await core.readStaking(t.config, 1, JUROR, court);
      await act(async () => {
        answer(fresh);
        await Promise.resolve();
      });
    };
  }

  it("shows a cached answer while the open's read runs, the field empty and Stake disabled, then fills from that read", async () => {
    const requests: { readonly data: string }[] = [];
    // The open's read finds 40,000 free; the cached answer is older and had 100,000 free.
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]], { balance: BASE + pnk(40_000n) }), holdingSends(requests));
    const cached = await t.shownRead(COURT);
    t.client.setQueryData(queryKey("staking", 1, JUROR, COURT), {
      read: { ...cached, balance: cached.balance + pnk(60_000n) },
      started: 0,
    });
    const land = holdRead(t);
    open(t);
    expect(await screen.findByText("Checking the latest figures...")).toBeDefined();
    expect(screen.getByText("100,000")).toBeDefined();
    expect(field().value).toBe("");
    expect(screen.getByRole("button", { name: "Stake" })).toHaveProperty("disabled", true);
    await userEvent.setup().type(field(), "{Enter}", { skipClick: true });
    expect(sends(t)).toBe(0);
    await land();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Stake 38,000\u00A0PNK" })).toHaveProperty("disabled", false);
    });
    expect(field().value).toBe("38000");
    expect(sends(t)).toBe(0);
  });

  it("shows a cached answer while the open's read runs, keeping a text typed before it lands, Stake plain until then", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
    t.client.setQueryData(queryKey("staking", 1, JUROR, COURT), { read: await t.shownRead(COURT), started: 0 });
    const land = holdRead(t);
    open(t);
    expect(await screen.findByText("Checking the latest figures...")).toBeDefined();
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "1500");
    expect(readback()).toBe(rendered("Your stake here: 5,000 -> 6,500 PNK"));
    // A text the cached figures would let through: Stake stays disabled and names no change.
    expect(screen.getByRole("button", { name: "Stake" })).toHaveProperty("disabled", true);
    await land();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Stake 1,500\u00A0PNK" })).toHaveProperty("disabled", false);
    });
    expect(field().value).toBe("1500");
    expect(sends(t)).toBe(0);
  });

  it("marks figures that could not be refreshed, with Retry, and keeps Stake disabled", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    t.client.setQueryData(queryKey("staking", 1, JUROR, COURT), { read: await t.shownRead(COURT), started: 0 });
    reads.heldStaking = Promise.resolve({ ok: false, error: "read-failed" } as StakingReadResult);
    open(t);
    expect(await screen.findByRole("alert", { name: "" })).toBeDefined();
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContain(
      "These figures could not be refreshed.",
    );
    expect(screen.getByRole("button", { name: "Retry staking figures" })).toBeDefined();
    expect(stake()).toHaveProperty("disabled", true);
  });

  it("warns about an earlier queued request here and a queued request that will be dropped", async () => {
    // Staking is open again with this juror's requests still queued: the new request applies first, then these run.
    const spec = stakingSpec(1, [[COURT, BASE]], { courts: [8n] });
    spec.last = 1092n;
    spec.queue = [
      [1091n, JUROR, COURT, pnk(8_000n)],
      [1092n, JUROR, 8n, pnk(500n)],
    ];
    open(stakeServices(spec));
    await ready();
    expectStockWarningNote(
      await screen.findByText(
        "You have a queued request for this court. It runs later: if nothing changes before the queue runs, it then sets your stake in this court to 8,000 PNK.",
      ),
    );
    expectStockWarningNote(
      await screen.findByText(
        "If nothing changes before the queue runs, your queued request for Oracle Court (500 PNK) will be dropped then: it is below that court's min stake.",
      ),
    );
    expect(stake()).toHaveProperty("disabled", false);
  });

  it("says when the queue is too long to check, with Stake usable", async () => {
    const spec = stakingSpec(1, [[COURT, BASE]], { phase: 1 });
    spec.next = 1n;
    spec.last = 5_000n;
    open(stakeServices(spec));
    await ready();
    expectStockWarningNote(await screen.findByText(QUEUE_UNKNOWN_WORDS));
    expect(stake()).toHaveProperty("disabled", false);
  });

  it("says what a rejected request asked for, and shows the hash while it waits for confirmation", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => Promise.reject(rejection()) });
    const first = open(t);
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    const title = await screen.findByText("You rejected the request in your wallet.");
    expect(screen.getByText("Nothing was sent.")).toBeDefined();
    // A line of the result's own, in the text colour, as its Transaction line: no colour of its own up to the result,
    // and no Warning or Error inherited from anywhere above it.
    const requested = screen.getByText("Requested change: +98,000 PNK");
    expect(inheritedToneText(requested), "the requested change").toEqual([]);
    expect(nearestInk(requested, receiptAround(title, requested)), "the requested change's colour").toEqual([]);
    first.unmount();

    const waiting = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => Promise.resolve(txHash(4)) });
    open(waiting);
    await ready();
    await user.click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    expect(await screen.findByText("Your wallet answered. Waiting for the transaction to be confirmed.")).toBeDefined();
    expect(screen.getByRole("link").getAttribute("href")).toContain(txHash(4));
  });

  it("shows the switch busy while a switch request waits in the wallet", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { chainId: () => Promise.resolve(100) });
    open(t, { switching: true });
    await ready();
    await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    const button = await screen.findByRole("button", { name: "Switch to Ethereum Mainnet" });
    expect(button).toHaveProperty("disabled", true);
  });

  it.each([
    ["pending", "Stake PNK in"],
    ["broken", "Stake PNK in Invalid Court Data"],
    ["failing", "Stake PNK in Court #7"],
  ] as const)("titles a %s policy %j, Stake usable", async (policy, heading) => {
    reads.policy = policy;
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]));
    open(t);
    await ready();
    expect(await screen.findByRole("heading", { name: heading })).toBeDefined();
    expect(stake()).toHaveProperty("disabled", false);
  });

  it("follows the title with a Skeleton while the court's name loads, and shows the name alone once it arrives", async () => {
    let arrive: (policy: { name: string }) => void = () => undefined;
    reads.policy = new Promise((resolve) => {
      arrive = resolve;
    });
    open(stakeServices(stakingSpec(1, [[COURT, BASE]])));
    await ready();
    const loading = screen.getByRole("heading", { level: 2, name: "Stake PNK in" });
    expect(loading.firstChild?.textContent).toBe("Stake PNK in");
    expect(loading.lastElementChild?.matches('[aria-hidden="true"].animate-pulse')).toBe(true);
    act(() => {
      arrive({ name: "Humanity Court" });
    });
    const named = await screen.findByRole("heading", { level: 2, name: "Stake PNK in Humanity Court" });
    expect(named.textContent).toBe("Stake PNK in Humanity Court");
    expect(named.querySelector(".animate-pulse")).toBeNull();
  });
});

/** The window as its opener renders it (useCourtWindow): busy while the document's network switch waits in the wallet. */
function OnDocumentSwitch({ bound }: { readonly bound: SendSubject }) {
  const network = useNetworkSwitch();
  return (
    <CourtStakeWindow
      bound={bound}
      onClose={() => undefined}
      switching={network.switching !== null}
      switchTo={network.switchTo}
    />
  );
}

describe("the stake window's press control keeps its name while it is busy, when the library hides its text", () => {
  /** The window's one button whose own text is `text`, once that text is hidden as it is while the button loads. */
  async function loadingButton(text: string) {
    const found = withText(within(screen.getByRole("dialog")).getAllByRole("button"), text);
    expect(found).toHaveLength(1);
    const button = found[0] as HTMLElement;
    await waitFor(() => {
      expect(textHidden(button)).toBe(true);
    });
    return button;
  }

  it("keeps Stake's name while its send waits in the wallet", async () => {
    const rule = hideLoadingText();
    try {
      const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
      open(t);
      await ready();
      await userEvent.setup().click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      // While the send runs no press can send, so the button reads "Stake" without the change.
      const sending = await loadingButton("Stake");
      expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Stake" })).toBe(sending);
    } finally {
      rule.remove();
    }
  });

  it("keeps the switch's name while the switch waits in the wallet", async () => {
    const rule = hideLoadingText();
    stubOfflineFetch();
    // The wallet is on Gnosis: a press gets the wrong-chain result, and its switch goes through the document's network
    // switch to the wallet, which keeps the request open until the test answers it.
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const held = wallet.holdNext("wallet_switchEthereumChain");
    try {
      const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { chainId: () => Promise.resolve(100) });
      render(
        <WagmiProvider config={wallet.config} reconnectOnMount={false}>
          <OnDocumentSwitch bound={{ chainId: 1, account: JUROR, court: COURT }} />
        </WagmiProvider>,
        { wrapper: t.Wrapper },
      );
      await ready();
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Stake 98,000\u00A0PNK" }));
      expect(await screen.findByText("Your wallet was not on Ethereum Mainnet, so nothing was sent.")).toBeDefined();
      await user.click(screen.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
      const switching = await loadingButton("Switch to Ethereum Mainnet");
      expect(wallet.count("wallet_switchEthereumChain")).toBe(1);
      expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Switch to Ethereum Mainnet" })).toBe(
        switching,
      );
      // The wallet switches: the result goes, and Stake is back in the switch's place.
      held.release();
      expect(await screen.findByRole("button", { name: "Stake 98,000\u00A0PNK" })).toBeDefined();
      expect(sends(t)).toBe(0);
    } finally {
      held.release();
      rule.remove();
      vi.unstubAllGlobals();
    }
  });
});

describe("the stake window keeps focus inside it when the control that had it is disabled or removed", () => {
  /** Focus is inside the window and on nothing disabled, so a key the juror presses reaches the window. */
  const focusKept = () => {
    const active = document.activeElement;
    expect(active !== null && screen.getByRole("dialog").contains(active), "focus inside the window").toBe(true);
    expect(active?.matches(":disabled"), "focus on a disabled control").toBe(false);
  };

  it.each(["click", "Space"] as const)(
    "keeps it when a press by %s disables Stake for the send, and Escape closes the window",
    async (how) => {
      const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), holdingSends([]));
      const view = open(t);
      await ready();
      const user = userEvent.setup();
      if (how === "click") await user.click(stake());
      else {
        stake().focus();
        await user.keyboard(" ");
      }
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      expect(stake()).toHaveProperty("disabled", true);
      focusKept();
      await user.keyboard("{Escape}");
      expect(view.onClose).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps it when the result leaves Stake disabled (a stake set clears the field), and Escape closes the window", async () => {
    const answer = heldAnswer();
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => answer.promise });
    t.chain.add({
      chainId: 1,
      to: KL,
      data: calldata("stakeOf(address,uint96)", JUROR, COURT),
      result: words(BASE + pnk(98_000n)),
      block: RECEIPT_BLOCK,
    });
    t.receipts.set(txHash(7), mined([stakeSetLog(KL, JUROR, COURT, BASE + pnk(98_000n), BASE + pnk(98_000n))]));
    const view = open(t);
    await ready();
    const user = userEvent.setup();
    await user.click(stake());
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    answer.resolve(txHash(7));
    expect(await screen.findByText("Stake set.")).toBeDefined();
    expect(field().value).toBe("");
    expect(stake()).toHaveProperty("disabled", true);
    focusKept();
    await user.keyboard("{Escape}");
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps it when a result's own Close removes it while the window stays, and Escape closes the window", async () => {
    const t = stakeServices(stakingSpec(1, [[COURT, BASE]]), { send: () => Promise.reject(rejection()) });
    const view = open(t);
    await ready();
    const user = userEvent.setup();
    await user.click(stake());
    const receipt = (await screen.findByText("You rejected the request in your wallet.")).closest('[role="status"]');
    if (!(receipt instanceof HTMLElement)) throw new Error("no result shown");
    await user.click(within(receipt).getByRole("button", { name: "Close" }));
    expect(screen.queryByText("You rejected the request in your wallet.")).toBeNull();
    expect(view.onClose).not.toHaveBeenCalled();
    focusKept();
    await user.keyboard("{Escape}");
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the stake window's name and its press labels", () => {
  it("is named by its title once the court's name loads", async () => {
    open(stakeServices(stakingSpec(1, [[COURT, BASE]])));
    await ready();
    expect(await screen.findByRole("dialog", { name: "Stake PNK in Humanity Court" })).toBeDefined();
  });

  it("wraps Stake's words, and the switch's words in Stake's place after a wrong-chain result, inside the button", async () => {
    open(
      stakeServices(stakingSpec(1, [[COURT, BASE]]), {
        chainId: () => Promise.resolve(100),
        send: () => Promise.resolve(txHash(3)),
      }),
    );
    await ready();
    const submit = screen.getByRole("button", { name: "Stake 98,000 PNK" });
    expect(within(submit).getByText(/^Stake 98,000.PNK$/).className).toBe(
      "block leading-snug whitespace-normal wrap-anywhere",
    );
    await userEvent.setup().click(submit);
    await screen.findByText("Your wallet was not on Ethereum Mainnet, so nothing was sent.");
    const label = within(screen.getByRole("button", { name: "Switch to Ethereum Mainnet" })).getByText(
      "Switch to Ethereum Mainnet",
    );
    expect(label.className).toBe("block leading-snug whitespace-normal wrap-anywhere");
  });
});
