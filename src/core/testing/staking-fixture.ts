import { toEventSelector, type Hex } from "viem";
import type { QueuedStake, StakingCourt, StakingRead } from "../staking.ts";
import { addresses, calldata, word, words, type Answer, type Word } from "./rpc-fixture.ts";

// Test support only (no app code imports it): a juror's staking state as readStaking reads it, answered word by word
// from the contract source (never encoded with the ABIs under test), and StakingRead values for the pure rules.

export const E18 = 10n ** 18n;
/** A made-up juror and another account. */
export const JUROR = "0x00000000000000000000000000000000000a11ce";
export const OTHER = "0x00000000000000000000000000000000000b0b00";

export interface StakingSpec {
  readonly chainId: 1 | 100;
  account: Hex;
  phase: number;
  maxStakePaths: bigint;
  next: bigint;
  last: bigint;
  /** KlerosLiquid.getJuror as returned, with each court's applied stake (KlerosLiquid.stakeOf). */
  applied: [court: bigint, stake: bigint][];
  appliedLocked: bigint;
  /** ExtraViews.getJuror slots (court + 1, 0 = empty) and totals; stakeOf per court. */
  viewSlots: bigint[];
  viewStaked: bigint;
  viewLocked: bigint;
  viewStakes: [court: bigint, stake: bigint][];
  balance: bigint;
  /** minStake per existing court; a court not listed does not exist (courts(id) has no answer). */
  minStakes: [court: bigint, minStake: bigint][];
  /** delayedSetStakes(index) for next..last. */
  queue: [index: bigint, account: Hex, court: bigint, value: bigint][];
}

/** The answers readStaking needs for `spec`, at any block. */
export function stakingAnswers(spec: StakingSpec): Answer[] {
  const { chainId } = spec;
  const kl = addresses[chainId].klerosLiquid;
  const views = addresses[chainId].klerosLiquidExtraViews;
  const token = addresses[chainId].pinakion;
  const staked = spec.applied.reduce((sum, [, stake]) => sum + stake, 0n);
  const list: Answer[] = [
    { chainId, to: kl, data: calldata("phase()"), result: words(spec.phase) },
    { chainId, to: kl, data: calldata("MAX_STAKE_PATHS()"), result: words(spec.maxStakePaths) },
    { chainId, to: kl, data: calldata("nextDelayedSetStake()"), result: words(spec.next) },
    { chainId, to: kl, data: calldata("lastDelayedSetStake()"), result: words(spec.last) },
    {
      chainId,
      to: kl,
      data: calldata("getJuror(address)", spec.account),
      result: words(0x20, spec.applied.length, ...spec.applied.map(([court]) => court)),
    },
    { chainId, to: kl, data: calldata("jurors(address)", spec.account), result: words(staked, spec.appliedLocked) },
    { chainId, to: token, data: calldata("balanceOf(address)", spec.account), result: words(spec.balance) },
    {
      chainId,
      to: views,
      data: calldata("getJuror(address)", spec.account),
      // (uint96[] subcourtIDs, uint stakedTokens, uint lockedTokens, uint[] subcourtStakes): head of 4 words, then
      // the first array at 0x80, the second after it.
      result: words(
        0x80,
        spec.viewStaked,
        spec.viewLocked,
        0x80 + 32 * (1 + spec.viewSlots.length),
        spec.viewSlots.length,
        ...spec.viewSlots,
        spec.viewSlots.length,
        ...spec.viewSlots.map(() => 0n),
      ),
    },
  ];
  for (const [court, minStake] of spec.minStakes) {
    list.push({
      chainId,
      to: kl,
      data: calldata("courts(uint256)", court),
      result: words(0, false, minStake, 0, 0, 0),
    });
    const applied = spec.applied.find(([id]) => id === court)?.[1] ?? 0n;
    const view = spec.viewStakes.find(([id]) => id === court)?.[1] ?? 0n;
    list.push({
      chainId,
      to: kl,
      data: calldata("stakeOf(address,uint96)", spec.account, court),
      result: words(applied),
    });
    list.push({
      chainId,
      to: views,
      data: calldata("stakeOf(address,uint96)", spec.account, court),
      result: words(view),
    });
  }
  for (const [index, account, court, value] of spec.queue)
    list.push({
      chainId,
      to: kl,
      data: calldata("delayedSetStakes(uint256)", index),
      result: words(account, court, value),
    });
  return list;
}

/** A chain the tests change between reads: edit `spec` and call refresh(); `extra` answers are kept. */
export function stakingChain(spec: StakingSpec) {
  const answers: Answer[] = [];
  const extra: Answer[] = [];
  const refresh = () => {
    answers.length = 0;
    answers.push(...extra, ...stakingAnswers(spec));
  };
  refresh();
  const add = (...more: Answer[]) => {
    extra.push(...more);
    refresh();
  };
  return { spec, answers, refresh, add };
}

/** A spec with the given applied courts (each also in the ExtraViews list with the same stake), no queue. */
export function stakingSpec(
  chainId: 1 | 100,
  applied: [bigint, bigint][],
  options: { phase?: number; balance?: bigint; minStake?: bigint; courts?: bigint[] } = {},
): StakingSpec {
  const staked = applied.reduce((sum, [, stake]) => sum + stake, 0n);
  const minStake = options.minStake ?? 1000n * E18;
  const courts = [...new Set([...applied.map(([court]) => court), ...(options.courts ?? [])])];
  return {
    chainId,
    account: JUROR,
    phase: options.phase ?? 0,
    maxStakePaths: 4n,
    next: 1091n,
    last: 1090n,
    applied,
    appliedLocked: 0n,
    viewSlots: [...applied.map(([court]) => court + 1n), ...Array(4 - applied.length).fill(0n)],
    viewStaked: staked,
    viewLocked: 0n,
    viewStakes: applied,
    balance: options.balance ?? staked + 100_000n * E18,
    minStakes: courts.map((court) => [court, minStake]),
    queue: [],
  };
}

/** KlerosLiquid's StakeSet(address indexed, uint256, uint128, uint256) log, written from the event's source. */
export function stakeSetLog(
  address: string,
  account: Hex,
  court: bigint,
  stake: bigint,
  total: bigint,
): { address: string; topics: Hex[]; data: Hex } {
  return {
    address,
    topics: [toEventSelector("StakeSet(address,uint256,uint128,uint256)"), `0x${word(account)}`],
    data: words(court, stake, total),
  };
}

/** setStake(uint96 _subcourtID, uint128 _stake) calldata, word by word. */
export const setStakeData = (court: Word, value: Word): Hex => calldata("setStake(uint96,uint128)", court, value);

/** A StakingRead for the pure rules: applied courts and stakes, this account's pending items, minStake per court. */
export function stakingRead(spec: {
  phase?: number;
  balance: bigint;
  applied: [bigint, bigint][];
  own?: [bigint, bigint, bigint][] | undefined;
  /** ExtraViews per court; default = the applied stakes. */
  view?: [bigint, bigint][];
  viewStaked?: bigint;
  minStakes?: [bigint, bigint][];
  minStake?: bigint;
  /** Courts read besides the applied, view and pending ones. */
  courts?: bigint[];
  missing?: bigint[];
  maxStakePaths?: bigint;
}): StakingRead {
  const view = spec.view ?? spec.applied;
  const own: QueuedStake[] | undefined =
    spec.own === undefined && "own" in spec
      ? undefined
      : (spec.own ?? []).map(([index, court, value]) => ({ index, court, value }));
  const ids = [
    ...new Set([
      ...spec.applied.map(([court]) => court),
      ...view.map(([court]) => court),
      ...(own ?? []).map((item) => item.court),
      ...(spec.courts ?? []),
    ]),
  ];
  const courts: StakingCourt[] = ids.map((court) => ({
    court,
    minStake: spec.minStakes?.find(([id]) => id === court)?.[1] ?? spec.minStake ?? 1000n * E18,
    applied: spec.applied.find(([id]) => id === court)?.[1] ?? 0n,
    view: view.find(([id]) => id === court)?.[1] ?? 0n,
  }));
  const staked = spec.applied.reduce((sum, [, stake]) => sum + stake, 0n);
  return {
    chainId: 1,
    account: JUROR,
    blockNumber: 0x100n,
    phase: spec.phase ?? 0,
    maxStakePaths: spec.maxStakePaths ?? 4n,
    balance: spec.balance,
    applied: { courtIds: spec.applied.map(([court]) => court), stakedTokens: staked, lockedTokens: 0n },
    view: {
      courtIds: view.filter(([, stake]) => stake > 0n).map(([court]) => court),
      stakedTokens: spec.viewStaked ?? view.reduce((sum, [, stake]) => sum + stake, 0n),
      lockedTokens: 0n,
    },
    courts,
    missingCourts: spec.missing ?? [],
    queue: own === undefined ? { next: 1n, last: 5000n } : { next: 1091n, last: 1090n + BigInt(own.length), own },
  };
}
