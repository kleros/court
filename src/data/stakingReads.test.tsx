import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureConfig } from "../core/testing/rpc-fixture.ts";
import { E18, JUROR, stakingSpec } from "../core/testing/staking-fixture.ts";
import { gnosisChain, gnosisSpec } from "../core/testing/token-fixture.ts";
import { stakeServices } from "../test/data/stakeServices.tsx";
import { coreWalletDouble } from "../test/wallet/coreWalletDouble.ts";
import { createQueryClient, QueryProvider } from "./queryClient.tsx";
import { queryKey } from "./queryKeys.ts";
import { markResult } from "./sends/freshness.ts";
import { createServices } from "./services.ts";
import { ServicesProvider } from "./ServicesProvider.tsx";
import { useStakingRead, useTokens } from "./stakingReads.ts";

const MIN = 1000n * E18;
const ZERO = "0x0000000000000000000000000000000000000000";

const setup = () => stakeServices(stakingSpec(1, [[2n, MIN]], { courts: [7n] }));

const blockReads = (t: ReturnType<typeof setup>) => t.calls.filter((call) => call.method === "eth_blockNumber").length;

afterEach(() => {
  vi.useRealTimers();
});

describe("useStakingRead", () => {
  it("reads through the services' config under the staking key of chain, account and court", async () => {
    const t = setup();
    const view = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, 7n, "Staking"), {
      wrapper: t.Wrapper,
    });
    await waitFor(() => {
      expect(view.result.current.fresh).toBe(true);
    });
    expect(view.result.current.data?.courts.map((entry) => entry.court)).toContain(7n);
    expect(t.client.getQueryData(queryKey("staking", 1, JUROR, 7n))).toMatchObject({ read: view.result.current.data });
    expect(view.result.current.stale).toBe(false);
  });

  it("reads nothing for the zero address or no account", () => {
    const t = setup();
    for (const account of [ZERO, undefined] as const) {
      const view = renderHook(() => useStakingRead({ chainId: 1, account }, 7n, "Staking"), { wrapper: t.Wrapper });
      expect(view.result.current.data).toBeUndefined();
      expect(view.result.current.fresh).toBe(false);
      view.unmount();
    }
    expect(t.calls).toEqual([]);
  });

  it("shows an answer cached before the view opened as not fresh until the view's own read lands", async () => {
    const t = setup();
    const render = () =>
      renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, 7n, "Staking"), { wrapper: t.Wrapper });
    const first = render();
    await waitFor(() => {
      expect(first.result.current.fresh).toBe(true);
    });
    first.unmount();
    const reads = blockReads(t);
    const second = render();
    expect(second.result.current.data).toBeDefined();
    expect(second.result.current.fresh).toBe(false);
    await waitFor(() => {
      expect(second.result.current.fresh).toBe(true);
    });
    expect(blockReads(t)).toBe(reads + 1);
  });

  it("after a result, is fresh only from an answer newer than it", async () => {
    const t = setup();
    const view = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, 7n, "Staking"), {
      wrapper: t.Wrapper,
    });
    await waitFor(() => {
      expect(view.result.current.fresh).toBe(true);
    });
    act(() => {
      markResult(t.client, 1, JUROR, {});
    });
    expect(view.result.current.fresh).toBe(false);
    // Another account's result changes nothing here.
    act(() => {
      markResult(t.client, 1, "0x00000000000000000000000000000000000b0b00", {});
    });
    await act(() => view.result.current.onRetry?.());
    await waitFor(() => {
      expect(view.result.current.fresh).toBe(true);
    });
  });

  it("never lets a receipt from an older block that comes later make older figures fresh", async () => {
    const t = setup();
    t.node.block = 0x105n;
    const view = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, 7n, "Staking"), {
      wrapper: t.Wrapper,
    });
    await waitFor(() => {
      expect(view.result.current.fresh).toBe(true);
    });
    act(() => {
      markResult(t.client, 1, JUROR, { receiptBlock: 0x110n });
    });
    expect(view.result.current.fresh).toBe(false);
    // An earlier press's receipt, found late by its watch.
    act(() => {
      markResult(t.client, 1, JUROR, { receiptBlock: 0x102n });
    });
    expect(view.result.current.fresh).toBe(false);
    const reads = blockReads(t);
    await act(() => view.result.current.onRetry?.());
    await waitFor(() => {
      expect(blockReads(t)).toBe(reads + 1);
    });
    expect(view.result.current.fresh).toBe(false);
  });

  it("while the node answers from before the receipt's block, reads again 3 times 4 s apart, then stays stale until a newer answer, here onRetry's", async () => {
    const t = setup();
    const view = renderHook(() => useStakingRead({ chainId: 1, account: JUROR }, 7n, "Staking"), {
      wrapper: t.Wrapper,
    });
    await waitFor(() => {
      expect(view.result.current.fresh).toBe(true);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const reads = blockReads(t);
    act(() => {
      markResult(t.client, 1, JUROR, { receiptBlock: 0x105n });
    });
    expect(view.result.current).toMatchObject({ fresh: false, stale: false });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await act(() => vi.advanceTimersByTimeAsync(3_999));
      expect(blockReads(t)).toBe(reads + attempt - 1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(blockReads(t)).toBe(reads + attempt);
    }
    expect(view.result.current).toMatchObject({ fresh: false, stale: true });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(blockReads(t)).toBe(reads + 3);
    t.node.block = 0x105n;
    await act(async () => {
      await view.result.current.onRetry?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(view.result.current).toMatchObject({ fresh: true, stale: false });
  });
});

describe("useTokens", () => {
  function tokenServices() {
    const chain = gnosisChain(gnosisSpec({ stPnk: 5n * E18, xPnk: 2n * E18 }));
    const { config, calls } = fixtureConfig(chain.answers);
    const services = createServices(config, undefined, coreWalletDouble(JUROR, {}, 100).wallet);
    const client = createQueryClient();
    const wrapper = ({ children }: { readonly children?: ReactNode }) => (
      <QueryProvider client={client}>
        <ServicesProvider services={services}>{children}</ServicesProvider>
      </QueryProvider>
    );
    return { calls, client, wrapper };
  }

  it("reads the account's token balances under the tokens key of chain and account", async () => {
    const t = tokenServices();
    const view = renderHook(() => useTokens({ chainId: 100, account: JUROR }, "Tokens"), { wrapper: t.wrapper });
    await waitFor(() => {
      expect(view.result.current.data).toBeDefined();
    });
    expect(view.result.current.data).toMatchObject({ chainId: 100 });
    expect(t.client.getQueryData(queryKey("tokens", 100, JUROR))).toBe(view.result.current.data);
  });

  it("reads nothing for the zero address", () => {
    const t = tokenServices();
    const view = renderHook(() => useTokens({ chainId: 100, account: ZERO }, "Tokens"), { wrapper: t.wrapper });
    expect(view.result.current.data).toBeUndefined();
    expect(t.calls).toEqual([]);
  });
});
