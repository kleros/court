import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readVoteState,
  submitVote,
  type JustificationAttempt,
  type VotePlan,
  type VoteState,
  type VoteSubmitResult,
} from "../../core/index.ts";
import { justificationOracle } from "../../core/testing/justification-oracle.ts";
import { castVoteData, memoryStorage, rejection } from "../../core/testing/vote-fixture.ts";
import { caseLists } from "../../test/data/caseLists.tsx";
import { KEY_STORED, REVERTED, TEXT, voteHash, VOTER, voteServices } from "../../test/data/voteServices.tsx";
import { deferred } from "../../test/deferred.ts";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import type { CaseSnapshot } from "../caseReads.ts";
import type { ReadSubject } from "../courtReads.ts";
import { useVoteState } from "../voteReads.ts";
import { OPEN_REQUEST_NOTICE, useVoteLock } from "./useSendLock.ts";
import { useVoteSend, type VotePress } from "./useVoteSend.ts";
import {
  deliverVote,
  dismissVote,
  forgetUnsavedTexts,
  reportVote,
  startVote,
  useVoteOutcomes,
  useVoteToasts,
  useVoteWarnings,
  warnVoter,
  type VoteOutcome,
  type VoteResultCode,
} from "./voteOutcomes.ts";
import { unsavedTextWords, voteLabel, voteProgressWords, voteResultWords } from "./voteWords.ts";

vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  return {
    ...original,
    readVoteState: vi.fn(original.readVoteState),
    submitVote: vi.fn(original.submitVote),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type T = ReturnType<typeof voteServices>;

const OTHER = "0x0000000000000000000000000000000000000B0b";
const A = "0x00000000000000000000000000000000000A11cE";
const OPTIONS = { type: "single-select", titles: ["Yes", "No", "Maybe"] };
const YES = { kind: "option", position: 0 } as const;
const NO = { kind: "option", position: 1 } as const;
const short = (account: string) => `short(${account})`;

const EARLIER = "An earlier transaction may still go through. If it does, that one counts.";
const NOT_SENT = "Your vote was not sent.";
const REJECTED = `You rejected the request in your wallet. ${NOT_SENT}`;
const NOT_TOLD =
  "The app could not tell whether your vote was sent. Check your wallet's activity before you try again.";
const NOT_PREPARED = "This answer could not be prepared, so nothing was sent.";
const PENDING =
  "Not confirmed after 10 minutes, so it is not known yet whether your vote counts. The app keeps checking while this page is open.";
const FAILED = "The transaction failed. Your vote was not counted.";
const TRY_AGAIN = `${FAILED} You can try again.`;
const NOT_CHECKED = "The app could not finish its checks before sending, so your vote was not sent. You can try again.";
const NO_ANSWER = "Your wallet has not answered for 5 minutes.";
const NOT_ANSWERED = `${NO_ANSWER} If you accept the request there, your vote is still sent.`;
const CAST = "Your votes are cast.";
const ALREADY_CAST = "Your votes are already cast.";
const NOT_SAVED = "Your justification was not saved.";
const OTHER_ANSWER = "Your votes were already cast with another answer. The card shows the one that counts.";

interface CardProps {
  readonly viewer: `0x${string}`;
  /** The case as the page shows it; that of the services when not given. */
  readonly snapshot?: CaseSnapshot;
}

/**
 * The vote card's hooks for an account, on the case of `t`. The votes are read above the card, so the card's effects run
 * before the read's.
 */
function card(t: T, account: `0x${string}` = VOTER) {
  const initialProps: CardProps = { viewer: account };
  return renderHook(
    ({ viewer, snapshot = t.snapshot }: CardProps) => ({
      outcomes: useVoteOutcomes(1, viewer, t.disputeId),
      votes: useVoteState(snapshot, undefined, viewer, "Votes"),
      lock: useVoteLock(1, viewer, t.disputeId),
      warnings: useVoteWarnings(1, viewer),
      ...useVoteSend(),
    }),
    { wrapper: t.Wrapper, initialProps },
  );
}
type Card = ReturnType<typeof card>;

/** The card once the votes are read. */
async function opened(t: T, account?: `0x${string}`): Promise<Card> {
  const view = card(t, account);
  await waitFor(() => {
    expect(view.result.current.votes.data).toBeDefined();
  });
  return view;
}

/** The press of the check's button for an answer: the plan is the check's own. */
async function checked(t: T, view: Card, answer: typeof YES | typeof NO = YES, text = TEXT): Promise<VotePress> {
  const state = view.result.current.votes.data as VoteState;
  const check = await view.result.current.prepare({ state, answer, rulingOptions: OPTIONS, text });
  if (!check.ok) throw new Error(`not checked: ${check.error}`);
  return { plan: check.plan, text, snapshot: t.snapshot };
}

/** Presses the button: whether the press started. */
function pressed(view: Card, press: VotePress): boolean {
  let started = false;
  act(() => {
    started = view.result.current.press(press).ok;
  });
  return started;
}
const vote = async (t: T, view: Card, answer?: typeof YES | typeof NO) => pressed(view, await checked(t, view, answer));

/** What stands on the card: the sentences of each result, and that its text was not saved. */
const shown = (view: Card) => view.result.current.outcomes.results.flatMap((outcome) => sentences(outcome));
function sentences(outcome: VoteOutcome): string[] {
  const { title, msg } = voteResultWords(outcome, outcome.result.code, short);
  const unsaved = unsavedTextWords(outcome);
  return [msg === undefined ? title : `${title} ${msg}`, ...(unsaved === undefined ? [] : [unsaved])];
}
const says = (view: Card, ...expected: string[]) =>
  waitFor(
    () => {
      expect(shown(view)).toEqual(expected);
      expect(view.result.current.outcomes.running).toBeUndefined();
    },
    { timeout: 4_000 },
  );
/** How often the votes were read: each read asks for the latest block once. */
const heads = (t: T) => t.calls.filter(({ method }) => method === "eth_blockNumber").length;
/** Runs `starts`, which has the votes read; resolves once they are. */
async function whenRead(t: T, starts: () => void) {
  const before = heads(t);
  act(starts);
  await waitFor(() => {
    expect(heads(t)).toBeGreaterThan(before);
  });
  await settled();
}
/** The next read of the votes, as Retry and every minute start one. */
const readNext = (t: T, view: Card) => whenRead(t, () => view.result.current.votes.onRetry());
/** The Appeal period begins at the next block. */
const endPeriod = (t: T) => {
  t.node.block += 1n;
  t.chain.spec.period = 3;
  t.chain.refresh();
};
/** The case moves to the Appeal period, and the card shows the votes read there. */
async function movesToAppeal(t: T, view: Card) {
  endPeriod(t);
  const dispute = { ...t.snapshot.dispute, period: 3, lastPeriodChange: t.snapshot.dispute.lastPeriodChange + 1n };
  view.rerender({ viewer: VOTER, snapshot: { ...t.snapshot, blockNumber: t.node.block, dispute } as CaseSnapshot });
  await waitFor(() => {
    expect(view.result.current.votes.data?.period).toBe(3);
  });
}
/** No read of the votes is answered from now on; `readFailed` starts one. */
const down = (t: T) => {
  t.node.before = () => {
    throw new Error("down");
  };
};
async function readFailed(view: Card) {
  act(() => view.result.current.votes.onRetry());
  await waitFor(() => {
    expect(view.result.current.votes.isError).toBe(true);
  });
  await settled();
}
/**
 * `lands` has the votes seen cast while no card shows the case: a toast tells it. A return shows them cast, without that
 * line and without an earlier transaction, although no read is answered any more.
 */
async function returnsToCast(t: T, lands: () => Promise<void>) {
  const seen = toasts();
  await lands();
  expect(seen.flatMap(sentences).at(-1)).toBe(CAST);
  down(t);
  const back = card(t);
  await settled();
  expect(back.result.current.votes.data?.seats.map(({ voted }) => voted)).toEqual([true, true]);
  expect(shown(back)).toEqual([]);
  expect(back.result.current.outcomes.isEarlierOut).toBe(false);
}
/** Lets the promises that are ready, and the reads they start, run to their end. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

/** The case's running vote in the store now, whether or not the open card has drawn it yet. */
function runningNow(t: T) {
  const { result, unmount } = renderHook(() => useVoteOutcomes(1, VOTER, t.disputeId));
  unmount();
  return result.current.running;
}

const sends = (t: T) => t.log.filter((method) => method === "sendTransaction").length;

/** The results that go to the shell's toast from now on. */
function toasts() {
  const seen: VoteOutcome[] = [];
  renderHook(() => {
    useVoteToasts(
      (outcome) => {
        seen.push(outcome);
      },
      () => undefined,
      () => undefined,
    );
  });
  return seen;
}

describe("a vote", () => {
  it("asks the wallet for nothing, sends no text and stores nothing before the press, for any answer and text", async () => {
    const storage = memoryStorage();
    const t = voteServices({ storage });
    const view = await opened(t);
    const { prepare, votes } = view.result.current;
    const state = votes.data as VoteState;
    const check = (answer: unknown, text: string) =>
      prepare({ state, answer: answer as typeof YES, rulingOptions: OPTIONS, text });
    expect(await check(YES, TEXT)).toMatchObject({ ok: true, justification: { derivedKey: "sign" } });
    expect(await check({ kind: "option", position: 3 }, TEXT)).toMatchObject({ ok: false, error: "unknown-option" });
    expect(await check(YES, "Too short")).toMatchObject({ ok: false, error: "justification-required" });
    expect(await check(undefined, TEXT)).toMatchObject({ ok: false });
    expect([t.log, t.service.posts, storage.writes]).toEqual([[], [], []]);
  });

  it("goes out once, with the checked answer for every seat, after its text was saved", async () => {
    const t = voteServices();
    const data: unknown[] = [];
    t.answers.send = async (request) => {
      expect(t.service.posts).toHaveLength(1);
      data.push(request.data);
      t.castAll(2n);
      return voteHash(1);
    };
    const view = await opened(t);
    expect(await vote(t, view, NO)).toBe(true);
    expect(view.result.current.outcomes.running).toBeDefined();
    await says(view, "Vote sent.");
    expect(data).toEqual([castVoteData(t.disputeId, [0n, 2n], 2n, 0n)]);
    expect(t.service.posts[0]).toContain(TEXT);
    expect(view.result.current.outcomes.results[0]?.hash).toBe(voteHash(1));
    // The votes were read again before the result showed.
    expect(view.result.current.votes.data?.seats.every(({ voted }) => voted)).toBe(true);
  });

  it("is sent without a link when the wallet answered with something that is not a transaction", async () => {
    const t = voteServices();
    t.answers.send = async () => {
      t.castAll(1n);
      return "0x1234";
    };
    const view = await opened(t);
    await vote(t, view);
    await says(view, "Vote sent.");
    expect(view.result.current.outcomes.results[0]?.hash).toBeUndefined();
  });

  it("is refused while another vote in the case runs, also one from before the page was left", async () => {
    const t = voteServices();
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    const view = await opened(t);
    const press = await checked(t, view);
    const started: boolean[] = [];
    act(() => {
      started.push(view.result.current.press(press).ok, view.result.current.press(press).ok);
    });
    expect(started).toEqual([true, false]);
    expect(view.result.current.lock.disabled).toBe(true);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    view.unmount();
    const back = await opened(t);
    expect(back.result.current.outcomes.running).toBeDefined();
    expect(back.result.current.lock.disabled).toBe(true);
    expect(back.result.current.press(press).ok).toBe(false);
    held.reject(rejection());
    await says(back, REJECTED);
    expect(back.result.current.lock).toEqual({ disabled: false });
    expect([sends(t), t.service.posts.length]).toEqual([1, 1]);
  });

  it.each(["commit", "reveal"] as const)("is not sent for a %s, whose plan is refused as it is", async (action) => {
    const storage = memoryStorage(KEY_STORED);
    const t = voteServices({ storage });
    t.answers.send = async () => voteHash(1);
    const view = await opened(t);
    const press = await checked(t, view);
    const plan: VotePlan = { ...press.plan, action };
    expect(pressed(view, { ...press, plan })).toBe(false);
    await settled();
    expect([t.log, t.service.posts, storage.writes, shown(view)]).toEqual([[], [], [], []]);
    expect(submitVote).not.toHaveBeenCalledWith(t.services.vote, expect.anything(), expect.anything(), plan, TEXT);
  });

  it("is refused while the wallet holds any request of the account, and can be sent once that is answered", async () => {
    const t = voteServices();
    t.answers.send = async () => {
      t.castAll(1n);
      return voteHash(1);
    };
    const view = await opened(t);
    const press = await checked(t, view);
    const held = heldAnswer();
    t.answers.sign = () => held.promise;
    // A stake, an email sign-in, or one of theirs that core stopped waiting for: the wallet still holds it.
    act(() => void t.wallet.signMessage({ account: VOTER, message: "Another request" }).catch(() => undefined));
    expect(view.result.current.lock).toEqual({ disabled: true, notice: OPEN_REQUEST_NOTICE });
    expect(view.result.current.press(press).ok).toBe(false);
    await act(async () => {
      held.reject(rejection());
      await held.promise.catch(() => undefined);
    });
    expect(view.result.current.lock).toEqual({ disabled: false });
    expect(pressed(view, press)).toBe(true);
    await says(view, "Vote sent.");
    expect(sends(t)).toBe(1);
  });

  it("belongs to the account that pressed: the wallet's other account sends nothing, and sees nothing of it", async () => {
    const t = voteServices();
    const seen = toasts();
    const held = deferred<void>();
    const view = await opened(t);
    t.node.before = () => held.promise;
    await vote(t, view);
    t.switchAccount(OTHER);
    view.rerender({ viewer: OTHER });
    expect(view.result.current.outcomes).toMatchObject({ running: undefined, results: [] });
    expect(view.result.current.lock).toEqual({ disabled: false });
    held.resolve();
    await waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(sends(t)).toBe(0);
    expect(seen.flatMap(sentences)).toEqual([
      `Your wallet was not on account short(${VOTER}), so your vote was not sent. Switch it, then try again.`,
    ]);
    expect(voteLabel(seen[0] as VoteOutcome, short)).toBe(
      `Case #${String(t.disputeId)} on Ethereum Mainnet, account short(${VOTER})`,
    );
    expect(shown(view)).toEqual([]);
  });

  it("belongs to its chain: a case with the same number on another one has neither the vote nor its result", async () => {
    const t = voteServices();
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    const other = renderHook(
      () => ({ outcomes: useVoteOutcomes(100, VOTER, t.disputeId), lock: useVoteLock(100, VOTER, t.disputeId) }),
      { wrapper: t.Wrapper },
    );
    const nothing = { outcomes: { running: undefined, results: [], isEarlierOut: false }, lock: { disabled: false } };
    const view = await opened(t);
    await vote(t, view);
    expect(other.result.current).toEqual(nothing);
    held.resolve(voteHash(1));
    await says(view, PENDING);
    expect(other.result.current).toEqual(nothing);
  });
});

describe("what a vote ends with", () => {
  type Failure = Extract<VoteSubmitResult, { readonly ok: false }>["error"];
  const twice = (sentence: string) => [sentence, sentence] as const;
  /** For a transaction request that never opened in the wallet, then for one that did. */
  const ENDS: Record<Failure, readonly [unopened: string, opened: string]> = {
    failed: [NOT_PREPARED, NOT_TOLD],
    "invalid-plan": [NOT_PREPARED, NOT_TOLD],
    "check-failed": [NOT_PREPARED, NOT_TOLD],
    "wallet-error": [`Your wallet reported an error. ${NOT_SENT}`, NOT_TOLD],
    "wallet-timeout": [`${NO_ANSWER} ${NOT_SENT}`, NOT_ANSWERED],
    rejected: twice(REJECTED),
    // The votes read after it can still be sent.
    reverted: twice(TRY_AGAIN),
    pending: twice(PENDING),
    // The votes read after these two are cast.
    "cast-other-value": twice(OTHER_ANSWER),
    "nothing-to-send": twice(ALREADY_CAST),
    "wrong-account": twice(
      `Your wallet was not on account short(${VOTER}), so your vote was not sent. Switch it, then try again.`,
    ),
    "wrong-chain": twice(
      "Your wallet was not on Ethereum Mainnet, so your vote was not sent. Switch it, then try again.",
    ),
    "read-failed": twice(NOT_CHECKED),
    "state-changed": twice("The period ended before your vote was sent."),
    "justification-required": twice("Write at least 20 characters to explain your vote."),
    // An open vote pressed here never ends in these.
    "in-flight": [NOT_PREPARED, NOT_TOLD],
    "invalid-signature": [NOT_PREPARED, NOT_TOLD],
    "salt-not-stored": [NOT_PREPARED, NOT_TOLD],
    "commit-mismatch": [NOT_PREPARED, NOT_TOLD],
    "confirm-again": [NOT_PREPARED, NOT_TOLD],
    "no-revealable-value": [NOT_PREPARED, NOT_TOLD],
  };

  /** Core's send ends in `result`, after a transaction request of its own when `opens`, and not before `until`. */
  function ends(t: T, result: Partial<VoteSubmitResult>, opens: boolean, until?: Promise<void>) {
    // Unanswered, so that no later answer of the wallet replaces the result.
    t.answers.send = () => new Promise(() => undefined);
    vi.mocked(submitVote).mockImplementationOnce(async (_session, _config, wallet, plan) => {
      if (opens)
        void wallet
          .sendTransaction({ account: plan.account, chainId: 1, to: VOTER, data: "0x" })
          .catch(() => undefined);
      await until;
      return {
        ok: false,
        error: "failed",
        groups: [],
        warnings: [],
        justifications: [],
        ...result,
      } as VoteSubmitResult;
    });
  }

  it.each(Object.entries(ENDS) as [Failure, (typeof ENDS)[Failure]][])(
    "for %s, by whether its transaction request opened",
    async (error, [unopened, openedOne]) => {
      for (const opens of [false, true]) {
        const t = voteServices();
        const view = await opened(t);
        ends(t, { error }, opens);
        const press = await checked(t, view);
        if (error === "nothing-to-send" || error === "cast-other-value") t.castAll(1n);
        pressed(view, press);
        await says(view, opens ? openedOne : unopened);
        view.unmount();
      }
    },
  );

  it("for votes that changed while the period and the round stand, or that belong to another one", async () => {
    const CHANGED = "Your votes changed while you were sending. Check them and press again.";
    const ENDED = "The period ended before your vote was sent.";
    for (const [changes, sentence] of [
      [{}, CHANGED],
      [{ period: 3 }, ENDED],
      [{ round: 1n }, ENDED],
    ] as const) {
      const t = voteServices();
      const view = await opened(t);
      ends(
        t,
        { error: "state-changed", state: { ...(view.result.current.votes.data as VoteState), ...changes } },
        false,
      );
      await vote(t, view);
      await says(view, sentence);
      view.unmount();
    }
  });

  it.each<[what: string, changes: (t: T) => void, sentence: string, shows: Partial<VoteState>]>([
    [
      "that the period is over",
      (t) => {
        t.chain.spec.period = 3;
        t.chain.refresh();
      },
      "The period ended before your vote was sent.",
      { period: 3 },
    ],
    ["that the votes are cast", (t) => t.castAll(1n), ALREADY_CAST, { period: 2 }],
  ])(
    "when its last check finds %s: the card shows that, although the next read fails",
    async (_what, changes, sentence, shows) => {
      const t = voteServices();
      const view = await opened(t);
      const press = await checked(t, view);
      t.node.block += 1n;
      changes(t);
      t.node.before = () => down(t);
      pressed(view, press);
      await says(view, sentence);
      await waitFor(() => {
        expect(view.result.current.votes).toMatchObject({
          isError: true,
          data: { blockNumber: t.node.block, ...shows },
        });
      });
      expect(view.result.current.votes.data?.seats.every(({ voted }) => voted)).toBe(sentence === ALREADY_CAST);
      expect(sends(t)).toBe(0);
    },
  );

  it("when its last check is answered from before the Voting period: the period is not called over", async () => {
    const t = voteServices();
    const view = await opened(t);
    const press = await checked(t, view);
    const { data } = view.result.current.votes;
    t.node.block -= 1n;
    t.chain.spec.period = 0;
    t.chain.refresh();
    pressed(view, press);
    await says(view, NOT_CHECKED);
    await settled();
    expect(view.result.current.votes.data).toBe(data);
    expect(sends(t)).toBe(0);
  });

  it.each<[what: string, chainId: () => Promise<unknown>, sentence: string]>([
    ["reports an error for", () => Promise.reject(new Error("gone")), `Your wallet reported an error. ${NOT_SENT}`],
    [
      "is on another chain at",
      () => Promise.resolve(100),
      "Your wallet was not on Ethereum Mainnet, so your vote was not sent. Switch it, then try again.",
    ],
  ])("when the wallet %s the chain read: nothing is asked for", async (_what, chainId, sentence) => {
    const t = voteServices();
    t.answers.chainId = chainId;
    const view = await opened(t);
    await vote(t, view);
    await says(view, sentence);
    expect(sends(t)).toBe(0);
  });

  it("when the wallet leaves the chain read, or the transaction, without an answer", async () => {
    const chain = voteServices();
    chain.answers.chainId = () => new Promise(() => undefined);
    const first = await opened(chain);
    await vote(chain, first);
    await settled();
    chain.clock.fireLong();
    await says(first, `${NO_ANSWER} ${NOT_SENT}`);
    const t = voteServices();
    t.answers.send = () => new Promise(() => undefined);
    const view = await opened(t);
    await vote(t, view);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    t.clock.fireLong();
    await says(view, NOT_ANSWERED);
    expect(view.result.current.lock.notice).toBe(OPEN_REQUEST_NOTICE);
  });

  it("when the wallet fails with the transaction open: it is not said to be unsent, and stays until the votes show it", async () => {
    const t = voteServices();
    t.answers.send = () => Promise.reject(new Error("The relay closed."));
    const view = await opened(t);
    await vote(t, view);
    await says(view, NOT_TOLD);
    expect(view.result.current.outcomes.isEarlierOut).toBe(true);
    t.castAll(1n);
    await readNext(t, view);
    await says(view, CAST);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
  });

  it("when the votes were cast elsewhere while the text was saved: the press sent no vote", async () => {
    const t = voteServices();
    const view = await opened(t);
    const press = await checked(t, view);
    const post = vi.mocked(fetch).getMockImplementation();
    const reading = deferred<void>();
    let reads = 0;
    vi.mocked(fetch).mockImplementation(async (...request) => {
      t.castAll(1n);
      // Core reads the votes for what is left to send, then whether they are cast.
      t.node.before = () => (++reads === 2 ? reading.promise : undefined);
      return (post as typeof fetch)(...request);
    });
    pressed(view, press);
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    await act(async () => {
      t.clock.tick();
      await settled();
    });
    expect(voteProgressWords(view.result.current.outcomes.running?.progress ?? "wallet")).toBe("Checking your votes…");
    reading.resolve();
    await says(view, ALREADY_CAST);
    expect(sends(t)).toBe(0);
  });

  it.each<[when: string, whileSaving: boolean]>([
    ["before the press", false],
    ["while its text was saved", true],
  ])(
    "when the votes, cast elsewhere %s, read open again: not that they are cast, until they are",
    async (_when, whileSaving) => {
      const t = voteServices();
      const view = await opened(t);
      const press = await checked(t, view);
      // The send's own reads, then the two that follow it.
      const reads = whileSaving ? [true, true, false, false] : [true, false, false];
      const elsewhere = () => {
        t.node.before = () => {
          const voted = reads.shift() ?? true;
          t.chain.seat(0, { voted: true, choice: 1n });
          t.chain.seat(2, { voted, choice: 1n });
        };
      };
      const post = vi.mocked(fetch).getMockImplementation() as typeof fetch;
      if (whileSaving)
        vi.mocked(fetch).mockImplementation((...request) => {
          elsewhere();
          return post(...request);
        });
      else elsewhere();
      pressed(view, press);
      await says(view, NOT_TOLD);
      expect(reads).toEqual([]);
      expect(view.result.current.votes.data?.seats.map(({ voted }) => voted)).toEqual([true, false]);
      expect(view.result.current.outcomes.isEarlierOut).toBe(true);
      await readNext(t, view);
      await says(view, CAST);
      expect(sends(t)).toBe(0);
    },
  );

  it.each<[what: string, after: (t: T) => void]>([
    ["read open", () => undefined],
    ["cannot be read", down],
  ])(
    "when they were cast with another answer, but the votes %s: not that they are cast, until they are",
    async (_what, after) => {
      const t = voteServices();
      const view = await opened(t);
      ends(t, { error: "cast-other-value" }, true);
      const press = await checked(t, view);
      after(t);
      pressed(view, press);
      await says(view, NOT_TOLD);
      expect(view.result.current.outcomes.isEarlierOut).toBe(true);
      t.node.before = undefined;
      t.castAll(2n);
      await readNext(t, view);
      await says(view, CAST);
    },
  );

  it.each<[what: string, result: Partial<VoteSubmitResult>, changes: (t: T) => void, sentence: string]>([
    ["is sent", { ok: true }, (t) => t.castAll(1n), "Vote sent."],
    ["fails", { ok: false, error: "reverted" }, () => undefined, FAILED],
  ])(
    "when it %s after the case moved to the next period: by the votes on the card, not by those of a node that is behind",
    async (_what, result, changes, sentence) => {
      const t = voteServices();
      const view = await opened(t);
      const over = deferred<void>();
      ends(t, result, true, over.promise);
      await vote(t, view);
      changes(t);
      await movesToAppeal(t, view);
      const { data } = view.result.current.votes;
      t.node.block = 0x100n;
      t.chain.spec.period = 2;
      for (const voteID of [0, 2]) t.chain.seat(voteID, { voted: false, choice: 0n });
      over.resolve();
      await says(view, sentence);
      expect(view.result.current.votes.data).toBe(data);
      expect(view.result.current.outcomes.isEarlierOut).toBe(false);
    },
  );

  it.each<[what: string, result: Partial<VoteSubmitResult>, isRead: boolean, isLeft: boolean, sentence: string]>([
    ["fails", { error: "reverted" }, true, false, FAILED],
    ["fails, the case is left", { error: "reverted" }, true, true, FAILED],
    ["is sent, but that read fails,", { ok: true }, false, false, "Vote sent."],
  ])(
    "when it %s and the case moves to the next period while its votes are read: by the newest votes",
    async (_what, result, isRead, isLeft, sentence) => {
      const t = voteServices();
      const seen = toasts();
      const view = await opened(t);
      ends(t, result, true);
      const press = await checked(t, view);
      const before = await readVoteState(t.config, 1, t.disputeId, VOTER);
      const reading = deferred<Awaited<ReturnType<typeof readVoteState>>>();
      vi.mocked(readVoteState).mockReturnValueOnce(reading.promise);
      const reads = vi.mocked(readVoteState).mock.calls.length;
      pressed(view, press);
      await waitFor(() => {
        expect(vi.mocked(readVoteState).mock.calls.length).toBe(reads + 1);
      });
      if (result.ok) t.castAll(1n);
      await movesToAppeal(t, view);
      if (isLeft) view.unmount();
      reading.resolve(isRead ? before : { ok: false, error: "read-failed" });
      await settled();
      expect(isLeft ? seen.flatMap(sentences) : shown(view)).toEqual([sentence]);
      expect(runningNow(t)).toBeUndefined();
    },
  );

  it("when a transaction fails: by the votes read after it, whatever the press asked for", async () => {
    /** Presses, and fails the transaction once it is out; `then` is what the votes show from then on. */
    async function failing(then: (t: T) => void) {
      const t = voteServices();
      t.answers.send = async () => {
        t.node.receipts.set(voteHash(1), REVERTED);
        then(t);
        return voteHash(1);
      };
      const view = await opened(t);
      await vote(t, view);
      return view;
    }
    await says(await failing(() => undefined), TRY_AGAIN);
    await says(
      await failing((t) => {
        t.chain.spec.period = 3;
        t.chain.refresh();
      }),
      FAILED,
    );
    await says(await failing(down), FAILED);
    // Voted from elsewhere between core's last read and the one after it.
    const t = voteServices();
    const view = await opened(t);
    ends(t, { error: "reverted" }, true);
    const press = await checked(t, view);
    t.castAll(1n);
    pressed(view, press);
    await says(view, CAST);
  });

  it.each<[what: string, changes: (t: T) => void, expected: string[]]>([
    ["and goes once they are cast", (t) => t.castAll(1n), []],
    ["and stays when the period is over", endPeriod, [FAILED]],
  ])(
    "when a transaction fails and its votes cannot be read: the line offers no retry %s",
    async (_what, changes, expected) => {
      const t = voteServices();
      t.answers.send = async () => {
        t.node.receipts.set(voteHash(1), REVERTED);
        down(t);
        return voteHash(1);
      };
      const view = await opened(t);
      await vote(t, view);
      await says(view, FAILED);
      t.node.before = undefined;
      changes(t);
      await readNext(t, view);
      expect(shown(view)).toEqual(expected);
    },
  );
});

describe("a vote whose transaction is not seen in time", () => {
  /**
   * A vote for Yes that core gave up on: its transaction is out, and the votes do not show it. `votesLengths`: the seats
   * of each round up to the vote's.
   */
  async function pending(votesLengths = [3n, 3n]) {
    const t = voteServices();
    t.chain.spec.votesLengths = votesLengths;
    t.chain.refresh();
    t.answers.send = async () => voteHash(1);
    const view = await opened(t);
    await vote(t, view);
    await says(view, PENDING);
    return { t, view };
  }

  it("is watched, with the controls back, and never called uncounted before its receipt says so", async () => {
    const { t, view } = await pending();
    expect(view.result.current.lock).toEqual({ disabled: false });
    expect(view.result.current.outcomes).toMatchObject({ isEarlierOut: true, results: [{ hash: voteHash(1) }] });
    t.node.receipts.set(voteHash(1), { status: "0x1" });
    await readNext(t, view);
    expect(shown(view)).toEqual([PENDING]);
    t.node.receipts.set(voteHash(1), REVERTED);
    await readNext(t, view);
    await says(view, TRY_AGAIN);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
  });

  it("stays watched when its line is closed, and tells what came of it", async () => {
    const { t, view } = await pending();
    act(() => {
      dismissVote(view.result.current.outcomes.results[0]?.id ?? "");
    });
    expect(shown(view)).toEqual([]);
    expect(view.result.current.outcomes.isEarlierOut).toBe(true);
    t.castAll(1n);
    await readNext(t, view);
    await says(view, CAST);
  });

  it("gives way to the votes once they are cast, also when its receipt failed in the same read", async () => {
    const { t, view } = await pending();
    t.node.receipts.set(voteHash(1), REVERTED);
    t.castAll(1n);
    await readNext(t, view);
    await says(view, CAST);
    await settled();
    expect(shown(view)).toEqual([CAST]);
  });

  it.each<[what: string, changes: (t: T) => void]>([
    ["the votes are cast", (t) => t.castAll(1n)],
    ["the period is over", endPeriod],
  ])("is told as failed when its votes cannot be read then, without a retry, until %s", async (_what, changes) => {
    const { t, view } = await pending();
    t.node.receipts.set(voteHash(1), REVERTED);
    down(t);
    await readFailed(view);
    expect(shown(view)).toEqual([FAILED]);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
    t.node.before = undefined;
    changes(t);
    await readNext(t, view);
    expect(shown(view)).toEqual([]);
  });

  it("that failed while the case was left offers no retry on the return before the votes are read", async () => {
    const { t, view } = await pending();
    view.unmount();
    t.node.receipts.set(voteHash(1), REVERTED);
    down(t);
    const back = card(t);
    await waitFor(() => {
      expect(back.result.current.votes).toMatchObject({ isError: true, data: { period: 2 } });
    });
    await settled();
    expect(shown(back)).toEqual([FAILED]);
  });

  it("has its receipt asked once for the read that a return to the case starts", async () => {
    const { t, view } = await pending();
    const asked = (method: string) => t.calls.filter((call) => call.method === method).length;
    view.unmount();
    const before = [asked("eth_blockNumber"), asked("eth_getTransactionReceipt")] as const;
    const back = await opened(t);
    await waitFor(() => {
      expect(asked("eth_blockNumber")).toBe(before[0] + 1);
    });
    await settled();
    expect(asked("eth_getTransactionReceipt")).toBe(before[1] + 1);
    expect(shown(back)).toEqual([PENDING]);
  });

  it("is not taken for cast by a read that shows no seat of the juror", async () => {
    const { t, view } = await pending();
    t.node.block += 1n;
    t.chain.spec.seats = [];
    t.chain.refresh();
    await readNext(t, view);
    expect(view.result.current.votes.data).toMatchObject({ period: 2, round: 1n, seats: [] });
    expect(shown(view)).toEqual([PENDING]);
  });

  it("keeps its line when the card is opened again and a node that is behind answers", async () => {
    const { t, view } = await pending();
    view.unmount();
    t.client.clear();
    t.node.block -= 1n;
    t.chain.spec.period = 0;
    for (const seats of [t.chain.spec.seats, []]) {
      t.chain.spec.seats = seats;
      t.chain.refresh();
      const back = card(t);
      await waitFor(() => {
        expect(back.result.current.votes).toMatchObject({ isError: true, data: undefined });
      });
      await settled();
      expect(shown(back)).toEqual([PENDING]);
      expect(back.result.current.outcomes.isEarlierOut).toBe(true);
      back.unmount();
      t.client.clear();
    }
  });

  it.each<[round: string, votesLengths: bigint[]]>([
    ["first", [3n]],
    ["second", [3n, 3n]],
  ])("in the %s round is not spoken of in the next one", async (_round, votesLengths) => {
    const { t, view } = await pending(votesLengths);
    t.node.block += 1n;
    t.chain.spec.votesLengths = [...votesLengths, 3n];
    t.chain.refresh();
    await readNext(t, view);
    expect(view.result.current.votes.data).toMatchObject({ round: BigInt(votesLengths.length), period: 2 });
    await says(view);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
  });

  it("is not spoken of once the period is over", async () => {
    const { t, view } = await pending();
    endPeriod(t);
    await readNext(t, view);
    await says(view);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
  });

  it("that failed is not spoken of any more once the period is over", async () => {
    const { t, view } = await pending();
    t.node.receipts.set(voteHash(1), REVERTED);
    await readNext(t, view);
    await says(view, TRY_AGAIN);
    endPeriod(t);
    await readNext(t, view);
    await says(view);
  });

  it("is followed by a second vote that runs when a read shows the votes cast: one line, that credits neither", async () => {
    const { t, view } = await pending();
    const sent = heldAnswer();
    t.answers.send = () => sent.promise;
    await vote(t, view);
    await waitFor(() => {
      expect(sends(t)).toBe(2);
    });
    t.castAll(1n);
    await readNext(t, view);
    expect(shown(view)).toEqual([]);
    sent.resolve(voteHash(2));
    await says(view, CAST);
  });

  it("is followed by a second vote that runs when the first one's receipt says it failed: one line", async () => {
    const { t, view } = await pending();
    const receipt = heldAnswer();
    t.node.receipts.set(voteHash(1), receipt.promise);
    await readNext(t, view);
    expect(t.calls.at(-1)?.method).toBe("eth_getTransactionReceipt");
    const sent = heldAnswer();
    t.answers.send = () => sent.promise;
    await vote(t, view, NO);
    await waitFor(() => {
      expect(sends(t)).toBe(2);
    });
    receipt.resolve(REVERTED);
    await settled();
    expect(shown(view)).toEqual([PENDING]);
    t.castAll(2n);
    sent.resolve(voteHash(2));
    await says(view, CAST);
  });

  it("is followed by a second vote that lands: one line, although the first transaction fails", async () => {
    const { t, view } = await pending();
    t.answers.send = async () => {
      t.castAll(2n);
      t.node.receipts.set(voteHash(1), REVERTED);
      return voteHash(2);
    };
    expect(await vote(t, view, NO)).toBe(true);
    await says(view, CAST);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
    await readNext(t, view);
    expect(shown(view)).toEqual([CAST]);
  });

  it("is followed by a second vote, and lands first: the second one is not called sent", async () => {
    const { t, view } = await pending();
    t.answers.send = async () => {
      t.castAll(1n);
      t.node.receipts.set(voteHash(2), REVERTED);
      return voteHash(2);
    };
    await vote(t, view, NO);
    await waitFor(() => {
      expect(view.result.current.outcomes.running).toBeUndefined();
      expect(view.result.current.votes.data?.seats.every(({ voted }) => voted)).toBe(true);
    });
    await settled();
    expect(shown(view)).toEqual([OTHER_ANSWER]);
    expect(view.result.current.votes.data?.seats.map(({ choice }) => choice)).toEqual([1n, 1n]);
  });

  it("is told by one line when two votes are out and one of them lands, beside the newer one's unsaved text", async () => {
    const { t, view } = await pending();
    t.service.saves = [500];
    t.answers.send = async () => voteHash(2);
    await vote(t, view, NO);
    await says(view, PENDING, PENDING, NOT_SAVED);
    t.castAll(1n);
    await readNext(t, view);
    await says(view, CAST, NOT_SAVED);
  });

  it("is followed by a second vote that the juror rejects: one line once the votes are cast, about neither text", async () => {
    const { t, view } = await pending();
    t.service.saves = [500];
    t.answers.send = () => Promise.reject(rejection());
    await vote(t, view, NO);
    await says(view, PENDING, REJECTED, NOT_SAVED);
    t.castAll(1n);
    await readNext(t, view);
    expect(shown(view)).toEqual([CAST]);
  });

  it("stays watched when a second vote finds the votes cast and the reads after it show open seats", async () => {
    const { t, view } = await pending();
    const press = await checked(t, view);
    let reads = 0;
    t.node.before = () => {
      reads += 1;
      for (const seat of [0, 2]) t.chain.seat(seat, { voted: reads === 1, choice: 1n });
    };
    pressed(view, press);
    await says(view, PENDING, NOT_TOLD);
    expect([sends(t), reads]).toEqual([1, 3]);
    const receipts = () => t.calls.filter(({ method }) => method === "eth_getTransactionReceipt").length;
    const before = receipts();
    await readNext(t, view);
    expect(receipts()).toBe(before + 1);
  });

  it.each<[what: string, sees: (t: T, isFirst: boolean) => void, sentence: string]>([
    [
      "the votes cast",
      (t, isFirst) => {
        for (const seat of [0, 2]) t.chain.seat(seat, { voted: isFirst, choice: 1n });
      },
      ALREADY_CAST,
    ],
    [
      "the period over",
      (t, isFirst) => {
        t.chain.spec.period = isFirst ? 3 : 2;
        t.chain.refresh();
      },
      "The period ended before your vote was sent.",
    ],
  ])("stays watched when a second vote finds %s and the read after it fails", async (_what, sees, sentence) => {
    const { t, view } = await pending();
    const press = await checked(t, view);
    let reads = 0;
    t.node.before = () => {
      reads += 1;
      if (reads === 2) throw new Error("down");
      sees(t, reads === 1);
    };
    pressed(view, press);
    await waitFor(() => {
      expect(view.result.current.votes.isError).toBe(true);
    });
    await says(view, PENDING, sentence);
    const receipts = () => t.calls.filter(({ method }) => method === "eth_getTransactionReceipt").length;
    const before = receipts();
    await readNext(t, view);
    expect(view.result.current.outcomes.isEarlierOut).toBe(true);
    expect([sends(t), reads, receipts()]).toEqual([1, 3, before + 1]);
  });

  it("is told by one line when two votes are out, one fails and the other lands after it", async () => {
    const { t, view } = await pending();
    t.answers.send = async () => voteHash(2);
    await vote(t, view, NO);
    await says(view, PENDING, PENDING);
    t.node.receipts.set(voteHash(1), REVERTED);
    await readNext(t, view);
    await says(view, TRY_AGAIN, PENDING);
    t.castAll(2n);
    await readNext(t, view);
    await says(view, CAST);
  });
});

describe("a wallet that answers a vote after 5 minutes", () => {
  async function late() {
    const t = voteServices();
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    const view = await opened(t);
    await vote(t, view);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    t.clock.fireLong();
    await says(view, NOT_ANSWERED);
    return { t, held, view };
  }

  it("with a refusal: the vote was not sent", async () => {
    const { held, view } = await late();
    held.reject(rejection());
    await says(view, REJECTED);
    expect(view.result.current.lock).toEqual({ disabled: false });
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
  });

  it("with a transaction: it is watched until the votes show it", async () => {
    const { t, held, view } = await late();
    // Not said while the request itself is open.
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
    held.resolve(voteHash(1));
    await says(view, EARLIER);
    expect(view.result.current.outcomes).toMatchObject({ isEarlierOut: true, results: [{ hash: voteHash(1) }] });
    await settled();
    // Once for the one read that its answer starts.
    expect(t.calls.filter(({ method }) => method === "eth_getTransactionReceipt")).toHaveLength(1);
    t.castAll(1n);
    await readNext(t, view);
    await says(view, CAST);
  });

  it.each<[what: string, answer: (held: ReturnType<typeof heldAnswer>) => void]>([
    ["an error", (held) => held.reject(new Error("The relay closed."))],
    ["something that is not a transaction", (held) => held.resolve("0x1234")],
  ])("with %s: the app cannot tell", async (_what, answer) => {
    const { held, view } = await late();
    answer(held);
    await says(view, NOT_TOLD);
  });

  it.each<[what: string, answer: (held: ReturnType<typeof heldAnswer>) => void, sentence: string]>([
    ["a transaction", (held) => held.resolve(voteHash(1)), EARLIER],
    ["an error", (held) => held.reject(new Error("The relay closed.")), NOT_TOLD],
  ])(
    "with %s after the case moved to the next period: not spoken of once its votes are read",
    async (_what, answer, sentence) => {
      const t = voteServices();
      const held = heldAnswer();
      t.answers.send = () => held.promise;
      const view = await opened(t);
      await vote(t, view);
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      await movesToAppeal(t, view);
      const reading = deferred<void>();
      t.node.before = () => reading.promise;
      t.clock.fireLong();
      await says(view, NOT_ANSWERED);
      answer(held);
      await says(view, sentence);
      reading.resolve();
      await says(view);
      expect(view.result.current.outcomes.isEarlierOut).toBe(false);
    },
  );

  it("does not bring back a vote that the votes read meanwhile already settled", async () => {
    const { t, held, view } = await late();
    t.castAll(1n);
    await readNext(t, view);
    await says(view, CAST);
    held.reject(rejection());
    await settled();
    expect(shown(view)).toEqual([CAST]);
  });

  it("is read about at once, also when the case was left", async () => {
    const { t, held, view } = await late();
    view.unmount();
    t.castAll(1n);
    await returnsToCast(t, () => whenRead(t, () => held.resolve(voteHash(1))));
  });

  it("is read about to the end when the case is left meanwhile", async () => {
    const { t, held, view } = await late();
    t.castAll(1n);
    const reading = deferred<void>();
    t.node.before = () => reading.promise;
    held.resolve(voteHash(1));
    await says(view, EARLIER);
    view.unmount();
    await returnsToCast(t, async () => {
      reading.resolve();
      await settled();
    });
  });

  it.each<[what: string, answer: (held: ReturnType<typeof heldAnswer>) => void]>([
    ["a transaction", (held) => held.resolve(voteHash(1))],
    ["an error", (held) => held.reject(new Error("The relay closed."))],
  ])(
    "with %s is not spoken of when the votes read after the case was left show the period over",
    async (_what, answer) => {
      const t = voteServices();
      const seen = toasts();
      const held = heldAnswer();
      t.answers.send = () => held.promise;
      const view = await opened(t);
      await vote(t, view);
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      view.unmount();
      endPeriod(t);
      await whenRead(t, () => t.clock.fireLong());
      answer(held);
      await settled();
      expect(seen.flatMap(sentences)).toEqual([NOT_ANSWERED]);
    },
  );

  it.each<[what: string, breaks: (t: T) => void, told: string[]]>([
    ["is told as failed once the votes are read", () => undefined, [TRY_AGAIN]],
    ["is not judged by votes that could not be read", down, []],
  ])("with a transaction that fails after the case was left %s", async (_what, breaks, told) => {
    const { t, held, view } = await late();
    view.unmount();
    const seen = toasts();
    t.node.receipts.set(voteHash(1), REVERTED);
    breaks(t);
    held.resolve(voteHash(1));
    await settled();
    expect(seen.flatMap(sentences)).toEqual([EARLIER, ...told]);
  });

  it.each<[where: string, isLeft: boolean]>([
    ["on the card", false],
    ["of a case that was left", true],
  ])(
    "has the votes %s read once, and once more for its answer, however many periods were seen",
    async (_where, isLeft) => {
      const t = voteServices();
      const held = heldAnswer();
      t.answers.send = () => held.promise;
      const view = await opened(t);
      await vote(t, view);
      await waitFor(() => {
        expect(sends(t)).toBe(1);
      });
      await movesToAppeal(t, view);
      if (isLeft) view.unmount();
      const reads = vi.mocked(readVoteState).mock.calls;
      const before = reads.length;
      await whenRead(t, () => t.clock.fireLong());
      expect(reads.length).toBe(before + 1);
      await whenRead(t, () => held.resolve(voteHash(1)));
      expect(reads.length).toBe(before + 2);
    },
  );
});

describe("a justification that is not saved", () => {
  const NOT_CONFIRMED = "We could not confirm that your justification was saved.";
  const NOT_SIGNED = "You did not sign for your justification, so it was not saved.";
  const GOES_ON = "Your vote goes on. To try again, reject the request in your wallet.";
  const NOT_REGISTERED = { status: 400, error: justificationOracle.registration.notRegistered };

  const FAILURES: Record<string, readonly [sentence: string, fails: (t: T) => void, isKeyStored: boolean]> = {
    "the key's signature is refused": [NOT_SIGNED, (t) => (t.answers.sign = () => Promise.reject(rejection())), false],
    "the wallet fails at the key's signature": [
      NOT_SAVED,
      (t) => (t.answers.sign = () => Promise.reject(new Error("gone"))),
      false,
    ],
    "the key's signature is not one": [NOT_SAVED, (t) => (t.answers.sign = () => Promise.resolve("ok")), false],
    "the key's signature is not answered": [
      NOT_SAVED,
      (t) =>
        (t.answers.sign = () => {
          setTimeout(() => t.clock.fireLong(), 0);
          return new Promise(() => undefined);
        }),
      false,
    ],
    "the registration is refused": [
      NOT_SIGNED,
      (t) => {
        t.service.saves = [NOT_REGISTERED];
        t.answers.sign = () => Promise.reject(rejection());
      },
      true,
    ],
    "the service refuses it": [NOT_SAVED, (t) => (t.service.saves = [500]), true],
    "the service cannot be reached": [NOT_CONFIRMED, (t) => (t.service.saves = ["no connection"]), true],
    "the service does not answer": [NOT_CONFIRMED, (t) => (t.service.saves = ["no answer"]), true],
  };

  it.each(Object.entries(FAILURES))(
    "because %s is on the open card when the wallet is asked for the vote, and beside its result",
    async (_what, [sentence, fails, isKeyStored]) => {
      const t = voteServices({ storage: memoryStorage(isKeyStored ? KEY_STORED : {}) });
      fails(t);
      const view = await opened(t);
      const atRequest: unknown[] = [];
      // The wallet answers at once and no phase is read on the timer: only the chain read before the request tells it.
      t.answers.send = async () => {
        const running = runningNow(t);
        atRequest.push(running && [voteProgressWords(running.progress), unsavedTextWords(running)]);
        t.castAll(1n);
        return voteHash(1);
      };
      await vote(t, view);
      await says(view, "Vote sent.", sentence);
      expect(atRequest).toEqual([["Waiting for your wallet…", `${sentence} ${GOES_ON}`]]);
    },
  );

  it("does not stop a vote whose page was left before the save failed", async () => {
    const t = voteServices();
    const seen = toasts();
    const held = deferred<Response>();
    vi.mocked(fetch).mockImplementationOnce(() => held.promise);
    t.answers.send = async () => {
      t.castAll(1n);
      return voteHash(1);
    };
    const view = await opened(t);
    await vote(t, view);
    view.unmount();
    held.reject(new TypeError("Failed to fetch"));
    await waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(seen.flatMap(sentences)).toEqual(["Vote sent.", NOT_CONFIRMED]);
    expect(sends(t)).toBe(1);
  });

  it("leaves the vote unsent when the juror refuses it to try again", async () => {
    const t = voteServices();
    t.service.saves = [500];
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    const view = await opened(t);
    await vote(t, view);
    const running = () => view.result.current.outcomes.running;
    await waitFor(() => {
      expect(running() && unsavedTextWords(running() as never)).toBe(`${NOT_SAVED} ${GOES_ON}`);
    });
    await act(async () => {
      t.clock.tick();
      await settled();
    });
    expect(running()).toMatchObject({ progress: "wallet", unsavedText: "not-saved" });
    held.reject(rejection());
    await says(view, REJECTED, NOT_SAVED);
  });

  it("stands beside a vote that is not confirmed yet, and alone while that is waited for", async () => {
    const t = voteServices();
    t.service.saves = [500];
    t.answers.send = async () => voteHash(1);
    const view = await opened(t);
    const during = new Set<string | undefined>();
    const { sleep } = t.clock;
    t.services.vote.clock.sleep = (ms, signal) => {
      if (ms === t.services.vote.timing.pollIntervalMs) {
        t.clock.tick();
        const { running } = view.result.current.outcomes;
        if (running?.progress === "confirming") during.add(unsavedTextWords(running));
      }
      return sleep(ms, signal);
    };
    await vote(t, view);
    await says(view, PENDING, NOT_SAVED);
    expect(during).toEqual(new Set([NOT_SAVED]));
  });

  it("is said without the way to try again as soon as the vote is sent, also while the votes are read", async () => {
    const t = voteServices();
    t.service.saves = [500];
    const reading = deferred<void>();
    let reads = 0;
    t.answers.send = async () => {
      t.castAll(1n);
      // Core's read that shows the votes cast, then the one for the card.
      t.node.before = () => (++reads === 2 ? reading.promise : undefined);
      return voteHash(1);
    };
    const view = await opened(t);
    await vote(t, view);
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    await settled();
    const { running } = view.result.current.outcomes;
    expect(running && [voteProgressWords(running.progress), unsavedTextWords(running)]).toEqual([
      "Checking your votes…",
      NOT_SAVED,
    ]);
    reading.resolve();
    await says(view, "Vote sent.", NOT_SAVED);
  });

  it("is not said any more once a later try saved it", async () => {
    const t = voteServices();
    // The seats change while the first save fails, so the text is saved again for the seat that is left.
    t.service.saves = [500, 200];
    const view = await opened(t);
    const press = await checked(t, view);
    const post = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation(async (...request) => {
      t.node.block += 1n;
      t.chain.seat(0, { voted: true, choice: 1n });
      return (post as typeof fetch)(...request);
    });
    const atRequest: unknown[] = [];
    t.answers.send = async () => {
      atRequest.push(runningNow(t)?.unsavedText);
      t.castAll(1n);
      return voteHash(1);
    };
    pressed(view, press);
    await says(view, "Vote sent.");
    expect(atRequest).toEqual([undefined]);
    expect(t.service.posts).toHaveLength(2);
  });

  describe("while its transaction may still go through", () => {
    /** A vote that is not confirmed, and whose text the service refused; it takes the next one. */
    async function unsavedPending() {
      const t = voteServices();
      t.service.saves = [500, 200];
      t.answers.send = async () => voteHash(1);
      const view = await opened(t);
      await vote(t, view);
      await says(view, PENDING, NOT_SAVED);
      return { t, view };
    }

    it.each<[where: string, isLeft: boolean]>([
      ["on the card", false],
      ["when the case is left", true],
    ])("is not said any more from the moment a second vote saved the text, %s", async (_where, isLeft) => {
      const other = await unsavedPending();
      const { t, view } = await unsavedPending();
      const seen = toasts();
      const held = heldAnswer();
      const atRequest: string[][] = [];
      t.answers.send = () => {
        const { result, unmount } = renderHook(() => useVoteOutcomes(1, VOTER, t.disputeId));
        unmount();
        atRequest.push(result.current.results.flatMap(sentences));
        return held.promise;
      };
      await vote(t, view);
      await waitFor(() => {
        expect(atRequest).toEqual([[PENDING]]);
      });
      if (isLeft) view.unmount();
      t.castAll(1n);
      held.reject(rejection());
      if (isLeft)
        await waitFor(() => {
          expect(seen.flatMap(sentences)).toEqual([REJECTED, CAST]);
        });
      else await says(view, CAST);
      expect(shown(other.view)).toEqual([PENDING, NOT_SAVED]);
    });

    it("stands while no later vote had its text saved", async () => {
      const { t, view } = await unsavedPending();
      t.service.saves = [500];
      t.answers.send = () => Promise.reject(rejection());
      await vote(t, view);
      await says(view, PENDING, NOT_SAVED, REJECTED, NOT_SAVED);
      t.answers.chainId = () => Promise.reject(new Error("gone"));
      await vote(t, view);
      await says(view, PENDING, NOT_SAVED, `Your wallet reported an error. ${NOT_SENT}`);
      // An ended vote does not take over the phase of the next one, whose check is still running.
      t.node.before = () => new Promise(() => undefined);
      await vote(t, view);
      await act(async () => {
        t.clock.tick();
        await settled();
      });
      expect(shown(view)).toEqual([PENDING, NOT_SAVED]);
    });

    it("is not said any more when a second vote saved the text and then could not be checked", async () => {
      const { t, view } = await unsavedPending();
      const post = vi.mocked(fetch).getMockImplementation() as typeof fetch;
      vi.mocked(fetch).mockImplementationOnce((...request) => {
        down(t);
        return post(...request);
      });
      await vote(t, view);
      await says(view, PENDING, NOT_CHECKED);
      expect(t.service.posts).toHaveLength(2);
    });
  });

  it("is taken back from its toast once, although a later vote whose text was saved reports it again", () => {
    const reword = vi.fn();
    const show = vi.fn();
    const dismiss = vi.fn();
    renderHook(() => {
      useVoteToasts(show, reword, dismiss);
    });
    const votes = { chainId: 1, account: VOTER, disputeId: 0n, round: 0n } as const;
    act(() => {
      const id = startVote(votes);
      reportVote(id, { progress: "checking", unsavedText: "not-saved", hash: undefined });
      deliverVote(id, "rejected", { account: VOTER });
      forgetUnsavedTexts(votes);
      forgetUnsavedTexts(votes);
    });
    expect(reword).toHaveBeenCalledOnce();
  });

  type JustificationFailure = Extract<JustificationAttempt["result"], { readonly ok: false }>;
  /** Every error the service, the key or the wallet can end in: what the juror reads for it. */
  const ERRORS: Record<JustificationFailure["error"], string> = {
    rejected: NOT_SIGNED,
    timeout: NOT_CONFIRMED,
    "network-error": NOT_CONFIRMED,
    unavailable: NOT_SAVED,
    refused: NOT_SAVED,
    "invalid-signature": NOT_SAVED,
    "invalid-wallet": NOT_SAVED,
    failed: NOT_SAVED,
    "wallet-error": NOT_SAVED,
    "wallet-timeout": NOT_SAVED,
  };
  it.each(Object.entries(ERRORS) as [JustificationFailure["error"], string][])(
    "for %s, by the last try for the votes",
    async (error, sentence) => {
      const t = voteServices();
      const view = await opened(t);
      const failed: JustificationAttempt = { voteIDs: [0n, 2n], result: { ok: false, step: "post", error } };
      const saved: JustificationAttempt = { voteIDs: [0n, 2n], result: { ok: true, registered: false } };
      const ended = { ok: false, error: "rejected", groups: [], warnings: [] } as const;
      vi.mocked(submitVote).mockResolvedValueOnce({ ...ended, justifications: [saved, failed] });
      await vote(t, view);
      await says(view, REJECTED, sentence);
      vi.mocked(submitVote).mockResolvedValueOnce({ ...ended, justifications: [failed, saved] });
      await vote(t, view);
      await says(view, REJECTED);
    },
  );
});

describe("the line of a vote that runs", () => {
  it("follows what it waits for", async () => {
    const t = voteServices({ storage: memoryStorage() });
    const lines: string[] = [];
    const view = await opened(t);
    const line = async () => {
      await act(async () => {
        t.clock.tick();
        await settled();
      });
      const { running } = view.result.current.outcomes;
      return running === undefined ? "" : voteProgressWords(running.progress);
    };
    const saves = [deferred<Response>(), deferred<Response>()];
    let posts = 0;
    vi.mocked(fetch).mockImplementation(() => (saves[posts++] as (typeof saves)[number]).promise);
    const signatures = [heldAnswer(), heldAnswer()];
    let asked = 0;
    t.answers.sign = () => (signatures[asked++] as (typeof signatures)[number]).promise;
    const sent = heldAnswer();
    t.answers.send = () => sent.promise;
    const reading = deferred<void>();
    t.node.before = () => reading.promise;
    await vote(t, view);
    lines.push(await line());
    reading.resolve();
    await waitFor(() => {
      expect(asked).toBe(1);
    });
    lines.push(await line());
    signatures[0]?.resolve(justificationOracle.derivedSecret);
    await waitFor(() => {
      expect(posts).toBe(1);
    });
    lines.push(await line());
    saves[0]?.resolve(
      new Response(JSON.stringify({ error: justificationOracle.registration.notRegistered }), { status: 400 }),
    );
    await waitFor(() => {
      expect(asked).toBe(2);
    });
    lines.push(await line());
    signatures[1]?.resolve(justificationOracle.registration.confirmSignature);
    await waitFor(() => {
      expect(posts).toBe(2);
    });
    lines.push(await line());
    saves[1]?.resolve(new Response("{}", { status: 200 }));
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    lines.push(await line());
    const seats = deferred<void>();
    const { sleep } = t.clock;
    t.services.vote.clock.sleep = (ms, signal) =>
      ms === t.services.vote.timing.pollIntervalMs ? seats.promise : sleep(ms, signal);
    sent.resolve(voteHash(1));
    await settled();
    lines.push(await line());
    expect(view.result.current.outcomes.running?.hash).toBe(voteHash(1));
    t.castAll(1n);
    seats.resolve();
    await says(view, "Vote sent.");
    expect(lines).toEqual([
      "Checking your votes…",
      "Waiting for your signature…",
      "Saving your justification…",
      "Waiting for your signature to save your justification.",
      "Saving your justification…",
      "Waiting for your wallet…",
      "Waiting for the transaction to be confirmed.",
    ]);
  });
});

describe("where a vote's result shows", () => {
  it("is the card, also one opened again meanwhile, and no toast", async () => {
    const t = voteServices();
    const seen = toasts();
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    const view = await opened(t);
    await vote(t, view);
    view.unmount();
    const back = await opened(t);
    held.reject(rejection());
    await says(back, REJECTED);
    expect(seen).toEqual([]);
  });

  it("is one toast when no card shows the case, and then not the card", async () => {
    const t = voteServices();
    const seen = toasts();
    const held = heldAnswer();
    t.answers.send = () => held.promise;
    const view = await opened(t);
    await vote(t, view);
    view.unmount();
    held.reject(rejection());
    await waitFor(() => {
      expect(seen.flatMap(sentences)).toEqual([REJECTED]);
    });
    expect(seen[0]?.result).toMatchObject({ delivery: "toast", otherAccount: false });
    const back = await opened(t);
    expect(shown(back)).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("ends when the card is left, closed or pressed again, but for a transaction that may still go through", async () => {
    const t = voteServices();
    t.answers.send = () => Promise.reject(rejection());
    const view = await opened(t);
    await vote(t, view);
    await says(view, REJECTED);
    act(() => {
      dismissVote(view.result.current.outcomes.results[0]?.id ?? "");
    });
    expect(shown(view)).toEqual([]);
    await vote(t, view);
    await says(view, REJECTED);
    t.answers.send = async () => voteHash(1);
    await vote(t, view);
    await says(view, PENDING);
    t.answers.send = () => Promise.reject(rejection());
    await vote(t, view, NO);
    await says(view, PENDING, REJECTED);
    view.unmount();
    expect(shown(await opened(t))).toEqual([PENDING]);
  });

  it("holds nothing of the juror's answer or text", async () => {
    const t = voteServices();
    t.answers.send = async () => {
      t.castAll(2n);
      return voteHash(1);
    };
    const view = await opened(t);
    await vote(t, view, NO);
    await says(view, "Vote sent.");
    const [entry] = view.result.current.outcomes.results;
    expect(entry).toEqual({
      id: expect.any(String),
      chainId: 1,
      account: VOTER,
      disputeId: t.disputeId,
      round: 0n,
      progress: expect.any(String),
      unsavedText: undefined,
      hash: voteHash(1),
      result: { code: "sent", delivery: "card", otherAccount: false, dismissed: false },
    });
  });
});

describe("the votes after a press", () => {
  it("are read again also when the case was left before the wallet's 5 minutes were over", async () => {
    const t = voteServices();
    t.answers.send = () => new Promise(() => undefined);
    const view = await opened(t);
    await vote(t, view);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    view.unmount();
    t.castAll(1n);
    await returnsToCast(t, () => whenRead(t, () => t.clock.fireLong()));
  });

  it("are read again at once when it ended without a vote", async () => {
    const t = voteServices();
    const view = await opened(t);
    t.answers.send = async () => {
      // Another tab's vote for one of the two seats.
      t.node.block += 1n;
      t.chain.seat(0, { voted: true, choice: 1n });
      throw rejection();
    };
    await vote(t, view);
    await says(view, REJECTED);
    await waitFor(() => {
      expect(view.result.current.votes.data?.seats.map(({ voted }) => voted)).toEqual([true, false]);
    });
  });

  /**
   * Votes, and whether the chain shows the second seat voted at each read after the transaction: the send's own first,
   * then those that follow; "down": the read fails. The first seat is voted at each. Gives what the card showed of the
   * second one at each read.
   */
  async function votesWithReads(...cast: readonly (boolean | "down")[]) {
    const t = voteServices();
    const view = await opened(t);
    let sent = false;
    const seen: (boolean | undefined)[] = [];
    t.answers.send = async () => {
      sent = true;
      return voteHash(1);
    };
    t.node.before = () => {
      if (!sent) return;
      t.chain.seat(0, { voted: true, choice: 1n });
      const voted = cast[seen.length] ?? false;
      seen.push(view.result.current.votes.data?.seats[1]?.voted);
      if (voted === "down") throw new Error("down");
      t.chain.seat(2, { voted, choice: 1n });
    };
    await vote(t, view);
    return { t, view, seen, isCast: () => view.result.current.votes.data?.seats[1]?.voted };
  }

  it("are read once more when a node that is behind shows them open again", async () => {
    const { view, seen, isCast } = await votesWithReads(true, false, true);
    await says(view, "Vote sent.");
    expect([seen, isCast()]).toEqual([[false, false, false], true]);
  });

  it("show a seat open again when a second read in a row says so: the vote is not called sent, but watched", async () => {
    const { t, view, seen, isCast } = await votesWithReads(true, false, false, true);
    await says(view, NOT_TOLD);
    expect([seen, isCast()]).toEqual([[false, false, false], false]);
    expect(view.result.current.outcomes).toMatchObject({ isEarlierOut: true, results: [{ hash: voteHash(1) }] });
    await readNext(t, view);
    await says(view, CAST);
    expect(view.result.current.outcomes.isEarlierOut).toBe(false);
  });

  it.each<[what: string, reads: (boolean | "down")[]]>([
    ["cannot be read", [true, "down", true]],
    ["read open and cannot be read again", [true, false, "down", true]],
  ])("that %s leave the card's open ones: the vote is not called sent, but watched", async (_what, reads) => {
    const { t, view, seen, isCast } = await votesWithReads(...reads);
    await says(view, NOT_TOLD);
    expect([seen.length, isCast()]).toEqual([reads.length - 1, false]);
    expect(view.result.current.outcomes).toMatchObject({ isEarlierOut: true, results: [{ hash: voteHash(1) }] });
    await readNext(t, view);
    await says(view, CAST);
  });

  it("show a seat open again after a second vote too: neither says that the votes are cast", async () => {
    // The first vote's three reads, the second one's two before it is sent, and its three.
    const { t, view, seen } = await votesWithReads(true, false, false, false, false, true, false, false);
    await says(view, NOT_TOLD);
    await vote(t, view);
    await says(view, NOT_TOLD, NOT_TOLD);
    expect([sends(t), seen.length]).toEqual([2, 8]);
  });

  it("are read anew while a read that began before the press has not answered", async () => {
    const t = voteServices();
    t.answers.send = async () => {
      t.castAll(1n);
      return voteHash(1);
    };
    const view = await opened(t);
    const press = await checked(t, view);
    const reads = vi.mocked(readVoteState).mock.calls.length;
    vi.mocked(readVoteState).mockImplementationOnce(() => new Promise(() => undefined));
    act(() => view.result.current.votes.onRetry());
    await waitFor(() => {
      expect(vi.mocked(readVoteState).mock.calls.length).toBe(reads + 1);
    });
    pressed(view, press);
    await says(view, "Vote sent.");
    expect(view.result.current.votes.data?.seats.every(({ voted }) => voted)).toBe(true);
  });

  it("are read again when the check finds that the period is over, or that nothing is left to send", async () => {
    for (const changes of [{ period: 3 }, { seats: [] }] as const) {
      const t = voteServices();
      const view = await opened(t);
      const { data } = view.result.current.votes;
      const before = heads(t);
      const check = await act(() =>
        view.result.current.prepare({
          state: { ...(data as VoteState), ...changes },
          answer: YES,
          rulingOptions: OPTIONS,
          text: TEXT,
        }),
      );
      expect(check).toMatchObject({ ok: false });
      await waitFor(() => {
        expect(heads(t)).toBe(before + 1);
      });
      view.unmount();
    }
  });
});

describe("the reads that say which votes are still to cast", () => {
  const lists = (t: T, subject: ReadSubject = { chainId: 1, account: VOTER }, held?: number) =>
    caseLists(t, () => t.chain.spec.seats.some(({ voted }) => !voted), subject, held);

  /** A vote whose transaction request is in the wallet, after its case was left. */
  async function left() {
    const t = voteServices();
    const seen = toasts();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    const view = await opened(t);
    await vote(t, view);
    await waitFor(() => {
      expect(sends(t)).toBe(1);
    });
    view.unmount();
    const told = (sentence: string) =>
      waitFor(() => {
        expect(seen.flatMap(sentences)).toEqual([sentence]);
      });
    return { t, answer, told };
  }

  it.each([
    ["shown", 0, [1, 1, 1]],
    ["still loading", 1, [undefined, undefined, undefined]],
  ])("are read again once a vote is sent, when they were %s before it", async (_what, held, before) => {
    const { t, answer, told } = await left();
    const page = lists(t, undefined, held);
    const others = [lists(t, { chainId: 1, account: OTHER }), lists(t, { chainId: 100, account: VOTER })];
    await settled();
    expect(page.toVote()).toEqual(before);
    t.castAll(1n);
    answer.resolve(voteHash(1));
    await told("Vote sent.");
    await settled();
    expect([page.toVote(), page.reads()]).toEqual([
      [0, 0, 0],
      [2, 2, 2],
    ]);
    for (const other of others) expect(other.reads()).toEqual([1, 1, 1]);
  });

  it("are read again once a vote is sent, also when an appeal began a new round before the votes were read", async () => {
    const { t, answer, told } = await left();
    const page = lists(t);
    await settled();
    t.castAll(1n);
    let reads = 0;
    t.node.before = () => {
      reads += 1;
      // The send's own read, which sees the vote cast, comes first.
      if (reads !== 2) return;
      t.node.block += 1n;
      Object.assign(t.chain.spec, { period: 0, votesLengths: [3n, 7n], drawsInRound: 0n, seats: [] });
      t.chain.refresh();
    };
    answer.resolve(voteHash(1));
    await told("Vote sent.");
    await settled();
    expect(page.toVote()).toEqual([0, 0, 0]);
  });

  it("are read again once an unanswered vote turns out to be cast", async () => {
    const { t } = await left();
    const page = lists(t);
    await settled();
    t.castAll(1n);
    await whenRead(t, () => t.clock.fireLong());
    await settled();
    expect(page.toVote()).toEqual([0, 0, 0]);
  });

  it("are not read again for a vote that the juror rejected", async () => {
    const { t, answer, told } = await left();
    const page = lists(t);
    await settled();
    answer.reject(rejection());
    await told(REJECTED);
    await settled();
    expect(page.reads()).toEqual([1, 1, 1]);
  });
});

describe("the results on the card, once the votes read again are all cast", () => {
  /** A vote that the juror rejected, and whose text the service refused. */
  async function rejected() {
    const t = voteServices();
    t.service.saves = [500];
    t.answers.send = () => Promise.reject(rejection());
    const view = await opened(t);
    await vote(t, view);
    await says(view, REJECTED, NOT_SAVED);
    await settled();
    return { t, view };
  }

  const LEFT: Record<VoteResultCode, VoteResultCode | "nothing"> = {
    sent: "sent",
    "already-cast": "already-cast",
    cast: "cast",
    "cast-other-value": "cast-other-value",
    pending: "cast",
    "not-told": "cast",
    late: "cast",
    "timeout-request": "cast",
    rejected: "nothing",
    "wallet-error": "nothing",
    "not-prepared": "nothing",
    timeout: "nothing",
    reverted: "nothing",
    "reverted-open": "nothing",
    "reverted-earlier": "nothing",
    "wrong-account": "nothing",
    "wrong-chain": "nothing",
    "read-failed": "nothing",
    "period-ended": "nothing",
    "votes-changed": "nothing",
    "text-too-short": "nothing",
  };
  it.each(Object.entries(LEFT) as [VoteResultCode, VoteResultCode | "nothing"][])(
    "leave %s as %s, with the note of its text",
    async (code, left) => {
      const t = voteServices();
      const view = await opened(t);
      const results = () =>
        view.result.current.outcomes.results.map(({ result, unsavedText }) => [result.code, unsavedText]);
      act(() => {
        const id = startVote({ chainId: 1, account: VOTER, disputeId: t.disputeId, round: 0n });
        reportVote(id, { progress: "checking", unsavedText: "not-saved", hash: undefined });
        deliverVote(id, code, { account: VOTER });
      });
      expect(results()).toEqual([[code, "not-saved"]]);
      t.castAll(1n);
      for (let read = 0; read < 2; read += 1) {
        await readNext(t, view);
        expect(results()).toEqual(left === "nothing" ? [] : [[left, "not-saved"]]);
      }
    },
  );

  it("are without a vote that was not sent, which stays for as long as one can still be sent", async () => {
    const { t, view } = await rejected();
    await readNext(t, view);
    t.node.block += 1n;
    t.chain.seat(0, { voted: true, choice: 1n });
    await readNext(t, view);
    expect(view.result.current.votes.data?.seats.map(({ voted }) => voted)).toEqual([true, false]);
    expect(shown(view)).toEqual([REJECTED, NOT_SAVED]);
    t.castAll(1n);
    await readNext(t, view);
    expect(shown(view)).toEqual([]);
  });

  it("are not those of a period that ended without the votes", async () => {
    const { t, view } = await rejected();
    endPeriod(t);
    await readNext(t, view);
    expect(view.result.current.votes.data?.period).toBe(3);
    expect(shown(view)).toEqual([REJECTED, NOT_SAVED]);
  });

  it("have no line that was closed", async () => {
    const { t, view } = await rejected();
    act(() => {
      dismissVote(view.result.current.outcomes.results[0]?.id ?? "");
    });
    expect(view.result.current.outcomes.results).toMatchObject([{ result: { dismissed: true } }]);
    t.castAll(1n);
    await readNext(t, view);
    expect(view.result.current.outcomes.results).toEqual([]);
  });

  it("wait for a vote that runs, and are without it when the juror rejects it", async () => {
    const { t, view } = await rejected();
    const answer = heldAnswer();
    t.answers.send = () => answer.promise;
    await vote(t, view);
    await waitFor(() => {
      expect(sends(t)).toBe(2);
    });
    const { running } = view.result.current.outcomes;
    t.castAll(1n);
    await readNext(t, view);
    expect(view.result.current.outcomes).toMatchObject({ running: { id: running?.id }, results: [] });
    await whenRead(t, () => answer.reject(rejection()));
    expect(view.result.current.outcomes).toMatchObject({ running: undefined, results: [] });
  });
});

describe("a browser that stores nothing", () => {
  const DRAFT = "This browser cannot save your draft.";
  const throwing = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
    key: () => {
      throw new Error("SecurityError");
    },
    get length(): number {
      throw new Error("SecurityError");
    },
  };

  it.each([
    ["has no storage", undefined, "storage-unavailable"],
    ["throws at every use of it", throwing, "storage-write-failed"],
    ["has it full", memoryStorage({}, { failWrites: true }), undefined],
  ] as const)("because it %s still sends the vote", async (_what, storage, warning) => {
    const t = voteServices({ storage });
    t.answers.send = async () => {
      t.castAll(1n);
      return voteHash(1);
    };
    const view = await opened(t);
    await vote(t, view);
    await says(view, "Vote sent.");
    const { warnings } = await (vi.mocked(submitVote).mock.results.at(-1)?.value as ReturnType<typeof submitVote>);
    expect(warnings.find((given) => "item" in given && given.item === "justification-draft")?.kind).toBe(warning);
    if (warning !== undefined) expect(view.result.current.warnings.texts).toEqual([DRAFT]);
  });

  it("is told once in a visit, to its own account, until it is closed", () => {
    const failed = { kind: "storage-write-failed", item: "justification-draft" } as const;
    const read = (chainId: number, account: string) => renderHook(() => useVoteWarnings(chainId, account)).result;
    const juror = read(1, OTHER);
    const elsewhere = [read(100, OTHER), read(1, A)];
    act(() => {
      warnVoter(1, OTHER.toLowerCase(), [failed, failed, { kind: "derived-key-not-recoverable" }]);
    });
    expect(juror.current.texts).toEqual([DRAFT]);
    expect(elsewhere.map(({ current }) => current.texts)).toEqual([[], []]);
    act(() => {
      juror.current.close(DRAFT);
      warnVoter(1, OTHER, [failed]);
    });
    expect(juror.current.texts).toEqual([]);
  });
});
