import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourtChainId } from "../core/index.ts";
import {
  courtAnswers,
  disputeAnswers,
  SOME_COMMIT,
  type DisputeModel,
  type SeatModel,
} from "../core/testing/dashboard-fixture.ts";
import {
  A,
  at,
  B,
  CASE,
  FIRST,
  LENGTHS,
  living,
  MINUTE,
  model,
  OPENED,
  pass,
  PERIOD_START,
  world,
  ZERO,
} from "../test/case/caseWorld.ts";
import { deferred } from "../test/deferred.ts";
import { useCase, useCaseRounds, type CaseSnapshot } from "./caseReads.ts";
import { QueryProvider } from "./queryClient.tsx";
import { ServicesProvider } from "./ServicesProvider.tsx";
import { useVoteState } from "./voteReads.ts";

type Votes = ReturnType<typeof useVoteState>;
type World = ReturnType<typeof world>;

interface Opened {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  readonly account: `0x${string}` | undefined;
}

/** The case page's reads the votes stand on: the case, its rounds, then the account's votes. */
function CasePage({ chainId, disputeId, account, report }: Opened & { readonly report: (votes: Votes) => void }) {
  const view = useCase({ chainId, account }, disputeId, "case");
  if (view.data?.dispute === undefined) return null;
  return <Found snapshot={view.data} isCurrent={view.isCurrent} account={account} report={report} />;
}

function Found({
  snapshot,
  isCurrent,
  account,
  report,
}: {
  readonly snapshot: CaseSnapshot;
  readonly isCurrent: boolean;
  readonly account: `0x${string}` | undefined;
  readonly report: (votes: Votes) => void;
}) {
  const rounds = useCaseRounds(snapshot, isCurrent, "rounds");
  report(useVoteState(snapshot, rounds.data, account, "Your votes could not load."));
  return null;
}

/** Opens the case page for A; `votes()` is what the hook gave last, `history` everything since `open` or `go`. */
async function open(w: World, opened: Partial<Opened> = {}) {
  let history: Votes[] = [];
  const tree = (at: Partial<Opened>) => (
    <QueryProvider client={w.client}>
      <ServicesProvider services={w.services}>
        <CasePage
          key={`${at.chainId ?? 1} ${at.disputeId ?? CASE}`}
          chainId={1}
          disputeId={CASE}
          account={A}
          {...at}
          report={(votes) => {
            history.push(votes);
          }}
        />
      </ServicesProvider>
    </QueryProvider>
  );
  const view = render(tree(opened));
  await pass(0);
  return {
    votes: () => history.at(-1),
    history: () => history,
    async go(next: Partial<Opened>) {
      history = [];
      view.rerender(tree(next));
      await pass(0);
    },
  };
}

/** A case of these seats, in a court with or without hidden votes. */
const chain = (seats: readonly SeatModel[], changes: Partial<DisputeModel> = {}, hiddenVotes = false) => [
  ...disputeAnswers(model({ rounds: [{ seats }], ...changes })),
  ...courtAnswers(1, 2n, hiddenVotes, LENGTHS),
];
const later = (seconds: number) => BigInt(PERIOD_START + seconds);

const NOT_DRAWN: SeatModel = { account: ZERO };
const OTHER: SeatModel = { account: B };
const OPEN: SeatModel = { account: A };
const COMMITTED: SeatModel = { account: A, commit: SOME_COMMIT };
const VOTED: SeatModel = { account: A, voted: true, choice: 0n };
const REVEALED: SeatModel = { ...VOTED, commit: SOME_COMMIT };

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the account's votes in a case", () => {
  it("are its seats in the current round, read at one block, in one head and four calls for three seats", async () => {
    const w = world(chain([OPEN, OTHER, VOTED], { period: 2 }));
    const page = await open(w);
    expect(page.votes()).toMatchObject({
      isPending: false,
      isError: false,
      errorTitle: "Your votes could not load.",
      data: { blockNumber: FIRST, period: 2, round: 0n, hiddenVotes: false, numberOfChoices: 2n },
    });
    expect(page.votes()?.data?.seats).toMatchObject([
      { voteID: 0n, voted: false },
      { voteID: 2n, voted: true, choice: 0n },
    ]);
    // The page's own case and rounds are two of the calls and no head.
    expect(w.counts()).toMatchObject({ heads: 1, eth_calls: 6 });
  });

  it.each([
    ["no account", undefined],
    ["the zero address", ZERO],
  ] as const)("are not read for %s", async (_who, account) => {
    const w = world(chain([OPEN, OTHER, NOT_DRAWN], { drawsInRound: 2n }));
    const page = await open(w, { account });
    await pass(2 * MINUTE);
    expect(page.votes()).toMatchObject({ isPending: true, isError: false, data: undefined });
    expect(w.counts().heads).toBe(0);
  });

  it("of one account, case or chain never show for another, also when the read is slow", async () => {
    const w = world([
      ...chain([OPEN, OTHER, OTHER], { period: 2 }),
      ...disputeAnswers(model({ disputeId: 8n, period: 2, rounds: [{ seats: [OTHER, OPEN, OPEN] }] })),
      ...disputeAnswers(model({ chainId: 100, period: 2, rounds: [{ seats: [OPEN, OPEN, OPEN] }] })),
      ...courtAnswers(100, 2n, false, LENGTHS),
    ]);
    const page = await open(w);
    const seats = () => page.votes()?.data?.seats.map(({ voteID }) => voteID);
    expect(seats()).toEqual([0n]);
    for (const [next, expected] of [
      [{ account: B }, [1n, 2n]],
      [{ account: A, disputeId: 8n }, [1n, 2n]],
      [{ account: A, chainId: 100 }, [0n, 1n, 2n]],
    ] as const) {
      const held = deferred<undefined>();
      w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise : undefined);
      await page.go(next);
      expect(page.history().filter(({ data }) => data !== undefined)).toEqual([]);
      held.resolve(undefined);
      await pass(0);
      expect(seats()).toEqual(expected);
    }
  });

  it("are read anew when the case's last period change moves, and the ones from before do not show meanwhile", async () => {
    const w = world(chain([VOTED, OTHER, OTHER], { period: 2 }));
    const page = await open(w);
    expect(page.votes()?.data?.period).toBe(2);
    w.set(chain([VOTED, OTHER, OTHER], { period: 3, lastPeriodChange: later(700) }));
    const held = deferred<undefined>();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise : undefined);
    await pass(MINUTE);
    expect(page.votes()).toMatchObject({ isPending: true, isError: false, data: undefined });
    held.resolve(undefined);
    await pass(0);
    expect(page.votes()).toMatchObject({ isPending: false, data: { period: 3 } });
  });
});

describe("how often the votes are read", () => {
  it.each<[what: string, seats: SeatModel[], changes: Partial<DisputeModel>, hiddenVotes: boolean, reads: number]>([
    ["while jurors are drawn, for a drawn juror", [OPEN, OTHER, NOT_DRAWN], { drawsInRound: 2n }, false, 4],
    ["while jurors are drawn, for one not drawn yet", [OTHER, OTHER, NOT_DRAWN], { drawsInRound: 2n }, false, 4],
    ["once every juror is drawn", [OPEN, OTHER, OTHER], {}, true, 1],
    ["with a vote to commit", [OPEN, OTHER, OTHER], { period: 1 }, true, 4],
    ["with one of two votes to commit", [COMMITTED, OPEN, OTHER], { period: 1 }, true, 4],
    ["with every vote committed", [COMMITTED, OTHER, OTHER], { period: 1 }, true, 1],
    ["without a seat, in the Commit period", [OTHER, OTHER, OTHER], { period: 1 }, true, 1],
    ["with an open vote to cast", [OPEN, OTHER, OTHER], { period: 2 }, false, 4],
    ["with one of two open votes to cast", [VOTED, OPEN, OTHER], { period: 2 }, false, 4],
    ["with every open vote cast", [VOTED, VOTED, OTHER], { period: 2 }, false, 1],
    ["with a vote to reveal", [COMMITTED, OTHER, OTHER], { period: 2 }, true, 4],
    ["with one vote revealed and one never committed", [REVEALED, OPEN, OTHER], { period: 2 }, true, 1],
    ["with no vote committed, in the Voting period", [OPEN, OTHER, OTHER], { period: 2 }, true, 1],
    ["without a seat, in the Voting period", [OTHER, OTHER, OTHER], { period: 2 }, false, 1],
    ["in the Appeal period", [OPEN, OTHER, OTHER], { period: 3 }, false, 1],
    ["in a closed case", [COMMITTED, OTHER, OTHER], { period: 4 }, true, 1],
  ])("%s", async (_what, seats, changes, hiddenVotes, reads) => {
    const w = world(chain(seats, changes, hiddenVotes));
    const page = await open(w);
    expect(page.votes()?.data).toBeDefined();
    await pass(3 * MINUTE);
    expect(w.counts().heads).toBe(reads);
  });

  it("not again when the juror leaves the case and returns with every vote cast, in the same period", async () => {
    const w = world([
      ...chain([VOTED, OTHER, OTHER], { period: 2 }),
      ...disputeAnswers(model({ disputeId: 8n, period: 2, rounds: [{ seats: [OTHER, OTHER, OTHER] }] })),
    ]);
    const page = await open(w);
    await page.go({ disputeId: 8n });
    await pass(6 * MINUTE);
    const { heads } = w.counts();
    await page.go({});
    expect(page.votes()?.data?.seats).toMatchObject([{ voteID: 0n, voted: true }]);
    expect(w.counts().heads).toBe(heads);
  });

  it("each minute until the drawing is complete, then not again", async () => {
    const w = world(chain([OTHER, OTHER, NOT_DRAWN], { drawsInRound: 2n }));
    const page = await open(w);
    expect(page.votes()?.data).toMatchObject({ drawingComplete: false, seats: [] });
    w.set(chain([OTHER, OTHER, OPEN]));
    await pass(MINUTE);
    expect(page.votes()?.data).toMatchObject({ drawingComplete: true, seats: [{ voteID: 2n }] });
    await pass(3 * MINUTE);
    expect(w.counts().heads).toBe(2);
  });

  it("each minute while they cannot be read", async () => {
    const w = world(chain([VOTED, OTHER, OTHER], { period: 2 }));
    let asked = 0;
    w.node.before = ({ method }) => {
      if (method !== "eth_blockNumber") return;
      asked += 1;
      throw new Error("down");
    };
    const page = await open(w);
    await pass(2 * MINUTE);
    expect(page.votes()?.isError).toBe(true);
    expect(asked).toBe(3);
    w.node.before = undefined;
    await pass(MINUTE);
    expect(page.votes()).toMatchObject({ isError: false, data: { period: 2 } });
    const { heads } = w.counts();
    await pass(3 * MINUTE);
    expect(w.counts().heads).toBe(heads);
  });
});

describe("a failed read of the votes", () => {
  const down = ({ method }: { readonly method: string }) => {
    if (method === "eth_blockNumber") throw new Error("down");
  };

  it("with nothing read before is a failure without data, which Retry reads again", async () => {
    const w = world(chain([OPEN, OTHER, OTHER], { period: 2 }));
    w.node.before = down;
    const page = await open(w);
    expect(page.votes()).toMatchObject({ isPending: false, isError: true, data: undefined });
    w.node.before = undefined;
    act(() => page.votes()?.onRetry());
    await pass(0);
    expect(page.votes()).toMatchObject({ isError: false, data: { seats: [{ voteID: 0n }] } });
  });

  it("keeps the answer from before, and says it failed", async () => {
    const w = world(chain([OPEN, OTHER, OTHER], { period: 2 }));
    const page = await open(w);
    const before = page.votes()?.data;
    w.node.before = down;
    await pass(MINUTE);
    expect(page.votes()?.isError).toBe(true);
    expect(page.votes()?.data).toBe(before);
  });

  it("stays when a block older than the answer kept comes next, until a current one does", async () => {
    const w = world(chain([OPEN, OTHER, OTHER], { period: 2 }));
    const page = await open(w);
    w.node.before = down;
    await pass(MINUTE);
    const kept = { isError: true, data: { blockNumber: FIRST } };
    expect(page.votes()).toMatchObject(kept);
    w.node.before = undefined;
    w.node.head = FIRST - 1n;
    act(() => page.votes()?.onRetry());
    await pass(0);
    expect(page.votes()).toMatchObject(kept);
    w.node.head = FIRST + 20n;
    await pass(MINUTE);
    expect(page.votes()).toMatchObject({ isError: false, data: { blockNumber: FIRST + 20n } });
  });
});

describe("votes from a node that is behind", () => {
  it("change nothing when their block is older than the one shown", async () => {
    const w = world([
      ...at(FIRST - 1n, chain([OPEN, OPEN, OTHER], { period: 2 })),
      ...chain([OPEN, VOTED, OTHER], { period: 2 }),
    ]);
    const page = await open(w);
    const before = page.votes()?.data;
    w.node.head = FIRST - 1n;
    await pass(MINUTE);
    expect(w.counts().heads).toBe(2);
    expect(page.votes()?.isError).toBe(false);
    expect(page.votes()?.data).toBe(before);
  });

  it("in another period than the page's newer case are not shown, and are read again each minute", async () => {
    const w = world([
      // Every juror is drawn, so on their own the older votes would not be read again.
      ...at(FIRST - 1n, chain([OTHER, OTHER, OPEN])),
      ...chain([OTHER, OTHER, OPEN], { period: 2, lastPeriodChange: later(590) }),
    ]);
    w.node.head = FIRST - 1n;
    const page = await open(w);
    expect(page.votes()).toMatchObject({ isPending: false, isError: true, data: undefined });
    expect(page.history().filter(({ data }) => data !== undefined)).toEqual([]);
    await pass(MINUTE);
    expect(w.counts().heads).toBe(2);
    expect(page.votes()).toMatchObject({ isError: true, data: undefined });
    w.node.head = FIRST + 10n;
    await pass(MINUTE);
    expect(page.votes()).toMatchObject({ isError: false, data: { period: 2, seats: [{ voteID: 2n }] } });
  });

  it("in another period than the page's older case show, and the case is read again once for each answer", async () => {
    const behind = at(FIRST, chain([OPEN, OTHER, OTHER], { period: 1 }, true));
    const w = world([
      ...behind,
      ...chain([COMMITTED, OTHER, OTHER], { period: 2, lastPeriodChange: later(601) }, true),
    ]);
    w.node.latest = () => ({ number: FIRST, timestamp: OPENED });
    w.node.head = FIRST + 1n;
    const page = await open(w);
    expect(page.votes()).toMatchObject({ isError: false, data: { period: 2, blockNumber: FIRST + 1n } });
    // The case's own read, and one more: its node is still behind, and is not asked over and over.
    expect(w.counts().blocks).toBe(2);
    await pass(5_000);
    expect(w.counts().blocks).toBe(2);
    w.node.latest = living();
    w.node.head = undefined;
    await pass(MINUTE);
    expect(page.votes()).toMatchObject({ isError: false, data: { period: 2, blockNumber: FIRST + 5n } });
  });

  it("in another round than the page's follow the higher block too, with the period the same", async () => {
    const oneRound = { rounds: [{ seats: [VOTED, OTHER, OTHER] }], drawsInRound: 2n };
    const twoRounds = {
      rounds: [...oneRound.rounds, { seats: [OTHER, NOT_DRAWN] }],
      drawsInRound: 1n,
      lastPeriodChange: later(601),
    };
    const w = world([...at(FIRST, chain([], oneRound)), ...chain([], twoRounds)]);
    w.node.latest = () => ({ number: FIRST, timestamp: OPENED });
    const page = await open(w);
    expect(page.votes()?.data).toMatchObject({ round: 0n });
    // The votes are read at a later block than the case and its rounds: the later round shows, and the case is read again.
    w.node.head = FIRST + 1n;
    const { blocks } = w.counts();
    act(() => page.votes()?.onRetry());
    await pass(0);
    expect(page.votes()).toMatchObject({ isError: false, data: { round: 1n } });
    expect(w.counts().blocks).toBe(blocks + 1);
    w.node.latest = () => ({ number: FIRST + 1n, timestamp: OPENED + 12 });
    await pass(MINUTE);
    expect(page.votes()).toMatchObject({ isError: false, data: { round: 1n } });
    // Now the page's round is the later one, and a node behind answers the next read of the votes.
    w.client.removeQueries({ predicate: ({ queryKey }) => queryKey.includes("votes") });
    w.node.head = FIRST;
    await page.go({ disputeId: 8n });
    await page.go({});
    expect(page.votes()).toMatchObject({ isError: true, data: undefined });
  });
});
