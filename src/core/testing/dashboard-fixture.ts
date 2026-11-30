import { vi } from "vitest";
import type { Address, Hex } from "viem";
import { addresses, calldata, stringResult, words, type Answer, type Word } from "./rpc-fixture.ts";

// Test support only (no app code imports it): KlerosLiquid answers for the dashboard reads, written word by word from
// the contract source (KlerosLiquid.sol: disputes :78-97, getDispute :1028-1044, getVote :981-992, getVoteCounter
// :1004-1015, courts, getSubcourt), never with the ABI under test; and a display subgraph that answers the draws and
// shifts queries from row lists.

const ZERO_COMMIT = `0x${"00".repeat(32)}` as Hex;
/** A non-zero commit (any 32 bytes). */
export const SOME_COMMIT = `0x${"ab".repeat(32)}` as Hex;
export const E18 = 10n ** 18n;
export const ARBITRABLE = "0x00000000000000000000000000000000000ab1e0" as Address;

export interface SeatModel {
  readonly account: Address;
  readonly voted?: boolean;
  readonly choice?: bigint;
  readonly commit?: Hex;
}

export interface RoundModel {
  readonly seats: readonly SeatModel[];
  /** repartitionsInEachRound[r] (default 0). */
  readonly repartitions?: bigint;
  readonly tokensAtStake?: bigint;
  readonly fees?: bigint;
  /** Replaces the counter the seats give (getVoteCounter's answer). */
  readonly counter?: { readonly winningChoice: bigint; readonly counts: readonly bigint[]; readonly tied: boolean };
  /** Replaces votesInEachRound[r] (default: the seats that voted). */
  readonly votesInRound?: bigint;
  /** Replaces votesLengths[r] (default: the seats listed). */
  readonly length?: bigint;
}

export interface DisputeModel {
  readonly chainId: 1 | 100;
  readonly disputeId: bigint;
  readonly subcourtID?: bigint;
  readonly numberOfChoices?: bigint;
  readonly period: number;
  readonly lastPeriodChange?: bigint;
  readonly ruled?: boolean;
  readonly arbitrated?: Address;
  readonly drawsInRound?: bigint;
  readonly rounds: readonly RoundModel[];
}

/**
 * The counter castVote keeps (KlerosLiquid.sol:549-563), replayed one vote per seat in vote id order: it starts at
 * winningChoice 0, tied.
 */
export function counterOf(seats: readonly SeatModel[], numberOfChoices: bigint) {
  const counts = Array.from({ length: Number(numberOfChoices) + 1 }, () => 0n);
  let winningChoice = 0n;
  let tied = true;
  for (const seat of seats) {
    if (!seat.voted) continue;
    const choice = seat.choice ?? 0n;
    counts[Number(choice)] = (counts[Number(choice)] as bigint) + 1n;
    if (choice === winningChoice) {
      if (tied) tied = false;
    } else if (counts[Number(choice)] === counts[Number(winningChoice)]) {
      if (!tied) tied = true;
    } else if ((counts[Number(choice)] as bigint) > (counts[Number(winningChoice)] as bigint)) {
      winningChoice = choice;
      tied = false;
    }
  }
  return { winningChoice, counts, tied };
}

/** getDispute's six uint[] (votesLengths, tokensAtStakePerJuror, totalFeesForJurors, votesInEachRound,
 * repartitionsInEachRound and a sixth list, all 0 here): six offsets, then each array as its length and items. */
function getDisputeResult(arrays: readonly (readonly Word[])[]): Hex {
  const offsets: Word[] = [];
  let offset = 32 * arrays.length;
  for (const array of arrays) {
    offsets.push(offset);
    offset += 32 * (1 + array.length);
  }
  return words(...offsets, ...arrays.flatMap((array) => [array.length, ...array]));
}

/** Every answer of one dispute: disputes(id), getDispute(id), getVote of every seat, and getVoteCounter of every round
 * when numberOfChoices <= 512 (above, the contract call has no answer, as it would revert). */
export function disputeAnswers(model: DisputeModel): Answer[] {
  const { chainId, disputeId } = model;
  const to = addresses[chainId].klerosLiquid;
  const numberOfChoices = model.numberOfChoices ?? 2n;
  const last = model.rounds[model.rounds.length - 1];
  const answers: Answer[] = [
    {
      chainId,
      to,
      data: calldata("disputes(uint256)", disputeId),
      result: words(
        model.subcourtID ?? 0n,
        model.arbitrated ?? ARBITRABLE,
        numberOfChoices,
        model.period,
        model.lastPeriodChange ?? 1_700_000_000n,
        model.drawsInRound ?? BigInt(last?.seats.length ?? 0),
        BigInt(last?.seats.filter((seat) => seat.commit !== undefined).length ?? 0),
        model.ruled ?? false,
      ),
    },
    {
      chainId,
      to,
      data: calldata("getDispute(uint256)", disputeId),
      result: getDisputeResult([
        model.rounds.map((round) => round.length ?? round.seats.length),
        model.rounds.map((round) => round.tokensAtStake ?? 1000n * E18),
        model.rounds.map((round) => round.fees ?? 3n * 10n ** 16n),
        model.rounds.map((round) => round.votesInRound ?? BigInt(round.seats.filter((seat) => seat.voted).length)),
        model.rounds.map((round) => round.repartitions ?? 0n),
        model.rounds.map(() => 0),
      ]),
    },
  ];
  model.rounds.forEach((round, appeal) => {
    round.seats.forEach((seat, voteId) =>
      answers.push({
        chainId,
        to,
        data: calldata("getVote(uint256,uint256,uint256)", disputeId, appeal, voteId),
        result: words(seat.account, seat.commit ?? ZERO_COMMIT, seat.choice ?? 0n, seat.voted ?? false),
      }),
    );
    if (numberOfChoices > 512n) return;
    const counter = round.counter ?? counterOf(round.seats, numberOfChoices);
    answers.push({
      chainId,
      to,
      data: calldata("getVoteCounter(uint256,uint256)", disputeId, appeal),
      result: words(counter.winningChoice, 0x60, counter.tied, counter.counts.length, ...counter.counts),
    });
  });
  return answers;
}

/** courts(uint256): 6 static words (parent, hiddenVotes, minStake, alpha, feeForJuror, jurorsForCourtJump); and
 * getSubcourt(uint96): the children offset 0xa0, the 4 timesPerPeriod words, then an empty children list. */
export function courtAnswers(
  chainId: 1 | 100,
  court: bigint,
  hiddenVotes: boolean,
  timesPerPeriod: readonly [Word, Word, Word, Word],
): Answer[] {
  const to = addresses[chainId].klerosLiquid;
  return [
    {
      chainId,
      to,
      data: calldata("courts(uint256)", court),
      result: words(0, hiddenVotes, 1000n * E18, 5000, 10n ** 16n, 511),
    },
    { chainId, to, data: calldata("getSubcourt(uint96)", court), result: words(0xa0, ...timesPerPeriod, 0) },
  ];
}

/**
 * The Courts card's answers: KlerosLiquidExtraViews.getJuror(address) = (uint96[] subcourtIDs, uint stakedTokens,
 * uint lockedTokens, uint[] subcourtStakes), head 4 words, the first array at 0x80; stakeOf(address,uint96) per court;
 * PolicyRegistry.policies(uint256) per court (an ABI string). A court left out of `stakes` or `policies` has no answer.
 */
export function courtsCardAnswers(
  chainId: 1 | 100,
  account: Address,
  subcourtIDs: readonly Word[],
  stakes: Readonly<Record<string, bigint>>,
  policies: Readonly<Record<string, string>>,
): Answer[] {
  const second = 0x80 + 32 * (1 + subcourtIDs.length);
  return [
    {
      chainId,
      to: addresses[chainId].klerosLiquidExtraViews,
      data: calldata("getJuror(address)", account),
      result: words(
        0x80,
        0,
        0,
        second,
        subcourtIDs.length,
        ...subcourtIDs,
        subcourtIDs.length,
        ...subcourtIDs.map(() => 0),
      ),
    },
    ...Object.entries(stakes).map(([court, stake]) => ({
      chainId,
      to: addresses[chainId].klerosLiquidExtraViews,
      data: calldata("stakeOf(address,uint96)", account, BigInt(court)),
      result: words(stake),
    })),
    ...Object.entries(policies).map(([court, uri]) => ({
      chainId,
      to: addresses[chainId].policyRegistry,
      data: calldata("policies(uint256)", BigInt(court)),
      result: stringResult(uri),
    })),
  ];
}

/** A Draw row as the display subgraph answers it (id `<disputeID>-<appeal>-<voteID>`, address lowercase). */
export function drawRow(account: string, disputeId: number | bigint, appeal: number | bigint, voteId: number | bigint) {
  return {
    id: `${disputeId}-${appeal}-${voteId}`,
    address: account.toLowerCase(),
    disputeID: `${disputeId}`,
    appeal: `${appeal}`,
    voteID: `${voteId}`,
  };
}

/** A TokenAndETHShift row (id `<disputeID>-<address>-<n>`). */
export function shiftRow(account: string, disputeId: number | bigint, n: number, eth: bigint, pnk: bigint) {
  return {
    id: `${disputeId}-${account.toLowerCase()}-${n}`,
    ETHAmount: `${eth}`,
    address: account.toLowerCase(),
    disputeID: `${disputeId}`,
    tokenAmount: `${pnk}`,
  };
}

/** The Draw rows of every seat `account` holds in a dispute model. */
export function drawRowsOf(model: DisputeModel, account: Address) {
  return model.rounds.flatMap((round, appeal) =>
    round.seats.flatMap((seat, voteId) =>
      seat.account.toLowerCase() === account.toLowerCase() ? [drawRow(account, model.disputeId, appeal, voteId)] : [],
    ),
  );
}

export type SubgraphAnswer =
  { readonly rows: readonly unknown[] } | { readonly status: number } | { readonly body: unknown } | "never";

export interface SubgraphPlan {
  /** The draws answer for every request, or one answer per draws request in order. */
  readonly draws?: SubgraphAnswer | readonly SubgraphAnswer[];
  readonly shifts?: SubgraphAnswer | readonly SubgraphAnswer[];
}

/** Stubs fetch for the display subgraph: answers the draws and shifts queries by plan, records each request. */
export function serveSubgraph(plan: SubgraphPlan) {
  const requests: { kind: "draws" | "shifts"; variables: Record<string, unknown> }[] = [];
  const next = (kind: "draws" | "shifts"): SubgraphAnswer | undefined => {
    const planned = plan[kind];
    if (planned === undefined) return undefined;
    if (Array.isArray(planned)) {
      const n = requests.filter((request) => request.kind === kind).length - 1;
      return planned[n];
    }
    return planned as SubgraphAnswer;
  };
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    const kind = query.includes("tokenAndETHShifts(") ? "shifts" : "draws";
    requests.push({ kind, variables });
    const answer = next(kind);
    if (answer === undefined) throw new Error(`no ${kind} answer planned`);
    if (answer === "never") return new Promise<Response>(() => undefined);
    if ("status" in answer) return new Response("error", { status: answer.status });
    if ("body" in answer) return Response.json(answer.body);
    const field = kind === "shifts" ? "tokenAndETHShifts" : "draws";
    return Response.json({ data: { [field]: answer.rows } });
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, requests };
}
