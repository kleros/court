import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from "viem";
import { klerosLiquidAbi, klerosLiquidExtraViewsAbi, pinakionAbi } from "./abis.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { MULTICALL3 } from "./dispute.ts";
import type { QueuedStake, StakingCourt, StakingRead } from "./staking.ts";

/**
 * The staking state of one account, read at one block for core/staking.ts's checkStake: KlerosLiquid's phase,
 * MAX_STAKE_PATHS, queue bounds, applied court list (getJuror) and totals (jurors), the wallet balance, ExtraViews'
 * list and totals; per court (both lists, the requested court, the courts of this account's pending items) minStake,
 * the applied stake and the ExtraViews stake; and this account's pending queued set-stakes.
 *
 * - One block: eth_blockNumber (uncached), then every call at that block, in Multicall3 aggregate3 bundles (viem
 *   multicall, stock): the totals; the requested court's existence probe in a bundle of its own (phase(), then
 *   courts(id)); the queue scan; the per-court values. All or nothing: any failed request or call is `read-failed`,
 *   never a 0 (P21). The one exception is the probe: courts(id) failing while phase() succeeds in the same bundle is a
 *   court KlerosLiquid does not have (`missingCourts`).
 * - The queue: delayedSetStakes(i) for every pending index (nextDelayedSetStake..lastDelayedSetStake, all accounts),
 *   kept where the account is this one, in queue order. Over MAX_QUEUE_SCAN pending items nothing is scanned and
 *   `queue.own` is absent (checkStake then predicts "unknown").
 * - Personal reads only: the zero address is refused (C12), as is anything that is not an address.
 *
 * Exports and the screens that use them (spec):
 * - readStaking, StakingReadResult: the stake form (05.4) and the Courts page cards and Unstake All (05.1, 05.2), read
 *   again after each setStake (D-33, core/staking-send.ts) and right before each send.
 * - MAX_QUEUE_SCAN: the bound above.
 */

/** The most pending queued set-stakes (all accounts) the read scans. */
export const MAX_QUEUE_SCAN = 2048n;

export type StakingReadResult =
  | { readonly ok: true; readonly read: StakingRead }
  | {
      readonly ok: false;
      /** `invalid-request`: not a court chain, not a personal address, or a court id setStake cannot carry;
       * `not-configured`: a contract or the read RPC is missing for the chain; `read-failed`: any request or call. */
      readonly error: "invalid-request" | "not-configured" | "read-failed";
      readonly cause?: unknown;
    };

const MAX_COURT_ID = (1n << 96n) - 1n;

/** KlerosLiquid's state for `account` at one block; `court` adds the court the form is for (it may be in neither list).
 * Never rejects. */
export async function readStaking(
  config: CourtConfig,
  chainId: unknown,
  account: unknown,
  court?: unknown,
): Promise<StakingReadResult> {
  if (
    typeof chainId !== "number" ||
    !isCourtChainId(chainId) ||
    typeof account !== "string" ||
    !isAddress(account, { strict: false }) ||
    isAddressEqual(account, zeroAddress) ||
    (court !== undefined && (typeof court !== "bigint" || court < 0n || court > MAX_COURT_ID))
  )
    return { ok: false, error: "invalid-request" };
  const owner = getAddress(account);
  let addresses: { klerosLiquid: Address; extraViews: Address; pinakion: Address };
  try {
    addresses = {
      klerosLiquid: contractAddress(config, chainId, "klerosLiquid"),
      extraViews: contractAddress(config, chainId, "klerosLiquidExtraViews"),
      pinakion: contractAddress(config, chainId, "pinakion"),
    };
    readClient(config, chainId);
  } catch (cause) {
    return { ok: false, error: "not-configured", cause };
  }
  try {
    return { ok: true, read: await read(config, chainId, owner, court, addresses) };
  } catch (cause) {
    return { ok: false, error: "read-failed", cause };
  }
}

async function read(
  config: CourtConfig,
  chainId: CourtChainId,
  account: Address,
  court: bigint | undefined,
  addresses: { klerosLiquid: Address; extraViews: Address; pinakion: Address },
): Promise<StakingRead> {
  const client = readClient(config, chainId);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const at = { blockNumber, multicallAddress: MULTICALL3[chainId] } as const;
  const kl = { address: addresses.klerosLiquid, abi: klerosLiquidAbi } as const;
  const views = { address: addresses.extraViews, abi: klerosLiquidExtraViewsAbi } as const;

  const [totals, probe] = await Promise.all([
    client.multicall({
      ...at,
      allowFailure: false,
      contracts: [
        { ...kl, functionName: "phase" },
        { ...kl, functionName: "MAX_STAKE_PATHS" },
        { ...kl, functionName: "nextDelayedSetStake" },
        { ...kl, functionName: "lastDelayedSetStake" },
        { ...kl, functionName: "getJuror", args: [account] },
        { ...kl, functionName: "jurors", args: [account] },
        { address: addresses.pinakion, abi: pinakionAbi, functionName: "balanceOf", args: [account] },
        { ...views, functionName: "getJuror", args: [account] },
      ],
    }),
    // The existence probe in a bundle of its own, courts(id) last: an id past the end may use up the gas its call
    // gets. One aggregate3 call (no chunking), so phase() succeeding means the request itself went through.
    court === undefined
      ? undefined
      : client.multicall({
          ...at,
          allowFailure: true,
          batchSize: 0,
          contracts: [
            { ...kl, functionName: "phase" },
            { ...kl, functionName: "courts", args: [court] },
          ],
        }),
  ]);
  const [phase, maxStakePaths, next, last, appliedIds, [appliedStaked, appliedLocked], balance, viewJuror] = totals;
  const [viewSlots, viewStaked, viewLocked] = viewJuror;
  if (probe !== undefined && probe[0].status !== "success") throw probe[0].error;
  const missingCourts = probe !== undefined && probe[1].status !== "success" && court !== undefined ? [court] : [];

  const pending = last >= next ? last - next + 1n : 0n;
  let own: QueuedStake[] | undefined = [];
  if (pending > MAX_QUEUE_SCAN) own = undefined;
  else if (pending > 0n) {
    const indexes = Array.from({ length: Number(pending) }, (_, offset) => next + BigInt(offset));
    const items = await client.multicall({
      ...at,
      allowFailure: false,
      contracts: indexes.map((index) => ({ ...kl, functionName: "delayedSetStakes", args: [index] }) as const),
    });
    own = items.flatMap(([itemAccount, itemCourt, value], offset) =>
      isAddressEqual(itemAccount, account) ? [{ index: indexes[offset] as bigint, court: itemCourt, value }] : [],
    );
  }

  const viewIds = [...new Set(viewSlots)].filter((id) => id !== 0n).map((id) => id - 1n);
  const courtIds = [
    ...new Set([
      ...appliedIds,
      ...viewIds,
      ...(court === undefined || missingCourts.length > 0 ? [] : [court]),
      ...(own ?? []).map((item) => item.court),
    ]),
  ];
  const perCourt =
    courtIds.length === 0
      ? []
      : await client.multicall({
          ...at,
          allowFailure: false,
          contracts: courtIds.flatMap(
            (id) =>
              [
                { ...kl, functionName: "courts", args: [id] },
                { ...kl, functionName: "stakeOf", args: [account, id] },
                { ...views, functionName: "stakeOf", args: [account, id] },
              ] as const,
          ),
        });
  const courts: StakingCourt[] = courtIds.map((id, index) => {
    const params = perCourt[3 * index] as readonly [bigint, boolean, bigint, bigint, bigint, bigint];
    return {
      court: id,
      minStake: params[2],
      applied: perCourt[3 * index + 1] as bigint,
      view: perCourt[3 * index + 2] as bigint,
    };
  });

  return {
    chainId,
    account,
    blockNumber,
    phase,
    maxStakePaths,
    balance,
    applied: { courtIds: appliedIds, stakedTokens: appliedStaked, lockedTokens: appliedLocked },
    view: { courtIds: viewIds, stakedTokens: viewStaked, lockedTokens: viewLocked },
    courts,
    missingCourts,
    queue: own === undefined ? { next, last } : { next, last, own },
  };
}
