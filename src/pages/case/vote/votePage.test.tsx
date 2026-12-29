import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../../../AppRoutes.tsx";
import type { CaseFileLoad } from "../../../core/index.ts";
import { SOME_COMMIT, type SeatModel } from "../../../core/testing/dashboard-fixture.ts";
import { calldata } from "../../../core/testing/rpc-fixture.ts";
import { memoryStorage, rejection } from "../../../core/testing/vote-fixture.ts";
import { derivedKeyStorageKey, saltStorageKey } from "../../../core/vote-secrets.ts";
import type { AppRoutingProps } from "../../../routing/index.ts";
import { ToastHost } from "../../../shell/ToastHost.tsx";
import { A, at, B, calls, FIRST, HOUR, living, MINUTE, OPENED, pass } from "../../../test/case/caseWorld.ts";
import { rulingAnswer } from "../../../test/case/decidedCase.ts";
import { courts, openCase, serve } from "../../../test/case/openCase.tsx";
import {
  answers,
  chain,
  check,
  draftKey,
  NO,
  NOT_READ,
  openVote,
  posts,
  press,
  REFUSE,
  saves,
  seatsOf,
  TEXT,
  textOf,
  vote,
  votedFor,
  withFile,
  world,
  YES,
  YES_NO,
} from "../../../test/case/voteCard.tsx";
import { voteHash } from "../../../test/data/voteServices.tsx";
import { deferred } from "../../../test/deferred.ts";
import { installMarkdownWorker } from "../../../test/safe-content/markdownWorker.ts";
import { setHidden } from "../../../test/viewport.ts";
import { heldAnswer } from "../../../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet, createTestWallet } from "../../../test/wallet/testWallet.ts";

// The vote card among the case page's other parts, with the page's own reads, and the toasts of a page that was left.

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../../env.ts", async (importOriginal) =>
  (await import("../../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../../env.ts")>()),
);

const READING = "Reading your votes…";
const CHANGED = "Something changed since you opened this, so nothing was sent.";
const LINK = "Transaction 0x0000…0001 ↗";
const WALLET = "Waiting for your wallet…";

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
  serve();
  core.loadCaseFile.mockReset().mockImplementation(() => withFile(YES_NO));
});

afterEach(() => {
  setHidden(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type World = ReturnType<typeof world>;

/** The app's pages under its toasts. */
const App = (props: AppRoutingProps) => (
  <ToastHost>
    <AppRoutes {...props} />
  </ToastHost>
);
/** Opens the case for A, or for a visitor without a wallet, on the whole page. */
const visit = async (w: World, isConnected = true, path = "/1/cases/7") =>
  openCase(w, { Routes: App, path, wallet: isConnected ? await createConnectedTestWallet() : createTestWallet() });

const heading = () =>
  screen.getByRole("heading", { level: 2, name: /(?:Does the tag comply|What is your decision)\?$/ });
const card = () => heading().closest(".overflow-clip") as HTMLElement;
/** What the card announces, top down. */
const told = () =>
  [...card().querySelectorAll("[role='status'], [role='alert']")]
    .filter((element) => element.closest("[aria-hidden='true']") === null)
    .map(textOf);
/** What stands in the two regions of the toasts. */
const toasts = () =>
  (["status", "alert"] as const).map((role) => textOf(screen.getAllByRole(role, { hidden: true }).at(-1) ?? null));
const NO_TOAST = ["", ""];

const later = (seconds: number) => ({ lastPeriodChange: BigInt(OPENED + seconds) });
const OPEN: SeatModel = { account: A };
const OTHER: SeatModel = { account: B };
const NOBODY: SeatModel = { account: "0x0000000000000000000000000000000000000000" };

describe("the votes on the case page", () => {
  /** The page's one line about what is out of date. */
  const notices = () => screen.queryAllByText(/^This page could not refresh\./);
  const down = ({ method }: { readonly method: string }) => {
    if (method === "eth_blockNumber") throw new Error("down");
  };

  it("stay as they were read when a later read fails, under the page's notice, whose Retry reads them", async () => {
    const w = world([...chain(2, "o"), ...courts()]);
    await visit(w);
    expect(notices()).toEqual([]);
    w.node.before = down;
    await pass(MINUTE);
    expect([notices().length, told(), answers(true)]).toEqual([1, [], [YES, NO, REFUSE]]);
    w.node.before = undefined;
    const { heads, blocks } = w.counts();
    press("Retry");
    await pass(0);
    expect([notices(), answers(true)]).toEqual([[], [YES, NO, REFUSE]]);
    // The other reads are not out of date.
    expect(w.counts()).toMatchObject({ heads: heads + 1, blocks });
  });

  it("stay out of date when the next answer after a failed read is from an older block, until a newer one", async () => {
    const w = world([...at(FIRST - 1n, chain(2, "ov")), ...chain(2, "o"), ...courts()]);
    await visit(w);
    w.node.before = down;
    await pass(MINUTE);
    w.node.before = undefined;
    w.node.head = FIRST - 1n;
    await pass(MINUTE);
    expect([notices().length, told(), answers(true)]).toEqual([1, [], [YES, NO, REFUSE]]);
    w.node.head = undefined;
    await pass(MINUTE);
    expect([notices(), told(), answers(true)]).toEqual([[], [], [YES, NO, REFUSE]]);
  });

  it("are being read, then could not be read, when the case moves to its next period and the node fails", async () => {
    const w = world([...chain(2, "o"), ...courts()]);
    await visit(w);
    const held = heldAnswer();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise.then(() => undefined) : undefined);
    w.set(chain(3, "o", false, later(30)), courts());
    await pass(MINUTE);
    expect(told()).toEqual([READING]);
    await act(async () => held.reject(new Error("down")));
    await pass(0);
    expect([told(), notices()]).toEqual([[NOT_READ], []]);
    w.node.before = undefined;
    await pass(MINUTE);
    expect(told()).toEqual(["You did not cast a vote."]);
  });

  it("follow the newer of two nodes, whichever read the older state, and the page reads the case again", async () => {
    const evidence = at(FIRST, chain(0, "o"));
    const voting = chain(2, "o", false, later(1));
    const w = world([...evidence, ...voting, ...courts()]);
    // The page's own reads come from the node that is behind.
    w.node.latest = () => ({ number: FIRST, timestamp: OPENED });
    w.node.head = FIRST + 1n;
    const view = await visit(w);
    expect([answers(true), w.counts().blocks]).toEqual([[YES, NO, REFUSE], 2]);
    w.node.latest = living();
    w.node.head = undefined;
    await pass(MINUTE);
    expect(textOf(document.body)).toMatch(/2 Voting\d/);
    view.unmount();
    // Now the votes do.
    const behind = world([...evidence, ...voting, ...courts()]);
    behind.node.latest = () => ({ number: FIRST + 1n, timestamp: OPENED + 12 });
    behind.node.head = FIRST;
    await visit(behind);
    expect(told()).toEqual([NOT_READ]);
    behind.node.head = FIRST + 2n;
    await pass(MINUTE);
    expect([told(), answers(true)]).toEqual([[], [YES, NO, REFUSE]]);
  });
});

describe("the requests of the votes", () => {
  /** What a read of three seats asks the node for. */
  const ONCE = { heads: 1, eth_calls: 4 };
  /** The first one shares the head that the viewer's figure asks for at the same time. */
  const FIRST_READ = { heads: 0, eth_calls: 4 };
  const NONE = { heads: 0, eth_calls: 0 };
  /** The page's own, for a viewer with a wallet and for one without, whose figure needs none. */
  const PAGE = { heads: 1, eth_calls: 10 };
  const NO_WALLET = { heads: 0, eth_calls: 7 };
  const EACH_MINUTE = { heads: 0, eth_calls: 4 };
  const plus = (a: typeof ONCE, b: typeof ONCE) => ({
    heads: a.heads + b.heads,
    eth_calls: a.eth_calls + b.eth_calls,
  });
  const since = (w: World, before = { heads: 0, eth_calls: 0 }) => {
    const { heads, eth_calls } = w.counts();
    return { heads: heads - before.heads, eth_calls: eth_calls - before.eth_calls };
  };

  // Who is read again is in voteReads.test.tsx.
  it.each<[who: string, period: number, seats: readonly SeatModel[], each: typeof ONCE]>([
    ["a juror while others are still to be drawn", 0, [OPEN, OTHER, NOBODY], ONCE],
    ["a juror who voted", 2, [{ account: A, voted: true, choice: 1n }, OTHER, OTHER], NONE],
  ])("are for %s one read at first, then these each minute", async (_who, period, seats, each) => {
    const drawsInRound = BigInt(seats.filter((seat) => seat !== NOBODY).length);
    const all = [...chain(period, [], false, { rounds: [{ seats: [...seats] }], drawsInRound }), ...courts()];
    const w = world(all);
    await visit(w);
    expect(since(w)).toEqual(plus(PAGE, FIRST_READ));
    const first = w.counts();
    await pass(MINUTE);
    expect(since(w, first)).toEqual(plus(EACH_MINUTE, each));
  });

  it("are one read at first in a closed case too", async () => {
    const own = [...chain(4, "v", false, { ruled: true }), ...courts(), rulingAnswer(2n)];
    const [w, visitor] = [world(own), world(own)];
    await visit(visitor, false);
    await visit(w);
    // The viewer's figure is one head and three calls of it.
    expect(since(w, visitor.counts())).toEqual({ heads: 1, eth_calls: 3 + FIRST_READ.eth_calls });
  });

  it("are none without a wallet", async () => {
    const w = world([...chain(2, [OTHER, OTHER]), ...courts()]);
    await visit(w, false);
    expect(since(w)).toEqual(NO_WALLET);
    const first = w.counts();
    await pass(MINUTE);
    expect(since(w, first)).toEqual(EACH_MINUTE);
  });

  it("are none when the check of a vote opens", async () => {
    const { w } = await openVote({ Page: App });
    const { heads } = w.counts();
    press(NO);
    await pass(0);
    expect([check() !== null, w.counts().heads]).toEqual([true, heads]);
  });
});

describe("the vote card while the case goes on", () => {
  it("keeps its sentence about a check that the end of the period closed, while the next votes load and after", async () => {
    const { w, at: now } = await openVote({ Page: App });
    press(NO);
    await pass(0);
    expect(check()).not.toBeNull();
    const held = heldAnswer();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise.then(() => undefined) : undefined);
    w.set(now(3, "o", later(30)));
    await pass(MINUTE);
    expect([check(), told()]).toEqual([null, [READING, CHANGED]]);
    await act(async () => held.resolve("0x"));
    await pass(0);
    expect(told()).toEqual(["You did not cast a vote.", CHANGED]);
  });

  it("keeps the result of a vote that the end of the period stopped", async () => {
    const answer = heldAnswer();
    const { w, at: now } = await openVote({ Page: App, answers: { send: () => answer.promise } });
    await vote(NO);
    w.set(now(3, "o", later(30)));
    await pass(MINUTE);
    await act(async () => answer.reject(rejection()));
    await pass(MINUTE);
    expect(told()).toEqual([
      "You did not cast a vote.",
      "You rejected the request in your wallet.Your vote was not sent.",
    ]);
    expect(toasts()).toEqual(NO_TOAST);
  });

  it("is not drawn anew when its first round becomes known, so nothing on it is lost or said twice", async () => {
    const held = heldAnswer();
    const w = world([...chain(0, "o"), ...courts()]);
    w.node.before = (request) =>
      calls("getDispute(uint256)", request) ? held.promise.then(() => undefined) : undefined;
    await visit(w);
    expect(told()).toEqual([READING]);
    const before = card();
    await act(async () => held.resolve("0x"));
    await pass(0);
    expect(told()).toEqual(["Waiting for evidence."]);
    expect(card()).toBe(before);
  });

  it.each<[first: string, says: string]>([
    ["the page", READING],
    ["the votes", "Waiting for evidence."],
  ])("starts over in the next round once %s name it", async (first, says) => {
    const { w, at: now } = await openVote({ Page: App });
    press(NO);
    await pass(0);
    const rounds = [{ seats: [OPEN] }, { seats: [OPEN, OTHER] }];
    const next = now(0, "o", { rounds, ...later(30) });
    const held = heldAnswer();
    if (first === "the page") {
      w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise.then(() => undefined) : undefined);
      w.set(next);
    } else {
      // The page's own reads come from a node that is behind.
      w.node.latest = () => ({ number: FIRST, timestamp: OPENED });
      w.node.head = FIRST + 5n;
      w.set(at(FIRST, now(2, "o")), next);
    }
    await pass(MINUTE);
    expect([check(), told()]).toEqual([null, [says]]);
    await act(async () => held.resolve("0x"));
    await pass(0);
    expect(told()).toEqual(["Waiting for evidence."]);
  });
});

describe("Refuse to Arbitrate on the case page", () => {
  it("can be sent when the case file, the policy, the evidence, the history and every service fail", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    core.loadCaseFile.mockRejectedValue(new Error("down"));
    const transactions: unknown[] = [];
    // A number of its own, because what came of a vote is kept per case for the document.
    const w = world(
      [...chain(2, "o", false, { disputeId: 8n }), ...courts()],
      {
        send: async ({ data }) => {
          transactions.push(data);
          return voteHash(1);
        },
      },
      memoryStorage({ [draftKey(A, 8)]: TEXT }),
    );
    let rounds = 0;
    w.node.before = (request) => {
      const isOwn =
        request.method === "eth_getLogs" ||
        request.method === "eth_getCode" ||
        ["policies(uint256)", "getSubcourt(uint96)", "getVoteCounter(uint256,uint256)", "currentRuling(uint256)"].some(
          (signature) => calls(signature, request),
        ) ||
        request.data === calldata("courts(uint256)", 0n) ||
        (calls("getDispute(uint256)", request) && rounds++ === 0);
      if (isOwn) throw new Error("down");
    };
    await visit(w, true, "/1/cases/8");
    fireEvent.click(screen.getByRole("button", { name: /^Dispute History/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Evidence/ }));
    // The evidence is asked for again before it has failed.
    await pass(20_000);
    const page = textOf(document.body);
    for (const failed of [
      "We could not load this case's description and answer options.",
      "The evidence could not load.",
      "The dispute history could not load.",
    ])
      expect(page).toContain(failed);
    expect(answers(true)).toEqual([REFUSE]);
    await vote(REFUSE);
    await pass(5_000);
    expect(transactions).toHaveLength(1);
  });
});

describe("a closed case", () => {
  const DECISION = "The jurors ruled “No”.";
  const NOT_COMMITTED = "You did not commit a vote in the previous period. You cannot vote anymore.";
  /** The case with A's seats and the one of the juror whose vote decided it. */
  const closed = (
    seats: readonly SeatModel[],
    isHidden = false,
    choice = 2n,
    numberOfChoices = 2n,
    storage: Parameters<typeof world>[2] = undefined,
  ) => {
    const decisive = { account: B, voted: true, choice, ...(isHidden ? { commit: SOME_COMMIT } : {}) } as const;
    const rounds = [{ seats: [...seats, decisive] }];
    return world(
      [...chain(4, [], isHidden, { ruled: true, rounds, numberOfChoices }), ...courts(), rulingAnswer(choice)],
      {},
      storage,
    );
  };

  it.each<[who: string, isHidden: boolean, seats: string | undefined, says: string]>([
    ["a visitor", false, undefined, ""],
    ["an account without a seat", false, "", "You were not drawn in the current round."],
    ["a juror who voted", false, "vv", "You voted for: “No”."],
    ["a juror who did not vote", false, "o", "You did not cast a vote."],
    [
      "a juror who missed one of two votes",
      false,
      "vo",
      "You voted for: “No” with 1 of your 2 votes.1 of your 2 votes was not cast.",
    ],
    ["a juror who revealed a vote", true, "r", "You voted for: “No”."],
    ["a juror who revealed no vote", true, "c", "This version cannot commit or reveal votes yet."],
    ["a juror who committed no vote", true, "o", NOT_COMMITTED],
    [
      "a juror who revealed one of two votes",
      true,
      "rc",
      "You voted for: “No” with 1 of your 2 votes.1 of your 2 votes was not revealed.",
    ],
    [
      "a juror who committed one of two votes",
      true,
      "ro",
      "You voted for: “No” with 1 of your 2 votes.1 of your 2 votes was not committed and cannot be cast anymore.",
    ],
  ])("tells %s what the own votes were, right above the decision", async (_who, isHidden, seats, says) => {
    await visit(closed(seatsOf(seats ?? "o"), isHidden), seats !== undefined);
    expect(told()).toEqual(says === "" ? [] : [says]);
    expect(textOf(card()).slice(textOf(heading()).length)).toBe(`${says}${DECISION}`);
    expect(answers(true)).toEqual([]);
  });

  it.each([
    ["is removed once all votes were cast", "vv", {}],
    ["stays while a vote is missing", "vo", { [draftKey(A)]: TEXT }],
  ])("the text kept for the vote %s, and the other juror's stays", async (_what, seats, kept) => {
    const others = { [draftKey(B)]: "Of the other juror" };
    const storage = memoryStorage({ [draftKey(A)]: TEXT, ...others });
    await visit(closed(seatsOf(seats), false, 2n, 2n, storage));
    expect(told().join()).toContain("You voted for: “No”");
    expect(Object.fromEntries(storage.items)).toEqual({ ...kept, ...others });
  });

  it("says that the own votes are being read, then that they could not be, with a Retry, never that none was drawn", async () => {
    const w = closed(seatsOf("v"));
    const held = heldAnswer();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise.then(() => undefined) : undefined);
    await visit(w);
    expect([told(), textOf(card()).includes(DECISION)]).toEqual([[READING], true]);
    await act(async () => held.reject(new Error("down")));
    await pass(0);
    expect([told(), textOf(card()).includes(DECISION)]).toEqual([[NOT_READ], true]);
    w.node.before = undefined;
    press("Retry reading your votes");
    await pass(0);
    expect(told()).toEqual(["You voted for: “No”."]);
  });

  it("has the number format above the own votes, which follow it", async () => {
    core.loadCaseFile.mockImplementation(() => withFile({ type: "uint", precision: 18 }));
    await visit(closed(votedFor(1501n), false, 1501n, 2n ** 256n - 1n));
    const [format] = screen.getAllByRole("radiogroup", { name: "Number display" }) as [HTMLElement];
    const own = within(card()).getByRole("status");
    expect(format.compareDocumentPosition(own)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(screen.getByRole("radio", { name: "Scientific" }));
    expect(told()).toEqual(["You voted for: “1.5e-15”."]);
  });
});

describe("a vote whose page is left", () => {
  /** Leaves for another case of the app, or comes back. */
  const go = async (view: Awaited<ReturnType<typeof visit>>, disputeId: bigint) => {
    act(() => void view.navigate()(`/1/cases/${disputeId}`));
    await pass(0);
  };

  it("is told once as a toast that names the case, and not again on a return", async () => {
    const answer = heldAnswer();
    const { view, disputeId } = await openVote({ Page: App, answers: { send: () => answer.promise } });
    await vote(NO);
    await go(view, 9_999n);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    const toast = `Case #${disputeId} on Ethereum MainnetYou rejected the request in your wallet. Your vote was not sent.`;
    expect(toasts()).toEqual([toast, ""]);
    await go(view, disputeId);
    expect(told()).toEqual([]);
    await pass(10_000);
    expect(toasts()).toEqual(NO_TOAST);
  });

  it.each<[end: string, first: () => Promise<unknown>, wait: number, words: string, link: string]>([
    [
      "is not confirmed",
      () => Promise.resolve(voteHash(1)),
      10 * MINUTE,
      "Not confirmed after 10 minutes, so it is not known yet whether your vote counts.",
      LINK,
    ],
    [
      "was rejected",
      () => Promise.reject(rejection()),
      0,
      "You rejected the request in your wallet. Your vote was not sent.",
      "",
    ],
  ])("and %s drops the note of its text once a later vote saved one, and goes once one is cast", async (...row) => {
    const [, first, wait, words, link] = row;
    const saved = deferred<Response>();
    const second = heldAnswer();
    const send = vi.fn(() => second.promise).mockImplementationOnce(first);
    const { w, at: now, view, disputeId } = await openVote({ Page: App, answers: { send } });
    saves(() => saved.promise);
    await vote(NO);
    await go(view, 9_999n);
    await act(async () => saved.resolve(new Response("{}", { status: 500 })));
    await pass(wait);
    const toast = `Case #${disputeId} on Ethereum Mainnet${words}`;
    expect(toasts()).toEqual([`${toast} Your justification was not saved.${link}`, ""]);
    await go(view, disputeId);
    saves(() => Promise.resolve(Response.json({})));
    await vote(NO);
    expect([send.mock.calls.length, told(), toasts()]).toEqual([2, [WALLET], [toast + link, ""]]);
    await act(async () => second.reject(rejection()));
    await pass(0);
    expect(toasts()).toEqual([toast + link, ""]);
    send.mockImplementationOnce(async () => {
      w.set(now(2, "v"));
      return voteHash(3);
    });
    await vote(NO);
    expect(told()[0]).toBe("You voted for: “No”.Waiting for the vote result.");
    expect(toasts()).toEqual(NO_TOAST);
  });

  it("still says that its text was not saved once a vote in a later round saved one of its own", async () => {
    const answers = { send: () => Promise.resolve(voteHash(1)) };
    const { w, at: now, view, disputeId } = await openVote({ Page: App, answers });
    saves(() => Promise.resolve(new Response("{}", { status: 500 })));
    await vote(NO);
    await go(view, 9_999n);
    await pass(10 * MINUTE);
    const toast = toasts();
    expect(toast[0]).toContain("Your justification was not saved.");
    // The toast's time stands still in a hidden tab, here through an appeal.
    act(() => {
      setHidden(true);
    });
    vi.setSystemTime(Date.now() + 10 * HOUR);
    const rounds = [{ seats: [...seatsOf("v"), OTHER] }, { seats: [OPEN, OTHER] }];
    w.set(now(2, [], { rounds, ...later(10 * 3600) }));
    act(() => {
      setHidden(false);
    });
    await go(view, disputeId);
    saves(() => Promise.resolve(Response.json({})));
    await vote(NO);
    expect(posts()).toEqual([0, 1].map((round) => expect.stringContaining(`"appeal":${round}`)));
    expect(toasts()).toEqual(toast);
  });

  it("that may still go through is told on the card, and by no toast, when it was cast by the return", async () => {
    const { w, at: now, view, disputeId } = await openVote({ Page: App, answers: { send: async () => voteHash(1) } });
    await vote(NO);
    await pass(10 * MINUTE);
    expect(told()).toEqual([
      expect.stringContaining("Not confirmed after 10 minutes, so it is not known yet whether your vote counts."),
    ]);
    await go(view, 9_999n);
    w.set(now(2, "v"));
    const { heads } = w.counts();
    await go(view, disputeId);
    expect(w.counts().heads).toBe(heads + 1);
    expect(told()).toEqual(["You voted for: “No”.Waiting for the vote result.", "Your votes are cast."]);
    expect(toasts()).toEqual(NO_TOAST);
  });

  describe("beside an earlier one that is not confirmed", () => {
    /** A second vote, whose text is not saved, waits in the wallet, and the page is left. */
    const second = async () => {
      const answer = heldAnswer();
      const send = vi.fn(() => answer.promise).mockImplementationOnce(async () => voteHash(1));
      const { w, at: now, view, disputeId } = await openVote({ Page: App, answers: { send } });
      await vote(NO);
      await pass(10 * MINUTE);
      saves(() => Promise.resolve(new Response("{}", { status: 500 })));
      await vote(YES);
      await go(view, 9_999n);
      const label = `Case #${disputeId} on Ethereum Mainnet`;
      return {
        rejects: async () => {
          await act(async () => answer.reject(rejection()));
          await pass(0);
        },
        lands: () => {
          w.set(now(2, "v"));
        },
        back: () => go(view, disputeId),
        rejected: `${label}You rejected the request in your wallet. Your vote was not sent. Your justification was not saved.`,
        cast: `${label}Your votes are cast.`,
      };
    };

    it("and is rejected says so until the earlier one lands", async () => {
      const { rejects, rejected, lands, back } = await second();
      await rejects();
      expect(toasts()).toEqual([rejected, ""]);
      lands();
      await back();
      expect(told()).toEqual(["You voted for: “No”.Waiting for the vote result.", "Your votes are cast."]);
      expect(toasts()).toEqual(NO_TOAST);
    });

    it("and is rejected after that one landed is told by one toast, that the votes are cast", async () => {
      const { rejects, cast, lands } = await second();
      lands();
      await rejects();
      expect(toasts()).toEqual([cast, ""]);
    });
  });
});

describe("a case with hidden votes on the case page", () => {
  const SECRETS = Object.fromEntries(
    [saltStorageKey(A), derivedKeyStorageKey(A)].map((key) => [key, `0x${"5".repeat(64)}`]),
  );

  it.each<[what: string, period: number, seats: string, secrets: Readonly<Record<string, string>>]>([
    ["a vote to commit", 1, "o", {}],
    ["a vote to commit, with stored secrets", 1, "o", SECRETS],
    ["a committed vote in the Commit period", 1, "c", {}],
    ["a committed vote in the Voting period", 2, "c", {}],
    ["a committed vote in the Voting period, with stored secrets", 2, "c", SECRETS],
  ])("asks for no signature, sends nothing and stores nothing for %s, also when visited again", async (...row) => {
    const [, period, seats, secrets] = row;
    const storage = memoryStorage({ [draftKey(A)]: TEXT, ...secrets });
    const w = world([...chain(period, seats, true), ...courts()], {}, storage);
    for (let visits = 0; visits < 2; visits++) {
      const view = await visit(w);
      expect(told()).toEqual(["This version cannot commit or reveal votes yet."]);
      expect(answers(true)).toEqual([]);
      for (const button of within(card()).getAllByRole("button")) fireEvent.click(button);
      await pass(MINUTE);
      view.unmount();
    }
    expect([w.walletRequests, posts(), storage.writes]).toEqual([[], [], []]);
  });
});

describe("what the case page announces beside the vote card", () => {
  it("is the failure of the answers once, with the history open too; the card's own line can be read", async () => {
    core.loadCaseFile.mockRejectedValue(new Error("down"));
    await visit(world([...chain(2, "o"), ...courts()]));
    fireEvent.click(screen.getByRole("button", { name: /^Dispute History/ }));
    await pass(0);
    const OPTIONS = "We could not load this case's answer options.";
    const announced = [...document.querySelectorAll("[role='status'], [role='alert']")].map(textOf);
    expect(announced.filter((words) => words.includes("answer options"))).toHaveLength(1);
    expect(textOf(card())).toContain(OPTIONS);
    expect(told()).toEqual([]);
  });
});

describe("the number format on the case page", () => {
  it.each([0, 1, 2, 3, 4])("stands there once in period %d", async (period) => {
    core.loadCaseFile.mockImplementation(() => withFile({ type: "uint", precision: 18 }));
    const seats = period === 4 ? "v" : "o";
    await visit(world([...chain(period, seats, period === 1), ...courts()]));
    expect(screen.getAllByRole("radiogroup", { name: "Number display" })).toHaveLength(1);
    const hex = screen.getByRole<HTMLInputElement>("radio", { name: "Hex" });
    fireEvent.click(hex);
    // A juror's vote cannot be committed yet, and its card has every control off.
    expect(hex.checked).toBe(period !== 1);
  });
});
