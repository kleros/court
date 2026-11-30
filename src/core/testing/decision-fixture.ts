import type { Hex } from "viem";
import { addresses, calldata, words, type Answer, type Word } from "./rpc-fixture.ts";

// Test support only (no app code imports it): KlerosLiquid answers for the decision facts and the period sends,
// written word by word from the contract source (KlerosLiquid.sol), never with the ABI under test.

const ZERO_COMMIT = `0x${"00".repeat(32)}` as Hex;
/** The arbitrable every fixture dispute names (made up). */
export const ARBITRABLE = "0x00000000000000000000000000000000000ab1e0";
/** The drawn juror of every fixture seat (made up). */
export const JUROR = "0x00000000000000000000000000000000000a11ce";

export interface DisputeSpec {
  readonly chainId: 1 | 100;
  readonly disputeId: bigint;
  subcourtID: bigint;
  numberOfChoices: bigint;
  period: number;
  lastPeriodChange: bigint;
  drawsInRound: bigint;
  commitsInRound: bigint;
  ruled: boolean;
}

/** disputes(uint256): the public getter without the struct's arrays, 8 static words: uint96 subcourtID, address
 * arbitrated, uint numberOfChoices, uint8 period, uint lastPeriodChange, uint drawsInRound, uint commitsInRound,
 * bool ruled (KlerosLiquid.sol:78-97). `block`: answers only an eth_call at that block. */
export function disputesAnswer(spec: DisputeSpec, block?: bigint): Answer {
  return {
    chainId: spec.chainId,
    to: addresses[spec.chainId].klerosLiquid,
    data: calldata("disputes(uint256)", spec.disputeId),
    result: words(
      spec.subcourtID,
      ARBITRABLE,
      spec.numberOfChoices,
      spec.period,
      spec.lastPeriodChange,
      spec.drawsInRound,
      spec.commitsInRound,
      spec.ruled,
    ),
    ...(block === undefined ? {} : { block }),
  };
}

/** getSubcourt(uint96): (uint[] children, uint[4] timesPerPeriod): the head is the children offset and the 4 inline
 * words, so the offset is 5 * 32. */
export function subcourtAnswer(
  chainId: 1 | 100,
  court: bigint,
  timesPerPeriod: readonly [Word, Word, Word, Word],
): Answer {
  return {
    chainId,
    to: addresses[chainId].klerosLiquid,
    data: calldata("getSubcourt(uint96)", court),
    result: words(0xa0, ...timesPerPeriod, 0),
  };
}

/** getVoteCounter(uint256,uint256): (uint winningChoice, uint[] counts, bool tied); the array starts after the 3 head
 * words, at 0x60. */
export function voteCounterAnswer(
  chainId: 1 | 100,
  disputeId: bigint,
  appeal: bigint,
  winningChoice: bigint,
  counts: readonly bigint[],
  tied: boolean,
): Answer {
  return {
    chainId,
    to: addresses[chainId].klerosLiquid,
    data: calldata("getVoteCounter(uint256,uint256)", disputeId, appeal),
    result: words(winningChoice, 0x60, tied, counts.length, ...counts),
  };
}

export interface SeatSpec {
  readonly choice: bigint;
  readonly voted: boolean;
}

/** getVote(uint256,uint256,uint256) of each seat 0..n − 1 of round `appeal`: (address account, bytes32 commit,
 * uint choice, bool voted). */
export function seatAnswers(chainId: 1 | 100, disputeId: bigint, appeal: bigint, seats: readonly SeatSpec[]): Answer[] {
  return seats.map((seat, voteID) => ({
    chainId,
    to: addresses[chainId].klerosLiquid,
    data: calldata("getVote(uint256,uint256,uint256)", disputeId, appeal, voteID),
    result: words(JUROR, ZERO_COMMIT, seat.choice, seat.voted),
  }));
}

/** passPeriod(uint256 _disputeID) and executeRuling(uint256 _disputeID) (KlerosLiquid.sol:413, :679). */
export const passPeriodData = (disputeId: bigint): Hex => calldata("passPeriod(uint256)", disputeId);
export const executeRulingData = (disputeId: bigint): Hex => calldata("executeRuling(uint256)", disputeId);
