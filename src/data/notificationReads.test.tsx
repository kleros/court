import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourtChainId, NotificationFilter, NotificationRow, NotificationSession } from "../core/index.ts";
import { appealLog } from "../core/testing/notification-fixture.ts";
import { pass } from "../test/case/caseWorld.ts";
import {
  dispute,
  draw,
  HEAD,
  LONG_AGO,
  notificationWorld,
  payout,
  payouts,
  SETTLED,
} from "../test/home/notificationWorld.ts";
import { OTHER_ACCOUNT, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import type { DashboardRead } from "./dashboardReads.ts";
import { useNotificationMarks, useNotifications, type NotificationAnswer } from "./notificationReads.ts";
import { createQueryClient, QueryProvider } from "./queryClient.tsx";
import { queryKey } from "./queryKeys.ts";
import type { Services } from "./services.ts";
import { ServicesProvider } from "./ServicesProvider.tsx";

const TITLE = "It could not load.";

interface Asked {
  readonly filter: NotificationFilter;
  readonly pages: number;
  readonly chainId: CourtChainId;
  readonly account: `0x${string}` | undefined;
}
const ALL: Asked = { filter: "all", pages: 1, chainId: 100, account: TEST_ACCOUNT };

const nameOf = (row: NotificationRow) => `${row.kind} ${row.disputeId}`;

/** A place of the page that lists what one read holds; it records each list it shows, "none" while there is none. */
function open(notifications: Partial<NotificationSession>, asked: Asked = ALL) {
  const client = createQueryClient();
  const seen: (readonly string[] | "none")[] = [];
  let read!: DashboardRead<NotificationAnswer>;
  let marks!: ReturnType<typeof useNotificationMarks>;
  function Place({ filter, pages, ...subject }: Asked) {
    read = useNotifications(subject, filter, pages, TITLE);
    marks = useNotificationMarks();
    seen.push(read.data?.rows.map(nameOf) ?? "none");
    return null;
  }
  const tree = (now: Asked | undefined) => (
    <QueryProvider client={client}>
      <ServicesProvider services={{ notifications } as unknown as Services}>
        {now === undefined ? null : <Place {...now} />}
      </ServicesProvider>
    </QueryProvider>
  );
  const view = render(tree(asked));
  let now = asked;
  const row = (name: string) => {
    const found = read.data?.rows.find((each) => nameOf(each) === name);
    if (found === undefined) throw new Error(`${name} is not in the list`);
    return found;
  };
  return {
    client,
    seen,
    read: () => read,
    rows: () => read.data?.rows.map(nameOf),
    row,
    /** The rows, their unread count and whether there may be more. */
    list() {
      const { data } = read;
      return data?.status === "ok" ? [data.rows.map(nameOf), data.unread, data.more] : undefined;
    },
    /** Another list of the page, or none; the reads it starts have ended unless they are held. */
    async go(next: Partial<Asked> | undefined) {
      if (next !== undefined) now = { ...now, ...next };
      view.rerender(tree(next === undefined ? undefined : now));
      await pass(0);
    },
    async press(name: string) {
      await act(async () => marks.markRead(row(name)));
      await pass(0);
    },
    async markAll() {
      const { data } = read;
      if (data?.status !== "ok") throw new Error("Only a complete list can be marked");
      let marked!: boolean;
      await act(async () => {
        marked = marks.markAllRead(data);
      });
      await pass(0);
      return marked;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the answer", () => {
  const FOUND = payouts(20);

  it("is what a load that failed had found, also while the next load runs, until one ends", async () => {
    // Read a hundred blocks at a time, of which the newest answer.
    const world = notificationWorld(FOUND, { maxRange: 100 });
    world.fail(true, SETTLED - 100);
    const page = open(world.session);
    await pass(0);
    expect(page.read()).toMatchObject({ isPending: false, isError: false, data: { status: "error" } });
    const found = page.rows();
    expect(found?.slice(0, 3)).toEqual(["payout 1", "payout 2", "payout 3"]);
    expect(found?.length).toBeLessThan(20);

    world.fail(false);
    const held = world.hold();
    await pass(60_000);
    expect(page.read().retrying).toBe(true);
    expect(page.rows()).toEqual(found);
    held.release();
    await pass(0);
    // A whole page; the blocks before it are not read yet.
    expect(page.list()).toEqual([FOUND.map((_, index) => `payout ${index + 1}`), 20, true]);
    expect(page.seen.slice(page.seen.findIndex((rows) => rows !== "none"))).not.toContain("none");
  });
});

describe("another page of the same list", () => {
  it.each<[string, Partial<Asked>]>([
    ["chain", { chainId: 1 }],
    ["filter", { filter: "payout" }],
  ])("shows none of another %s", async (_name, change) => {
    const world = notificationWorld(payouts(3));
    const page = open(world.session);
    await pass(0);
    expect(page.rows()).toHaveLength(3);
    const held = world.hold();
    await page.go({ ...change, pages: 2 });
    expect(page.rows()).toBeUndefined();
    expect(page.read().isPending).toBe(true);
    // And after a change back, the page that was held.
    await page.go(ALL);
    expect(page.rows()).toHaveLength(3);
    held.release();
    await pass(0);
  });
});

describe("a load no view shows any more", () => {
  it("is stopped", async () => {
    const signals: AbortSignal[] = [];
    const page = open({
      readNotifications: (_chainId, _account, options) => {
        signals.push(options?.signal as AbortSignal);
        return new Promise(() => undefined);
      },
    });
    await pass(0);
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    await page.go(undefined);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });
});

/** Rows of every kind: draws of cases 1 and 2, a payout of case 3, an appeal of case 4, two more payouts of case 5. */
const mixed = () =>
  notificationWorld(
    [
      draw(1n, SETTLED - 10),
      draw(2n, SETTLED - 20),
      payout(3n, SETTLED - 30),
      draw(4n, LONG_AGO),
      appealLog({ disputeId: 4n, block: SETTLED - 40, tx: 40 }),
      payout(5n, SETTLED - 50, "0x00000000000000000000000000000000000000fe"),
    ],
    { disputes: [dispute(1n), dispute(2n), dispute(4n)] },
  );
const EVERY = ["draw 1", "draw 2", "payout 3", "appeal 4", "payout 5"];

describe("a row marked read", () => {
  const LISTS = { draw: ["draw 1", "draw 2"], payout: ["payout 3", "payout 5"], appeal: ["appeal 4"] } as const;

  it.each([
    ["draw 1", "draw"],
    ["payout 3", "payout"],
    ["appeal 4", "appeal"],
    ["payout 5", "payout"],
  ] as const)("%s leaves every list that holds it at once, and never comes back", async (name, filter) => {
    const world = mixed();
    const page = open(world.session);
    await pass(0);
    expect(page.list()).toEqual([EVERY, 5, false]);
    await page.go({ filter });
    const own = LISTS[filter];
    expect(page.list()).toEqual([own, own.length, false]);

    await page.go({ filter: "all" });
    const held = world.hold();
    const from = page.seen.length;
    await page.press(name);
    const left = EVERY.filter((each) => each !== name);
    expect(page.list()).toEqual([left, 4, false]);
    await page.go({ filter });
    expect(page.list()).toEqual([own.filter((each) => each !== name), own.length - 1, false]);
    held.release();
    await pass(0);
    await page.go({ filter: "all" });
    expect(page.list()).toEqual([left, 4, false]);
    expect(page.seen.slice(from)).not.toContain("none");
    expect(page.seen.slice(from).filter((rows) => rows.includes(name))).toEqual([]);
  });

  it("stays under Still to vote on, while it can be voted", async () => {
    const world = mixed();
    const page = open(world.session, { ...ALL, filter: "to-vote" });
    await pass(0);
    expect(page.list()).toEqual([["draw 1", "draw 2"], 2, false]);
    await page.go({ filter: "all" });
    const from = page.seen.length;
    await page.press("draw 1");
    expect(page.rows()).not.toContain("draw 1");
    const held = world.hold();
    await page.go({ filter: "to-vote" });
    expect(page.list()).toEqual([["draw 1", "draw 2"], 2, false]);
    held.release();
    await pass(0);
    expect(page.list()).toEqual([["draw 1", "draw 2"], 2, false]);
    // Pressed there, it stays too, and leaves the other lists.
    await page.press("draw 2");
    expect(page.list()).toEqual([["draw 1", "draw 2"], 2, false]);
    await page.go({ filter: "all" });
    expect(page.list()).toEqual([["payout 3", "appeal 4", "payout 5"], 3, false]);
    expect(page.seen.slice(from)).not.toContain("none");
  });

  it("is found in a list that holds it under another first event", async () => {
    // Case 3's round was also paid long before, which only a longer load finds: its row then begins there.
    const world = notificationWorld([...payouts(30), payout(3n, SETTLED - 305)]);
    const page = open(world.session);
    await pass(0);
    const short = page.row("payout 3").id;
    await page.go({ pages: 2 });
    expect(page.row("payout 3").id).not.toBe(short);
    const held = world.hold();
    await page.press("payout 3");
    await page.go({ pages: 1 });
    expect(page.rows()).not.toContain("payout 3");
    held.release();
    await pass(0);
  });

  it("leaves the other payouts of its case that name no round", async () => {
    const other = "0x00000000000000000000000000000000000000fe";
    const world = notificationWorld([payout(5n, SETTLED, other), payout(5n, SETTLED - 10, other)]);
    const page = open(world.session);
    await pass(0);
    const held = world.hold();
    await page.press("payout 5");
    expect(page.list()).toEqual([["payout 5"], 1, false]);
    expect(page.row("payout 5").blockNumber).toBe(SETTLED - 10);
    held.release();
    await pass(0);
    expect(page.list()).toEqual([["payout 5"], 1, false]);
  });

  it("leaves the rows a failed load found", async () => {
    const world = notificationWorld(payouts(20), { maxRange: 100 });
    world.fail(true, SETTLED - 100);
    const page = open(world.session);
    await pass(0);
    const found = page.rows() ?? [];
    expect(page.read().data?.status).toBe("error");
    const held = world.hold();
    await page.press("payout 2");
    expect(page.rows()).toEqual(found.filter((name) => name !== "payout 2"));
    held.release();
    await pass(0);
    expect(page.rows()).not.toContain("payout 2");
  });

  it("is not marked when the browser stores nothing, and stays", async () => {
    const world = mixed();
    const page = open({ ...world.session, markRead: () => ({ status: "error", kind: "storage-write-failed" }) });
    await pass(0);
    // No read can bring it back.
    world.hold();
    await page.press("payout 3");
    expect(page.list()).toEqual([EVERY, 5, false]);
  });
});

describe("every row marked read", () => {
  it("leaves the lists, but those still to vote on, and none comes back", async () => {
    const world = mixed();
    const page = open(world.session, { ...ALL, filter: "to-vote" });
    await pass(0);
    for (const filter of ["draw", "payout", "appeal", "all"] as const) await page.go({ filter });
    const held = world.hold();
    const from = page.seen.length;
    expect(await page.markAll()).toBe(true);
    expect(page.list()).toEqual([[], 0, false]);
    for (const filter of ["draw", "payout", "appeal"] as const) {
      await page.go({ filter });
      expect(page.list()).toEqual([[], 0, false]);
    }
    await page.go({ filter: "to-vote" });
    expect(page.list()).toEqual([["draw 1", "draw 2"], 2, false]);
    held.release();
    await pass(0);
    expect(page.list()).toEqual([["draw 1", "draw 2"], 2, false]);
    await page.go({ filter: "all" });
    expect(page.list()).toEqual([[], 0, false]);
    expect(page.seen.slice(from)).not.toContain("none");
  });

  it("says there is no more, when the list had more than it showed", async () => {
    const world = notificationWorld(payouts(47));
    const page = open(world.session, { ...ALL, pages: 2 });
    await pass(0);
    expect(page.list()?.slice(1)).toEqual([40, true]);
    const held = world.hold();
    await page.markAll();
    expect(page.list()).toEqual([[], 0, false]);
    held.release();
    await pass(0);
    expect(page.list()).toEqual([[], 0, false]);
  });

  it("leaves what another list holds of later blocks", async () => {
    const world = notificationWorld(payouts(3));
    const page = open(world.session);
    await pass(0);
    // The chain goes on: a payout after the first list's head, and one before it that its load had not got yet.
    const late = HEAD - 5;
    world.chain.latest = HEAD + 200;
    world.chain.logs.push(payout(20n, HEAD + 150), payout(10n, late));
    await page.go({ filter: "payout" });
    expect(page.list()).toEqual([["payout 20", "payout 10", "payout 1", "payout 2", "payout 3"], 5, false]);

    const held = world.hold();
    await page.go({ filter: "all" });
    expect(page.list()).toEqual([["payout 1", "payout 2", "payout 3"], 3, false]);
    await page.markAll();
    expect(page.list()).toEqual([[], 0, false]);
    await page.go({ filter: "payout" });
    // The one the marked list had not got is not marked, so it is back after the read.
    expect(page.list()).toEqual([["payout 20"], 1, false]);
    held.release();
    await pass(0);
    expect(page.list()).toEqual([["payout 20", "payout 10"], 2, false]);
    await page.go({ filter: "all" });
    expect(page.list()).toEqual([["payout 20", "payout 10"], 2, false]);
  });

  it("keeps a payout whose last part is of a later block", async () => {
    const world = notificationWorld(payouts(2));
    const page = open(world.session);
    await pass(0);
    world.chain.latest = HEAD + 200;
    world.chain.logs.push(payout(1n, HEAD + 150));
    await page.go({ filter: "payout" });
    const held = world.hold();
    await page.go({ filter: "all" });
    await page.markAll();
    await page.go({ filter: "payout" });
    expect(page.list()).toEqual([["payout 1"], 1, false]);
    held.release();
    await pass(0);
    expect(page.list()).toEqual([["payout 1"], 1, false]);
  });
});

describe("a mark", () => {
  it.each([
    ["account", { account: OTHER_ACCOUNT }],
    ["chain", { chainId: 1 }],
  ])("leaves what is held of another %s as it is", async (_name, change) => {
    const page = open(mixed().session);
    await pass(0);
    const { chainId, account } = { ...ALL, ...change };
    const other = [...queryKey("notifications", chainId, account, "all"), 1];
    page.client.setQueryData(other, page.read().data);
    const held = page.client.getQueryState(other);
    await page.press("payout 3");
    expect(page.client.getQueryState(other)).toEqual(held);
    await page.markAll();
    expect(page.client.getQueryState(other)).toEqual(held);
    expect(page.list()).toEqual([[], 0, false]);
  });
});

describe("a mark while another page loads", () => {
  it.each(["press", "mark all"] as const)("(%s) holds, also when that load fails", async (how) => {
    const world = notificationWorld(payouts(47));
    const page = open(world.session, { ...ALL, pages: 2 });
    await pass(0);
    const held = world.hold();
    await page.go({ pages: 3 });
    expect(page.rows()).toHaveLength(40);
    const name = "payout 23";
    if (how === "press") await page.press(name);
    else await page.markAll();
    world.fail(true);
    const from = page.seen.length;
    held.release();
    await pass(0);
    const gone = (rows: readonly string[] | "none" | undefined) =>
      rows !== undefined && rows !== "none" && (how === "press" ? !rows.includes(name) : rows.length === 0);
    expect(page.read().data?.status).toBe("error");
    expect(gone(page.rows())).toBe(true);
    expect(page.seen.slice(from).every(gone)).toBe(true);
    await page.go({ pages: 2 });
    expect(gone(page.rows())).toBe(true);
  });
});
