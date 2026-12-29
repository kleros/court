import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad } from "../../../core/index.ts";
import { rejection } from "../../../core/testing/vote-fixture.ts";
import type { VoteEntry, VoteResultCode } from "../../../data/index.ts";
import { deliverVote, reportVote, startVote } from "../../../data/sends/voteOutcomes.ts";
import { A, MINUTE, OPENED, pass } from "../../../test/case/caseWorld.ts";
import { openCase, serve } from "../../../test/case/openCase.tsx";
import {
  answers,
  box,
  check,
  explains,
  group,
  heading,
  NO,
  OPEN_REQUEST,
  openVote,
  press,
  pressIn,
  REFUSE,
  Routes,
  said,
  saves,
  TEXT,
  textOf,
  vote,
  votedFor,
  withFile,
  YES,
  YES_NO,
} from "../../../test/case/voteCard.tsx";
import { voteHash } from "../../../test/data/voteServices.tsx";
import { deferred } from "../../../test/deferred.ts";
import { heldAnswer } from "../../../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet } from "../../../test/wallet/testWallet.ts";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../../env.ts", async (importOriginal) =>
  (await import("../../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../../env.ts")>()),
);

const EVERY = [YES, NO, REFUSE];
const EARLIER = "An earlier transaction may still go through. If it does, that one counts.";
const REPLACES = "The justification you send now may replace the one you sent with it, even if you reject this vote.";
const REJECTED = "You rejected the request in your wallet. Your vote was not sent.";
const PENDING =
  "Not confirmed after 10 minutes, so it is not known yet whether your vote counts. The app keeps checking while this page is open.";
const NOT_ANSWERED =
  "Your wallet has not answered for 5 minutes. If you accept the request there, your vote is still sent.";
const NOT_SAVED = "Your justification was not saved.";
const GOES_ON = "Your vote goes on. To try again, reject the request in your wallet.";
const WALLET = "Waiting for your wallet…";
/** The link of voteHash(1); its last sign is hidden. */
const LINK = "Transaction 0x0000…0001 ↗";
/** What the marks of a card say to a screen reader. */
const info = (sentence: string) => `Information: ${sentence}`;
const warning = (sentence: string) => `Warning: ${sentence}`;

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  serve();
  core.loadCaseFile.mockReset();
  core.loadCaseFile.mockImplementation(() => withFile(YES_NO));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The words of an element, a blank between two pieces of it but for the marks of a quote. */
const words = (element: Element) => {
  const pieces: string[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null) pieces.push(walker.currentNode.nodeValue ?? "");
  return pieces
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/(?<=“) | (?=[”.])/g, "")
    .trim();
};
/** What the card announces, top down: how, and in which words. */
const told = () =>
  [...document.querySelectorAll(".overflow-clip [role='status'], .overflow-clip [role='alert']")]
    .filter((element) => element.closest("[aria-hidden='true']") === null)
    .map((element) => [element.getAttribute("role"), words(element)]);
const controls = () => ({ live: answers(true), box: box()?.disabled === false });
const ON = { live: EVERY, box: true };
const OFF = { live: [], box: false };

const refuses = () => Promise.resolve(new Response("{}", { status: 500 }));

/** A vote of A's in an open case, as the send tells it to the page. */
async function sending() {
  const { disputeId } = await openVote();
  let id = "";
  act(() => {
    id = startVote({ chainId: 1, account: A, disputeId, round: 0n });
  });
  return {
    now: (known: Partial<Pick<VoteEntry, "progress" | "unsavedText" | "hash">>) =>
      act(() => {
        reportVote(id, { progress: "checking", unsavedText: undefined, hash: undefined, ...known });
      }),
    ends: (code: VoteResultCode, known: Partial<Pick<VoteEntry, "hash">> = {}) =>
      act(() => {
        deliverVote(id, code, { account: A, ...known });
      }),
  };
}

describe("a vote that runs", () => {
  it("says what it waits for, which explains the controls that are off", async () => {
    const { now } = await sending();
    now({ progress: "signing" });
    const line = "Waiting for your signature…";
    expect(told()).toEqual([["status", line]]);
    expect(controls()).toEqual(OFF);
    expect([explains(group()), explains(box())]).toEqual([[line], [line]]);
  });

  it("links its transaction once the wallet gave one", async () => {
    const { now } = await sending();
    now({ progress: "wallet" });
    expect(screen.queryByRole("link", { name: /^0x/ })).toBeNull();
    now({ progress: "confirming", hash: voteHash(1) });
    expect(said()).toContain(LINK);
    expect(screen.getByRole("link", { name: "0x0000…0001" }).getAttribute("href")).toContain(voteHash(1));
  });

  it("shows its line on a return to the case too, and the result there", async () => {
    const answer = heldAnswer();
    const { w, view, disputeId } = await openVote({ answers: { send: () => answer.promise } });
    await vote(NO);
    view.unmount();
    await openCase(w, { Routes, path: `/1/cases/${disputeId}`, wallet: await createConnectedTestWallet() });
    expect([told(), controls()]).toEqual([[["status", WALLET]], OFF]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect([told(), controls()]).toEqual([[["status", REJECTED]], ON]);
  });
});

describe("what became of a vote", () => {
  // The words, their tone and which of them name a transaction are in voteWords.test.ts.
  it.each<[code: VoteResultCode, role: "status" | "alert", words: string, isOut: boolean]>([
    ["sent", "status", `Vote sent. ${LINK}`, false],
    ["rejected", "status", REJECTED, false],
    ["wallet-error", "alert", "Your wallet reported an error. Your vote was not sent.", false],
    ["timeout-request", "alert", NOT_ANSWERED, false],
    ["pending", "alert", `${PENDING} ${LINK}`, true],
    ["reverted-open", "alert", `The transaction failed. Your vote was not counted. You can try again. ${LINK}`, false],
    [
      "wrong-account",
      "alert",
      "Your wallet was not on account 0x0000…11cE, so your vote was not sent. Switch it, then try again.",
      false,
    ],
    ["late", "alert", `${EARLIER} ${LINK}`, true],
  ])(
    "is told once for %s, until it is closed, with the controls back while a vote is left",
    async (code, role, sentence, isOut) => {
      const { ends } = await sending();
      ends(code, { hash: voteHash(1) });
      expect(told()).toEqual([[role, sentence]]);
      // No empty place under a result without a link.
      expect(textOf(screen.getByRole(role).lastElementChild)).not.toBe("");
      expect(said().split("An earlier transaction may still go through.")).toHaveLength(isOut ? 2 : 1);
      expect(controls()).toEqual(ON);
      press("Close");
      // That a transaction is out counts for the next vote, so it stays.
      expect(said()).toBe(isOut ? info(EARLIER) : "");
    },
  );

  it("has beside it that the text was not saved, as the vote had while it ran", async () => {
    const { now, ends } = await sending();
    now({ progress: "wallet", unsavedText: "not-saved" });
    expect(told()).toEqual([
      ["status", WALLET],
      ["status", warning(`${NOT_SAVED} ${GOES_ON}`)],
    ]);
    now({ progress: "confirming", unsavedText: "not-saved" });
    expect(told()[1]).toEqual(["status", warning(NOT_SAVED)]);
    ends("pending", { hash: voteHash(1) });
    expect(told()).toEqual([
      ["alert", `${PENDING} ${LINK}`],
      ["status", NOT_SAVED],
    ]);
  });

  it.each([
    ["result", "alert", [["status", NOT_SAVED]]],
    ["text", "status", [["alert", EARLIER]]],
  ] as const)("keeps the other line when that of its %s is closed", async (_which, role, left) => {
    const { now, ends } = await sending();
    now({ progress: "wallet", unsavedText: "not-saved" });
    ends("late");
    fireEvent.click(within(screen.getByRole(role)).getByRole("button", { name: "Close" }));
    expect(told()).toEqual(left);
    expect(said().split("An earlier transaction may still go through.")).toHaveLength(2);
    press("Close");
    expect([told(), said()]).toEqual([[], info(EARLIER)]);
  });

  it("says nothing more of a text that a later try saved", async () => {
    const { now, ends } = await sending();
    now({ progress: "saving-text", unsavedText: "not-saved" });
    now({ progress: "wallet" });
    expect(told()).toEqual([["status", WALLET]]);
    ends("rejected");
    expect(told()).toEqual([["status", REJECTED]]);
  });
});

describe("a vote from its press to its end", () => {
  it("that lands is told with its transaction, over the answer it was for, and the answers and the box go", async () => {
    const { w, at } = await openVote({
      answers: {
        send: async () => {
          w.set(at(2, "v"));
          return voteHash(1);
        },
      },
    });
    await vote(NO);
    await pass(MINUTE);
    expect(told()).toEqual([
      ["status", "You voted for: “No”. Waiting for the vote result."],
      ["status", `Vote sent. ${LINK}`],
    ]);
    expect([group(), box(), check()]).toEqual([null, null, null]);
  });

  it("that the juror rejects leaves the text and the answers as they were", async () => {
    await openVote();
    await vote(NO);
    expect([told(), controls(), box()?.value]).toEqual([[["status", REJECTED]], ON, TEXT]);
  });

  const ticks = () => screen.getAllByRole<HTMLInputElement>("checkbox").map(({ checked }) => checked);
  const typed = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" }).value;

  it.each<[what: string, rulingOptions: object, give: () => void, given: () => unknown, is: unknown]>([
    [
      "ticks",
      { type: "multiple-select", titles: ["Red", "Blue", "Green"] },
      () => {
        for (const name of ["Answer 1, Red", "Answer 3, Green"])
          fireEvent.click(screen.getByRole("checkbox", { name }));
      },
      ticks,
      [true, false, true],
    ],
    [
      "typed answer",
      { type: "uint", precision: 0 },
      () => fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "41" } }),
      typed,
      "41",
    ],
  ])(
    "leaves the %s as given while the wallet waits and after the juror rejects",
    async (_w, options, give, given, is) => {
      core.loadCaseFile.mockImplementation(() => withFile(options));
      const answer = heldAnswer();
      await openVote({ changes: { numberOfChoices: 100n }, answers: { send: () => answer.promise } });
      give();
      await vote("Submit");
      expect([told(), given()]).toEqual([[["status", WALLET]], is]);
      await act(async () => answer.reject(rejection()));
      await pass(0);
      expect([told(), given()]).toEqual([[["status", REJECTED]], is]);
    },
  );

  it("says that its text was not saved before the wallet is asked, while it waits, and with the result", async () => {
    const answer = heldAnswer();
    let atRequest: unknown;
    const { transactions } = await openVote({
      answers: {
        send: () => {
          atRequest = told();
          return answer.promise;
        },
      },
    });
    saves(refuses);
    press(NO);
    await pass(0);
    await pass(500);
    // As in a browser, where the page is drawn between two answers. No phase is read on the timer in this time.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    pressIn("Vote");
    await vi.advanceTimersByTimeAsync(100);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const running = [
      ["status", WALLET],
      ["status", warning(`${NOT_SAVED} ${GOES_ON}`)],
    ];
    expect(atRequest).toEqual(running);
    await pass(MINUTE);
    expect([told(), transactions.length]).toEqual([running, 1]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    const ended = [
      ["status", REJECTED],
      ["status", NOT_SAVED],
    ];
    expect([told(), box()?.value]).toEqual([ended, TEXT]);
  });

  it("goes out when a signature for its text is not answered for 5 minutes", async () => {
    const { transactions } = await openVote({
      answers: { sign: () => new Promise(() => undefined), send: () => new Promise(() => undefined) },
      items: {},
    });
    await vote(NO);
    await pass(250);
    expect([told(), transactions]).toEqual([[["status", "Waiting for your signature…"]], []]);
    await pass(5 * MINUTE);
    expect(transactions).toHaveLength(1);
    expect(told()).toEqual([
      ["status", WALLET],
      ["status", warning(`${NOT_SAVED} ${GOES_ON}`)],
    ]);
  });

  it("takes the focus from its check to its line, where it stays when the result comes", async () => {
    const answer = heldAnswer();
    await openVote({ answers: { send: () => answer.promise } });
    const onHeading = vi.fn();
    heading()?.addEventListener("focus", onHeading);
    await vote(NO);
    expect(onHeading).not.toHaveBeenCalled();
    const focused = document.activeElement as Element;
    expect(focused).not.toBe(document.body);
    expect(textOf(focused)).toBe(WALLET);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect(told()).toEqual([["status", REJECTED]]);
    expect(document.activeElement).toBe(focused);
    expect(textOf(focused)).toContain("You rejected the request in your wallet.");
    // Back in the check of the next vote does not lead there.
    act(() => (focused as HTMLElement).blur());
    press(YES);
    await pass(0);
    pressIn("Back");
    await pass(0);
    expect(document.activeElement).toBe(heading());
    // Nothing around the result announces it a second time.
    expect(screen.getByRole("status").parentElement?.closest("[role], [aria-live]")?.tagName).toBeUndefined();
  });
});

describe("a transaction that may still go through", () => {
  const twice = async () => {
    let sent = 0;
    const opened = await openVote({ seats: "oo", answers: { send: async () => voteHash(++sent) } });
    await vote(NO);
    await pass(10 * MINUTE);
    return opened;
  };

  it("is said in the check of the next vote too, with what becomes of its text", async () => {
    const { transactions } = await twice();
    expect(told()).toEqual([["alert", `${PENDING} ${LINK}`]]);
    expect([said().includes(EARLIER), controls()]).toEqual([true, ON]);
    press(YES);
    await pass(0);
    const back = within(screen.getByRole("dialog")).getByRole("button", { name: "Back" });
    expect(explains(back)[0]).toContain(`Yes${info(EARLIER)} ${REPLACES}`);
    expect(transactions).toHaveLength(1);
  });

  it("is not said in the check of a first vote", async () => {
    await openVote();
    press(NO);
    await pass(0);
    expect(textOf(check())).not.toContain("earlier transaction");
  });

  it.each<[which: string, choice: bigint, answer: string, other: string]>([
    ["first", 2n, "No", "Yes"],
    ["second", 1n, "Yes", "No"],
  ])(
    "credits neither of two votes when the %s lands: the votes alone name the answer",
    async (_which, choice, answer, other) => {
      const { w, at } = await twice();
      await vote(YES);
      expect(told()).toContainEqual(["alert", `${PENDING} ${LINK}`]);
      await pass(10 * MINUTE);
      expect(told().map(([role]) => role)).toEqual(["alert", "alert"]);
      w.set(at(2, votedFor(choice, choice)));
      await pass(MINUTE);
      expect(told()).toEqual([
        ["status", `You voted for: “${answer}”. Waiting for the vote result.`],
        ["status", "Your votes are cast."],
      ]);
      expect(said()).not.toMatch(new RegExp(`${other}|earlier transaction|Vote sent`));
    },
  );
});

describe("the line of a vote that the juror rejected, once the votes are cast", () => {
  const VOTED = ["status", "You voted for: “No”. Waiting for the vote result."];
  const lineOf = (sentence: string) =>
    screen.getAllByRole("status").find((element) => words(element) === sentence) as HTMLElement;
  const close = (sentence: string) => within(lineOf(sentence)).getByRole("button", { name: "Close" });
  const focus = (element: HTMLElement) => act(() => element.focus());

  /** The rejected vote, whose text was not saved, after `earlier` others that are not confirmed. */
  const rejected = async (earlier: 0 | 1) => {
    let sent = 0;
    const { w, at } = await openVote({
      answers: { send: async () => (++sent > earlier ? Promise.reject(rejection()) : voteHash(sent)) },
    });
    if (earlier === 1) {
      await vote(NO);
      await pass(10 * MINUTE);
    }
    saves(refuses);
    await vote(YES);
    const lines = [
      ["status", REJECTED],
      ["status", NOT_SAVED],
    ];
    expect(told()).toEqual(earlier === 1 ? [["alert", `${PENDING} ${LINK}`], ...lines] : lines);
    return async () => {
      w.set(at(2, "v"));
      await pass(MINUTE);
    };
  };

  it("goes with the note of its text, and the one line of the earlier vote keeps the focus around it", async () => {
    const land = await rejected(1);
    const region = document.activeElement;
    expect(region?.contains(lineOf(REJECTED))).toBe(true);
    await land();
    expect(told()).toEqual([VOTED, ["status", "Your votes are cast."]]);
    expect(document.activeElement).toBe(region);
  });

  it.each<[what: string, earlier: 0 | 1, take: () => void]>([
    ["the place around it", 0, () => undefined],
    ["its Close", 0, () => focus(close(REJECTED))],
    ["its Close, beside an earlier vote's line", 1, () => focus(close(REJECTED))],
    ["the Close of its note", 0, () => focus(close(NOT_SAVED))],
  ])("gives the focus of %s to the card's heading", async (_what, earlier, take) => {
    const land = await rejected(earlier);
    take();
    expect(document.activeElement).not.toBe(document.body);
    await land();
    expect(told()).toEqual(earlier === 1 ? [VOTED, ["status", "Your votes are cast."]] : [VOTED]);
    expect(document.activeElement).toBe(heading());
  });

  it("gives the focus of its Close to the card's heading when the juror presses it, with its note left", async () => {
    await rejected(0);
    focus(close(REJECTED));
    fireEvent.click(close(REJECTED));
    expect(told()).toEqual([["status", NOT_SAVED]]);
    expect(document.activeElement).toBe(heading());
  });

  it.each<[what: string, goes: (land: () => Promise<void>) => unknown]>([
    ["when the votes are cast", (land) => land()],
    ["when the juror presses it", () => fireEvent.click(close(REJECTED))],
  ])("gives the focus of its Close to the card's heading while the case file loads, %s", async (_when, goes) => {
    const file = deferred<CaseFileLoad>();
    core.loadCaseFile.mockImplementation(() => file.promise);
    const { w, at } = await openVote();
    await vote(REFUSE);
    focus(close(REJECTED));
    await goes(async () => {
      w.set(at(2, votedFor(0n)));
      await pass(MINUTE);
    });
    expect(said()).not.toContain(REJECTED);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "What is your decision?" }));
    file.resolve(await withFile(YES_NO));
    await pass(0);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Does the tag comply\?$/ }));
  });

  it("leaves the focus of its check to the card's heading when it goes before the page is drawn", async () => {
    const frames: FrameRequestCallback[] = [];
    const { w, at } = await openVote({
      answers: {
        send: () => {
          w.set(at(2, "v"));
          return Promise.reject(rejection());
        },
      },
    });
    press(YES);
    await pass(0);
    await pass(500);
    // As in a hidden tab, which draws nothing until it is shown again.
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    pressIn("Vote");
    await pass(0);
    expect(told()).toEqual([VOTED]);
    expect(document.activeElement).toBe(document.body);
    act(() => {
      for (const frame of frames) frame(0);
    });
    expect(document.activeElement).toBe(heading());
  });

  it("takes no focus that it did not have", async () => {
    const land = await rejected(0);
    act(() => (document.activeElement as HTMLElement).blur());
    await land();
    expect([told(), document.activeElement]).toEqual([[VOTED], document.body]);
  });
});

describe("a request the wallet leaves open for 5 minutes", () => {
  const unanswered = async () => {
    const answer = heldAnswer();
    const opened = await openVote({ answers: { send: () => answer.promise } });
    await vote(NO);
    await pass(5 * MINUTE);
    return { ...opened, answer };
  };

  it("keeps the answers off with the reason, until it is refused", async () => {
    const { answer } = await unanswered();
    expect(told()).toEqual([
      ["status", info(OPEN_REQUEST)],
      ["alert", NOT_ANSWERED],
    ]);
    expect([answers(true), explains(group())]).toEqual([[], [info(OPEN_REQUEST)]]);
    expect(said()).not.toContain("earlier transaction");
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect([told(), controls()]).toEqual([[["status", REJECTED]], ON]);
  });

  it("is told as an earlier transaction once it is accepted, once, with the answers back", async () => {
    const { answer } = await unanswered();
    await act(async () => answer.resolve(voteHash(1)));
    await pass(0);
    expect([told(), controls()]).toEqual([[["alert", `${EARLIER} ${LINK}`]], ON]);
    expect(said().split("earlier transaction")).toHaveLength(2);
  });

  it("does not say again that its text was not saved once that line was closed", async () => {
    const answer = heldAnswer();
    await openVote({ answers: { send: () => answer.promise } });
    saves(refuses);
    await vote(NO);
    await pass(5 * MINUTE);
    const [line] = screen.getAllByRole("status").filter((element) => words(element) === NOT_SAVED);
    fireEvent.click(within(line as HTMLElement).getByRole("button", { name: "Close" }));
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect(told()).toEqual([["status", REJECTED]]);
  });
});

// The last one: its warning stays for the account until the document goes.
describe("a browser whose storage fails at every read and write", () => {
  it("sends the vote", async () => {
    const fails = () => {
      throw new Error("The storage is broken.");
    };
    const { w, storage, transactions } = await openVote({ answers: { send: () => new Promise(() => undefined) } });
    Object.assign(storage, { getItem: fails, setItem: fails, removeItem: fails });
    fireEvent.change(box() as Element, { target: { value: `${TEXT} It fits.` } });
    await vote(NO);
    expect(transactions).toHaveLength(1);
    expect(w.walletRequests).toContain("signMessage");
    expect(told()).toEqual([
      ["status", "This browser cannot save your draft."],
      ["status", WALLET],
      ["status", warning(`${NOT_SAVED} ${GOES_ON}`)],
    ]);
  });
});
