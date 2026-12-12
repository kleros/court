import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { Hex } from "viem";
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
import { AlertMessage, shortenAddress, StatusBadge } from "../../ui/index.ts";
import { params } from "../../test/courts/courtWorld.ts";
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
import { hideLoadingText, textHidden, withText } from "../../test/ui/loadingButtons.ts";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import type { SwitchResult } from "../../wallet/index.ts";
import { CourtsPage } from "./CourtsPage.tsx";
import { sendStake, stakeTokenId } from "../../core/index.ts";
import { rejection } from "../../core/testing/vote-fixture.ts";
import { unstakeQuestion, UPDATING_COURTS } from "./unstakeWindowWords.ts";

// The Courts page with its cards' Unstake All over a fixture chain: the page's own reads (the juror's courts and each
// card's stake) answer from the same chain spec the staking read and the send use, so a mined exit changes both.

const page = vi.hoisted(() => ({
  subject: { chainId: 1, account: undefined as `0x${string}` | undefined },
  /** The chain the page's reads answer from; the test's stakeServices spec. */
  spec: undefined as StakingSpec | undefined,
  /** Courts the page's juror read lists besides the chain's. */
  extra: [] as bigint[],
  /** The wallet's network switch, as useNetworkSwitch gives it. */
  switchTo: vi.fn<(chainId: number) => Promise<SwitchResult>>(),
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
  /** ExtraViews' courts and stakes, as the juror read and the cards read them; another account stakes 1,000 in 7. */
  const courtsOf = (account: string) =>
    account.toLowerCase() === spec().account.toLowerCase()
      ? [
          ...spec()
            .viewSlots.filter((slot) => slot !== 0n)
            .map((slot) => slot - 1n),
          ...page.extra,
        ]
      : [7n];
  const stakeOf = (account: string, court: bigint) =>
    account.toLowerCase() === spec().account.toLowerCase()
      ? (spec().viewStakes.find(([id]) => id === court)?.[1] ?? 0n)
      : 1_000n * 10n ** 18n;
  return {
    ...original,
    readJuror: (_config: unknown, _chainId: number, account: string) =>
      Promise.resolve({
        courtIds: courtsOf(account),
        stakedTokens: courtsOf(account).reduce((sum, court) => sum + stakeOf(account, court), 0n),
        lockedTokens: 0n,
      }),
    readCourtStake: (_config: unknown, _chainId: number, account: string, court: bigint) =>
      Promise.resolve(stakeOf(account, court)),
    readCourtParams: () => Promise.resolve(params()),
    readPnkBalance: () => Promise.resolve(spec().balance),
    readClient: () => ({ getBalance: () => Promise.resolve(10n ** 18n) }),
    readPolicyUri: (_config: unknown, _chainId: number, court: bigint) =>
      Promise.resolve(`/ipfs/Qm${court.toString().padEnd(44, "p")}/policy.json`),
    loadPolicy: (_config: unknown, uri: string) =>
      Promise.resolve({ policy: { name: NAMES[uri.slice(8, 9)] }, problems: [] }),
    isContractWallet: () => Promise.resolve(false),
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
  page.extra = [];
  page.switchTo.mockReset();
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
  // ExtraViews counts the queued top-up in the court's stake.
  spec.viewStakes = [
    [COURT, 80_000n * E18],
    [8n, 2_000n * E18],
  ];
  return spec;
}

/** Every Unstake All on the page, in card order, the page behind a window included. */
const unstakeButtons = () => screen.getAllByRole("button", { name: "Unstake All", hidden: true });
const dialog = () => screen.queryByRole("dialog");
const LEFT = /You left Humanity Court\./;

async function openConfirm(user: ReturnType<typeof userEvent.setup>, index = 0, cards = 2) {
  await waitFor(() => {
    expect(unstakeButtons()).toHaveLength(cards);
  });
  await user.click(unstakeButtons()[index] as HTMLElement);
  return within(await screen.findByRole("dialog"));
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

  it("names the stake token of each chain in the question", () => {
    expect([1, 11155111, 100, 10200].map((chainId) => unstakeQuestion(stakeTokenId(chainId as 1)))).toEqual([
      "Unstake all of your PNK from this court?",
      "Unstake all of your PNK from this court?",
      "Unstake all of your stPNK from this court?",
      "Unstake all of your stPNK from this court?",
    ]);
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
    expect(confirm.getByText(/it then sets your stake here to 80,000 PNK\./)).toBeDefined();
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
      if (outcome === "applied") expect(await confirm.findByText(UPDATING_COURTS)).toBeDefined();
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
    const earlier = (
      await confirm.findByText("Your last stake change is still being processed, so nothing was sent.")
    ).closest('[role="status"],[role="alert"]') as HTMLElement;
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
    ["the wallet did not answer the chain read", "Your wallet did not answer for 5 minutes, so nothing was sent."],
    ["the wallet is on another account", "Your wallet is on another account, so nothing was sent."],
    [
      "a stake change was still being processed",
      "Your last stake change is still being processed, so nothing was sent.",
    ],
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
    const words = within(receipt).getByText(/^Not confirmed after 10 minutes\./);
    // The message's box: its text column, then the box.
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
    const note = await confirm.findByText(/You leave this court now, but your queued request for it runs later\./);
    expectStockWarningNote(note);
    // What leaves now (5,000) is not the court's shown stake (80,000): no stake line.
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await pressYes(user, t);
    exitMined(t, COURT, 80_000n * E18);
    t.receipts.set(txHash(2), mined([stakeSetLog(KL, JUROR, COURT, 0n, 2_000n * E18)]));
    send.answer.resolve(txHash(2));
    const window = within(await screen.findByRole("dialog"));
    expect(await window.findByText(LEFT)).toBeDefined();
    expectStockWarningNote(window.getByText(/it then sets your stake here to 80,000 PNK\./));
    await waitFor(() => {
      expect(screen.getByRole("main", { hidden: true }).textContent).toContain("80,000");
    });
    expect(unstakeButtons()).toHaveLength(2);
  });

  it("says a stake only in the queue stays queued, with no stake line and Yes usable", async () => {
    const spec = stakingSpec(1, [[8n, 2_000n * E18]], { courts: [COURT] });
    spec.viewSlots = [COURT + 1n, 9n, 0n, 0n];
    spec.viewStakes = [
      [COURT, 80_000n * E18],
      [8n, 2_000n * E18],
    ];
    spec.last = spec.next;
    spec.queue = [[spec.next, JUROR, COURT, 80_000n * E18]];
    const { t, send } = setup(spec);
    const user = userEvent.setup();
    const confirm = await openConfirm(user);
    const note = await confirm.findByText(
      "Your stake in this court is still in the queue (80,000 PNK). Unstaking now changes nothing; the queued stake applies later, if it is still valid then.",
    );
    expectStockWarningNote(note);
    expect(confirm.queryByText(/Your stake in this court:/)).toBeNull();
    await pressYes(user, t);
    expect(send.sent).toEqual([setStakeData(COURT, 0n)]);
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
    const title = await confirm.findByText(/Your wallet is on another network, so nothing was sent\./);
    expect(confirm.queryByRole("button", { name: "Yes" })).toBeNull();
    await user.click(confirm.getByRole("button", { name: "Switch to Ethereum Mainnet" }));
    // The switch's answer is the result's own line, in the Error colour: the nearest colour up to the result.
    const answer = await confirm.findByText("The switch was refused in your wallet. Press Switch again.");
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
    expect(own.querySelector(".button-text")?.className).toContain("invisible");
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
      "Your last stake change is still being processed. Unstake All is available again once it finishes.",
    );
    // Still busy while the receipt is awaited: the card's own send has no result yet.
    expect(unstakeButtons()[0]?.querySelector(".button-text")?.className).toContain("invisible");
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
    const left = "Left Humanity Court: the stake there is now 0 PNK.";
    expect(await screen.findByText(left)).toBeDefined();
    expect(screen.getAllByText(/Left Humanity Court/)).toHaveLength(1);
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

  it("keeps Yes disabled while the check blocks: a court the chain does not have", async () => {
    // The page's list names court 9 (an older answer); the chain has no court 9.
    page.extra = [9n];
    const { t } = setup();
    const user = userEvent.setup();
    const confirm = await openConfirm(user, 2, 3);
    expect(await confirm.findByText("This court does not exist on Ethereum Mainnet.")).toBeDefined();
    const yes = confirm.getByRole("button", { name: "Yes" });
    expect(yes.hasAttribute("disabled")).toBe(true);
    await user.click(yes);
    expect(t.log).not.toContain("sendTransaction");
  });
});

describe("the Courts page while a wallet request is open", () => {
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
  const IN_FLIGHT = "Your last stake change is still being processed. Unstake All is available again once it finishes.";

  /** A 1,000 PNK increase: the change the window sends unless a test types another. */
  const INCREASE = { typed: "1000", press: "Stake 1,000 PNK" };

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

  /** The library hides a loading Button's text: the look of a card's Unstake All busy with its own send. */
  const busy = (button: HTMLElement) => button.querySelector(".button-text")?.className.includes("invisible") === true;

  /** Every card's Unstake All disabled and not busy, each described by `words` once above the list; every Stake usable. */
  function expectEveryUnstakeAllLocked(words: string) {
    expect(screen.getAllByText(words)).toHaveLength(1);
    const noteId = screen.getByText(words).closest("[id]")?.id;
    const buttons = unstakeButtons();
    expect(buttons).toHaveLength(2);
    buttons.forEach((button, card) => {
      expect(busy(button), `card ${String(card + 1)}'s Unstake All busy`).toBe(false);
      expect(button.hasAttribute("disabled"), `card ${String(card + 1)}'s Unstake All disabled`).toBe(true);
      expect(button.getAttribute("aria-describedby")).toBe(noteId);
    });
    for (const button of screen.getAllByRole("button", { name: "Stake" }))
      expect(button.hasAttribute("disabled")).toBe(false);
  }

  it.each([
    ["an increase", INCREASE],
    // Leaving the court through the window sends 0, as Unstake All does: still a stake window's send.
    ["a decrease of the whole stake", { typed: "-5000", press: "Unstake 5,000 PNK" }],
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
