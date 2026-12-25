import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { addresses, calldata, words } from "../../core/testing/rpc-fixture.ts";
import { E18, JUROR, OTHER, stakeSetLog, stakingSpec } from "../../core/testing/staking-fixture.ts";
import { mined, RECEIPT_BLOCK, stakeServices, txHash } from "../../test/data/stakeServices.tsx";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { useSendOrigin } from "./outcomes.ts";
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
