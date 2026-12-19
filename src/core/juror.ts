import type { Address } from "viem";
import { klerosLiquidAbi, klerosLiquidExtraViewsAbi, pinakionAbi, xPinakionAbi } from "./abis.ts";
import type { CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { MULTICALL3 } from "./dispute.ts";

/**
 * A juror's courts, stakes, locked tokens and PNK balances. Amounts are wei (bigint). The previous app reads with
 * 0x000…0 when no wallet is connected (02.9); callers pass that address the same way.
 */

export interface Juror {
  /** Courts the juror is staked in, queued set-stakes included: KlerosLiquidExtraViews.getJuror(account)
   * .subcourtIDs de-duplicated, 0 (empty slot) dropped, 1 subtracted, in slot order. */
  readonly courtIds: readonly bigint[];
  /** getJuror(account).stakedTokens: total staked over all courts, queued set-stakes included. */
  readonly stakedTokens: bigint;
  /** getJuror(account).lockedTokens. */
  readonly lockedTokens: bigint;
}

/** ExtraViews.getJuror's court slots as court ids: duplicates and empty slots (0) dropped, 1 subtracted, in slot
 * order. */
const viewCourtIds = (slots: readonly bigint[]) => [...new Set(slots)].filter((id) => id !== 0n).map((id) => id - 1n);

/** KlerosLiquidExtraViews.getJuror(account). Its subcourtStakes output is not used: stakes are read with stakeOf per
 * court. */
export async function readJuror(config: CourtConfig, chainId: CourtChainId, account: Address): Promise<Juror> {
  const [subcourtIDs, stakedTokens, lockedTokens] = await readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquidExtraViews"),
    abi: klerosLiquidExtraViewsAbi,
    functionName: "getJuror",
    args: [account],
  });
  return { courtIds: viewCourtIds(subcourtIDs), stakedTokens, lockedTokens };
}

/** The Courts page's juror: its courts and totals, at one block. */
export interface JurorCourts {
  /**
   * Every court the juror has a stake in now or after the queue runs: ExtraViews.getJuror's courts as readJuror gives
   * them (queued set-stakes included), then the courts of KlerosLiquid.getJuror (the applied list, whose ids are
   * stored as they are, 0 = General Court) not among them, in slot order. A court the juror's queued exit leaves is
   * only in the applied list, so it stays listed while its stake still applies.
   */
  readonly courtIds: readonly bigint[];
  /** ExtraViews.getJuror(account).stakedTokens: total staked, queued set-stakes included. */
  readonly stakedTokens: bigint;
  /** KlerosLiquid.jurors(account).stakedTokens: the total the contract applies now. */
  readonly appliedStakedTokens: bigint;
  /** ExtraViews.getJuror(account).lockedTokens. */
  readonly lockedTokens: bigint;
}

/**
 * Both court lists and both totals in one Multicall3 aggregate3 call, so all of them come from the same block: a court
 * moving from one list to the other between two reads is neither lost nor listed twice. Any failed call rejects the
 * whole read.
 */
export async function readJurorCourts(
  config: CourtConfig,
  chainId: CourtChainId,
  account: Address,
): Promise<JurorCourts> {
  const kl = { address: contractAddress(config, chainId, "klerosLiquid"), abi: klerosLiquidAbi } as const;
  const [[slots, stakedTokens, lockedTokens], appliedIds, [appliedStakedTokens]] = await readClient(
    config,
    chainId,
  ).multicall({
    multicallAddress: MULTICALL3[chainId],
    allowFailure: false,
    batchSize: 0,
    contracts: [
      {
        address: contractAddress(config, chainId, "klerosLiquidExtraViews"),
        abi: klerosLiquidExtraViewsAbi,
        functionName: "getJuror",
        args: [account],
      },
      { ...kl, functionName: "getJuror", args: [account] },
      { ...kl, functionName: "jurors", args: [account] },
    ],
  });
  return {
    courtIds: [...new Set([...viewCourtIds(slots), ...appliedIds])],
    stakedTokens,
    appliedStakedTokens,
    lockedTokens,
  };
}

/** KlerosLiquidExtraViews.stakeOf(account, courtId): the court stake with queued set-stakes applied. */
export async function readCourtStake(
  config: CourtConfig,
  chainId: CourtChainId,
  account: Address,
  courtId: bigint,
): Promise<bigint> {
  return readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquidExtraViews"),
    abi: klerosLiquidExtraViewsAbi,
    functionName: "stakeOf",
    args: [account, courtId],
  });
}

/** One court card's stake: what it shows, what the contract applies, and whether staking is open, at one block. */
export interface CourtCardStake {
  /** KlerosLiquidExtraViews.stakeOf(account, court): the stake with queued set-stakes applied; the card shows it. */
  readonly view: bigint;
  /** KlerosLiquid.stakeOf(account, court): the applied stake, the one the contract checks now. */
  readonly applied: bigint;
  /** KlerosLiquid.phase(): 0 staking, 1 generating, 2 drawing. */
  readonly phase: number;
}

/**
 * The card's three values in one Multicall3 aggregate3 call, so all three come from the same block: the stakes are
 * compared with each other and with the phase. Any failed call rejects the whole read, never a 0, because an applied
 * 0 read by mistake would say unstaking changes nothing.
 */
export async function readCourtCardStake(
  config: CourtConfig,
  chainId: CourtChainId,
  account: Address,
  courtId: bigint,
): Promise<CourtCardStake> {
  const kl = { address: contractAddress(config, chainId, "klerosLiquid"), abi: klerosLiquidAbi } as const;
  const [view, applied, phase] = await readClient(config, chainId).multicall({
    multicallAddress: MULTICALL3[chainId],
    allowFailure: false,
    batchSize: 0,
    contracts: [
      {
        address: contractAddress(config, chainId, "klerosLiquidExtraViews"),
        abi: klerosLiquidExtraViewsAbi,
        functionName: "stakeOf",
        args: [account, courtId],
      },
      { ...kl, functionName: "stakeOf", args: [account, courtId] },
      { ...kl, functionName: "phase" },
    ],
  });
  return { view, applied, phase };
}

/** KlerosLiquid.MAX_STAKE_PATHS(): how many courts a juror can stake in directly (4 in both deployed sources). */
export async function readMaxStakePaths(config: CourtConfig, chainId: CourtChainId): Promise<bigint> {
  return readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquid"),
    abi: klerosLiquidAbi,
    functionName: "MAX_STAKE_PATHS",
  });
}

/** balanceOf(account) on the chain's Pinakion: PNK on Ethereum and Sepolia, stPNK on Gnosis and Chiado. */
export async function readPnkBalance(config: CourtConfig, chainId: CourtChainId, account: Address): Promise<bigint> {
  return readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "pinakion"),
    abi: pinakionAbi,
    functionName: "balanceOf",
    args: [account],
  });
}

/** The only side chain: Gnosis, paired with Mainnet. */
export const SIDE_CHAIN_ID = 100;

/** xPNK balanceOf(account) on Gnosis (REACT_APP_RAW_PINAKION_XDAI_ADDRESS). */
export async function readXPnkBalance(config: CourtConfig, account: Address): Promise<bigint> {
  return readClient(config, SIDE_CHAIN_ID).readContract({
    address: contractAddress(config, SIDE_CHAIN_ID, "rawPinakion"),
    abi: xPinakionAbi,
    functionName: "balanceOf",
    args: [account],
  });
}

export interface SideChainTokenStats {
  /** stPNK balance. */
  readonly balance: bigint;
  /** KlerosLiquid.jurors(account).stakedTokens: applied stakes only. */
  readonly staked: bigint;
  /** KlerosLiquidExtraViews.getJuror(account).lockedTokens. */
  readonly locked: bigint;
  /** getJuror(account).stakedTokens − staked; present only when not 0. Negative for a queued unstake. */
  readonly pendingStake?: bigint;
  /** max(0, min(balance − locked, balance − staked)). */
  readonly available: bigint;
}

/**
 * The side-chain token stats on Gnosis. The previous app reads the balance through WrappedPinakion.balanceOf at
 * REACT_APP_PINAKION_XDAI_ADDRESS: the same address and the same balanceOf(address) call as readPnkBalance on chain
 * 100.
 */
export async function readSideChainTokenStats(config: CourtConfig, account: Address): Promise<SideChainTokenStats> {
  const client = readClient(config, SIDE_CHAIN_ID);
  // Every address before any read starts, in the previous app's order: a missing one rejects this call alone, with no
  // read in flight and nothing left unhandled.
  const pinakion = contractAddress(config, SIDE_CHAIN_ID, "pinakion");
  const klerosLiquidExtraViews = contractAddress(config, SIDE_CHAIN_ID, "klerosLiquidExtraViews");
  const klerosLiquid = contractAddress(config, SIDE_CHAIN_ID, "klerosLiquid");
  const [balance, [staked], [, stakedPlusPending, locked]] = await Promise.all([
    client.readContract({ address: pinakion, abi: pinakionAbi, functionName: "balanceOf", args: [account] }),
    client.readContract({ address: klerosLiquid, abi: klerosLiquidAbi, functionName: "jurors", args: [account] }),
    client.readContract({
      address: klerosLiquidExtraViews,
      abi: klerosLiquidExtraViewsAbi,
      functionName: "getJuror",
      args: [account],
    }),
  ]);
  const pendingStake = stakedPlusPending - staked;
  const fromLocked = balance - locked;
  const fromStaked = balance - staked;
  const available = fromLocked < fromStaked ? fromLocked : fromStaked;
  return {
    balance,
    staked,
    ...(pendingStake === 0n ? { locked } : { pendingStake, locked }),
    available: available < 0n ? 0n : available,
  };
}
