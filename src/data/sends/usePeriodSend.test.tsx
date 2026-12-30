import { act, render, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendPeriodAction, stakeInFlight } from "../../core/index.ts";
import { locked } from "../../core/staking-send.ts";
import { executeRulingData, passPeriodData } from "../../core/testing/decision-fixture.ts";
import { drawRowsOf, serveSubgraph } from "../../core/testing/dashboard-fixture.ts";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import { rejection } from "../../core/testing/vote-fixture.ts";
import { A, B, MINUTE, model, pass, PERIOD_START } from "../../test/case/caseWorld.ts";
import { caseLists } from "../../test/data/caseLists.tsx";
import { NOW, periodServices, type PeriodServices } from "../../test/data/periodServices.tsx";
import { txHash } from "../../test/data/stakeServices.tsx";
import { deferred } from "../../test/deferred.ts";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { useCase, useCasePeriods, type CaseSnapshot } from "../caseReads.ts";
import type { ReadSubject } from "../courtReads.ts";
import { useCases, useMyCases } from "../dashboardReads.ts";
import { dismissPeriodResult, usePeriodOutcomes, usePeriodToasts, type PeriodResultEntry } from "./periodOutcomes.ts";
import { periodProgressWords, periodResultWords } from "./periodWords.ts";
import { usePeriodSend } from "./usePeriodSend.ts";

// Core's own send runs over a chain and a wallet the test sets; the mock only counts its calls.
vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  return { ...original, sendPeriodAction: vi.fn(original.sendPeriodAction) };
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.mocked(sendPeriodAction).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const short = () => "0x…";
const PASSED = "Period passed.";
const EXECUTED = "Ruling executed.";
const UNKNOWN = "The transaction is on the chain, but the app could not confirm that it changed this case.";
const REJECTED = "You rejected the request in your wallet. Nothing was sent.";
const NOT_CHECKED = "The app could not finish its checks before sending, so nothing was sent. You can try again.";
const NO_ANSWER = "Your wallet has not answered for 5 minutes. Nothing was sent.";
const REQUEST_LEFT_OPEN =
  "Your wallet has not answered for 5 minutes. If you accept the request there, the transaction is still sent.";
const LATE = "An earlier transaction may still go through.";
const NOT_TOLD =
  "The app could not tell whether the transaction was sent. Check your wallet's activity before you try again.";
const FAILED = "The transaction failed. It did not change this case.";
const NOT_CONFIRMED =
  "Not confirmed after 10 minutes. The transaction may still go through. The app keeps checking while this page is open.";
const CHANGED = "This case has changed, so nothing was sent.";
const PASS_REFUSED = "The chain refuses this now, so nothing was sent.";
const RULING_REFUSED = "This case's contract refuses the ruling, so nothing was sent.";
const OTHER_CHAIN = "Your wallet was not on Ethereum Mainnet, so nothing was sent.";
const OTHER_ACCOUNT = "Your wallet was not on account 0x…, so nothing was sent.";
const NOT_DUE =
  "This button works from one hour after the period's end. That time has not come yet, so nothing was sent.";

function sentence(entry: PeriodResultEntry): string {
  const { title, msg } = periodResultWords(entry, entry.result.code, short);
  return msg === undefined ? title : `${title} ${msg}`;
}

interface Shown {
  readonly snapshot: CaseSnapshot;
  readonly account: `0x${string}`;
  readonly lengths: ReturnType<typeof useCasePeriods>["data"];
  readonly outcomes: ReturnType<typeof usePeriodOutcomes>;
  readonly press: ReturnType<typeof usePeriodSend>["press"];
}

/** The head of a case with the hooks of its button, for A until it shows another account. */
async function open(t: PeriodServices) {
  let shown: Shown | undefined;
  /** The period on screen each time the lines changed, with them. */
  const history: string[] = [];
  function Found({ snapshot, account }: { readonly snapshot: CaseSnapshot; readonly account: `0x${string}` }) {
    const lengths = useCasePeriods(snapshot, "").data;
    const outcomes = usePeriodOutcomes(snapshot.chainId, account, snapshot.disputeId);
    const { press } = usePeriodSend();
    useEffect(() => {
      shown = { snapshot, account, lengths, outcomes, press };
      const line = outcomes.running === undefined ? "" : `${periodProgressWords(outcomes.running.progress)} `;
      const text = `${String(snapshot.dispute.period)}: ${line}${outcomes.results.map(sentence).join(" / ")}`.trim();
      if (history.at(-1) !== text) history.push(text);
    });
    return null;
  }
  function Case({ account }: { readonly account: `0x${string}` }) {
    const { data } = useCase({ chainId: t.subject.chainId, account }, t.disputeId, "");
    return data?.dispute === undefined ? null : <Found snapshot={data} account={account} />;
  }
  const view = render(<Case account={A} />, { wrapper: t.Wrapper });
  await pass(0);
  const now = () => {
    if (shown === undefined) throw new Error("the case is not on screen");
    return shown;
  };
  return {
    now,
    history,
    /** Presses the button on what the page shows; whether core was asked to send. */
    press(): boolean {
      const { snapshot, account, lengths, press } = now();
      const before = vi.mocked(sendPeriodAction).mock.calls.length;
      act(() => {
        press({ snapshot, lengths, account });
      });
      return vi.mocked(sendPeriodAction).mock.calls.length > before;
    },
    lines: () => now().outcomes.results.map(sentence),
    period: () => now().snapshot.dispute.period,
    hashes: () => now().outcomes.results.map(({ hash }) => hash),
    leave: view.unmount,
    /** The wallet shows another account, and the page with it. */
    async switchTo(account: `0x${string}`) {
      t.switchAccount(account);
      view.rerender(<Case account={account} />);
      await pass(0);
    },
  };
}

/** The results that go to the shell's toast from now on. */
function toasts() {
  const seen: PeriodResultEntry[] = [];
  const show = (entry: PeriodResultEntry) => void seen.push(entry);
  const dismiss = () => undefined;
  renderHook(() => {
    usePeriodToasts(show, dismiss);
  });
  return { entries: seen, lines: () => seen.map(sentence) };
}

/** How often the page read the case: each time it asks for the latest block once. */
const reads = (t: PeriodServices) => t.counts().blocks;

const EXECUTION = { period: 4 } as const;
const MINUTES = (n: number) => n * MINUTE;
type Prepare = (t: PeriodServices) => void;

describe("a press", () => {
  it("passes the period: one transaction, and its result with the next period, before the minute's read", async () => {
    const t = periodServices();
    const card = await open(t);
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    expect(card.press()).toBe(true);
    await pass(0);
    t.passes();
    held.resolve(txHash(1));
    await pass(0);
    t.mined(txHash(1));
    const before = reads(t);
    await pass(4_000);
    expect(reads(t) - before).toBe(1);
    expect(card.history).toEqual([
      "0:",
      "0: Checking this case…",
      "0: Waiting for your wallet…",
      "0: Waiting for the transaction to be confirmed.",
      `1: ${PASSED}`,
    ]);
    expect(card.hashes()).toEqual([txHash(1)]);
    expect(t.asked).toEqual([
      { account: A, chainId: 1, to: addresses[1].klerosLiquid, data: passPeriodData(t.disputeId) },
    ]);
  });

  it("executes the ruling in the last period, which has no lengths", async () => {
    const t = periodServices(EXECUTION);
    t.accepts(() => {
      t.moves({ ruled: true });
    });
    const card = await open(t);
    expect(card.now().lengths).toBeUndefined();
    expect(card.press()).toBe(true);
    await pass(0);
    expect(card.lines()).toEqual([EXECUTED]);
    expect(card.now().snapshot.dispute.ruled).toBe(true);
    expect(t.asked).toEqual([
      { account: A, chainId: 1, to: addresses[1].klerosLiquid, data: executeRulingData(t.disputeId) },
    ]);
  });

  it("is refused without an entry while another send of the account runs", async () => {
    const t = periodServices();
    const card = await open(t);
    const other = deferred<void>();
    const holder = { chainId: 1, account: A, action: "stake", courts: [] } as const;
    const nothing = () => undefined;
    void locked(t.services.stake, holder, () => other.promise, nothing, nothing);
    expect(card.press()).toBe(false);
    await pass(0);
    expect(card.now().outcomes).toEqual({ running: undefined, results: [] });
    other.resolve();
    await pass(0);
    t.accepts();
    expect(card.press()).toBe(true);
    await pass(0);
    expect(card.lines()).toEqual([PASSED]);
  });

  it("is refused without an entry while the wallet holds a request of the account, a signature too", async () => {
    const t = periodServices();
    const card = await open(t);
    const held = heldAnswer();
    t.answers.sign = () => held.promise;
    void t.wallet.signMessage({ account: A, message: "Another request" }).catch(() => undefined);
    expect(card.press()).toBe(false);
    await pass(0);
    expect(card.now().outcomes).toEqual({ running: undefined, results: [] });
    held.reject(rejection());
    await pass(0);
    t.accepts();
    expect(card.press()).toBe(true);
    await pass(0);
    expect(card.lines()).toEqual([PASSED]);
  });

  it("is sent once when the button is pressed twice", async () => {
    const t = periodServices();
    t.accepts();
    const card = await open(t);
    expect([card.press(), card.press()]).toEqual([true, false]);
    expect(sendPeriodAction).toHaveBeenCalledTimes(1);
    await pass(0);
    expect(t.asked).toHaveLength(1);
    expect(card.lines()).toEqual([PASSED]);
  });

  it("is refused until the result of the case's last press, also once core is done with that one", async () => {
    const t = periodServices();
    t.accepts();
    const card = await open(t);
    t.chain.behind = 1n;
    card.press();
    await pass(4_000);
    expect(stakeInFlight(t.services.stake, 1, A)).toBeUndefined();
    expect([card.period(), card.press()]).toEqual([0, false]);
    t.chain.behind = 0n;
    await pass(4_000);
    expect(card.lines()).toEqual([PASSED]);
    expect(t.asked).toHaveLength(1);
  });

  it("sends nothing after a switch of the account during the check, which its toast names", async () => {
    const t = periodServices();
    const seen = toasts();
    const card = await open(t);
    const slow = deferred<void>();
    t.node.before = () => slow.promise;
    card.press();
    await card.switchTo(B);
    slow.resolve();
    await pass(0);
    expect(t.asked).toEqual([]);
    expect(seen.lines()).toEqual([NOT_CHECKED]);
    expect(seen.entries[0]).toMatchObject({ account: A, result: { otherAccount: true } });
    expect(card.now().outcomes).toEqual({ running: undefined, results: [] });
  });
});

describe("what a press ends with", () => {
  const never = () => new Promise<never>(() => undefined);

  /** What core finds, what the visitor reads in ten minutes, how often the wallet was asked, and its transaction. */
  const ENDS: readonly [name: string, prepare: Prepare, line: string, asked: number, hash?: string][] = [
    ["a refusal in the wallet", (t) => (t.answers.send = () => Promise.reject(rejection())), REJECTED, 1],
    ["a wallet on another chain", (t) => (t.answers.chainId = async () => 100), OTHER_CHAIN, 0],
    ["a wallet that shows another account", (t) => t.switchAccount(B), OTHER_ACCOUNT, 0],
    [
      "a wallet that fails before the request",
      (t) => (t.answers.chainId = () => Promise.reject(new Error("w"))),
      NOT_CHECKED,
      0,
    ],
    ["a wallet that fails at the request", (t) => (t.answers.send = () => Promise.reject(new Error("w"))), NOT_TOLD, 1],
    ["a wallet silent before the request", (t) => (t.answers.chainId = never), NO_ANSWER, 0],
    ["a wallet silent at the request", (t) => (t.answers.send = never), REQUEST_LEFT_OPEN, 1],
    ["a wallet's answer that is no transaction", (t) => (t.answers.send = async () => "id-42"), NOT_TOLD, 1],
    [
      "a check that the node fails",
      (t) =>
        (t.node.before = ({ data }) => {
          if (data !== undefined) throw new Error("down");
        }),
      NOT_CHECKED,
      0,
    ],
    ["a check in which the contract refuses the pass", (t) => t.refuses(), PASS_REFUSED, 0],
    ["a failed transaction", (t) => t.accepts(() => t.moves({}), "0x0"), FAILED, 1, txHash(1)],
    [
      "a transaction whose block shows the period not passed",
      (t) => t.accepts(() => t.moves({})),
      UNKNOWN,
      1,
      txHash(1),
    ],
    ["a transaction that no block holds", (t) => (t.answers.send = async () => txHash(1)), NOT_CONFIRMED, 1, txHash(1)],
  ];
  it.each(ENDS)("is told after %s, and the case read once more", async (_name, prepare, line, asked, hash) => {
    const t = periodServices();
    const card = await open(t);
    // So that a result comes between two of the page's own reads.
    await pass(MINUTE / 2);
    prepare(t);
    card.press();
    const end = Date.now() + MINUTES(10);
    let before = 0;
    while (card.lines().length === 0 && Date.now() < end) {
      before = reads(t);
      await pass(1_000);
    }
    expect([card.lines(), card.hashes(), reads(t) - before]).toEqual([[line], [hash], 1]);
    await pass(end - Date.now());
    expect(card.lines()).toEqual([line]);
    expect(t.asked).toHaveLength(asked);
    expect(card.period()).toBe(0);
  });

  it("is told after a check in which the case's contract refuses the ruling, with nothing asked of the wallet", async () => {
    const t = periodServices(EXECUTION);
    const card = await open(t);
    t.refuses();
    card.press();
    await pass(0);
    expect(card.history).toEqual(["4:", "4: Checking this case…", `4: ${RULING_REFUSED}`]);
    expect(t.walletRequests).toEqual([]);
  });

  it("is told, and the lengths are read again, when the court made the period longer", async () => {
    const t = periodServices();
    const card = await open(t);
    t.chain.lengths = [7200, 7200, 10_800, 14_400];
    t.refresh();
    // The contract refuses such a pass too, but the time is the reason that helps.
    t.refuses();
    card.press();
    await pass(0);
    expect(card.lines()).toEqual([NOT_DUE]);
    expect(card.now().lengths?.[0]).toBe(7200n);
    expect(t.asked).toEqual([]);
  });

  it("does not call the case changed when the node of the check is behind the page", async () => {
    // The page's node shows the appeal period passed at the latest block; the one core asks, not yet.
    const t = periodServices({ period: 4, lastPeriodChange: BigInt(NOW / 1000 - 5) });
    const card = await open(t);
    t.checksBehind({ period: 3, lastPeriodChange: BigInt(PERIOD_START) });
    card.press();
    await pass(20_000);
    expect(card.lines()).toEqual([NOT_CHECKED]);
    expect(t.asked).toEqual([]);
  });
});

describe("the page after a press", () => {
  /** Every way in which core sees that the case moved, with the case's state after it. */
  const MOVED: readonly (readonly [name: string, line: string, start: object, prepare: Prepare, end: object])[] = [
    ["the period is passed", PASSED, {}, (t) => t.accepts(), { period: 1 }],
    ["the ruling is executed", EXECUTED, EXECUTION, (t) => t.accepts(() => t.moves({ ruled: true })), { ruled: true }],
    ["somebody else passed first", CHANGED, {}, (t) => t.passes(), { period: 1 }],
    ["somebody else passed while the wallet asked", FAILED, {}, (t) => t.accepts(t.passes, "0x0"), { period: 1 }],
  ];

  it.each(MOVED)("follows a node that is a block behind for two reads, when %s", async (...row) => {
    const [, line, start, prepare, end] = row;
    const t = periodServices(start);
    const card = await open(t);
    prepare(t);
    t.chain.behind = 1n;
    card.press();
    await pass(7_900);
    expect(card.lines()).toEqual([]);
    expect(card.now().outcomes.running).toBeDefined();
    t.chain.behind = 0n;
    await pass(100);
    expect(card.lines()).toEqual([line]);
    expect(card.now().snapshot.dispute).toMatchObject(end);
  });

  it.each<[name: string, line: string, start: object, effect: Prepare, end: object]>([
    ["the period is passed", PASSED, {}, (t) => t.passes(), { period: 1 }],
    ["the ruling is executed", EXECUTED, EXECUTION, (t) => t.moves({ ruled: true }), { ruled: true }],
  ])("waits for the page when core's own last read met a node that is behind, and %s", async (...row) => {
    const [, line, start, effect, end] = row;
    const t = periodServices(start);
    const card = await open(t);
    const old = { ...t.chain.state };
    t.accepts(() => {
      effect(t);
      t.checksBehind(old);
      t.chain.behind = 1n;
    });
    card.press();
    await pass(3_900);
    expect(card.lines()).toEqual([]);
    t.chain.behind = 0n;
    await pass(100);
    expect(card.lines()).toEqual([line]);
    expect(card.now().snapshot.dispute).toMatchObject(end);
  });

  it("reads past a read that began before the end and came after it", async () => {
    const t = periodServices();
    const card = await open(t);
    const slow = deferred<void>();
    t.node.before = ({ method }) => (method === "eth_getBlockByNumber" ? slow.promise : undefined);
    await pass(MINUTE);
    t.accepts();
    card.press();
    await pass(0);
    // Its answer is the block from before the end.
    t.chain.behind = 1n;
    slow.resolve();
    await pass(0);
    t.chain.behind = 0n;
    expect(card.lines()).toEqual([]);
    await pass(4_000);
    expect([card.period(), card.lines()]).toEqual([1, [PASSED]]);
  });

  it("gives the sentence though every read of the page fails", async () => {
    const t = periodServices();
    const card = await open(t);
    t.accepts();
    t.node.before = ({ method }) => {
      if (method === "eth_getBlockByNumber") throw new Error("down");
    };
    card.press();
    await pass(11_900);
    expect(card.lines()).toEqual([]);
    await pass(100);
    expect([card.period(), card.lines()]).toEqual([0, [PASSED]]);
  });
});

describe("the home page and My Cases, after a press whose case was left", () => {
  const lists = (t: PeriodServices, subject: ReadSubject = { chainId: 1, account: A }, held?: number) =>
    caseLists(t, () => t.chain.state.period === 1, subject, held);

  it.each([
    ["shown", 0, [0, 0, 0]],
    ["still loading", 1, [undefined, undefined, undefined]],
  ])("are read again for the press's account and chain, when they were %s before it", async (_what, held, before) => {
    const t = periodServices({}, [], 100);
    const seen = toasts();
    const card = await open(t);
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    card.press();
    await pass(0);
    card.leave();
    const page = lists(t, { chainId: 100, account: A }, held);
    const others = [lists(t, { chainId: 100, account: B }), lists(t, { chainId: 1, account: A })];
    await pass(0);
    expect(page.toVote()).toEqual(before);
    t.switchAccount(B);
    t.passes();
    t.mined(txHash(1));
    answer.resolve(txHash(1));
    await pass(4_000);
    expect(seen.lines()).toEqual([PASSED]);
    expect([page.toVote(), page.reads()]).toEqual([
      [1, 1, 1],
      [2, 2, 2],
    ]);
    for (const other of others) expect(other.reads()).toEqual([1, 1, 1]);
  });

  it("show the new period though the block their reads asked for before it has not come", async () => {
    const t = periodServices();
    const rows = drawRowsOf(model({ disputeId: t.disputeId }), A);
    serveSubgraph({ draws: { rows }, shifts: { rows: [] } });
    const seen = toasts();
    const card = await open(t);
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    card.press();
    await pass(0);
    card.leave();
    const old = deferred<undefined>();
    t.node.before = ({ method }) => (method === "eth_blockNumber" ? old.promise : undefined);
    const page = renderHook(
      () => [
        useCases({ chainId: 1, account: A }, "Cases").data?.card.votePending,
        useMyCases({ chainId: 1, account: A }, "My Cases").data?.cases.map(({ group }) => group),
      ],
      { wrapper: t.Wrapper },
    );
    await pass(0);
    expect(page.result.current).toEqual([undefined, undefined]);
    t.node.before = undefined;
    t.passes();
    t.mined(txHash(1));
    answer.resolve(txHash(1));
    await pass(4_000);
    expect(seen.lines()).toEqual([PASSED]);
    expect(page.result.current).toEqual([1, ["vote-pending"]]);
  });

  it("are read again once a ruling whose send had ended is executed, before their own minute is over", async () => {
    const t = periodServices(EXECUTION);
    const seen = toasts();
    t.answers.send = async () => txHash(1);
    const card = await open(t);
    card.press();
    await pass(MINUTES(10));
    card.leave();
    await pass(MINUTES(0.5));
    const page = lists(t);
    await pass(0);
    t.moves({ ruled: true });
    t.mined(txHash(1));
    await pass(MINUTES(0.5));
    expect([seen.lines(), page.reads()]).toEqual([[EXECUTED], [2, 2, 2]]);
  });

  it("are not read again for a press that the visitor rejected", async () => {
    const t = periodServices();
    const seen = toasts();
    const card = await open(t);
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    card.press();
    await pass(0);
    card.leave();
    const page = lists(t);
    await pass(0);
    answer.reject(rejection());
    await pass(0);
    expect([seen.lines(), page.reads()]).toEqual([[REJECTED], [1, 1, 1]]);
  });
});

describe("what was still out when a press ended", () => {
  const receipts = (t: PeriodServices) =>
    t.requests.filter(({ method }) => method === "eth_getTransactionReceipt").length;

  /** A press whose request the wallet leaves open for five minutes. */
  async function leftOpen() {
    const t = periodServices();
    const card = await open(t);
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    card.press();
    await pass(MINUTES(5));
    expect(card.lines()).toEqual([REQUEST_LEFT_OPEN]);
    expect(card.press()).toBe(false);
    return { t, card, held };
  }

  /** A press whose transaction is not mined within ten minutes. */
  async function notConfirmed() {
    const t = periodServices();
    t.answers.send = async () => txHash(1);
    const card = await open(t);
    card.press();
    await pass(MINUTES(10));
    expect(card.lines()).toEqual([NOT_CONFIRMED]);
    return { t, card };
  }

  it("is told as refused once the wallet says so, though somebody else passed meanwhile", async () => {
    const { t, card, held } = await leftOpen();
    t.passes();
    await pass(MINUTES(1.5));
    expect([card.period(), card.lines()]).toEqual([1, [REQUEST_LEFT_OPEN]]);
    held.reject(rejection());
    await pass(0);
    expect(card.lines()).toEqual([REJECTED]);
  });

  it.each([
    ["an error", (held: ReturnType<typeof heldAnswer>) => held.reject(new Error("w"))],
    ["no transaction", (held: ReturnType<typeof heldAnswer>) => held.resolve("id-42")],
  ] as const)("is told as not known when the wallet answers with %s", async (_, answer) => {
    const { t, card, held } = await leftOpen();
    answer(held);
    await pass(MINUTES(2));
    expect(card.lines()).toEqual([NOT_TOLD]);
    expect(receipts(t)).toBe(0);
  });

  it("is told when the wallet accepts, and again when the transaction is mined", async () => {
    const { t, card, held } = await leftOpen();
    held.resolve(txHash(1));
    await pass(0);
    expect([card.lines(), card.hashes()]).toEqual([[LATE], [txHash(1)]]);
    expect(receipts(t)).toBe(0);
    t.passes();
    t.mined(txHash(1));
    await pass(MINUTE);
    expect(card.lines()).toEqual([PASSED]);
  });

  it("is told to a visitor who left in one toast a result, with one read of the case after each", async () => {
    const seen = toasts();
    const { t, card, held } = await leftOpen();
    card.leave();
    const before = reads(t);
    held.resolve(txHash(1));
    await pass(0);
    expect([seen.lines(), reads(t) - before]).toEqual([[LATE], 1]);
    t.moves({});
    t.mined(txHash(1), "0x0");
    await pass(MINUTE);
    expect([seen.lines(), reads(t) - before]).toEqual([[LATE, FAILED], 2]);
  });

  it("is asked for once a minute for as long as it takes, and told when mined, also once its line is closed and the case left", async () => {
    const seen = toasts();
    const { t, card } = await notConfirmed();
    act(() => {
      for (const { id } of card.now().outcomes.results) dismissPeriodResult(id);
    });
    expect(card.lines()).toEqual([]);
    card.leave();
    const before = receipts(t);
    await pass(MINUTES(20));
    expect(receipts(t) - before).toBe(20);
    t.passes();
    t.mined(txHash(1));
    // The node that gives the receipt still answers for the case with the block before it.
    t.chain.behind = 1n;
    await pass(MINUTE);
    expect(receipts(t) - before).toBe(21);
    t.chain.behind = 0n;
    await pass(4_000);
    expect(seen.lines()).toEqual([PASSED]);
    await pass(MINUTES(3));
    expect(receipts(t) - before).toBe(21);
  });

  it("is not told as done when it was mined and the case has not moved", async () => {
    const { t, card } = await notConfirmed();
    t.moves({});
    t.mined(txHash(1));
    await pass(MINUTES(1) + 12_000);
    expect(card.lines()).toEqual([UNKNOWN]);
  });

  it("is each account's own, asked for and told on its own chain", async () => {
    const chainId = 100;
    const t = periodServices({}, [], chainId);
    const seen = toasts();
    const card = await open(t);
    t.answers.send = async () => txHash(t.asked.length);
    card.press();
    await pass(MINUTES(10));
    await card.switchTo(B);
    expect(card.lines()).toEqual([]);
    card.press();
    await pass(MINUTES(10));
    const request = { chainId, to: addresses[chainId].klerosLiquid, data: passPeriodData(t.disputeId) };
    expect(t.asked).toEqual([
      { ...request, account: A },
      { ...request, account: B },
    ]);
    await card.switchTo(A);
    expect([card.lines(), card.hashes()]).toEqual([[NOT_CONFIRMED], [txHash(1)]]);
    t.moves({});
    t.mined(txHash(2), "0x0");
    await pass(MINUTE);
    expect(card.lines()).toEqual([NOT_CONFIRMED]);
    expect(seen.lines()).toEqual([FAILED]);
    expect(seen.entries[0]).toMatchObject({
      ...t.subject,
      account: B,
      hash: txHash(2),
      result: { otherAccount: true },
    });
    t.passes();
    t.mined(txHash(1));
    await pass(MINUTE);
    expect([card.lines(), card.hashes(), seen.lines()]).toEqual([[PASSED], [txHash(1)], [FAILED]]);
    expect(new Set(t.requests.map((sent) => sent.chainId))).toEqual(new Set([chainId]));
  });

  it.each([
    ["is told of a ruling as executed once the case shows it", { ruled: true }, EXECUTED],
    ["is not told of a ruling that a case with another period start does not show", { lastPeriodChange: 1n }, UNKNOWN],
  ] as const)("%s", async (_, change, line) => {
    const t = periodServices({ ...EXECUTION, lastPeriodChange: 0n });
    const card = await open(t);
    t.answers.send = async () => txHash(1);
    card.press();
    await pass(MINUTES(10));
    t.moves(change);
    t.mined(txHash(1));
    t.chain.behind = 1n;
    await pass(MINUTE);
    expect(card.lines()).toEqual([NOT_CONFIRMED]);
    t.chain.behind = 0n;
    await pass(12_000);
    expect(card.lines()).toEqual([line]);
  });

  it("is followed by the hash that core takes from a wallet's answer of another form", async () => {
    const t = periodServices();
    const card = await open(t);
    t.answers.send = async () => [txHash(1)];
    card.press();
    await pass(MINUTES(10));
    expect([card.lines(), card.hashes()]).toEqual([[NOT_CONFIRMED], [txHash(1)]]);
    t.passes();
    t.mined(txHash(1));
    await pass(MINUTE);
    expect(card.lines()).toEqual([PASSED]);
  });
});
