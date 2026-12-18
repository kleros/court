import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { getAddress, type Hex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import {
  E18,
  JUROR,
  OTHER,
  setStakeData,
  stakeSetLog,
  stakingAnswers,
  stakingSpec,
  type StakingSpec,
} from "../../core/testing/staking-fixture.ts";
import { ToastHost } from "../../shell/ToastHost.tsx";
import { AlertMessage, InfoCard, shortenAddress, StatusBadge } from "../../ui/index.ts";
import { params } from "../../test/courts/courtWorld.ts";
import { rendered } from "../../test/stake/amounts.ts";
import { mined, stakeServices, txHash } from "../../test/data/stakeServices.tsx";
import { nextFrame } from "../../test/shell/framedRoutes.tsx";
import {
  colourClasses,
  expectStockWarningNote,
  inheritedToneText,
  nearestInk,
  receiptAround,
  stockColours,
  toneTextAround,
} from "../../test/ui/libraryLook.tsx";
import { hideLoadingText, isBusy, textHidden, withText } from "../../test/ui/loadingButtons.ts";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import type { SwitchResult } from "../../wallet/index.ts";
import { CourtsPage } from "./CourtsPage.tsx";
import { checkStake, sendStake, type StakeSendResult } from "../../core/index.ts";
import { rejection } from "../../core/testing/vote-fixture.ts";

// The Courts page with its cards' Unstake All over a fixture chain: the page's own reads (the juror's courts and each
// card's stake) answer from the same chain spec the staking read and the send use, so a mined exit changes both. The
// juror's courts are core's own read of that chain (both court lists at one block).

const page = vi.hoisted(() => ({
  subject: { chainId: 1, account: undefined as `0x${string}` | undefined },
  /** The chain the page's reads answer from; the test's stakeServices spec. */
  spec: undefined as StakingSpec | undefined,
  /** That chain's config: core's juror read runs on it. */
  config: undefined as unknown,
  /** Courts the page's reads list besides the chain's, each with an applied stake of 3,000 there: they read a node
   * ahead of the staking read's. */
  extra: [] as bigint[],
  /** The wallet's network switch, as useNetworkSwitch gives it. */
  switchTo: vi.fn<(chainId: number) => Promise<SwitchResult>>(),
  /** The next staking read waits for this before it reads; one read only. */
  heldStaking: undefined as Promise<unknown> | undefined,
}));

vi.mock("../../routing/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../routing/index.ts")>()),
  useSubject: () => page.subject,
}));

vi.mock("../../wallet/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../wallet/index.ts")>()),
  useWallet: () => ({ kind: "connected", address: page.subject.account, chainId: page.subject.chainId }),
  useConnect: () => ({ busy: false, disabled: false, waiting: false, press: () => undefined }),
  useNetworkSwitch: () => ({ switching: null, switchTo: page.switchTo }),
}));

const NAMES: Record<string, string> = { "7": "Humanity Court", "8": "Technical", "9": "Curation" };

vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  const spec = () => {
    if (page.spec === undefined) throw new Error("no chain spec");
    return page.spec;
  };
  const mine = (account: string) => account.toLowerCase() === spec().account.toLowerCase();
  /** A court of page.extra, which the chain does not list: its stake as the page reads it. */
  const extraStake = (court: bigint) => (page.extra.includes(court) ? 3_000n * 10n ** 18n : 0n);
  /** ExtraViews' stakes, as the cards read them; another account stakes 1,000 in 7. */
  const stakeOf = (account: string, court: bigint) =>
    mine(account) ? (spec().viewStakes.find(([id]) => id === court)?.[1] ?? extraStake(court)) : 1_000n * 10n ** 18n;
  /** KlerosLiquid's applied stake, as the cards read it. */
  const appliedOf = (account: string, court: bigint) =>
    mine(account) ? (spec().applied.find(([id]) => id === court)?.[1] ?? extraStake(court)) : 1_000n * 10n ** 18n;
  return {
    ...original,
    /** Core's read of the chain spec, with page.extra after its courts; another account stakes 1,000 in 7. */
    readJurorCourts: async (_config: unknown, chainId: 1 | 100, account: `0x${string}`) => {
      const thousand = 1_000n * 10n ** 18n;
      if (!mine(account))
        return { courtIds: [7n], stakedTokens: thousand, appliedStakedTokens: thousand, lockedTokens: 0n };
      const read = await original.readJurorCourts(
        page.config as Parameters<typeof original.readJurorCourts>[0],
        chainId,
        account,
      );
      const extra = page.extra.reduce((sum, court) => sum + extraStake(court), 0n);
      return {
        ...read,
        courtIds: [...new Set([...read.courtIds, ...page.extra])],
        stakedTokens: read.stakedTokens + extra,
        appliedStakedTokens: read.appliedStakedTokens + extra,
      };
    },
    readCourtCardStake: (_config: unknown, _chainId: number, account: string, court: bigint) =>
      Promise.resolve({ view: stakeOf(account, court), applied: appliedOf(account, court), phase: spec().phase }),
    readCourtParams: () => Promise.resolve(params()),
    readPnkBalance: () => Promise.resolve(spec().balance),
    readClient: () => ({ getBalance: () => Promise.resolve(10n ** 18n) }),
    readPolicyUri: (_config: unknown, _chainId: number, court: bigint) =>
      Promise.resolve(`/ipfs/Qm${court.toString().padEnd(44, "p")}/policy.json`),
    loadPolicy: (_config: unknown, uri: string) =>
      Promise.resolve({ policy: { name: NAMES[uri.slice(8, 9)] }, problems: [] }),
    isContractWallet: () => Promise.resolve(false),
    readStaking: (...args: Parameters<typeof original.readStaking>) => {
      const held = page.heldStaking;
      page.heldStaking = undefined;
      return held === undefined ? original.readStaking(...args) : held.then(() => original.readStaking(...args));
    },
    sendStake: vi.fn(original.sendStake),
  };
});

const COURT = 7n;
const BASE = 5_000n * E18;
const KL = addresses[1].klerosLiquid;

/** Every wallet answer a test holds: the outcome store outlives a test, so a send left open would lock the next one. */
const held: ReturnType<typeof heldAnswer>[] = [];

function holdAnswer() {
  const answer = heldAnswer();
  // A held answer nobody asked for is rejected at the end too: not an unhandled rejection.
  answer.promise.catch(() => undefined);
  held.push(answer);
  return answer;
}

afterEach(async () => {
  for (const answer of held.splice(0)) answer.reject(new Error("The test ended."));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  page.spec = undefined;
  page.config = undefined;
  page.extra = [];
  page.switchTo.mockReset();
  page.heldStaking = undefined;
});

/** A held wallet answer for the transaction, and the data of every transaction the wallet was asked for. */
function heldSend() {
  const answer = holdAnswer();
  const sent: Hex[] = [];
  return {
    answer,
    sent,
    send: (request: { readonly data?: Hex }) => {
      if (request.data !== undefined) sent.push(request.data);
      return answer.promise;
    },
  };
}

function setup(
  spec: StakingSpec = stakingSpec(1, [
    [COURT, BASE],
    [8n, 2_000n * E18],
  ]),
  send = heldSend(),
  signature = holdAnswer(),
  /** The wallet's chain, or "silent": it never answers the chain read. */
  walletChain: number | "silent" = spec.chainId,
) {
  page.subject = { chainId: spec.chainId, account: JUROR };
  const t = stakeServices(spec, {
    send: send.send,
    sign: () => signature.promise,
    chainId: () => (walletChain === "silent" ? new Promise(() => undefined) : Promise.resolve(walletChain)),
  });
  page.spec = t.chain.spec;
  page.config = t.config;
  const tree = () => (
    <MemoryRouter>
      <ToastHost>
        <CourtsPage chainLabel="Ethereum Mainnet" onError={() => undefined} />
      </ToastHost>
    </MemoryRouter>
  );
  const view = render(tree(), { wrapper: t.Wrapper });
  return {
    t,
    send,
    signature,
    /** Another surface's request, open in the wallet until `signature` settles. */
    openRequest: () => {
      act(() => {
        void t.wallet.signMessage({ account: JUROR, message: "m" } as never).catch(() => undefined);
      });
    },
    rerender: () => {
      view.rerender(tree());
    },
  };
}

/** The chain after an exit from `court` is mined: gone from the applied list and, unless queued there, from the views. */
function exitMined(t: ReturnType<typeof stakeServices>, court: bigint, queuedStake = 0n) {
  const { spec } = t.chain;
  spec.applied = spec.applied.filter(([id]) => id !== court);
  if (queuedStake === 0n) {
    spec.viewSlots = spec.viewSlots.map((slot) => (slot === court + 1n ? 0n : slot));
    spec.viewStakes = spec.viewStakes.filter(([id]) => id !== court);
  } else spec.viewStakes = spec.viewStakes.map(([id, stake]) => [id, id === court ? queuedStake : stake]);
  spec.viewStaked = spec.viewStakes.reduce((sum, [, stake]) => sum + stake, 0n);
  t.chain.refresh();
}

/** The default chain with a request queued for COURT that tops its stake up to 80,000 after an exit. */
function queuedTopUp(): StakingSpec {
  const spec = stakingSpec(1, [
    [COURT, BASE],
    [8n, 2_000n * E18],
  ]);
  spec.last = spec.next;
  spec.queue = [[spec.next, JUROR, COURT, 80_000n * E18]];
  // ExtraViews counts the queued top-up in the court's stake and in the juror's total.
  spec.viewStakes = [
    [COURT, 80_000n * E18],
    [8n, 2_000n * E18],
  ];
  spec.viewStaked = 82_000n * E18;
  return spec;
}

/** COURT's stake only in the queue: no applied stake there, and one queued request per value, in that order. */
function queuedOnly(values: readonly bigint[] = [80_000n * E18], phase = 0): StakingSpec {
  const spec = stakingSpec(1, [[8n, 2_000n * E18]], { courts: [COURT], phase });
  spec.viewSlots = [COURT + 1n, 9n, 0n, 0n];
  spec.viewStakes = [
    [COURT, values.at(-1) ?? 0n],
    [8n, 2_000n * E18],
  ];
  spec.viewStaked = (values.at(-1) ?? 0n) + 2_000n * E18;
  spec.last = spec.next + BigInt(values.length) - 1n;
  spec.queue = values.map((value, at) => [spec.next + BigInt(at), JUROR, COURT, value]);
  return spec;
}

/** COURT's exit queued in `phase`: 5,000 PNK still applied there, ExtraViews' list and stake already without it. */
function queuedExit(phase = 0, others: [bigint, bigint][] = [[8n, 2_000n * E18]]): StakingSpec {
  const spec = stakingSpec(1, [[COURT, BASE], ...others], { phase });
  spec.last = spec.next;
  spec.queue = [[spec.next, JUROR, COURT, 0n]];
  spec.viewSlots = [0n, ...others.map(([court]) => court + 1n), ...Array(3 - others.length).fill(0n)];
  spec.viewStakes = [[COURT, 0n], ...others];
  spec.viewStaked = others.reduce((sum, [, stake]) => sum + stake, 0n);
  return spec;
}

const NOTHING_TO_UNSTAKE = "You have no stake in this court now, so unstaking changes nothing.";
/** COURT's line while its exit is queued and 5,000 PNK still apply there. */
const EXIT_QUEUED =
  "Unstaking from this court is queued. Until the queue runs, your 5,000 PNK stay staked here and you can still be drawn.";
const QUEUE_UNKNOWN =
  "The queue holds too many requests for the app to check, so it cannot tell what happens to your requests when the queue runs.";
const PAUSED =
  "Staking is paused, so this request waits in a queue. It applies when the queue runs, if it is still valid then.";
/** The note kept under an applied exit when a request queued for the court runs later. */
const KEPT_NOTE =
  "You have a queued request for this court. It runs later: if nothing changes before the queue runs, it then sets your stake in this court to 80,000 PNK.";

/** Every Unstake All on the page, in card order, the page behind a window included. */
const unstakeButtons = () => screen.getAllByRole("button", { name: "Unstake All", hidden: true });
const dialog = () => screen.queryByRole("dialog");
/** An exit's applied words: the receipt's second sentence, or part of a toast's one text. */
const LEFT = /The stake in Humanity Court is now 0 PNK\./;

async function openConfirm(user: ReturnType<typeof userEvent.setup>, index = 0, cards = 2) {
  await waitFor(() => {
    expect(unstakeButtons()).toHaveLength(cards);
  });
  await user.click(unstakeButtons()[index] as HTMLElement);
  return within(await screen.findByRole("dialog"));
}

/**
 * Opens Unstake All on a court whose stake is only in the queue while staking is paused, then opens staking with the
 * window open and lets the window read again: while staking is open, that court's card keeps Unstake All off.
 */
async function openAsStakingOpens(user: ReturnType<typeof userEvent.setup>, t: ReturnType<typeof stakeServices>) {
  const confirm = await openConfirm(user);
  await confirm.findByText(PAUSED);
  t.chain.spec.phase = 0;
  t.chain.refresh();
  await act(() => t.client.invalidateQueries());
  return confirm;
}

/**
 * Yes is disabled and not busy, a forced click sends nothing, and No is usable. Call it once the reason is on screen:
 * Yes is also off until the window's read is fresh.
 */
async function expectYesOffNoOn(
  confirm: ReturnType<typeof within>,
  t: ReturnType<typeof stakeServices>,
  send: ReturnType<typeof heldSend>,
) {
  const yes = confirm.getByRole("button", { name: "Yes" });
  expect(yes.hasAttribute("disabled")).toBe(true);
  expect(isBusy(yes)).toBe(false);
  fireEvent.click(yes);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(t.log).not.toContain("sendTransaction");
  expect(send.sent).toEqual([]);
  expect(confirm.getByRole("button", { name: "No" }).hasAttribute("disabled")).toBe(false);
}

async function pressYes(user: ReturnType<typeof userEvent.setup>, t: ReturnType<typeof stakeServices>) {
  const yes = await screen.findByRole("button", { name: "Yes" });
  await waitFor(() => {
    expect(yes.hasAttribute("disabled")).toBe(false);
  });
  await user.click(yes);
  await waitFor(() => {
    expect(t.log).toContain("sendTransaction");
  });
}

describe("Unstake All on a court card", () => {
  it("asks about the court with the chain's token, and Yes sends setStake(court, 0) once", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    expect(await confirm.findByRole("heading", { name: "Unstake from Humanity Court" })).toBeDefined();
    expect(confirm.getByText("Unstake all of your PNK from this court?")).toBeDefined();
    expect(await confirm.findByText("Your stake in this court: 5,000 PNK")).toBeDefined();
    await pressYes(user, t);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
    // While the send runs Yes is busy, not disabled, and No is disabled: No would leave the press.
    expect(isBusy(confirm.getByRole("button", { name: "Yes" }))).toBe(true);
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(false);
    expect(confirm.getByRole("button", { name: "No" }).hasAttribute("disabled")).toBe(true);
    // Yes stays busy while its send runs: a second press sends nothing and adds no result.
    await user.click(confirm.getByRole("button", { name: "Yes" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(send.sent).toHaveLength(1);
    expect(confirm.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("names stPNK in the question on Gnosis", async () => {
    setup(
      stakingSpec(100, [
        [COURT, BASE],
        [8n, 2_000n * E18],
      ]),
    );
    const confirm = await openConfirm(userEvent.setup());
    expect(confirm.getByText("Unstake all of your stPNK from this court?")).toBeDefined();
  });

  it("shows the result once, on the window that stays after its card left, with no toast", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await openConfirm(user);
    await pressYes(user, t);
    exitMined(t, COURT);
    t.receipts.set(txHash(1), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    send.answer.resolve(txHash(1));
    const window = within(await screen.findByRole("dialog"));
    expect(await window.findByText(LEFT)).toBeDefined();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(1);
    });
    expect(dialog()).not.toBeNull();
    expect(screen.getAllByText(LEFT)).toHaveLength(1);
    expect(window.queryByRole("button", { name: "Yes" })).toBeNull();
    expect(window.getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
  });

  it("keeps the queued request's note and Close only after the juror closes the result, and sends nothing more", async () => {
    const { t, send } = setup(queuedTopUp());
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await pressYes(user, t);
    exitMined(t, COURT, 80_000n * E18);
    t.receipts.set(txHash(2), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    send.answer.resolve(txHash(2));
    const receipt = (await confirm.findByText(LEFT)).closest('[role="status"]') as HTMLElement;
    await user.click(within(receipt).getByRole("button", { name: "Close" }));
    expect(dialog()).not.toBeNull();
    expect(confirm.queryByText(LEFT)).toBeNull();
    expect(confirm.getByText(KEPT_NOTE)).toBeDefined();
    expect(confirm.queryByText(/You leave this court now/)).toBeNull();
    expect(confirm.queryByText("Unstake all of your PNK from this court?")).toBeNull();
    expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
    expect(confirm.getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it.each([
    ["an exit applied", "applied", LEFT],
    ["a request rejected in the wallet", "rejected", /You rejected the request in your wallet\./],
  ] as const)(
    "closes the window with the result's own Close when nothing else is left in it: %s",
    async (_name, outcome, words) => {
      const { t, send } = setup();
      const user = userEvent.setup();
      const confirm = await openConfirm(user);
      await pressYes(user, t);
      if (outcome === "applied") {
        exitMined(t, COURT);
        t.receipts.set(txHash(1), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
        send.answer.resolve(txHash(1));
      } else send.answer.reject(rejection());
      const receipt = (await confirm.findByText(words)).closest('[role="status"],[role="alert"]') as HTMLElement;
      // The courts behind are still being read again (the node is behind the receipt's block): that line alone keeps
      // no window open.
      if (outcome === "applied") expect(await confirm.findByText("Checking the latest figures...")).toBeDefined();
      await user.click(within(receipt).getByRole("button", { name: "Close" }));
      expect(dialog()).toBeNull();
      expect(screen.queryByRole("button", { name: "Yes", hidden: true })).toBeNull();
      // The result was shown where it was pressed: closing it sends it to no toast.
      expect(screen.queryByText(words)).toBeNull();
      expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
    },
  );

  it("shows the late outcome as one toast after the pending result's Close closed the window", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await pressYes(user, t);
    // No receipt comes: after its 20 s the send gives a result that is not known yet, and its hash is watched.
    send.answer.resolve(txHash(5));
    const pending = (await confirm.findByText("The result is not known yet.")).closest('[role="alert"]') as HTMLElement;
    await user.click(within(pending).getByRole("button", { name: "Close" }));
    expect(dialog()).toBeNull();
    exitMined(t, COURT);
    t.receipts.set(txHash(5), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    await waitFor(() => {
      act(() => {
        t.clock.fireLong();
      });
      expect(screen.getAllByText(LEFT)).toHaveLength(1);
    });
    expect(dialog()).toBeNull();
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("keeps the window while an earlier result still shows, and closes it with the last result's Close", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    // Core's own lock answers the first Yes; the second sends.
    vi.mocked(sendStake).mockResolvedValueOnce({ ok: false, error: "in-flight" });
    await user.click(yes);
    const earlier = (await confirm.findByText("Your last request is still being processed.")).closest(
      '[role="status"],[role="alert"]',
    ) as HTMLElement;
    await pressYes(user, t);
    exitMined(t, COURT);
    t.receipts.set(txHash(1), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    send.answer.resolve(txHash(1));
    const receipt = (await confirm.findByText(LEFT)).closest('[role="status"]') as HTMLElement;
    await user.click(within(receipt).getByRole("button", { name: "Close" }));
    expect(dialog()).not.toBeNull();
    expect(confirm.queryByText(LEFT)).toBeNull();
    await user.click(within(earlier).getByRole("button", { name: "Close" }));
    expect(dialog()).toBeNull();
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it.each([
    [
      "the wallet did not answer the chain read",
      "The app could not finish its checks before sending, so nothing was sent.",
    ],
    [
      "the wallet is on another account",
      `Your wallet was not on account ${shortenAddress(getAddress(JUROR))}, so nothing was sent.`,
    ],
    ["a stake change was still being processed", "Your last request is still being processed."],
  ] as const)("asks again when nothing was sent because %s", async (cause, words) => {
    const silent = cause === "the wallet did not answer the chain read";
    const { t, send } = setup(undefined, undefined, undefined, silent ? "silent" : undefined);
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    if (cause === "the wallet is on another account") t.switchAccount(OTHER);
    // Core's own lock answers: another send for the account started between the window's check and core's.
    if (cause === "a stake change was still being processed")
      vi.mocked(sendStake).mockResolvedValueOnce({ ok: false, error: "in-flight" });
    await user.click(yes);
    // The 5 minute wait ends when the test says, once core waits on it.
    await waitFor(() => {
      if (silent)
        act(() => {
          t.clock.fireLong();
        });
      expect(confirm.getByText(words)).toBeDefined();
    });
    expect(confirm.getByText("Unstake all of your PNK from this court?")).toBeDefined();
    expect(confirm.getByRole("button", { name: "Yes" })).toBeDefined();
    expect(send.sent).toEqual([]);
  });

  it("shows a warning result as the library's AlertMessage ships it, with its words and its transaction line in the text colour", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await pressYes(user, t);
    // No receipt comes: after its 20 s the send gives a result that is not known yet.
    send.answer.resolve(txHash(5));
    const receipt = (await confirm.findByText("The result is not known yet.")).closest('[role="alert"]') as HTMLElement;
    const words = within(receipt).getByText(
      "Not confirmed after 10 minutes. The app keeps checking while this page is open. Wait for it before you change this stake again.",
    );
    const box = words.parentElement?.parentElement as HTMLElement;
    expect(colourClasses(box)).toEqual(stockColours(<AlertMessage variant="warning" title="Title" msg="Message" />));
    expect(toneTextAround(words, box)).toEqual([]);
    // The Transaction line sets no colour of its own: no Warning or Error inherited from anywhere above it.
    const line = within(receipt).getByRole("link").closest("p") as HTMLElement;
    expect(inheritedToneText(line)).toEqual([]);
  });

  it("keeps the open-request notice under a result while the wallet still holds the request, also after the juror closes the result", async () => {
    const { t } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await pressYes(user, t);
    act(() => {
      t.clock.fireLong();
    });
    const words = await confirm.findByText("Your wallet has not answered this request for 5 minutes.");
    expect(confirm.getByText("A request is still open in your wallet. Answer or reject it there.")).toBeDefined();
    expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
    const receipt = words.closest('[role="status"],[role="alert"]') as HTMLElement;
    await user.click(within(receipt).getByRole("button", { name: "Close" }));
    expect(dialog()).not.toBeNull();
    expect(confirm.getByText("A request is still open in your wallet. Answer or reject it there.")).toBeDefined();
    expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
  });

  it("keeps the card and the queued request's note when a queued top-up restores a stake", async () => {
    const { t, send } = setup(queuedTopUp());
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const note = await confirm.findByText(
      "You leave this court now, but your queued request for it runs later. If nothing changes before the queue runs, it then sets your stake here to 80,000 PNK.",
    );
    expectStockWarningNote(note);
    // What leaves now (5,000) is not the court's shown stake (80,000): no stake line.
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await pressYes(user, t);
    exitMined(t, COURT, 80_000n * E18);
    t.receipts.set(txHash(2), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    send.answer.resolve(txHash(2));
    const window = within(await screen.findByRole("dialog"));
    expect(await window.findByText(LEFT)).toBeDefined();
    expectStockWarningNote(window.getByText(KEPT_NOTE));
    expect(window.queryByText(/You leave this court now/)).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole("main", { hidden: true }).textContent).toContain("80,000");
    });
    expect(unstakeButtons()).toHaveLength(2);
  });

  it.each([
    ["one queued request", [80_000n * E18], "80,000 PNK"],
    ["two queued requests, the last one named", [80_000n * E18, 90_000n * E18], "90,000 PNK"],
  ] as const)(
    "says a stake only in the queue stays queued, with Yes off and No working: %s",
    async (_name, values, named) => {
      const { t, send } = setup(queuedOnly(values, 1));
      const user = userEvent.setup();
      const confirm = await openAsStakingOpens(user, t);
      const note = await confirm.findByText(
        `Your stake in this court is still in the queue (${named}). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.`,
      );
      expectStockWarningNote(note);
      expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
      // The queued request's warning is the reason: no second one.
      expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
      await expectYesOffNoOn(confirm, t, send);
      await user.click(confirm.getByRole("button", { name: "No" }));
      expect(dialog()).toBeNull();
      expect(send.sent).toEqual([]);
    },
  );

  it.each([
    ["the generating phase", 1],
    ["the drawing phase", 2],
  ] as const)(
    "keeps Yes on while staking is paused for a stake only in the queue, and sends setStake(court, 0): %s",
    async (_name, phase) => {
      const { t, send } = setup(queuedOnly(undefined, phase));
      const user = userEvent.setup();
      const confirm = await openConfirm(user);
      expect(await confirm.findByText(PAUSED)).toBeDefined();
      expect(confirm.queryByText(/still in the queue/)).toBeNull();
      expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
      await pressYes(user, t);
      expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
    },
  );

  it("keeps Yes on when the court has an applied stake and its queued exit makes its shown stake 0, and sends setStake(court, 0)", async () => {
    const spec = stakingSpec(1, [
      [COURT, BASE],
      [8n, 2_000n * E18],
    ]);
    spec.last = spec.next;
    spec.queue = [[spec.next, JUROR, COURT, 0n]];
    // ExtraViews counts the queued exit: the court's shown stake is 0 while 5,000 is still applied.
    spec.viewStakes = [
      [COURT, 0n],
      [8n, 2_000n * E18],
    ];
    const { t, send } = setup(spec);
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    // The queued exit leaves the court at 0 after the exit too: no queued request's warning, which would warn of nothing.
    // The only words about the queue are the queued exit's note.
    expect(confirm.queryByText(/sets your stake here to/)).toBeNull();
    expect(confirm.getAllByText(/queue/)).toEqual([confirm.getByText(EXIT_QUEUED)]);
    await pressYes(user, t);
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("turns Yes off with the no-stake line when the court has no stake and its queued request would be dropped", async () => {
    // 500 PNK is below the court's min stake (1,000): the queue drops the request, so nothing ever applies here.
    const { t, send } = setup(queuedOnly([500n * E18], 1));
    const user = userEvent.setup();
    const confirm = await openAsStakingOpens(user, t);
    expect(
      await confirm.findByText(
        "If nothing changes before the queue runs, your queued request for Humanity Court (500 PNK) will be dropped then: it is below that court's min stake.",
      ),
    ).toBeDefined();
    expect(confirm.getByText(NOTHING_TO_UNSTAKE)).toBeDefined();
    expect(confirm.queryByText(/still in the queue/)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
  });

  it("turns Yes off with the no-stake line when the court has no stake and the queue was not scanned", async () => {
    const spec = queuedOnly(undefined, 1);
    // 2,049 pending requests: more than the read scans, so it cannot see the one for this court.
    spec.last = spec.next + 2048n;
    const { t, send } = setup(spec);
    const user = userEvent.setup();
    const confirm = await openAsStakingOpens(user, t);
    expect(await confirm.findByText(QUEUE_UNKNOWN)).toBeDefined();
    expect(confirm.getByText(NOTHING_TO_UNSTAKE)).toBeDefined();
    expect(confirm.queryByText(/still in the queue/)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
  });

  it.each([
    [
      "its queued request would be dropped",
      () => queuedOnly([500n * E18], 1),
      "If nothing changes before the queue runs, your queued request for Humanity Court (500 PNK) will be dropped then: it is below that court's min stake.",
    ],
    [
      "the queue was not scanned",
      () => {
        const spec = queuedOnly(undefined, 1);
        spec.last = spec.next + 2048n;
        return spec;
      },
      QUEUE_UNKNOWN,
    ],
  ] as const)(
    "keeps the queue's warning beside the read's failure line, in place of the no-stake line, when a re-read fails and the court has no stake: %s",
    async (_name, spec, warning) => {
      const { t, send } = setup(spec());
      const user = userEvent.setup();
      const confirm = await openAsStakingOpens(user, t);
      await confirm.findByText(NOTHING_TO_UNSTAKE);
      // The window's live read runs again and fails: no call answers.
      t.chain.answers.length = 0;
      await act(() => t.client.invalidateQueries());
      expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
      expect(confirm.getByText(warning)).toBeDefined();
      expect(confirm.getByRole("button", { name: "Retry staking figures" })).toBeDefined();
      expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
      expect(confirm.queryByText(/still in the queue/)).toBeNull();
      await expectYesOffNoOn(confirm, t, send);
    },
  );

  it("turns Yes off once staking opens for a stake only in the queue, after the changed result, with focus kept in the window", async () => {
    const { t, send } = setup(queuedOnly(undefined, 1));
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    expect(confirm.getByText(PAUSED)).toBeDefined();
    t.chain.spec.phase = 0;
    t.chain.refresh();
    await user.click(yes);
    expect(await confirm.findByText(/Something changed since you opened this, so nothing was sent\./)).toBeDefined();
    expect(await confirm.findByText(/^Your stake in this court is still in the queue \(80,000 PNK\)\./)).toBeDefined();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
    const active = document.activeElement;
    expect(active !== null && (dialog()?.contains(active) ?? false), "focus inside the window").toBe(true);
    expect(active?.matches(":disabled"), "focus on a disabled control").toBe(false);
  });

  it("turns Yes off with the no-stake line alone when the court's stake left after its card was listed", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    // Another tab's exit is mined: the cards were read before it, the window reads after it.
    exitMined(t, COURT);
    const confirm = await openConfirm(user);
    expect(await confirm.findByText(NOTHING_TO_UNSTAKE)).toBeDefined();
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    expect(confirm.queryByText(/still in the queue/)).toBeNull();
    expect(confirm.queryByText(/queue/)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
  });

  it("keeps Yes busy with its progress and no no-stake line when the court's stake leaves while the send runs", async () => {
    const { t } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await confirm.findByText("Your stake in this court: 5,000 PNK");
    await pressYes(user, t);
    // Another tab's exit is mined while the wallet holds this request, and the window's live read runs again.
    exitMined(t, COURT);
    await act(() => t.client.invalidateQueries());
    const window = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
      expect(window.querySelectorAll(".animate-pulse")).toHaveLength(0);
    });
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(isBusy(confirm.getByRole("button", { name: "Yes" }))).toBe(true);
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(false);
    expect(within(confirm.getByRole("status")).getByText(/^Waiting for your wallet\./)).toBeDefined();
  });

  it("keeps Yes busy with its progress and no failure line when the court's stake leaves while the send runs and a later re-read fails", async () => {
    const { t } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await confirm.findByText("Your stake in this court: 5,000 PNK");
    await pressYes(user, t);
    exitMined(t, COURT);
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    });
    // The window's live read runs again and fails: no call answers.
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      const reads = t.client.getQueryCache().findAll({ queryKey: ["court", "staking"] });
      expect(reads.some((read) => read.state.status === "error" && read.state.fetchStatus === "idle")).toBe(true);
    });
    expect(confirm.queryAllByText("This court's stake could not be checked.")).toHaveLength(0);
    expect(confirm.queryByRole("button", { name: "Retry staking figures" })).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(isBusy(confirm.getByRole("button", { name: "Yes" }))).toBe(true);
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(false);
    expect(within(confirm.getByRole("status")).getByText(/^Waiting for your wallet\./)).toBeDefined();
  });

  it("drops the queued-only reason, with no failure line, while the send runs and a re-read fails after a queued stake applied", async () => {
    const { t } = setup(queuedTopUp());
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await pressYes(user, t);
    // Another tab's exit is mined while the wallet holds this request: the court's only stake is the queued top-up.
    exitMined(t, COURT, 80_000n * E18);
    await act(() => t.client.invalidateQueries());
    expect(await confirm.findByText(/^Your stake in this court is still in the queue \(80,000 PNK\)\./)).toBeDefined();
    // The queue runs on the chain, then the window's live read runs again and fails: no call answers.
    const { spec } = t.chain;
    spec.applied = [[COURT, 80_000n * E18], ...spec.applied];
    spec.queue = [];
    spec.next = spec.last + 1n;
    t.chain.refresh();
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      const reads = t.client.getQueryCache().findAll({ queryKey: ["court", "staking"] });
      expect(reads.some((read) => read.state.status === "error" && read.state.fetchStatus === "idle")).toBe(true);
    });
    expect(confirm.queryByText(/still in the queue/)).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(confirm.queryAllByText("This court's stake could not be checked.")).toHaveLength(0);
    expect(confirm.queryByRole("button", { name: "Retry staking figures" })).toBeNull();
    expect(isBusy(confirm.getByRole("button", { name: "Yes" }))).toBe(true);
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(false);
    expect(within(confirm.getByRole("status")).getByText(/^Waiting for your wallet\./)).toBeDefined();
  });

  it("keeps the card's own Unstake All busy, not off, with no reason line, when its court's stake becomes only queued while the send runs", async () => {
    // COURT has 5,000 PNK applied and a request queued that sets it to 80,000.
    const { t } = setup(queuedTopUp());
    const user = userEvent.setup();
    await openConfirm(user);
    const own = unstakeButtons()[0] as HTMLElement;
    let card: HTMLElement = own;
    while (card.querySelector("h2") === null) card = card.parentElement as HTMLElement;
    expect(
      within(card).getByText(
        "Staking 75,000 PNK more in this court is queued. Until the queue runs, your stake here stays 5,000 PNK.",
      ),
    ).toBeDefined();
    await pressYes(user, t);
    // Another tab's exit is mined while the wallet holds this request; the queued request keeps a stake there only in
    // the queue. The page reads again.
    exitMined(t, COURT, 80_000n * E18);
    await act(() => t.client.invalidateQueries());
    // The card read the new state: its marked figure's note is now the queued join's, which describes no button.
    await waitFor(() => {
      expect(
        within(card).getByText(
          "Staking 80,000 PNK in this court is queued. Until the queue runs, you have no stake here.",
        ),
      ).toBeDefined();
    });
    expect(within(card).getByText("Queued")).toBeDefined();
    expect(isBusy(own)).toBe(true);
    expect(own.hasAttribute("disabled")).toBe(false);
    // Described only by the page's note on the request open in the wallet: a card busy with its own send has no reason
    // line.
    const waiting = screen.getByText("A request is still open in your wallet. Answer or reject it there.");
    expect(own.getAttribute("aria-describedby")).toBe(waiting.closest("[id]")?.id);
    expect(within(card).queryByText(/changes nothing/)).toBeNull();
  });

  it("shows the read's failure line with Retry, not why Yes is off, when a re-read fails after the queued stake applied, and Yes comes back on Retry", async () => {
    const { t, send } = setup(queuedOnly(undefined, 1));
    const user = userEvent.setup();
    const confirm = await openAsStakingOpens(user, t);
    await confirm.findByText(/still in the queue/);
    await expectYesOffNoOn(confirm, t, send);
    // The queue runs on the chain: the queued 80,000 is now the court's applied stake.
    const { spec } = t.chain;
    spec.applied = [[COURT, 80_000n * E18], ...spec.applied];
    spec.queue = [];
    spec.next = spec.last + 1n;
    t.chain.refresh();
    // The window's live read runs again and fails: no call answers.
    const answers = [...t.chain.answers];
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    expect(confirm.queryByText(/still in the queue/)).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
    t.chain.answers.push(...answers);
    await user.click(confirm.getByRole("button", { name: "Retry staking figures" }));
    expect(await confirm.findByText("Your stake in this court: 80,000 PNK")).toBeDefined();
    expect(confirm.queryByText("This court's stake could not be checked.")).toBeNull();
    await pressYes(user, t);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("shows Retry busy and still pressable while its re-read runs, when a re-read fails with nothing to unstake, then the read's answer", async () => {
    const { t, send } = setup(queuedOnly(undefined, 1));
    const user = userEvent.setup();
    const confirm = await openAsStakingOpens(user, t);
    await confirm.findByText(/still in the queue/);
    // The queue runs on the chain: the queued 80,000 is now the court's applied stake.
    const { spec } = t.chain;
    spec.applied = [[COURT, 80_000n * E18], ...spec.applied];
    spec.queue = [];
    spec.next = spec.last + 1n;
    t.chain.refresh();
    // The window's live read runs again and fails: no call answers.
    const answers = [...t.chain.answers];
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    const retry = confirm.getByRole("button", { name: "Retry staking figures" });
    expect(isBusy(retry)).toBe(false);
    // Retry's read waits until the test lets it go.
    t.chain.answers.push(...answers);
    const read = holdAnswer();
    page.heldStaking = read.promise;
    await user.click(retry);
    await waitFor(() => {
      expect(isBusy(retry)).toBe(true);
    });
    expect(retry.hasAttribute("disabled")).toBe(false);
    expect(confirm.getAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    await expectYesOffNoOn(confirm, t, send);
    read.resolve(undefined);
    expect(await confirm.findByText("Your stake in this court: 80,000 PNK")).toBeDefined();
    expect(confirm.queryByText("This court's stake could not be checked.")).toBeNull();
    expect(confirm.queryByRole("button", { name: "Retry staking figures" })).toBeNull();
  });

  it("keeps the queue's other warning while the send runs with a failed re-read, and brings back the failure line with Retry when the send asks again", async () => {
    const spec = stakingSpec(1, [
      [COURT, BASE],
      [8n, 2_000n * E18],
    ]);
    // 2,049 pending requests: more than the read scans.
    spec.last = spec.next + 2048n;
    const NOT_CHECKED = "This court's stake could not be checked.";
    const { t, send } = setup(spec);
    // The send waits until the test gives it its result. It ends also when the test ends first, so no send stays open
    // into the next test.
    const ends = holdAnswer();
    let result: StakeSendResult = { ok: false, error: "failed" };
    vi.mocked(sendStake).mockImplementationOnce(async () => {
      await ends.promise.catch(() => undefined);
      return result;
    });
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await confirm.findByText("Your stake in this court: 5,000 PNK");
    expect(confirm.getByText(QUEUE_UNKNOWN)).toBeDefined();
    const yes = confirm.getByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    await user.click(yes);
    await waitFor(() => {
      expect(isBusy(yes)).toBe(true);
    });
    // Another tab's exit is mined while the send runs, and the window's live read runs again.
    exitMined(t, COURT);
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    });
    const fresh = await t.shownRead(COURT);
    // The window's live read runs again and fails: no call answers.
    const answers = [...t.chain.answers];
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      const reads = t.client.getQueryCache().findAll({ queryKey: ["court", "staking"] });
      expect(reads.some((each) => each.state.status === "error" && each.state.fetchStatus === "idle")).toBe(true);
    });
    expect(confirm.getByText(QUEUE_UNKNOWN)).toBeDefined();
    expect(confirm.queryAllByText(NOT_CHECKED)).toHaveLength(0);
    expect(confirm.queryByRole("button", { name: "Retry staking figures" })).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    // The send ends with nothing sent: the court's state changed before the request.
    result = {
      ok: false,
      error: "state-changed",
      check: checkStake(fresh, COURT, 0n),
      state: { ok: true, read: fresh },
    };
    ends.resolve(undefined);
    expect(await confirm.findByText(/Something changed since you opened this, so nothing was sent\./)).toBeDefined();
    expect(await confirm.findAllByText(NOT_CHECKED)).not.toHaveLength(0);
    expect(confirm.getByRole("button", { name: "Retry staking figures" })).toBeDefined();
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
    // Retry reads again: the reason shows. A later re-read fails again, the asks-again result still the last one.
    t.chain.answers.push(...answers);
    await user.click(confirm.getByRole("button", { name: "Retry staking figures" }));
    expect(await confirm.findByText(NOTHING_TO_UNSTAKE)).toBeDefined();
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    expect(await confirm.findAllByText(NOT_CHECKED)).not.toHaveLength(0);
    expect(confirm.getByRole("button", { name: "Retry staking figures" })).toBeDefined();
    expect(confirm.getByText(QUEUE_UNKNOWN)).toBeDefined();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
  });

  it("asks again with the fresh decision when the state changed before Yes, and sends only on the next press", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await confirm.findByText("Your stake in this court: 5,000 PNK");
    // A queued request for this court appears after the window showed its read.
    t.chain.spec.last = t.chain.spec.next;
    t.chain.spec.queue = [[t.chain.spec.next, JUROR, COURT, 80_000n * E18]];
    t.chain.refresh();
    await user.click(confirm.getByRole("button", { name: "Yes" }));
    expect(await confirm.findByText(/Something changed since you opened this, so nothing was sent\./)).toBeDefined();
    expect(confirm.getByText("Review what the window shows now.")).toBeDefined();
    expect(send.sent).toEqual([]);
    expect(confirm.getByText("Unstake all of your PNK from this court?")).toBeDefined();
    expect(await confirm.findByText(/You leave this court now, but your queued request/)).toBeDefined();
    await pressYes(user, t);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("shows a result where nothing changed with Close only: a rejected request", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await pressYes(user, t);
    send.answer.reject(rejection());
    expect(await confirm.findByText(/You rejected the request in your wallet\./)).toBeDefined();
    expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
    expect(confirm.queryByText("Unstake all of your PNK from this court?")).toBeNull();
    expect(confirm.getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
  });

  it("puts the switch in Yes' place after a wrong-chain result, sends nothing, and gives Yes back after the switch", async () => {
    page.switchTo.mockResolvedValueOnce({ ok: false, reason: "rejected" }).mockResolvedValueOnce({ ok: true });
    const { t, send } = setup(undefined, undefined, undefined, 100);
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    await user.click(yes);
    const title = await confirm.findByText(/Your wallet was not on Ethereum Mainnet, so nothing was sent\./);
    expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
    await user.click(confirm.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
    // The switch's answer is the result's own line, in the Error colour: the nearest colour up to the result.
    const answer = await confirm.findByText("The switch did not go through. Press Switch again.");
    expect(nearestInk(answer, receiptAround(title, answer)), "the switch's answer").toEqual([
      "text-klerosUIComponentsError",
    ]);
    await user.click(confirm.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
    await waitFor(() => {
      expect(confirm.queryByRole("button", { name: /^Switch to/ })).toBeNull();
    });
    expect(page.switchTo.mock.calls).toEqual([[1], [1]]);
    expect(confirm.getByRole("button", { name: "Yes" })).toBeDefined();
    expect(send.sent).toEqual([]);
    expect(t.log).not.toContain("sendTransaction");
  });

  it("moves a result that comes after the window closed to one toast, the card busy until then", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await openConfirm(user);
    await pressYes(user, t);
    await user.keyboard("{Escape}");
    expect(dialog()).toBeNull();
    const [own, other] = unstakeButtons() as [HTMLElement, HTMLElement];
    expect(isBusy(own)).toBe(true);
    expect(other.hasAttribute("disabled")).toBe(true);
    // The wallet still holds the request: the note says to answer it there, not to wait.
    const waiting = screen.getByText("A request is still open in your wallet. Answer or reject it there.");
    expect(other.getAttribute("aria-describedby")).toBe(waiting.closest("[id]")?.id);
    expect(screen.queryByText(/still being processed/)).toBeNull();
    for (const button of screen.getAllByRole("button", { name: "Stake" }))
      expect(button.hasAttribute("disabled")).toBe(false);
    await user.click(own);
    expect(dialog()).toBeNull();
    // The wallet answered; the node holds its answer to the receipt read.
    const receipt = holdAnswer();
    t.receipts.set(txHash(3), receipt.promise);
    send.answer.resolve(txHash(3));
    const note = await screen.findByText(
      "Your last request is still being processed. You can send another once it finishes.",
    );
    // Still busy while the receipt is awaited: the card's own send has no result yet.
    expect(isBusy(unstakeButtons()[0] as HTMLElement)).toBe(true);
    expect(other.getAttribute("aria-describedby")).toBe(note.closest("[id]")?.id);
    expect(screen.queryByText("A request is still open in your wallet. Answer or reject it there.")).toBeNull();
    exitMined(t, COURT);
    receipt.resolve(mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    expect(await screen.findByText(LEFT)).toBeDefined();
    expect(screen.getAllByText(LEFT)).toHaveLength(1);
    expect(screen.getByText("Humanity Court on Ethereum Mainnet")).toBeDefined();
    expect(dialog()).toBeNull();
  });

  it("sends another account's result on the same court number to the toast, never to its window", async () => {
    const { t, send, rerender } = setup();
    const user = userEvent.setup();
    await openConfirm(user);
    await pressYes(user, t);
    // The juror switches accounts in the wallet, and the page follows.
    t.switchAccount(OTHER);
    page.subject = { chainId: 1, account: OTHER };
    rerender();
    expect(dialog()).toBeNull();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(1);
    });
    await user.click(unstakeButtons()[0] as HTMLElement);
    const other = within(await screen.findByRole("dialog"));
    expect(other.getByRole("heading", { name: "Unstake from Humanity Court" })).toBeDefined();
    exitMined(t, COURT);
    t.receipts.set(txHash(4), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    send.answer.resolve(txHash(4));
    const left = "Stake set. The stake in Humanity Court is now 0 PNK.";
    expect(await screen.findByText(left)).toBeDefined();
    expect(screen.getAllByText(/The stake in Humanity Court/)).toHaveLength(1);
    expect(
      screen.getByText(new RegExp(`^Humanity Court on Ethereum Mainnet, account ${shortenAddress(JUROR)}$`, "i")),
    ).toBeDefined();
    expect(other.queryByText(left)).toBeNull();
    expect(other.getByText("Unstake all of your PNK from this court?")).toBeDefined();
  });

  it("sends setStake(court, 0) when only the court's stake moved after the window showed it", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    await confirm.findByText("Your stake in this court: 5,000 PNK");
    t.chain.spec.applied = [
      [COURT, 6_000n * E18],
      [8n, 2_000n * E18],
    ];
    t.chain.spec.viewStakes = t.chain.spec.applied;
    t.chain.refresh();
    await pressYes(user, t);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("keeps Yes disabled while the court's stake cannot be checked, with its Retry", async () => {
    const spec = stakingSpec(1, [
      [COURT, BASE],
      [8n, 2_000n * E18],
    ]);
    const { t } = setup(spec);
    // No call answers from here on: every staking read fails.
    t.chain.answers.length = 0;
    const confirm = await openConfirm(userEvent.setup());
    expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    expect(confirm.getByRole("button", { name: "Retry staking figures" })).toBeDefined();
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(true);
    expect(t.log).not.toContain("sendTransaction");
  });

  it("keeps Yes disabled on an earlier answer, and marks its stake not refreshed when the window's own read fails", async () => {
    const { t } = setup();
    const user = userEvent.setup();
    const first = await openConfirm(user);
    await first.findByText("Your stake in this court: 5,000 PNK");
    await user.click(first.getByRole("button", { name: "No" }));
    // No call answers from here on: the second opening's own read fails.
    t.chain.answers.length = 0;
    const second = await openConfirm(user);
    const badge = await second.findByText("Not refreshed");
    expect(colourClasses(badge)).toEqual(stockColours(<StatusBadge tone="warning">Not refreshed</StatusBadge>));
    expect(toneTextAround(badge, badge)).toEqual([]);
    expect(second.getByText(/Your stake in this court: 5,000 PNK/)).toBeDefined();
    expect(second.getAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    const yes = second.getByRole("button", { name: "Yes" });
    expect(yes.hasAttribute("disabled")).toBe(true);
    await user.click(yes);
    expect(t.log).not.toContain("sendTransaction");
  });

  it("shows no stake line on an earlier answer with nothing to unstake when the window's own read fails", async () => {
    const { t } = setup();
    const user = userEvent.setup();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    // Another tab's exit is mined: the cards were read before it, the first opening reads after it.
    exitMined(t, COURT);
    const first = await openConfirm(user);
    await first.findByText(NOTHING_TO_UNSTAKE);
    await user.click(first.getByRole("button", { name: "No" }));
    // No call answers from here on: the second opening's own read fails.
    t.chain.answers.length = 0;
    const second = await openConfirm(user);
    expect(await second.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    expect(second.queryByText(/Your stake in this court:/)).toBeNull();
    expect(second.queryByText("Not refreshed")).toBeNull();
    expect(second.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(true);
    expect(t.log).not.toContain("sendTransaction");
  });

  it("shows the skeleton and no no-stake line on an earlier answer with nothing to unstake while the window's own read runs", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    // Another tab's exit is mined: the cards were read before it, the first opening reads after it.
    exitMined(t, COURT);
    const first = await openConfirm(user);
    await first.findByText(NOTHING_TO_UNSTAKE);
    await user.click(first.getByRole("button", { name: "No" }));
    // The second opening's own read waits until the test lets it go.
    const read = holdAnswer();
    page.heldStaking = read.promise;
    const second = await openConfirm(user);
    // The decision's place, right after the question, holds the skeleton.
    const question = await second.findByText("Unstake all of your PNK from this court?");
    await waitFor(() => {
      expect(question.nextElementSibling?.classList.contains("animate-pulse")).toBe(true);
    });
    expect(second.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(second.queryByText(/Your stake in this court:/)).toBeNull();
    expect(second.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(true);
    read.resolve(undefined);
    expect(await second.findByText(NOTHING_TO_UNSTAKE)).toBeDefined();
    await expectYesOffNoOn(second, t, send);
  });

  it("keeps Yes disabled while the check blocks: a court the chain does not have", async () => {
    // The page's reads name court 9 (a node ahead); the staking read's node has no court 9.
    page.extra = [9n];
    const { t } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user, 2, 3);
    expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    expect(confirm.getByRole("button", { name: "Retry staking figures" })).toBeDefined();
    expect(confirm.queryByText(/does not exist/)).toBeNull();
    const yes = confirm.getByRole("button", { name: "Yes" });
    expect(yes.hasAttribute("disabled")).toBe(true);
    await user.click(yes);
    expect(t.log).not.toContain("sendTransaction");
  });

  it("finds a court the read did not have on Retry: Retry busy while it reads, then the stake, no check line and Yes on", async () => {
    // The page's reads name court 9 (a node ahead); the staking read's node has no court 9 yet.
    page.extra = [9n];
    const { t } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user, 2, 3);
    expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    const retry = confirm.getByRole("button", { name: "Retry staking figures" });
    expect(isBusy(retry)).toBe(false);
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(true);
    // The chain now has court 9, with an applied stake of 3,000 PNK, and lists it itself.
    const { spec } = t.chain;
    spec.applied = [...spec.applied, [9n, 3_000n * E18]];
    spec.viewSlots = spec.viewSlots.map((slot, at) => (at === 2 ? 10n : slot));
    spec.viewStakes = [...spec.viewStakes, [9n, 3_000n * E18]];
    spec.viewStaked += 3_000n * E18;
    spec.minStakes = [...spec.minStakes, [9n, 1_000n * E18]];
    t.chain.refresh();
    page.extra = [];
    // Retry's read waits until the test lets it go.
    const read = holdAnswer();
    page.heldStaking = read.promise;
    await user.click(retry);
    await waitFor(() => {
      expect(isBusy(retry)).toBe(true);
    });
    expect(retry.hasAttribute("disabled")).toBe(false);
    expect(confirm.getAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(true);
    read.resolve(undefined);
    expect(await confirm.findByText("Your stake in this court: 3,000 PNK")).toBeDefined();
    expect(confirm.queryByText("This court's stake could not be checked.")).toBeNull();
    expect(confirm.queryByRole("button", { name: "Retry staking figures" })).toBeNull();
    await waitFor(() => {
      expect(confirm.getByRole("button", { name: "Yes" }).hasAttribute("disabled")).toBe(false);
    });
  });

  it.each([
    ["staking open", 0],
    ["staking paused", 1],
  ])("shows no queued exit's line when the court's applied stake is the one shown: %s", async (_name, phase) => {
    setup(
      stakingSpec(
        1,
        [
          [COURT, BASE],
          [8n, 2_000n * E18],
        ],
        { phase },
      ),
    );
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    expect(await confirm.findByText("Your stake in this court: 5,000 PNK")).toBeDefined();
    expect(confirm.queryByText(/^Unstaking from this court is queued\./)).toBeNull();
  });
});

describe("a court whose exit is queued", () => {
  /** The court cards' names, in the page's order. */
  const names = () => screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);

  it("is listed from the applied list after ExtraViews' courts, with its line, and Yes sends setStake(court, 0) while staking is open", async () => {
    const { t, send } = setup(queuedExit(0));
    const user = userEvent.setup();
    await waitFor(() => {
      expect(names()).toEqual(["Technical", "Humanity Court"]);
    });
    const line = await screen.findByText(EXIT_QUEUED);
    const unstake = unstakeButtons()[1] as HTMLElement;
    expect(unstake.hasAttribute("disabled")).toBe(false);
    expect(unstake.getAttribute("aria-describedby")).toBeNull();
    expect(line.id).not.toBe("");
    const confirm = await openConfirm(user, 1);
    expect(await confirm.findByRole("heading", { name: "Unstake from Humanity Court" })).toBeDefined();
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    expect(confirm.queryByText(/sets your stake here to/)).toBeNull();
    expect(confirm.getAllByText(/queue/)).toEqual([confirm.getByText(EXIT_QUEUED)]);
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    await pressYes(user, t);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("turns Yes off with the queued exit's line, and no forecast of a queued request, once staking pauses with the window open", async () => {
    const { t, send } = setup(queuedExit(0));
    const user = userEvent.setup();
    const confirm = await openConfirm(user, 1);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    t.chain.spec.phase = 1;
    t.chain.refresh();
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(true);
    });
    // The same words, now the reason, shown once.
    expect(confirm.getAllByText(EXIT_QUEUED)).toHaveLength(1);
    expect(confirm.queryByText(PAUSED)).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
    // The card behind, on its own read of the court's stake, turns its Unstake All off, described by the same words.
    await waitFor(() => {
      expect(unstakeButtons()[1]?.hasAttribute("disabled")).toBe(true);
    });
    const described = unstakeButtons()[1]?.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe(rendered(EXIT_QUEUED));
  });

  it("keeps its line as a note while a wallet request is open, its Unstake All described by the notice alone", async () => {
    const { openRequest, signature } = setup(queuedExit(0));
    await screen.findByText(EXIT_QUEUED);
    openRequest();
    const notice = await screen.findByText("A request is still open in your wallet. Answer or reject it there.");
    const id = notice.closest("[id]")?.id;
    const unstake = unstakeButtons()[1] as HTMLElement;
    expect(unstake.hasAttribute("disabled")).toBe(true);
    expect(unstake.getAttribute("aria-describedby")).toBe(id);
    expect(screen.getByText(EXIT_QUEUED)).toBeDefined();
    await act(async () => {
      signature.resolve("0x");
      await signature.promise;
    });
    await waitFor(() => {
      expect(unstake.hasAttribute("disabled")).toBe(false);
    });
    expect(unstake.getAttribute("aria-describedby")).toBeNull();
  });

  it("lists the General Court from the applied list, where its id is 0, while its exit is queued", async () => {
    const spec = queuedExit(0);
    // The General Court (0) in COURT's place: applied, exit queued, gone from ExtraViews' list.
    spec.applied = spec.applied.map(([court, stake]) => [court === COURT ? 0n : court, stake]);
    spec.queue = spec.queue.map(([index, account, court, value]) => [
      index,
      account,
      court === COURT ? 0n : court,
      value,
    ]);
    spec.viewStakes = spec.viewStakes.map(([court, stake]) => [court === COURT ? 0n : court, stake]);
    spec.minStakes = [...spec.minStakes, [0n, 1000n * E18]];
    setup(spec);
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    expect(await screen.findByText(EXIT_QUEUED)).toBeDefined();
  });

  it.each([
    ["neither list has a court", () => stakingSpec(1, []), 0],
    ["only the applied list has one, its exit queued", () => queuedExit(1, []), 1],
  ] as const)("shows the words for no court yet only when neither list has a court: %s", async (_name, spec, cards) => {
    setup(spec());
    if (cards === 0) {
      expect(await screen.findByText("You have not joined any courts yet")).toBeDefined();
      expect(screen.queryByRole("group", { name: "Your PNK" })).toBeNull();
      expect(screen.queryAllByRole("button", { name: "Unstake All" })).toHaveLength(0);
      return;
    }
    expect(await screen.findByText(EXIT_QUEUED)).toBeDefined();
    expect(unstakeButtons()).toHaveLength(cards);
    expect(screen.queryByText("You have not joined any courts yet")).toBeNull();
    // The band: no stake left after the queue, 5,000 PNK applied now.
    const band = screen.getByRole("group", { name: "Your PNK" });
    await waitFor(() => {
      expect(within(band).queryByText("Queued")?.parentElement?.textContent).toBe("0PNKQueued");
    });
  });
});

describe("the Unstake All window on a court whose exit is queued", () => {
  it("shows the queued exit's line as a plain note beside a usable Yes while staking is open, and keeps it while the send runs", async () => {
    const { t, send } = setup(queuedExit(0));
    const user = userEvent.setup();
    const confirm = await openConfirm(user, 1);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    const line = confirm.getByText(EXIT_QUEUED);
    // The window's notes look: the library's plain InfoCard, the line its words.
    const note = line.closest('[role="note"]');
    expect(note).not.toBeNull();
    expect(colourClasses(note as Element)).toEqual(stockColours(<InfoCard>words</InfoCard>));
    expect(confirm.getAllByText(EXIT_QUEUED)).toHaveLength(1);
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await pressYes(user, t);
    expect(isBusy(confirm.getByRole("button", { name: "Yes" }))).toBe(true);
    expect(confirm.getByText(EXIT_QUEUED)).toBeDefined();
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
  });

  it("shows the read's failure line with Retry in place of the queued exit's line when a re-read fails while staking is paused, and the line on Retry", async () => {
    const { t, send } = setup(queuedExit(0));
    const user = userEvent.setup();
    const confirm = await openConfirm(user, 1);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    t.chain.spec.phase = 1;
    t.chain.refresh();
    await act(() => t.client.invalidateQueries());
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(true);
    });
    expect(confirm.getAllByText(EXIT_QUEUED)).toHaveLength(1);
    // The window's live read runs again and fails: no call answers. The kept answer may be out of date (the queue may
    // have run, or another request come), so its line goes and the read's one failure line says why Yes is off.
    const answers = [...t.chain.answers];
    t.chain.answers.length = 0;
    await act(() => t.client.invalidateQueries());
    expect(await confirm.findAllByText("This court's stake could not be checked.")).not.toHaveLength(0);
    expect(confirm.queryByText(EXIT_QUEUED)).toBeNull();
    expect(confirm.queryByText(NOTHING_TO_UNSTAKE)).toBeNull();
    expect(confirm.getAllByRole("button", { name: "Retry staking figures" })).toHaveLength(1);
    await expectYesOffNoOn(confirm, t, send);
    t.chain.answers.push(...answers);
    await user.click(confirm.getByRole("button", { name: "Retry staking figures" }));
    expect(await confirm.findByText(EXIT_QUEUED)).toBeDefined();
    expect(confirm.queryByText("This court's stake could not be checked.")).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
  });
});

describe("a card's queued change note", () => {
  it("keeps the note while a wallet request is open, its Unstake All described by the notice alone", async () => {
    const { openRequest, signature } = setup(queuedTopUp());
    const words =
      "Staking 75,000 PNK more in this court is queued. Until the queue runs, your stake here stays 5,000 PNK.";
    const line = await screen.findByText(words);
    const unstake = unstakeButtons()[0] as HTMLElement;
    expect(unstake.hasAttribute("disabled")).toBe(false);
    expect(unstake.getAttribute("aria-describedby")).toBeNull();
    expect(line.id).not.toBe("");
    openRequest();
    const notice = await screen.findByText("A request is still open in your wallet. Answer or reject it there.");
    expect(unstake.hasAttribute("disabled")).toBe(true);
    expect(unstake.getAttribute("aria-describedby")).toBe(notice.closest("[id]")?.id);
    expect(screen.getByText(words)).toBe(line);
    await act(async () => {
      signature.resolve("0x");
      await signature.promise;
    });
    await waitFor(() => {
      expect(unstake.hasAttribute("disabled")).toBe(false);
    });
    expect(unstake.getAttribute("aria-describedby")).toBeNull();
  });
});

describe("Unstake All when staking is paused and the court has no stake left", () => {
  it("turns Yes off with the no-stake line alone, and no forecast of a queued request, when the court's stake left after its card was listed", async () => {
    const { t, send } = setup(
      stakingSpec(
        1,
        [
          [COURT, BASE],
          [8n, 2_000n * E18],
        ],
        { phase: 1 },
      ),
    );
    const user = userEvent.setup();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    // Another tab's exit applied before staking paused: the cards were read before it, the window reads after it.
    exitMined(t, COURT);
    const confirm = await openConfirm(user);
    expect(await confirm.findByText(NOTHING_TO_UNSTAKE)).toBeDefined();
    expect(confirm.queryByText(PAUSED)).toBeNull();
    expect(confirm.queryByText(EXIT_QUEUED)).toBeNull();
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await expectYesOffNoOn(confirm, t, send);
  });
});

describe("the Courts page while a wallet request is open", () => {
  it("describes a card's disabled Unstake All by the open-request notice and by its own reason, for a stake only in the queue while staking is open", async () => {
    const { openRequest } = setup(queuedOnly());
    const reason =
      "Your stake in this court is still in the queue (80,000 PNK). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.";
    const line = await screen.findByText(reason);
    const unstake = unstakeButtons()[0] as HTMLElement;
    expect(unstake.getAttribute("aria-describedby")).toBe(line.id);
    openRequest();
    const notice = await screen.findByText("A request is still open in your wallet. Answer or reject it there.");
    await waitFor(() => {
      expect(unstake.getAttribute("aria-describedby")).toBe(`${notice.closest("[id]")?.id ?? ""} ${line.id}`);
    });
    // Each id names an element on the page now: the notice, then the reason found again by its words.
    const described = (unstake.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id));
    expect(described).toHaveLength(2);
    expect(described[0]).toBe(notice.closest("[id]"));
    expect(described[1]).toBe(screen.getByText(reason));
    expect(unstake.hasAttribute("disabled")).toBe(true);
  });

  it("shows the open-request notice once above the list and describes each disabled Unstake All by it", async () => {
    const { openRequest, signature } = setup();
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    openRequest();
    const words = "A request is still open in your wallet. Answer or reject it there.";
    const notice = await screen.findByText(words);
    expect(screen.getAllByText(words)).toHaveLength(1);
    const id = notice.closest("[id]")?.id;
    for (const button of unstakeButtons()) {
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("aria-describedby")).toBe(id);
    }
    for (const button of screen.getAllByRole("button", { name: "Stake" }))
      expect(button.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      signature.resolve("0x");
      await signature.promise;
    });
    await waitFor(() => {
      expect(screen.queryByText(words)).toBeNull();
    });
    for (const button of unstakeButtons()) expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("disables Yes while another request is open in the wallet, with the notice in the window", async () => {
    const { openRequest, signature } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    openRequest();
    expect(
      await confirm.findByText("A request is still open in your wallet. Answer or reject it there."),
    ).toBeDefined();
    expect(yes.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      signature.resolve("0x");
      await signature.promise;
    });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
  });

  it("sends focus to the page's heading when the window closes on a disabled trigger", async () => {
    const { openRequest } = setup();
    const user = userEvent.setup();
    await openConfirm(user);
    openRequest();
    await user.click(screen.getByRole("button", { name: "No" }));
    await nextFrame();
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });
});

describe("the cards' Unstake All while a stake window's send runs", () => {
  const OPEN_REQUEST = "A request is still open in your wallet. Answer or reject it there.";
  const IN_FLIGHT = "Your last request is still being processed. You can send another once it finishes.";

  /** A 1,000 PNK increase: the change the window sends unless a test types another. */
  const INCREASE = { typed: "1000", press: "Stake 1,000\u00A0PNK" };

  /** From card `index`'s Stake: the window sends the typed change, and the juror closes it during the send. */
  async function stakeAndClose(
    user: ReturnType<typeof userEvent.setup>,
    t: ReturnType<typeof stakeServices>,
    index: number,
    change: { readonly typed: string; readonly press: string } = INCREASE,
  ) {
    await waitFor(() => {
      expect(unstakeButtons()).toHaveLength(2);
    });
    await user.click(screen.getAllByRole("button", { name: "Stake" })[index] as HTMLElement);
    const window = within(await screen.findByRole("dialog"));
    const field = await window.findByRole("textbox", { name: /PNK$/ });
    await user.clear(field);
    await user.type(field, change.typed);
    const press = await window.findByRole("button", { name: change.press });
    await waitFor(() => {
      expect(press.hasAttribute("disabled")).toBe(false);
    });
    await user.click(press);
    await waitFor(() => {
      expect(t.log).toContain("sendTransaction");
    });
    await user.keyboard("{Escape}");
    expect(dialog()).toBeNull();
  }

  /** Every card's Unstake All disabled and not busy, each described by `words` once above the list; every Stake usable. */
  function expectEveryUnstakeAllLocked(words: string) {
    expect(screen.getAllByText(words)).toHaveLength(1);
    const noteId = screen.getByText(words).closest("[id]")?.id;
    const buttons = unstakeButtons();
    expect(buttons).toHaveLength(2);
    buttons.forEach((button, card) => {
      expect(isBusy(button), `card ${String(card + 1)}'s Unstake All busy`).toBe(false);
      expect(button.hasAttribute("disabled"), `card ${String(card + 1)}'s Unstake All disabled`).toBe(true);
      expect(button.getAttribute("aria-describedby")).toBe(noteId);
    });
    for (const button of screen.getAllByRole("button", { name: "Stake" }))
      expect(button.hasAttribute("disabled")).toBe(false);
  }

  it.each([
    ["an increase", INCREASE],
    // Leaving the court through the window sends 0, as Unstake All does: still a stake window's send.
    ["a decrease of the whole stake", { typed: "-5000", press: "Unstake 5,000\u00A0PNK" }],
  ])("disables the sending card's Unstake All like every other card while the wallet holds %s", async (_, change) => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await stakeAndClose(user, t, 0, change);
    expectEveryUnstakeAllLocked(OPEN_REQUEST);
    expect(screen.queryByText(IN_FLIGHT)).toBeNull();
    send.answer.reject(rejection());
    await waitFor(() => {
      expect(screen.queryByText(OPEN_REQUEST)).toBeNull();
    });
    for (const button of unstakeButtons()) expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("keeps the sending card's Unstake All disabled like every other card after the wallet answered, until the result", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await stakeAndClose(user, t, 0);
    // The wallet answered; the node holds its answer to the receipt read.
    const receipt = holdAnswer();
    t.receipts.set(txHash(4), receipt.promise);
    send.answer.resolve(txHash(4));
    await screen.findByText(IN_FLIGHT);
    expect(screen.queryByText(OPEN_REQUEST)).toBeNull();
    expectEveryUnstakeAllLocked(IN_FLIGHT);
    receipt.resolve(mined([stakeSetLog(KL, JUROR, COURT, 6_000n * E18, 8_000n * E18)]));
    await waitFor(() => {
      expect(screen.queryByText(IN_FLIGHT)).toBeNull();
    });
    for (const button of unstakeButtons()) expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("keeps every Unstake All waiting under the in-flight note once while a stake send for one card runs", async () => {
    const { t, send } = setup();
    const user = userEvent.setup();
    await stakeAndClose(user, t, 1);
    const receipt = holdAnswer();
    t.receipts.set(txHash(5), receipt.promise);
    send.answer.resolve(txHash(5));
    await screen.findByText(IN_FLIGHT);
    expectEveryUnstakeAllLocked(IN_FLIGHT);
    for (const button of unstakeButtons()) {
      await user.click(button);
      expect(dialog()).toBeNull();
    }
    receipt.resolve(mined([stakeSetLog(KL, JUROR, 8n, 3_000n * E18, 8_000n * E18)]));
    await waitFor(() => {
      expect(screen.queryByText(IN_FLIGHT)).toBeNull();
    });
    for (const button of unstakeButtons()) expect(button.hasAttribute("disabled")).toBe(false);
  });
});

describe("Unstake All's Yes when the read before the request comes from a node one block behind", () => {
  it("reads again and sends once: an older phase is no change the juror has to see", async () => {
    // Shown at block 0x102 in a paused phase; a node one block behind still answers the staking phase.
    const spec = stakingSpec(
      1,
      [
        [COURT, BASE],
        [8n, 2_000n * E18],
      ],
      { phase: 1 },
    );
    const answered = heldSend();
    answered.answer.resolve("not a hash");
    const { t, send } = setup(spec, answered);
    t.node.block = 0x102n;
    t.chain.add(...stakingAnswers({ ...spec, phase: 0 }).map((answer) => ({ ...answer, block: 0x101n })));
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    expect(confirm.getByText(/Staking is paused/)).toBeDefined();
    // The first read for the send answers from the node behind; every later one from the tip.
    let behind = true;
    Object.defineProperty(t.node, "block", {
      configurable: true,
      get: () => {
        const block = behind ? 0x101n : 0x102n;
        behind = false;
        return block;
      },
    });
    await user.click(yes);
    const result: unknown = await vi.mocked(sendStake).mock.results.at(-1)?.value;
    expect(result).toMatchObject({ ok: false, error: "pending" });
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
    expect(confirm.queryByText(/Something changed since you opened this/)).toBeNull();
  });
});

describe("Unstake All's window keeps focus inside it when Close takes Yes' place", () => {
  it.each(["a wallet that did not answer in time", "a request rejected in the wallet"] as const)(
    "keeps it after %s, and Escape closes the window",
    async (how) => {
      const { t, send } = setup();
      const user = userEvent.setup();
      const confirm = await openConfirm(user);
      await pressYes(user, t);
      if (how === "a request rejected in the wallet") send.answer.reject(rejection());
      else
        act(() => {
          t.clock.fireLong();
        });
      expect(
        await confirm.findByText(
          how === "a request rejected in the wallet"
            ? /You rejected the request in your wallet\./
            : "Your wallet has not answered this request for 5 minutes.",
        ),
      ).toBeDefined();
      expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
      const active = document.activeElement;
      expect(active !== null && (dialog()?.contains(active) ?? false), "focus inside the window").toBe(true);
      expect(active?.matches(":disabled"), "focus on a disabled control").toBe(false);
      await user.keyboard("{Escape}");
      expect(dialog()).toBeNull();
      expect(screen.getAllByRole("button", { name: "Stake" })).toHaveLength(2);
    },
  );
});

describe("Unstake All's buttons keep their names while the send runs, when the library hides their text", () => {
  it("keeps Yes' name in the window", async () => {
    const rule = hideLoadingText();
    try {
      const { t } = setup();
      const user = userEvent.setup();
      const confirm = await openConfirm(user);
      await pressYes(user, t);
      const sending = withText(confirm.getAllByRole("button"), "Yes");
      expect(sending).toHaveLength(1);
      await waitFor(() => {
        expect(textHidden(sending[0] as HTMLElement)).toBe(true);
      });
      expect(confirm.getByRole("button", { name: "Yes" })).toBe(sending[0]);
    } finally {
      rule.remove();
    }
  });

  it("keeps the card's Unstake All name after the window closed while its send runs", async () => {
    const rule = hideLoadingText();
    try {
      const { t } = setup();
      const user = userEvent.setup();
      await openConfirm(user);
      await pressYes(user, t);
      await user.keyboard("{Escape}");
      expect(dialog()).toBeNull();
      const [own, other] = withText(screen.getAllByRole("button"), "Unstake All") as [HTMLElement, HTMLElement];
      expect(textHidden(own)).toBe(true);
      expect(other.hasAttribute("disabled")).toBe(true);
      const named = screen.getAllByRole("button", { name: "Unstake All" });
      expect(named).toHaveLength(2);
      expect(named[0]).toBe(own);
      expect(named[1]).toBe(other);
    } finally {
      rule.remove();
    }
  });
});

describe("Unstake All's window after a wrong-chain result", () => {
  it("names the switch in Yes' place by its words, which wrap inside the button", async () => {
    const { t, send } = setup(undefined, undefined, undefined, 100);
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const yes = await confirm.findByRole("button", { name: "Yes" });
    await waitFor(() => {
      expect(yes.hasAttribute("disabled")).toBe(false);
    });
    await user.click(yes);
    await confirm.findByText(/Your wallet was not on Ethereum Mainnet, so nothing was sent\./);
    const label = within(confirm.getByRole("button", { name: "Switch to Ethereum Mainnet" })).getByText(
      "Switch to Ethereum Mainnet",
    );
    expect(label.className).toBe("block leading-snug whitespace-normal wrap-anywhere");
    expect(page.switchTo).not.toHaveBeenCalled();
    expect(send.sent).toEqual([]);
    expect(t.log).not.toContain("sendTransaction");
  });
});

describe("Unstake All's window name", () => {
  it("is named by its title once the court's name loads", async () => {
    setup();
    const confirm = await openConfirm(userEvent.setup());
    await confirm.findByRole("heading", { name: "Unstake from Humanity Court" });
    expect(screen.getByRole("dialog", { name: "Unstake from Humanity Court" })).toBeDefined();
  });
});
