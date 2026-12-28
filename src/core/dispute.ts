import {
  decodeFunctionResult,
  encodeFunctionData,
  isAddress,
  isAddressEqual,
  multicall3Abi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { gnosis, gnosisChiado, mainnet, sepolia } from "viem/chains";
import { klerosLiquidAbi } from "./abis.ts";
import type { CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import type { Subcourt } from "./courts.ts";

/**
 * A dispute, its rounds and its votes, read from KlerosLiquid (xKlerosLiquid on Gnosis) one eth_call per read
 * (disputes, getDispute, currentRuling, getVote, getVoteCounter), except an account's vote slots, which are read in
 * Multicall3 bundles at one block (D-15); and the period deadline and Pass Period rule computed from them, as pure
 * functions. No event-log reads. Amounts are wei, times are seconds (bigint) except where a name says ms; the period is
 * a number (the previous app compares strings). `at.blockNumber` reads at that block (core/vote-state.ts reads a
 * dispute, its rounds, its court and the slots at one block); absent = latest.
 */

/** KlerosLiquid.Period (KlerosLiquid.sol:37-43), the number disputes(id).period decodes to. */
export const Period = { evidence: 0, commit: 1, vote: 2, appeal: 3, execution: 4 } as const;

/** KlerosLiquid.disputes(id): the public getter, dynamic arrays left out (KlerosLiquid.sol:78-97, :177). */
export interface Dispute {
  /** The court the dispute is in now; an appeal can move it to the parent court (KlerosLiquid.sol:733-734). */
  readonly subcourtID: bigint;
  readonly arbitrated: Address;
  /** The highest choice a vote may carry (castVote: choice <= numberOfChoices; 0 = refuse to arbitrate), not a
   * count of options: Reality disputes carry huge values. */
  readonly numberOfChoices: bigint;
  /** Period.evidence .. Period.execution. */
  readonly period: number;
  /** Seconds: block time of the last period change (creation and appeal included). */
  readonly lastPeriodChange: bigint;
  /** Current-round slots drawn so far. Drawing is complete when it equals the current round's votesLengths entry;
   * the dispute cannot leave the evidence period before that (KlerosLiquid.sol:420). */
  readonly drawsInRound: bigint;
  readonly commitsInRound: bigint;
  /** executeRuling done; only possible in the execution period (KlerosLiquid.sol:679-682). */
  readonly ruled: boolean;
}

/** KlerosLiquid.getDispute(id): one entry per round in round order; appeal 0 is the first round, the last entry the
 * current round (KlerosLiquid.sol:1028-1044). */
export interface DisputeRounds {
  /** Slots (seats) per round, fixed when the round opens. */
  readonly votesLengths: readonly bigint[];
  /** PNK wei locked per drawn slot. */
  readonly tokensAtStakePerJuror: readonly bigint[];
  /** Native-coin wei paid for the round's jurors. */
  readonly totalFeesForJurors: readonly bigint[];
  /** Votes cast or revealed (castVote). */
  readonly votesInEachRound: readonly bigint[];
  /** Decoded with the rest of the one call, as is the next field. */
  readonly repartitionsInEachRound: readonly bigint[];
  readonly penaltiesInEachRound: readonly bigint[];
}

/** KlerosLiquid.getVote(id, appeal, voteID) (KlerosLiquid.sol:981-992). */
export interface Vote {
  /** The drawn juror, checksummed; the zero address while the slot is not drawn yet. */
  readonly account: Address;
  /** bytes32; zero until castCommit (hidden-votes courts only). */
  readonly commit: Hex;
  /** Meaningful only when voted. 0n is refuse to arbitrate and is falsy, unlike the previous app's string "0", which
   * its `vote.voted && vote.choice` relies on: compare with `voted`, not truthiness. */
  readonly choice: bigint;
  readonly voted: boolean;
}

/** One slot an account holds: its round (appeal) and vote ID, with the vote as read. */
export interface VoteSlot extends Vote {
  readonly appeal: bigint;
  readonly voteID: bigint;
}

/** KlerosLiquid.getVoteCounter(id, appeal) (KlerosLiquid.sol:1004-1015). */
export interface VoteCounter {
  /** Tied rounds keep the first choice that reached the tied count. */
  readonly winningChoice: bigint;
  /** counts[choice] for choice 0 .. numberOfChoices. */
  readonly counts: readonly bigint[];
  readonly tied: boolean;
}

/** KlerosLiquid.disputes(id). For an id without a dispute it rejects on Ethereum and is all zeros on Gnosis: only
 * holdsDispute and disputeExists tell that a dispute does not exist. */
export async function readDispute(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  at: { readonly blockNumber?: bigint } = {},
): Promise<Dispute> {
  const [subcourtID, arbitrated, numberOfChoices, period, lastPeriodChange, drawsInRound, commitsInRound, ruled] =
    await readClient(config, chainId).readContract({
      address: contractAddress(config, chainId, "klerosLiquid"),
      abi: klerosLiquidAbi,
      functionName: "disputes",
      args: [disputeId],
      blockNumber: at.blockNumber,
    });
  return { subcourtID, arbitrated, numberOfChoices, period, lastPeriodChange, drawsInRound, commitsInRound, ruled };
}

/**
 * What disputes(id) does for an id without a dispute: KlerosLiquid's array fails the call (KlerosLiquid.sol:177),
 * xKlerosLiquid's mapping gives zeros (xKlerosLiquid.sol:1171). A chain whose contract has not been checked is left
 * out, and no dispute is ever called missing there.
 */
const MISSING_DISPUTE: Readonly<Partial<Record<CourtChainId, "fails" | "zeros">>> = { 1: "fails", 100: "zeros" };

/**
 * Whether an answer of disputes(id) holds a dispute: each one has its creator's address in `arbitrated`. Without it,
 * the dispute is missing where the contract gives zeros for one; on any other chain the answer is wrong, and this
 * throws.
 */
export function holdsDispute(chainId: CourtChainId, { arbitrated }: Pick<Dispute, "arbitrated">): boolean {
  if (!isAddressEqual(arbitrated, zeroAddress)) return true;
  if (MISSING_DISPUTE[chainId] === "zeros") return false;
  throw new Error(`Chain ${chainId} answered an empty dispute`);
}

/**
 * Whether the dispute exists at a block. Both answers are read from the chain; anything that proves neither rejects, as
 * does a chain missing from MISSING_DISPUTE.
 *
 * Where the call fails for a missing id, it could also have failed in an outage. So disputes(0) and disputes(id) go out
 * in one Multicall3 call, and the id is missing when dispute 0 reads and the id fails in the same answer. Dispute 0
 * goes first, because a read past the array's end uses up the gas it is given. This reads aggregate3's own success
 * flags: viem's multicall also gives `failure` for a call that succeeded with data it cannot decode.
 */
export async function disputeExists(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  at: { readonly blockNumber: bigint },
): Promise<boolean> {
  const missing = MISSING_DISPUTE[chainId];
  if (missing === undefined) throw new Error(`Not known how chain ${chainId} answers a missing dispute`);
  if (missing === "zeros") return holdsDispute(chainId, await readDispute(config, chainId, disputeId, at));

  const target = contractAddress(config, chainId, "klerosLiquid");
  const disputes = { abi: klerosLiquidAbi, functionName: "disputes" } as const;
  const call = (id: bigint) => ({
    target,
    allowFailure: true,
    callData: encodeFunctionData({ ...disputes, args: [id] }),
  });
  const holds = (returnData: Hex) => {
    const [, arbitrated] = decodeFunctionResult({ ...disputes, data: returnData });
    return holdsDispute(chainId, { arbitrated });
  };
  const [first, asked, extra] = await readClient(config, chainId).readContract({
    address: MULTICALL3[chainId],
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [[call(0n), call(disputeId)]],
    blockNumber: at.blockNumber,
  });
  if (!first?.success || !holds(first.returnData) || asked === undefined || extra !== undefined)
    throw new Error(`Could not tell whether dispute ${disputeId} exists on chain ${chainId}`);
  return asked.success && holds(asked.returnData);
}

/** KlerosLiquid.getDispute(id). */
export async function readDisputeRounds(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  at: { readonly blockNumber?: bigint } = {},
): Promise<DisputeRounds> {
  const [
    votesLengths,
    tokensAtStakePerJuror,
    totalFeesForJurors,
    votesInEachRound,
    repartitionsInEachRound,
    penaltiesInEachRound,
  ] = await readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquid"),
    abi: klerosLiquidAbi,
    functionName: "getDispute",
    args: [disputeId],
    blockNumber: at.blockNumber,
  });
  return {
    votesLengths,
    tokensAtStakePerJuror,
    totalFeesForJurors,
    votesInEachRound,
    repartitionsInEachRound,
    penaltiesInEachRound,
  };
}

/** KlerosLiquid.currentRuling(id): the last round's winning choice, 0 when it is tied (KlerosLiquid.sol:840-844).
 * 0n is falsy; the previous app's string "0" is not. */
export async function readCurrentRuling(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  at: { readonly blockNumber?: bigint } = {},
): Promise<bigint> {
  return readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquid"),
    abi: klerosLiquidAbi,
    functionName: "currentRuling",
    args: [disputeId],
    blockNumber: at.blockNumber,
  });
}

/** KlerosLiquid.getVote(id, appeal, voteID). */
export async function readVote(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  appeal: bigint,
  voteID: bigint,
): Promise<Vote> {
  const [account, commit, choice, voted] = await readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquid"),
    abi: klerosLiquidAbi,
    functionName: "getVote",
    args: [disputeId, appeal, voteID],
  });
  return { account, commit, choice, voted };
}

/** D-15: Multicall3 per court chain, from viem's chain definitions (the read client carries no chain). */
export const MULTICALL3: Readonly<Record<CourtChainId, Address>> = {
  1: mainnet.contracts.multicall3.address,
  100: gnosis.contracts.multicall3.address,
  10200: gnosisChiado.contracts.multicall3.address,
  11155111: sepolia.contracts.multicall3.address,
};

/**
 * S-A5 / D-15: every slot `account` holds in the dispute, read from the chain: getVote(id, appeal, voteID) for every
 * slot of the chosen rounds, kept where the slot's account is `account` (any letter case). `votesLengths` is
 * readDisputeRounds' list; `"current"` reads its last round only (the vote panel), `"all"` every round (PNK Locked).
 *
 * - Cost: the getVote reads go out in Multicall3 aggregate3 bundles (viem multicall, its default chunk of 1024 bytes
 *   of calldata = 10 getVote reads per eth_call), every chunk at one block: `at.blockNumber`, else one eth_blockNumber
 *   first. votesLengths[last] reads for "current", the sum of votesLengths for "all"; every re-read costs the same.
 * - All or nothing: any failed getVote or chunk rejects the whole read. A shorter list is never returned (S-A5: every
 *   slot or none).
 * - Complete only once drawing is: in the evidence period a current-round slot past disputes(id).drawsInRound
 *   still holds the zero address. Once the dispute has left the evidence period every slot is drawn
 *   (KlerosLiquid.sol:420).
 * - The zero address (the account without a wallet, 02.9) is what undrawn slots hold, so it never matches: it gets []
 *   with no read.
 * Rows come in round order, then vote ID order.
 */
export async function readAccountVoteSlots(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  account: Address,
  votesLengths: readonly bigint[],
  rounds: "current" | "all",
  at: { readonly blockNumber?: bigint } = {},
): Promise<VoteSlot[]> {
  if (!isAddress(account, { strict: false })) throw new Error(`Not an address: ${account}`);
  if (isAddressEqual(account, zeroAddress)) return [];
  const first = rounds === "current" ? votesLengths.length - 1 : 0;
  const slots: { appeal: bigint; voteID: bigint }[] = [];
  votesLengths.forEach((count, round) => {
    if (round < first) return;
    for (let voteID = 0n; voteID < count; voteID++) slots.push({ appeal: BigInt(round), voteID });
  });
  const votes = await readSlotVotes(config, chainId, disputeId, slots, at);
  return votes.filter((slot) => isAddressEqual(slot.account, account));
}

/**
 * getVote of each listed slot, in list order, in Multicall3 bundles at one block (`at.blockNumber`, else the latest
 * block number read first, uncached). Any failed read or chunk rejects the whole read. Used by readAccountVoteSlots,
 * core/vote.ts's seat re-reads after a commit or vote is sent (the done check), core/decision.ts's seat tally and
 * core/notifications.ts's draw checks.
 */
export async function readSlotVotes(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  slots: readonly { readonly appeal: bigint; readonly voteID: bigint }[],
  at: { readonly blockNumber?: bigint } = {},
): Promise<VoteSlot[]> {
  if (slots.length === 0) return [];
  const client = readClient(config, chainId);
  const address = contractAddress(config, chainId, "klerosLiquid");
  const blockNumber = at.blockNumber ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const results = await client.multicall({
    contracts: slots.map(
      ({ appeal, voteID }) =>
        ({ address, abi: klerosLiquidAbi, functionName: "getVote", args: [disputeId, appeal, voteID] }) as const,
    ),
    allowFailure: false,
    blockNumber,
    multicallAddress: MULTICALL3[chainId],
  });
  return results.map(([account, commit, choice, voted], index) => {
    const { appeal, voteID } = slots[index] as { appeal: bigint; voteID: bigint };
    return { appeal, voteID, account, commit, choice, voted };
  });
}

/** getVoteCounter allocates numberOfChoices + 1 counts and reverts for huge values, so above this it is not called. */
const MAX_TALLYABLE_CHOICES = 512n;

/** A round's tally is final once it is an earlier round or the dispute reached the appeal period. */
export function isRoundTallyFinal(appeal: bigint, currentRound: bigint, period: number): boolean {
  return appeal < currentRound || period >= Period.appeal;
}

/**
 * KlerosLiquid.getVoteCounter(id, appeal), only where the previous app calls it: the round's tally is final and
 * numberOfChoices <= 512. Otherwise undefined with no call sent. `currentRound` = votesLengths length − 1.
 */
export async function readVoteCounter(
  config: CourtConfig,
  chainId: CourtChainId,
  disputeId: bigint,
  appeal: bigint,
  dispute: Pick<Dispute, "numberOfChoices" | "period">,
  currentRound: bigint,
  at: { readonly blockNumber?: bigint } = {},
): Promise<VoteCounter | undefined> {
  if (dispute.numberOfChoices > MAX_TALLYABLE_CHOICES) return undefined;
  if (!isRoundTallyFinal(appeal, currentRound, dispute.period)) return undefined;
  const [winningChoice, counts, tied] = await readClient(config, chainId).readContract({
    address: contractAddress(config, chainId, "klerosLiquid"),
    abi: klerosLiquidAbi,
    functionName: "getVoteCounter",
    args: [disputeId, appeal],
    blockNumber: at.blockNumber,
  });
  return { winningChoice, counts, tied };
}

/** Seconds after the period's end before Pass Period shows (see showPassPeriod). */
const MANUAL_PASS_DELAY = 3600;

/**
 * When the current period ends, in ms since the epoch: (lastPeriodChange + timesPerPeriod[period]) × 1000, added as the
 * previous app adds them, in floating point. null in the execution period, which has no length.
 */
export function periodDeadline(
  dispute: Pick<Dispute, "period" | "lastPeriodChange">,
  timesPerPeriod: Subcourt["timesPerPeriod"],
): number | null {
  const length = timesPerPeriod[dispute.period];
  if (dispute.period >= Period.execution || length === undefined) return null;
  return (Number(dispute.lastPeriodChange) + Number(length)) * 1000;
}

/**
 * The previous app's showPassPeriod: in periods 0-3, true once `floor(nowMs / 1000) − lastPeriodChange >
 * timesPerPeriod[period] + 3600` (Pass Period, strictly more than an hour after the deadline); in the execution period
 * always true (Execute Ruling); false once ruled.
 */
export function showPassPeriod(
  dispute: Pick<Dispute, "period" | "lastPeriodChange" | "ruled">,
  timesPerPeriod: Subcourt["timesPerPeriod"],
  nowMs: number,
): boolean {
  if (dispute.ruled) return false;
  const length = timesPerPeriod[dispute.period];
  if (dispute.period >= Period.execution || length === undefined) return true;
  return Math.trunc(nowMs / 1000) - Number(dispute.lastPeriodChange) > Number(length) + MANUAL_PASS_DELAY;
}
