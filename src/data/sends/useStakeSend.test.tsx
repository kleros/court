import { useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  sendStake,
  stakeInFlight,
  watchStakeReceipt,
  type StakeSendError,
  type StakeSendResult,
} from "../../core/index.ts";
import { E18, JUROR, OTHER, stakingSpec } from "../../core/testing/staking-fixture.ts";
import { applies, mined, RECEIPT_BLOCK, sendCount, stakeServices, txHash } from "../../test/data/stakeServices.tsx";
import { deferred } from "../../test/deferred.ts";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { queryKey } from "../queryKeys.ts";
import { useStakingRead } from "../stakingReads.ts";
import { useFloor } from "./freshness.ts";
import {
  dismissResult,
  useSendOrigin,
  useSendToasts,
  type SendEntry,
  type SendSubject,
  type StakeResultCode,
} from "./outcomes.ts";
import { useStakeSend, type StakePress } from "./useStakeSend.ts";

vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  return {
    ...original,
    sendStake: vi.fn(original.sendStake),
    watchStakeReceipt: vi.fn(original.watchStakeReceipt),
  };
});

const MIN = 1000n * E18;
const COURT = 7n;
const SUBJECT: SendSubject = { chainId: 1, account: JUROR, court: COURT };

/** A chain where the juror stakes in court 2 and court 7 exists with no stake. */
function setup(timing?: { confirmTimeoutMs: number; pollIntervalMs: number }, answers = {}) {
  return stakeServices(stakingSpec(1, [[2n, MIN]], { courts: [COURT] }), answers, timing);
}

/** A surface that sends: its origin and entries for `subject`, and the send hook. */
function surface(t: ReturnType<typeof setup>, subject: SendSubject = SUBJECT) {
  return renderHook(({ shown }: { shown: SendSubject }) => ({ ...useSendOrigin(shown), ...useStakeSend() }), {
    wrapper: t.Wrapper,
    initialProps: { shown: subject },
  });
}

/** The results the shell's toast host gets from now on. */
function toasts(t: ReturnType<typeof setup>) {
  const seen: SendEntry[] = [];
  renderHook(
    () => {
      useSendToasts((entry) => {
        seen.push(entry);
      });
    },
    { wrapper: t.Wrapper },
  );
  return seen;
}

/** The press of MIN in court 7 (or `court`) on `read`, typed on its stake, from the surface's origin. */
const pressOf = (
  view: ReturnType<typeof surface>,
  read: StakePress["read"],
  court: bigint = COURT,
  value: bigint = MIN,
): StakePress => ({
  origin: view.result.current.origin,
  read,
  court,
  value,
  typedOnBase: true,
  label: "General Court",
});

/** Presses MIN in court 7 on `read` from the surface, and waits until the press waits on the wallet. */
async function pressToWallet(view: ReturnType<typeof surface>, read: StakePress["read"]) {
  act(() => {
    view.result.current.press(pressOf(view, read));
  });
  await waitFor(() => {
    expect(view.result.current.entries[0]?.phase).toBe("wallet");
  });
}

/** The surface, the juror's floor on chain 1, and the surface's read of court 7, made in that order. */
async function surfaceWithFloor(t: ReturnType<typeof setup>) {
  const view = surface(t);
  const floor = renderHook(() => useFloor(1, JUROR), { wrapper: t.Wrapper });
  return { view, floor, read: await t.shownRead(COURT) };
}

/** The surface and the window's read of court 7, which is fresh, with that read. */
async function surfaceWithWindow(t: ReturnType<typeof setup>) {
  const view = surface(t);
  const shown = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, COURT, "Staking"), {
    wrapper: t.Wrapper,
  });
  await waitFor(() => {
    expect(shown.result.current.fresh).toBe(true);
  });
  return { view, shown, read: shown.result.current.data as StakePress["read"] };
}

/** A press of MIN in court 7 whose wallet answer is held, with the toast host listening, once it waits on the wallet. */
async function heldInWallet() {
  const held = heldAnswer();
  const t = setup(undefined, { send: () => held.promise });
  applies(t, txHash(1), COURT, MIN, 2n * MIN);
  const seen = toasts(t);
  const view = surface(t);
  const read = await t.shownRead(COURT);
  await pressToWallet(view, read);
  return { held, seen, view };
}

/** The window's read of court 7, started now, answers from the block before the receipt's and is not fresh. */
async function expectWindowReadBeforeReceipt(t: ReturnType<typeof setup>) {
  const shown = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, COURT, "Staking"), {
    wrapper: t.Wrapper,
  });
  await waitFor(() => {
    expect(shown.result.current.data?.blockNumber).toBe(RECEIPT_BLOCK - 1n);
  });
  expect(shown.result.current.fresh).toBe(false);
}

describe("useStakeSend", () => {
  it("sends the shown amount once and shows applied on the pressing surface, whose read becomes the send's fresh state", async () => {
    const t = setup(undefined, { send: async () => txHash(1) });
    applies(t, txHash(1), COURT, MIN, 2n * MIN);
    const view = surface(t);
    const read = await t.shownRead(COURT);
    let started: ReturnType<typeof view.result.current.press> | undefined;
    act(() => {
      started = view.result.current.press(pressOf(view, read));
    });
    expect(started?.ok).toBe(true);
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("applied");
    });
    const entry = view.result.current.entries[0];
    expect(entry).toMatchObject({ phase: "settled", hash: txHash(1), value: MIN, base: 0n, label: "General Court" });
    expect(entry?.result).toMatchObject({ delivery: "origin", otherAccount: false, dismissed: false });
    expect(sendCount(t.log)).toBe(1);
    const cached = t.client.getQueryData<{ read: { blockNumber: bigint }; started: number }>(
      queryKey("staking", 1, JUROR, COURT),
    );
    expect(cached?.started).toBeGreaterThan(0);
  });

  it("after a result, reads again every kind a stake changes for the press's chain and account, and nothing else", async () => {
    const t = setup(undefined, { send: async () => txHash(1) });
    applies(t, txHash(1), COURT, MIN, 2n * MIN);
    // Marked to be read again when a view shows them; the PNK balance below is shown, so it is read again at once.
    const changed = [
      queryKey("staking", 1, JUROR, 2n),
      queryKey("juror", 1, JUROR),
      queryKey("court-stake", 1, JUROR, 2),
      queryKey("native-balance", 1, JUROR),
      queryKey("tokens", 1, JUROR),
    ];
    const untouched = [
      queryKey("juror", 1, OTHER),
      queryKey("tokens", 1, OTHER),
      queryKey("staking", 1, OTHER, 2n),
      queryKey("juror", 100, JUROR),
      queryKey("tokens", 100, JUROR),
      queryKey("court-params", 1, undefined, 7),
    ];
    for (const key of [...changed, ...untouched]) t.client.setQueryData(key, 1);
    let balanceReads = 0;
    const balance = renderHook(
      () =>
        useQuery({
          queryKey: queryKey("pnk-balance", 1, JUROR),
          queryFn: () => ++balanceReads,
        }),
      { wrapper: t.Wrapper },
    );
    await waitFor(() => {
      expect(balance.result.current.isFetching).toBe(false);
    });
    const readsBefore = balanceReads;
    const view = surface(t);
    const read = await t.shownRead(COURT);
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(t.client.getQueryState(changed[0] ?? [])?.isInvalidated).toBe(true);
    });
    for (const key of changed) expect(t.client.getQueryState(key)?.isInvalidated, String(key)).toBe(true);
    for (const key of untouched) expect(t.client.getQueryState(key)?.isInvalidated, String(key)).toBe(false);
    await waitFor(() => {
      expect(balanceReads).toBe(readsBefore + 1);
    });
  });

  it("after a press refused on a moved stake, never counts an answer from before its fresh state's block", async () => {
    const t = setup(undefined, { send: async () => txHash(1) });
    const view = surface(t, { ...SUBJECT, court: 2n });
    const read = await t.shownRead(2n);
    // The stake moves; the send's own read sees it at block 0x105.
    t.chain.spec.applied = [[2n, 2n * MIN]];
    t.chain.spec.viewStakes = [[2n, 2n * MIN]];
    t.chain.refresh();
    t.node.block = 0x105n;
    act(() => {
      view.result.current.press(pressOf(view, read, 2n, 3n * MIN));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("base-changed");
    });
    // A node behind answers the window's next read.
    t.node.block = 0x100n;
    const shown = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, 2n, "Staking"), {
      wrapper: t.Wrapper,
    });
    await waitFor(() => {
      expect(shown.result.current.data?.blockNumber).toBe(0x100n);
    });
    expect(shown.result.current.fresh).toBe(false);
    expect(sendCount(t.log)).toBe(0);
  });

  it("after a result without a receipt, shows its fresh state but counts none as fresh until the read after it ends", async () => {
    const t = setup();
    const { view, shown, read } = await surfaceWithWindow(t);
    const next = deferred<bigint>();
    t.node.held = next.promise;
    const state = { ok: true as const, read: { ...read, blockNumber: 0x105n } };
    vi.mocked(sendStake).mockResolvedValueOnce({ ok: false, error: "state-changed", state });
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(shown.result.current.data?.blockNumber).toBe(0x105n);
    });
    expect(shown.result.current).toMatchObject({ fresh: false, isFetching: true });
    next.resolve(0x106n);
    await waitFor(() => {
      expect(shown.result.current).toMatchObject({ fresh: true, data: { blockNumber: 0x106n } });
    });
  });

  it("after a result without a receipt, is fresh from a block asked for after it, not from one still awaited then", async () => {
    const wallet = heldAnswer();
    const t = setup(undefined, { send: () => wallet.promise });
    const { view, shown, read } = await surfaceWithWindow(t);
    await pressToWallet(view, read);
    const before = deferred<bigint>();
    t.node.held = before.promise;
    act(() => shown.result.current.onRetry?.());
    await waitFor(() => {
      expect(shown.result.current.isFetching).toBe(true);
    });
    t.node.held = undefined;
    t.node.block = 0x101n;
    wallet.reject(new Error("wallet error"));
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("failed");
    });
    before.resolve(0x100n);
    await waitFor(() => {
      expect(shown.result.current.fresh).toBe(true);
    });
    expect(shown.result.current.data?.blockNumber).toBe(0x101n);
  });

  it.each<[string, StakeResultCode, StakeSendError, Partial<Extract<StakeSendResult, { ok: false }>> | "moved"]>([
    ["invalid-plan", "read-failed", "invalid-plan", {}],
    ["failed", "failed", "failed", {}],
    ["wallet-error", "failed", "wallet-error", {}],
    ["in-flight", "in-flight", "in-flight", {}],
    ["wrong-account", "wrong-account", "wrong-account", {}],
    ["read-failed", "read-failed", "read-failed", {}],
    ["blocked", "blocked", "blocked", {}],
    ["state-changed on the stake typed on", "changed", "state-changed", {}],
    ["state-changed on a moved stake", "base-changed", "state-changed", "moved"],
    ["wrong-chain", "wrong-chain", "wrong-chain", {}],
    ["rejected", "rejected", "rejected", {}],
    ["wallet-timeout before a request", "timeout-read", "wallet-timeout", {}],
    ["wallet-timeout of a request", "timeout-request", "wallet-timeout", { queueEnd: 1090n }],
    ["reverted", "reverted", "reverted", { hash: txHash(2) }],
    ["pending with no hash", "pending-nohash", "pending", {}],
    ["pending with a hash", "pending-hash", "pending", { hash: txHash(2) }],
  ])("shows core's %s as %s", async (_name, code, error, extra) => {
    const t = setup();
    const view = surface(t);
    const read = await t.shownRead(COURT);
    // The fresh state of a state-changed: the court's stake as the change was typed on, or moved from it.
    const stakeNow = extra === "moved" ? MIN : 0n;
    const state = {
      ok: true as const,
      read: {
        ...read,
        courts: read.courts.map((entry) =>
          entry.court === COURT ? { ...entry, applied: stakeNow, view: stakeNow } : entry,
        ),
      },
    };
    vi.mocked(sendStake).mockResolvedValueOnce({
      ok: false,
      error,
      ...(error === "state-changed" ? { state } : {}),
      ...(extra === "moved" ? {} : extra),
    });
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe(code);
    });
  });

  it("refuses a press while the wallet holds a request for the chain and account, also after core stopped waiting, with no entry and no request", async () => {
    const held = heldAnswer();
    const t = setup(undefined, { send: () => held.promise });
    const view = surface(t);
    const read = await t.shownRead(COURT);
    const press = () => view.result.current.press(pressOf(view, read));
    act(() => {
      press();
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.phase).toBe("wallet");
    });
    expect(press()).toEqual({ ok: false });
    // Core gives up after its 5 minutes and frees its lock; the request stays open in the wallet.
    act(() => {
      t.clock.fireLong();
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("timeout-request");
    });
    expect(stakeInFlight(t.services.stake, 1, JUROR)).toBeUndefined();
    expect(press()).toEqual({ ok: false });
    expect(view.result.current.entries).toHaveLength(1);
    expect(sendCount(t.log)).toBe(1);
  });

  it("refuses a value the shown read blocks and sends nothing", async () => {
    const t = setup();
    const view = surface(t);
    const read = await t.shownRead(COURT);
    const started = view.result.current.press(pressOf(view, read, COURT, 1n));
    expect(started).toEqual({ ok: false });
    expect(view.result.current.entries).toEqual([]);
    expect(t.log).toEqual([]);
  });

  it("shows base-changed when the stake the change was typed on moved, and sends nothing", async () => {
    const t = setup(undefined, { send: async () => txHash(1) });
    const view = surface(t, { ...SUBJECT, court: 2n });
    const read = await t.shownRead(2n);
    t.chain.spec.applied = [[2n, 2n * MIN]];
    t.chain.spec.viewStakes = [[2n, 2n * MIN]];
    t.chain.refresh();
    act(() => {
      view.result.current.press({
        origin: view.result.current.origin,
        read,
        court: 2n,
        value: 3n * MIN,
        typedOnBase: true,
        label: "Court 2",
      });
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("base-changed");
    });
    expect(view.result.current.entries[0]?.base).toBe(MIN);
    expect(sendCount(t.log)).toBe(0);
  });

  it.each([
    ["staking is open and the applied stake moved", "base-changed", 0, "applied"],
    ["staking is open and only the queue-inclusive stake moved", "changed", 0, "view"],
    ["staking is paused and the queue-inclusive stake moved", "base-changed", 1, "view"],
    ["staking is paused and only the applied stake moved", "changed", 1, "applied"],
  ] as const)("shows core's state-changed when %s as %s", async (_name, code, phase, moved) => {
    const t = setup();
    t.chain.spec.phase = phase;
    t.chain.refresh();
    const view = surface(t);
    const read = await t.shownRead(COURT);
    const state = {
      ok: true as const,
      read: {
        ...read,
        courts: read.courts.map((entry) => (entry.court === COURT ? { ...entry, [moved]: MIN } : entry)),
      },
    };
    vi.mocked(sendStake).mockResolvedValueOnce({ ok: false, error: "state-changed", state });
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe(code);
    });
    expect(view.result.current.entries[0]?.base).toBe(0n);
  });

  it.each([
    ["state-changed when staking paused and the stake it counts from stayed", "changed", "state-changed", 0, 1, false],
    ["state-changed when staking opened and the stake it counts from stayed", "changed", "state-changed", 1, 0, false],
    [
      "state-changed when staking opened and the stake it counts from moved",
      "base-changed",
      "state-changed",
      1,
      0,
      true,
    ],
    ["state-changed when drawing followed generating and the stake stayed", "changed", "state-changed", 1, 2, false],
    ["blocked when staking opened and the stake it counts from stayed", "blocked", "blocked", 1, 0, false],
    ["blocked when staking paused and the stake it counts from moved", "base-changed", "blocked", 0, 1, true],
    ["blocked on a moved stake", "base-changed", "blocked", 0, 0, true],
    ["blocked with the phase and the stake as typed on", "blocked", "blocked", 0, 0, false],
  ] as const)("shows core's %s as %s", async (_name, code, error, from, to, moved) => {
    const t = setup();
    t.chain.spec.phase = from;
    t.chain.refresh();
    const view = surface(t);
    const read = await t.shownRead(COURT);
    const courts = read.courts.map((entry) =>
      entry.court === COURT && moved ? { ...entry, applied: MIN, view: MIN } : entry,
    );
    vi.mocked(sendStake).mockResolvedValueOnce({
      ok: false,
      error,
      state: { ok: true, read: { ...read, phase: to, courts } },
    });
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe(code);
    });
    expect(view.result.current.entries[0]?.base).toBe(0n);
  });

  it("shows the result as a toast when the pressing surface left before it, and not on the surface", async () => {
    const { held, seen, view } = await heldInWallet();
    view.unmount();
    held.resolve(txHash(1));
    await waitFor(() => {
      expect(seen.map((entry) => entry.result?.code)).toEqual(["applied"]);
    });
    expect(seen[0]?.result?.delivery).toBe("toast");
    expect(seen[0]?.hash).toBe(txHash(1));
  });

  it("shows the result as a toast when the surface now presents another court", async () => {
    const { held, seen, view } = await heldInWallet();
    view.rerender({ shown: { ...SUBJECT, court: 2n } });
    held.resolve(txHash(1));
    await waitFor(() => {
      expect(seen.map((entry) => entry.result?.code)).toEqual(["applied"]);
    });
    expect(view.result.current.entries).toEqual([]);
  });

  it("follows a request answered after core stopped waiting: the late hash, then its receipt read from the fresh read's queue end, on the same entry", async () => {
    const held = heldAnswer();
    // Polls of 10 s wait for fireLong, so each step below is the test's.
    const t = setup({ confirmTimeoutMs: 20_000, pollIntervalMs: 10_000 }, { send: () => held.promise });
    const view = surface(t);
    const read = await t.shownRead(COURT);
    // Another juror's request is queued after the surface read: the send's own fresh read sees the queue end at 1091.
    t.chain.spec.last = 1091n;
    t.chain.spec.queue = [[1091n, OTHER, 3n, MIN]];
    t.chain.refresh();
    await pressToWallet(view, read);
    act(() => {
      t.clock.fireLong();
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("timeout-request");
    });
    held.resolve(txHash(4));
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("late-waiting");
    });
    expect(view.result.current.entries[0]?.hash).toBe(txHash(4));
    expect(vi.mocked(watchStakeReceipt)).toHaveBeenLastCalledWith(
      t.services.stake,
      t.config,
      expect.objectContaining({ hash: txHash(4), queueEnd: 1091n, after: "wallet-timeout", value: MIN, court: COURT }),
    );
    applies(t, txHash(4), COURT, MIN, 2n * MIN);
    await waitFor(() => {
      t.clock.fireLong();
      expect(view.result.current.entries[0]?.result?.code).toBe("applied");
    });
    expect(view.result.current.entries).toHaveLength(1);
    expect(sendCount(t.log)).toBe(1);
  });

  it("after a late answer that is not a hash, reads every kind again and needs a read started after it", async () => {
    const held = heldAnswer();
    const t = setup(undefined, { send: () => held.promise });
    const tokens = queryKey("tokens", 1, JUROR);
    t.client.setQueryData(tokens, 1);
    const { view, floor, read } = await surfaceWithFloor(t);
    await pressToWallet(view, read);
    act(() => {
      t.clock.fireLong();
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("timeout-request");
    });
    // The timeout's own refresh is done: the balances were marked and the floor set.
    await waitFor(() => {
      expect(t.client.getQueryState(tokens)?.isInvalidated).toBe(true);
    });
    const before = floor.result.current?.after ?? 0;
    t.client.setQueryData(tokens, 2);
    expect(t.client.getQueryState(tokens)?.isInvalidated).toBe(false);
    held.resolve("relayer-request-7");
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("pending-nohash");
    });
    await waitFor(() => {
      expect(t.client.getQueryState(tokens)?.isInvalidated).toBe(true);
    });
    expect(floor.result.current?.after).toBeGreaterThan(before);
  });

  it("after a revert in time, needs figures from the block of the state it read after the receipt", async () => {
    const t = setup(undefined, { send: async () => txHash(7) });
    t.receipts.set(txHash(7), mined([], "0x0"));
    // The chain has mined the receipt's block: the send's read after it answers from there.
    t.node.block = RECEIPT_BLOCK;
    const { view, floor, read } = await surfaceWithFloor(t);
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("reverted");
    });
    await waitFor(() => {
      expect(floor.result.current?.block).toBe(RECEIPT_BLOCK);
    });
  });

  it("after a revert in time, never counts figures from before the receipt's block, though the state read after it is older", async () => {
    const t = setup(undefined, { send: async () => txHash(7) });
    t.receipts.set(txHash(7), mined([], "0x0"));
    // A node behind the receipt's block answers the send's read after it.
    t.node.block = RECEIPT_BLOCK - 2n;
    const { view, floor, read } = await surfaceWithFloor(t);
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("reverted");
    });
    await waitFor(() => {
      expect(floor.result.current).toBeDefined();
    });
    // The window's read again, started after the result, still answers from before the receipt's block.
    t.node.block = RECEIPT_BLOCK - 1n;
    await expectWindowReadBeforeReceipt(t);
    expect(floor.result.current?.block).toBe(RECEIPT_BLOCK);
  });

  it("after a revert in time whose read after the receipt failed, never counts figures from before the receipt's block", async () => {
    const t = setup();
    const { view, floor, read } = await surfaceWithFloor(t);
    vi.mocked(sendStake).mockResolvedValueOnce({
      ok: false,
      error: "reverted",
      hash: txHash(2),
      blockNumber: RECEIPT_BLOCK,
      state: { ok: false, error: "read-failed" },
    });
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("reverted");
    });
    await waitFor(() => {
      expect(floor.result.current).toBeDefined();
    });
    await expectWindowReadBeforeReceipt(t);
    expect(floor.result.current?.block).toBe(RECEIPT_BLOCK);
  });

  it("shows a late revert on the same entry after the juror closed the pending result, and needs figures from its block", async () => {
    const t = setup(undefined, { send: async () => txHash(6) });
    const { view, floor, read } = await surfaceWithFloor(t);
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("pending-hash");
    });
    const id = view.result.current.entries[0]?.id ?? "";
    act(() => {
      dismissResult(id);
    });
    expect(view.result.current.entries[0]?.result?.dismissed).toBe(true);
    t.receipts.set(txHash(6), mined([], "0x0"));
    await waitFor(() => {
      t.clock.fireLong();
      expect(view.result.current.entries[0]?.result?.code).toBe("reverted");
    });
    expect(view.result.current.entries[0]?.result).toMatchObject({ delivery: "origin", dismissed: false });
    expect(view.result.current.entries).toHaveLength(1);
    await waitFor(() => {
      expect(floor.result.current?.block).toBe(RECEIPT_BLOCK);
    });
  });

  it("keeps watching a pending hash once a minute and shows its late outcome on the same entry", async () => {
    const t = setup(undefined, { send: async () => txHash(5) });
    const view = surface(t);
    const read = await t.shownRead(COURT);
    act(() => {
      view.result.current.press(pressOf(view, read));
    });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.result?.code).toBe("pending-hash");
    });
    expect(vi.mocked(watchStakeReceipt)).toHaveBeenLastCalledWith(
      t.services.stake,
      t.config,
      expect.objectContaining({ hash: txHash(5), queueEnd: 1090n, after: "pending" }),
    );
    applies(t, txHash(5), COURT, MIN, 2n * MIN);
    await waitFor(() => {
      t.clock.fireLong();
      expect(view.result.current.entries[0]?.result?.code).toBe("applied");
    });
    expect(view.result.current.entries).toHaveLength(1);
  });
});
