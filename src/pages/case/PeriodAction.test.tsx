import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../../AppRoutes.tsx";
import { explorerTransactionUrl, type CaseFileLoad } from "../../core/index.ts";
import { disputeAnswers } from "../../core/testing/dashboard-fixture.ts";
import { executeRulingData, passPeriodData } from "../../core/testing/decision-fixture.ts";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import { rejection } from "../../core/testing/vote-fixture.ts";
import type { AppRoutingProps } from "../../routing/index.ts";
import { ToastHost } from "../../shell/ToastHost.tsx";
import { A, B, calls, HOUR, loaded, MINUTE, model, pass, PERIOD_END, PERIOD_START } from "../../test/case/caseWorld.ts";
import { courts, openCase, serve } from "../../test/case/openCase.tsx";
import { NOW, periodServices, type PeriodServices } from "../../test/data/periodServices.tsx";
import { txHash } from "../../test/data/stakeServices.tsx";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { colourClasses, stockColours } from "../../test/ui/libraryLook.tsx";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet, createTestWallet } from "../../test/wallet/testWallet.ts";
import { AlertMessage } from "../../ui/index.ts";
import { ConnectProvider } from "../../wallet/index.ts";

// Pass Period and Execute Ruling on the case page, with the page's own reads, core's own send over a chain and a wallet
// the test sets, and the toasts of a page that was left.

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));
type Breakable = "useCountdown" | "Button" | "BusyLine";
const broken = vi.hoisted(() => ({ part: undefined as Breakable | undefined }));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../shell/sentry.ts", async (importOriginal) =>
  (await import("../../test/courts/coreMocks.ts")).mockedSentry(await importOriginal<object>()),
);
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);
vi.mock("../../ui/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../ui/index.ts")>();
  /** The part itself, unless the test broke it. */
  const breakable = <Args extends unknown[], Result>(name: Breakable, part: (...args: Args) => Result) =>
    function Part(...args: Args) {
      if (broken.part === name) throw new Error("broken");
      return part(...args);
    };
  return {
    ...original,
    useCountdown: breakable("useCountdown", original.useCountdown),
    Button: breakable("Button", (props: Parameters<typeof original.Button>[0]) => <original.Button {...props} />),
    BusyLine: breakable("BusyLine", original.BusyLine),
  };
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  installMarkdownWorker();
  serve();
  core.loadCaseFile.mockReset().mockImplementation(() => Promise.resolve(loaded()));
});

afterEach(() => {
  broken.part = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PASS = "Pass Period";
const EXECUTE = "Execute Ruling";
const CHECKING = "Checking this case…";
const WALLET = "Waiting for your wallet…";
const CONFIRMING = "Waiting for the transaction to be confirmed.";
const REJECTED = "You rejected the request in your wallet.Nothing was sent.";
const CHANGED = "This case has changed, so nothing was sent.";
const OPEN_REQUEST = "Information: A request is still open in your wallet. Answer or reject it there.";
const IN_FLIGHT = "Information: Your last request is still being processed. You can send another once it finishes.";
const LINK = "Transaction 0x0000…0001 ↗";
const WAITS = "Waiting for the next period";

type ConnectedWallet = Awaited<ReturnType<typeof createConnectedTestWallet>>;

/** The app's pages under its toasts. */
const App = (props: AppRoutingProps) => (
  <ToastHost>
    <AppRoutes {...props} />
  </ToastHost>
);

const pathOf = ({ subject }: PeriodServices, disputeId = subject.disputeId) => `/${subject.chainId}/cases/${disputeId}`;

/** Opens the case for A. */
async function visit(t: PeriodServices) {
  const wallet = await createConnectedTestWallet({ chainId: t.subject.chainId });
  const view = await openCase(t, { Routes: App, wallet, path: pathOf(t) });
  return {
    wallet,
    leave: view.unmount,
    /** Another case, or this one again. */
    go: async (disputeId: bigint) => {
      act(() => void view.navigate()(pathOf(t, disputeId)));
      await pass(0);
    },
  };
}

const textOf = (element: Element | null) => (element?.textContent ?? "").replaceAll("\u00A0", " ");
const head = () => screen.getByRole("heading", { level: 1 }).closest(".overflow-hidden") as HTMLElement;
/** The controls of the head by their names, with the ones marked that are off, and those of them that show a press. */
const controls = () =>
  within(head())
    .getAllByRole("button")
    .map((control) => {
      const off = control.querySelector(".button-text.invisible") === null ? " (off)" : " (busy)";
      return `${control.getAttribute("aria-label")}${control.matches(":disabled") ? off : ""}`;
    });
const hasNone = () => within(head()).queryByRole("button", { name: /Pass|Execute/ }) === null;
const button = () => within(head()).getByRole("button", { name: /Pass|Execute/ });
/** What the head announces, top down. */
const told = () =>
  [...head().querySelectorAll("[role='status'], [role='alert']")]
    .filter((line) => line.closest("[aria-hidden='true']") === null)
    .map(textOf);
/** The library's look of each result in the head, top down. */
const tones = () =>
  [...head().querySelectorAll("[role] .\\@container > :first-child")].map((box) =>
    (["success", "info", "warning", "error"] as const).find(
      (variant) =>
        String(colourClasses(box)) === String(stockColours(<AlertMessage variant={variant} title="Title" msg="" />)),
    ),
  );
const links = () =>
  within(head())
    .getAllByRole("link", { name: /0x0000…/ })
    .map((link) => link.getAttribute("href"));
/** What stands in the two regions of the toasts. */
const toasts = () =>
  (["status", "alert"] as const).map((role) => textOf(screen.getAllByRole(role, { hidden: true }).at(-1) ?? null));
const NO_TOAST = ["", ""];
const press = async () => {
  fireEvent.click(button());
  await pass(0);
};
/** Space goes down on the button, and comes up where the focus is after `meanwhile`. */
const pressAcross = async (meanwhile: () => Promise<unknown> = async () => undefined) => {
  expect(button().tabIndex).toBe(0);
  button().focus();
  fireEvent.keyDown(button(), { key: " " });
  await meanwhile();
  await pass(0);
  fireEvent.keyUp(document.activeElement ?? document.body, { key: " " });
  await pass(0);
};
/** Moves the clock on to this moment. */
const until = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms - Date.now()));

const open = (start?: Parameters<typeof periodServices>[0], chainId: 1 | 100 = 1) =>
  periodServices(start, courts(chainId), chainId);

describe("Pass Period", () => {
  it("appears by itself an hour and a second after the end by the device's clock, with nothing asked for it", async () => {
    vi.setSystemTime(PERIOD_END + HOUR - 10_500);
    const t = open();
    // The device's clock is behind the chain's, by which the hour is over.
    t.node.latest = () => ({ number: t.chain.block, timestamp: Math.floor((Date.now() + 10 * MINUTE) / 1000) });
    await visit(t);
    await until(PERIOD_END + HOUR + 999);
    expect([hasNone(), textOf(head()).includes(WAITS)]).toEqual([true, true]);
    const before = t.requests.length;
    // The clock is looked at once a second.
    await until(PERIOD_END + HOUR + 1_999);
    expect([controls(), button().title]).toEqual([[PASS], "Advance this case to the next phase"]);
    expect(textOf(head())).toContain(WAITS);
    expect(t.requests).toHaveLength(before);
  });

  it("does not stand beside a running countdown on a device whose clock is two hours ahead", async () => {
    vi.setSystemTime((PERIOD_START + 600) * 1000 + 2 * HOUR);
    const t = open();
    t.node.latest = () => ({ number: t.chain.block, timestamp: Math.floor((Date.now() - 2 * HOUR) / 1000) });
    await visit(t);
    await pass(5_000);
    expect(textOf(head())).toContain("1 Evidence00d 00h 49m");
    expect(hasNone()).toBe(true);
  });

  it("says why it sent nothing when the clock was set back while it stood, and stays, with no check for a send", async () => {
    const t = open();
    await visit(t);
    vi.setSystemTime(NOW - 1_000);
    const reads = () => ["disputes(uint256)", "getSubcourt(uint96)"].map((call) => t.sent(call).length);
    const [disputes = 0, lengths = 0] = reads();
    await press();
    expect(told()).toEqual([
      "This button works from one hour after the period's end.That time has not come yet, so nothing was sent.",
    ]);
    expect([controls(), t.asked]).toEqual([[PASS, "Close"], []]);
    // The page's own reads after this result.
    expect(reads()).toEqual([disputes + 1, lengths + 1]);
  });

  it("is not there while the period's length is not known, for which Execute Ruling does not wait", async () => {
    const down = (t: PeriodServices) => {
      t.node.before = (request) => {
        if (calls("getSubcourt(uint96)", request)) throw new Error("down");
      };
    };
    const running = open();
    down(running);
    const { leave } = await visit(running);
    expect(textOf(head())).toContain("The period times could not load.");
    expect(hasNone()).toBe(true);
    leave();
    const last = open({ period: 4 });
    down(last);
    await visit(last);
    expect([controls(), button().title]).toEqual([[EXECUTE], "Enforce the ruling of this case"]);
  });
});

describe("the button and the draw of the jurors", () => {
  const isOfRounds = (request: Parameters<typeof calls>[1]) => calls("getDispute(uint256)", request);

  it("is not there while a seat of the round is not drawn, and comes by itself once the last one is", async () => {
    const t = open({ drawsInRound: 2n });
    await visit(t);
    expect([textOf(head()).includes(WAITS), hasNone()]).toEqual([true, true]);
    t.moves({ drawsInRound: 3n });
    await pass(MINUTE);
    expect(controls()).toEqual([PASS]);
  });

  it("is not there while the rounds load, and is once their read failed, where the contract still guards the press", async () => {
    const t = open({ drawsInRound: 2n });
    t.refuses();
    const { before } = t.node;
    const rounds = heldAnswer();
    t.node.before = async (request) => {
      if (isOfRounds(request)) await rounds.promise;
      await before?.(request);
    };
    await visit(t);
    expect([textOf(head()).includes(WAITS), hasNone()]).toEqual([true, true]);
    rounds.reject(new Error("down"));
    await pass(0);
    // The figure beside the case's number is read with the rounds.
    expect(controls()).toEqual(["Retry figure", PASS]);
    await press();
    expect([controls(), told().at(-1), t.walletRequests]).toEqual([
      ["Retry figure", PASS, "Close"],
      "The chain refuses this now, so nothing was sent.",
      [],
    ]);
  });

  it("stays, with the focus on it, while rounds that failed are read again, until they show a seat not drawn", async () => {
    const t = open({ drawsInRound: 2n });
    let answer = heldAnswer();
    let reads = 0;
    t.node.before = async (request) => {
      if (isOfRounds(request)) {
        reads += 1;
        await answer.promise;
      }
    };
    const failAll = async () => {
      answer.reject(new Error("down"));
      await pass(0);
      answer = heldAnswer();
      reads = 0;
    };
    await visit(t);
    await failAll();
    const passButton = button();
    passButton.focus();
    for (let second = 0; second < 70; second += 1) {
      await pass(1_000);
      expect([button(), document.activeElement]).toEqual([passButton, passButton]);
    }
    // The minute's reads, of the rounds and of the figure in the head, still without an answer.
    expect(reads).toBe(2);
    await failAll();
    fireEvent.click(screen.getByRole("button", { name: /^Dispute History/ }));
    fireEvent.click(screen.getByRole("button", { name: "Retry dispute history" }));
    await pass(0);
    expect([reads, button()]).toEqual([1, passButton]);
    answer.resolve(undefined);
    await pass(0);
    expect(hasNone()).toBe(true);
  });

  it("does not make Execute Ruling wait for the rounds", async () => {
    const t = open({ period: 4 });
    t.node.before = (request) => (isOfRounds(request) ? heldAnswer().promise.then(() => undefined) : undefined);
    await visit(t);
    expect(controls()).toEqual([EXECUTE]);
  });
});

describe("the button without a wallet", () => {
  /** The routes with a Connect whose window the test opens. */
  const withConnect = (open: (chainId: number) => Promise<{ readonly ok: true }>, canConnect = true) =>
    function Connected(props: AppRoutingProps) {
      const connect = { open, hasEmbeddedWallet: () => Promise.resolve(false) };
      return (
        <ConnectProvider wallet={{ ...props.wallet, canConnect, connect }} onEmbeddedWallet={() => undefined}>
          <App {...props} />
        </ConnectProvider>
      );
    };

  it("opens Connect on the page's chain and sends nothing, also once connected, until it is pressed again", async () => {
    const wallet = createTestWallet({ chainId: 100 });
    const connect = vi.fn(() => Promise.resolve({ ok: true } as const));
    const t = open({}, 100);
    t.accepts();
    await openCase(t, { Routes: withConnect(connect), wallet, path: pathOf(t) });
    expect([controls(), told()]).toEqual([[PASS], []]);
    await press();
    expect(connect.mock.calls).toEqual([[100]]);
    await act(() => wallet.connect());
    await pass(MINUTE);
    expect([controls(), told(), t.walletRequests, t.asked]).toEqual([[PASS], [], [], []]);
    await press();
    expect(told()).toEqual(["Period passed." + LINK]);
    expect(t.asked).toHaveLength(1);
  });

  it("is off while Connect opens its window, and where Connect is not available", async () => {
    const opened = heldAnswer();
    const t = open({ period: 4 });
    const connect = vi.fn(() => opened.promise as Promise<{ readonly ok: true }>);
    const view = await openCase(t, { Routes: withConnect(connect), path: pathOf(t) });
    await press();
    expect(connect.mock.calls).toEqual([[1]]);
    expect([controls(), told()]).toEqual([[`${EXECUTE} (off)`], []]);
    opened.resolve({ ok: true });
    await pass(0);
    expect(controls()).toEqual([EXECUTE]);
    view.unmount();
    await openCase(t, { Routes: withConnect(() => Promise.resolve({ ok: true }), false), path: pathOf(t) });
    expect([controls(), told()]).toEqual([[`${EXECUTE} (off)`], []]);
  });
});

describe("a press of the button", () => {
  it("is one transaction, with its progress and its link, then its result with the next period", async () => {
    const t = open({}, 100);
    const answer = heldAnswer();
    const read = heldAnswer();
    t.answers.send = () => answer.promise;
    await visit(t);
    t.node.before = () => read.promise.then(() => undefined);
    const control = button();
    fireEvent.click(control);
    fireEvent.click(control);
    await pass(0);
    expect([controls(), told()]).toEqual([[`${PASS} (busy)`], [CHECKING]]);
    t.node.before = undefined;
    read.resolve(undefined);
    await pass(0);
    expect([controls(), told()]).toEqual([[`${PASS} (busy)`], [WALLET]]);
    answer.resolve(txHash(1));
    await pass(0);
    expect([controls(), told()]).toEqual([[`${PASS} (busy)`], [CONFIRMING]]);
    expect([textOf(head()).includes(CONFIRMING + LINK), links()]).toEqual([
      true,
      [explorerTransactionUrl(100, txHash(1))],
    ]);
    t.passes();
    t.mined(txHash(1));
    await pass(4_000);
    expect([told(), tones()]).toEqual([["Period passed." + LINK], ["success"]]);
    expect(links()).toEqual([explorerTransactionUrl(100, txHash(1))]);
    expect(textOf(head())).toMatch(/1 EvidenceConcluded 2 Commit00d 01h 59m/);
    expect(controls()).toEqual(["Close"]);
    expect(t.asked).toEqual([
      { account: A, chainId: 100, to: addresses[100].klerosLiquid, data: passPeriodData(t.disputeId) },
    ]);
    expect(toasts()).toEqual(NO_TOAST);
  });

  it("keeps its name while the library hides the label, and is explained by the line under it", async () => {
    const style = document.createElement("style");
    style.textContent = ".invisible { visibility: hidden }";
    document.head.append(style);
    const t = open();
    t.answers.send = () => heldAnswer().promise;
    await visit(t);
    await press();
    expect(within(head()).getByRole("button", { name: PASS }).matches(":disabled")).toBe(true);
    const describedBy = button().getAttribute("aria-describedby") ?? "";
    expect(textOf(document.getElementById(describedBy))).toBe(WALLET);
    style.remove();
  });

  it("takes the focus to its line, where it stays when the result comes", async () => {
    const t = open();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    await visit(t);
    await pressAcross();
    const focused = document.activeElement;
    expect(textOf(focused)).toBe(WALLET);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect(document.activeElement).toBe(focused);
    expect(textOf(focused)).toBe(REJECTED);
  });

  it("from the appeal period says that it passed, beside a live Execute Ruling, which ends the case", async () => {
    const t = open({ period: 3, lastPeriodChange: BigInt(PERIOD_START - 14_400) });
    t.accepts();
    await visit(t);
    expect(controls()).toEqual([PASS]);
    await press();
    expect([controls(), told()]).toEqual([[EXECUTE, "Close"], ["Period passed." + LINK]]);
    expect(links()).toEqual([explorerTransactionUrl(1, txHash(1))]);
    t.accepts(() => {
      t.moves({ ruled: true });
    });
    await press();
    expect([controls(), told()]).toEqual([["Close"], ["Ruling executed." + LINK]]);
    expect(textOf(head())).toContain("Resolved");
    expect(t.asked).toMatchObject([{ data: passPeriodData(t.disputeId) }, { data: executeRulingData(t.disputeId) }]);
  });

  it("that the visitor rejects says so until it is closed, and leaves the button as it was", async () => {
    const t = open();
    t.answers.send = () => Promise.reject(rejection());
    await visit(t);
    await press();
    expect([controls(), told(), tones()]).toEqual([[PASS, "Close"], [REJECTED], ["info"]]);
    expect(screen.getAllByRole("status").map(textOf)).toContain(REJECTED);
    fireEvent.click(within(head()).getByRole("button", { name: "Close" }));
    expect([controls(), told()]).toEqual([[PASS], []]);
  });

  it.each([
    ["the pass", { period: 0 }, PASS, "The chain refuses this now, so nothing was sent."],
    ["the ruling", { period: 4 }, EXECUTE, "This case's contract refuses the ruling, so nothing was sent."],
  ])("asks nothing of the wallet when the contract refuses %s, says so, and leaves the button", async (...row) => {
    const [, start, name, says] = row;
    const t = open(start);
    await visit(t);
    t.refuses();
    await press();
    expect([controls(), told(), tones(), t.walletRequests]).toEqual([[name, "Close"], [says], ["warning"], []]);
  });

  it("after somebody else passed sends nothing, says so, and shows the new period before the minute's read", async () => {
    const t = open();
    await visit(t);
    t.passes();
    await press();
    expect([controls(), told(), tones(), t.asked]).toEqual([["Close"], [CHANGED], ["warning"], []]);
    expect(textOf(head())).toMatch(/1 EvidenceConcluded 2 Commit00d 01h 59m/);
  });

  it("keeps its line in the period that somebody else passed to, and announces that its transaction failed", async () => {
    const t = open();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    await visit(t);
    await press();
    t.passes();
    await pass(MINUTE);
    expect([hasNone(), told()]).toEqual([true, [WALLET]]);
    expect(textOf(head())).toContain("1 EvidenceConcluded");
    t.mined(txHash(1), "0x0");
    answer.resolve(txHash(1));
    await pass(0);
    expect(within(head()).getAllByRole("alert").map(textOf)).toEqual([
      `The transaction failed.It did not change this case.${LINK}`,
    ]);
    expect([controls(), tones()]).toEqual([["Close"], ["error"]]);
  });

  it("keeps the line of an unconfirmed transaction over the next press's, and once that is closed, until it is told as mined", async () => {
    const t = open();
    t.answers.send = async () => txHash(1);
    await visit(t);
    await press();
    await pass(10 * MINUTE);
    const NOT_CONFIRMED =
      "Not confirmed after 10 minutes." +
      "The transaction may still go through. The app keeps checking while this page is open." +
      LINK;
    expect([controls(), told()]).toEqual([[PASS, "Close"], [NOT_CONFIRMED]]);
    t.answers.send = () => Promise.reject(rejection());
    await press();
    const lastClose = () => within(head()).getAllByRole("button", { name: "Close" }).at(-1);
    expect(told()).toEqual([NOT_CONFIRMED, REJECTED]);
    act(() => lastClose()?.click());
    expect(told()).toEqual([NOT_CONFIRMED]);
    await press();
    const close = lastClose();
    close?.focus();
    t.passes();
    t.mined(txHash(1));
    await pass(MINUTE);
    expect([controls(), told()]).toEqual([
      ["Close", "Close"],
      ["Period passed." + LINK, REJECTED],
    ]);
    expect(document.activeElement).toBe(close);
  });
});

describe("the button of an open page", () => {
  it("goes within a minute, without a word, when somebody else passed the period", async () => {
    const t = open();
    await visit(t);
    expect(controls()).toEqual([PASS]);
    t.passes();
    await pass(MINUTE);
    expect([hasNone(), told()]).toEqual([true, []]);
    expect(textOf(head())).toContain("1 EvidenceConcluded");
  });

  it("waits in the next period for that one's own end and hour", async () => {
    const lengths = [3600, 120, 10_800, 14_400] as const;
    const t = periodServices({}, courts(1, lengths));
    t.chain.lengths = lengths;
    t.refresh();
    await visit(t);
    t.passes();
    const end = Date.now() + 2 * MINUTE;
    // The page draws at the end of a step only: the new period's read, its end and its hour are one each.
    for (const step of [Date.now() + MINUTE, end, end + HOUR]) await until(step);
    expect([textOf(head()).includes(WAITS), hasNone()]).toEqual([true, true]);
    await until(end + HOUR + 2_000);
    expect(controls()).toEqual([PASS]);
  });

  it("waits for any request open in the wallet, says so, and is live again once that is answered", async () => {
    const t = open();
    const answer = heldAnswer();
    t.answers.sign = () => answer.promise;
    await visit(t);
    await act(async () => {
      t.wallet.signMessage({ account: A, message: "Another request" }).catch(() => undefined);
    });
    expect([controls(), told()]).toEqual([[`${PASS} (off)`], [OPEN_REQUEST]]);
    expect(textOf(document.getElementById(button().getAttribute("aria-describedby") ?? ""))).toBe(OPEN_REQUEST);
    await act(async () => answer.reject(rejection()));
    expect([controls(), told()]).toEqual([[PASS], []]);
  });

  it("keeps the result of a press that the wallet left open above the words for that request", async () => {
    const t = open();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    await visit(t);
    await press();
    await pass(5 * MINUTE);
    const open5 =
      "Your wallet has not answered for 5 minutes.If you accept the request there, the transaction is still sent.";
    expect([controls(), told()]).toEqual([
      [`${PASS} (off)`, "Close"],
      [open5, OPEN_REQUEST],
    ]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect([controls(), told()]).toEqual([[PASS, "Close"], [REJECTED]]);
  });
});

describe("a press that begins on one button and ends on another", () => {
  it("does not execute the ruling when somebody else ends the appeal period meanwhile", async () => {
    const t = open({ period: 3, lastPeriodChange: BigInt(PERIOD_START - 14_400) });
    t.answers.send = () => Promise.reject(rejection());
    await visit(t);
    await pressAcross(() => {
      t.passes();
      return pass(MINUTE);
    });
    expect([controls(), told(), t.asked]).toEqual([[EXECUTE], [], []]);
    await pressAcross();
    expect(t.asked).toMatchObject([{ data: executeRulingData(t.disputeId) }]);
  });

  it("sends nothing for an account that the wallet switches to meanwhile", async () => {
    const t = open();
    t.answers.send = () => Promise.reject(rejection());
    const { wallet } = await visit(t);
    await pressAcross(() => {
      t.switchAccount(B);
      return act(async () => wallet.changeAccount([B]));
    });
    expect([controls(), told(), t.asked]).toEqual([[PASS], [], []]);
    await pressAcross();
    expect(t.asked).toMatchObject([{ account: B }]);
  });
});

describe("a press whose case is left", () => {
  /** Two cases of one account, both past their period: the first by `t`, the second beside it. */
  const two = () => {
    const more = courts();
    const t = periodServices({}, more);
    const other = t.disputeId + 5_000n;
    more.push(...disputeAnswers(model({ disputeId: other })));
    t.refresh();
    return { t, other };
  };

  it("holds the button of the other case with the reason, ends in one toast, and says nothing on the return", async () => {
    const { t, other } = two();
    t.answers.send = async () => txHash(1);
    const { go } = await visit(t);
    await press();
    expect([told(), links()]).toEqual([[CONFIRMING], [explorerTransactionUrl(1, txHash(1))]]);
    await go(other);
    expect([controls(), told()]).toEqual([[`${PASS} (off)`], [IN_FLIGHT]]);
    t.passes();
    t.mined(txHash(1));
    await pass(4_000);
    expect([controls(), told()]).toEqual([[PASS], []]);
    const toast = `Case #${t.disputeId} on Ethereum MainnetPeriod passed.${LINK}`;
    expect(toasts()).toEqual([toast, ""]);
    await go(t.disputeId);
    expect([told(), toasts()]).toEqual([[], [toast, ""]]);
  });

  it("shows its line again on a return while it runs, and ends there, with no toast and without the focus", async () => {
    const { t, other } = two();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    const { go } = await visit(t);
    await press();
    await go(other);
    expect([told(), document.activeElement]).toEqual([[OPEN_REQUEST], document.body]);
    await go(t.disputeId);
    expect([controls(), told()]).toEqual([[`${PASS} (busy)`], [WALLET]]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect([told(), toasts(), document.activeElement]).toEqual([[REJECTED], NO_TOAST, document.body]);
  });

  it.each<[to: string, now: string, change: (wallet: ConnectedWallet) => unknown]>([
    ["another account", B, (wallet) => wallet.changeAccount([B])],
    ["none", "", (wallet) => wallet.disconnect()],
  ])("by a change to %s leaves a live button, no line, and a toast that names the first account", async (...row) => {
    const [, now, change] = row;
    const t = open();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    const { wallet } = await visit(t);
    await press();
    t.switchAccount(now);
    await act(async () => change(wallet));
    await pass(0);
    expect([controls(), told()]).toEqual([[PASS], []]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect([controls(), told()]).toEqual([[PASS], []]);
    expect(toasts()[0]).toMatch(
      /^Case #\d+ on Ethereum Mainnet, account 0x0{4}…11cE.*You rejected the request in your wallet\. Nothing was sent\.$/i,
    );
  });

  it("by a change of chain is not that of the same number there, and ends in a toast that names its own", async () => {
    const more = courts();
    const t = periodServices({}, more);
    more.push(...courts(100), ...disputeAnswers(model({ chainId: 100, disputeId: t.disputeId })));
    t.refresh();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    const { wallet } = await visit(t);
    await press();
    act(() => wallet.changeChain(100));
    await pass(0);
    expect([controls(), told()]).toEqual([[PASS], []]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect(told()).toEqual([]);
    expect(toasts()[0]).toContain(`Case #${t.disputeId} on Ethereum MainnetYou rejected`);
  });
});

describe("a fault of the button, its timer or its lines", () => {
  const RETRY = " could not be shown.Please try again.Retry";

  it.each<[part: Breakable, now: number, says: readonly string[]]>([
    ["Button", NOW, [`${PASS}${RETRY}`]],
    // The band counts down with it too.
    ["useCountdown", PERIOD_END + HOUR / 2, [`The periods of this case${RETRY}`, `${PASS}${RETRY}`]],
  ])("is said in the head, and leaves the page: %s", async (part, now, says) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.setSystemTime(now);
    broken.part = part;
    await visit(open());
    expect(told()).toEqual(says);
    expect(screen.getAllByRole("heading", { level: 2 }).map(textOf)).toContain("Case");
  });

  it("leaves the button when a line cannot be drawn", async () => {
    const t = open();
    t.answers.send = () => heldAnswer().promise;
    await visit(t);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    broken.part = "BusyLine";
    await press();
    expect(told()).toEqual([`A message${RETRY}`]);
    expect(controls()).toContain(`${PASS} (busy)`);
  });
});
