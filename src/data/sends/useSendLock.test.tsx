import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStaking } from "../../core/index.ts";
import { addresses, calldata, words } from "../../core/testing/rpc-fixture.ts";
import { E18, JUROR, OTHER, stakeSetLog, stakingAnswers, stakingSpec } from "../../core/testing/staking-fixture.ts";
import { pass } from "../../test/case/caseWorld.ts";
import { NOW, periodServices } from "../../test/data/periodServices.tsx";
import { mined, RECEIPT_BLOCK, stakeServices, txHash } from "../../test/data/stakeServices.tsx";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { useCase } from "../caseReads.ts";
import { useSendOrigin } from "./outcomes.ts";
import { usePeriodSend } from "./usePeriodSend.ts";
import { OPEN_REQUEST_NOTICE, useSendLock } from "./useSendLock.ts";
import { useStakeSend } from "./useStakeSend.ts";

const MIN = 1000n * E18;
const KL = addresses[1].klerosLiquid;

describe("useSendLock", () => {
  it("disables with the open-request notice while the wallet holds any request for the chain and account, a signature too", async () => {
    const held = heldAnswer();
    const t = stakeServices(stakingSpec(1, [[2n, MIN]]), { sign: () => held.promise });
    const lock = renderHook(
      () => ({
        own: useSendLock(1, JUROR),
        otherAccount: useSendLock(1, OTHER),
        otherChain: useSendLock(100, JUROR),
        none: useSendLock(1, undefined),
      }),
      { wrapper: t.Wrapper },
    );
    expect(lock.result.current.own).toEqual({ disabled: false });
    act(() => {
      void t.wallet.signMessage({ account: JUROR, message: "m" });
    });
    expect(lock.result.current).toEqual({
      own: { disabled: true, notice: OPEN_REQUEST_NOTICE },
      otherAccount: { disabled: false },
      otherChain: { disabled: false },
      none: { disabled: false },
    });
    held.resolve("0x");
    await waitFor(() => {
      expect(lock.result.current.own).toEqual({ disabled: false });
    });
  });

  it("disables without words from the press while core's send is in flight after the wallet answered, and frees at the result", async () => {
    // Polls of 10 s wait for fireLong, so the send stays in its receipt wait until the test moves it on.
    const t = stakeServices(
      stakingSpec(1, [[2n, MIN]], { courts: [7n] }),
      { send: async () => txHash(1) },
      { confirmTimeoutMs: 20_000, pollIntervalMs: 10_000 },
    );
    const view = renderHook(
      () => ({
        lock: useSendLock(1, JUROR),
        ...useSendOrigin({ chainId: 1, account: JUROR, court: 7n }),
        ...useStakeSend(),
      }),
      { wrapper: t.Wrapper },
    );
    const read = await t.shownRead(7n);
    act(() => {
      view.result.current.press({
        origin: view.result.current.origin,
        read,
        court: 7n,
        value: MIN,
        typedOnBase: true,
        label: "General Court",
      });
    });
    expect(view.result.current.lock).toEqual({ disabled: true });
    await waitFor(() => {
      expect(view.result.current.entries[0]?.phase).toBe("confirming");
    });
    expect(view.result.current.lock).toEqual({ disabled: true });
    t.chain.add({
      chainId: 1,
      to: KL,
      data: calldata("stakeOf(address,uint96)", JUROR, 7n),
      result: words(MIN),
      block: RECEIPT_BLOCK,
    });
    t.receipts.set(txHash(1), mined([stakeSetLog(KL, JUROR, 7n, MIN, 2n * MIN)]));
    await waitFor(() => {
      t.clock.fireLong();
      expect(view.result.current.entries[0]?.result?.code).toBe("applied");
    });
    expect(view.result.current.lock).toEqual({ disabled: false });
  });
});

describe("useSendLock of a stake control and of a case's button in one document", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Both controls' locks, each drawn by itself, and the two sends, none of which draws a lock again. */
  async function both() {
    const t = periodServices({ period: 4 }, stakingAnswers(stakingSpec(1, [[2n, MIN]], { courts: [7n] })));
    t.answers.send = async () => txHash(1);
    const wrapper = { wrapper: t.Wrapper };
    const stake = renderHook(
      () => ({ ...useSendOrigin({ chainId: 1, account: JUROR, court: 7n }), ...useStakeSend() }),
      wrapper,
    );
    const period = renderHook(
      () => ({ snapshot: useCase({ chainId: 1, account: JUROR }, t.disputeId, "").data, ...usePeriodSend() }),
      wrapper,
    );
    const lock = renderHook(() => useSendLock(1, JUROR), wrapper).result;
    await pass(0);
    const staking = await readStaking(t.services.config, 1, JUROR, 7n);
    if (!staking.ok) throw new Error("the stake was not read");
    return {
      t,
      lock,
      pressStake: () => {
        const { origin, press } = stake.result.current;
        act(() => {
          press({ origin, read: staking.read, court: 7n, value: MIN, typedOnBase: true, label: "General Court" });
        });
      },
      pressPeriod: () => {
        const { snapshot, press } = period.result.current;
        if (snapshot?.dispute === undefined) throw new Error("the case is not on screen");
        act(() => {
          press({ snapshot, lengths: undefined, account: JUROR });
        });
      },
    };
  }

  it.each(["pressStake", "pressPeriod"] as const)(
    "disables both until the result of the one that sent, which comes after the wallet's answer: %s",
    async (press) => {
      const document = await both();
      expect(document.lock.current).toEqual({ disabled: false });
      document[press]();
      expect(document.lock.current).toEqual({ disabled: true });
      await pass(4_000);
      expect(document.t.asked).toHaveLength(1);
      expect(document.lock.current).toEqual({ disabled: true });
      document.t.mined(txHash(1), "0x0");
      await pass(4_000);
      expect(document.lock.current).toEqual({ disabled: false });
    },
  );

  it("frees both when core's send ends, though the case is still read for its new state", async () => {
    const { t, lock, pressPeriod } = await both();
    pressPeriod();
    await pass(0);
    expect(lock.current).toEqual({ disabled: true });
    t.moves({ ruled: true });
    t.mined(txHash(1));
    t.chain.behind = 1n;
    await pass(4_000);
    expect(lock.current).toEqual({ disabled: false });
  });
});
