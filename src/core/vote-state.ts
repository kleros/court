import { getAddress, isAddress, type Address, type Hex } from "viem";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { readCourtParams } from "./courts.ts";
import { Period, readAccountVoteSlots, readDispute, readDisputeRounds, type VoteSlot } from "./dispute.ts";

/**
 * The vote panel's chain state (D-15, S-A5, C12, C22): the dispute's period and round, whether drawing is complete,
 * the current court's hiddenVotes, numberOfChoices and every seat (vote slot) the account holds in the current round,
 * all read at one block. Never from NewPeriod logs (C12, S-A5): a period or round change is a re-read that
 * differs; drawing is complete when disputes(id).drawsInRound equals the current round's votesLengths entry.
 * hiddenVotes is read from courts(disputes(id).subcourtID) on every read (an appeal can move a dispute to another
 * court).
 *
 * Exports and the screens that use them (spec):
 * - readVoteState, VoteState, VoteStateRead: the vote panel (07.1-07.3), read on load, when drawing completes, at each
 *   period change and right before a commit or vote is sent (core/vote.ts).
 * - voteStateChanges, VoteStateChanges: the panel's re-read schedule (what changed between two reads).
 * - voteStatus, VoteStatus, VoteAction: the panel's status line, its controls and "success only when every seat is
 *   cast" (S-A5, 07.1-07.3); core/vote.ts send lists and plans.
 */

export interface VoteState {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  /** The account, EIP-55. */
  readonly account: Address;
  /** The block every value below was read at. */
  readonly blockNumber: bigint;
  /** Period.evidence .. Period.execution. */
  readonly period: number;
  /** The current round: getDispute(id).votesLengths.length - 1 (the salt's round, M-CUT). */
  readonly round: bigint;
  /** Seats of the current round (votesLengths[round]). */
  readonly roundSize: bigint;
  readonly drawsInRound: bigint;
  /** C12: drawsInRound == roundSize. Until then the seat list of the evidence period is not final. */
  readonly drawingComplete: boolean;
  readonly subcourtID: bigint;
  /** courts(subcourtID).hiddenVotes at this block. */
  readonly hiddenVotes: boolean;
  readonly numberOfChoices: bigint;
  readonly ruled: boolean;
  /** Every current-round seat the account holds, in vote ID order. */
  readonly seats: readonly VoteSlot[];
}

export type VoteStateRead =
  | { readonly ok: true; readonly state: VoteState }
  | {
      /** `invalid-request`: chain, dispute id or account not valid; `not-configured`: no read RPC or KlerosLiquid
       * address for the chain; `read-failed`: a read failed (no partial state is returned). */
      readonly ok: false;
      readonly error: "invalid-request" | "not-configured" | "read-failed";
      readonly cause?: unknown;
    };

const ZERO_COMMIT: Hex = `0x${"00".repeat(32)}`;

/**
 * Reads the vote state at one block: eth_blockNumber (uncached), then disputes(id) and getDispute(id), then
 * courts(subcourtID) and the account's current-round seats (Multicall3 bundles, core/dispute.ts), all at that block.
 */
export async function readVoteState(
  config: CourtConfig,
  chainId: unknown,
  disputeId: unknown,
  account: unknown,
): Promise<VoteStateRead> {
  if (
    typeof chainId !== "number" ||
    !isCourtChainId(chainId) ||
    typeof disputeId !== "bigint" ||
    disputeId < 0n ||
    disputeId >= 1n << 256n ||
    typeof account !== "string" ||
    !isAddress(account, { strict: false })
  )
    return { ok: false, error: "invalid-request" };
  const address = getAddress(account);
  try {
    contractAddress(config, chainId, "klerosLiquid");
    readClient(config, chainId);
  } catch (cause) {
    return { ok: false, error: "not-configured", cause };
  }
  try {
    const blockNumber = await readClient(config, chainId).getBlockNumber({ cacheTime: 0 });
    const at = { blockNumber };
    const [dispute, rounds] = await Promise.all([
      readDispute(config, chainId, disputeId, at),
      readDisputeRounds(config, chainId, disputeId, at),
    ]);
    const roundSize = rounds.votesLengths[rounds.votesLengths.length - 1];
    if (roundSize === undefined) return { ok: false, error: "read-failed" };
    const [court, seats] = await Promise.all([
      readCourtParams(config, chainId, dispute.subcourtID, at),
      readAccountVoteSlots(config, chainId, disputeId, address, rounds.votesLengths, "current", at),
    ]);
    return {
      ok: true,
      state: {
        chainId,
        disputeId,
        account: address,
        blockNumber,
        period: dispute.period,
        round: BigInt(rounds.votesLengths.length - 1),
        roundSize,
        drawsInRound: dispute.drawsInRound,
        drawingComplete: dispute.drawsInRound === roundSize,
        subcourtID: dispute.subcourtID,
        hiddenVotes: court.hiddenVotes,
        numberOfChoices: dispute.numberOfChoices,
        ruled: dispute.ruled,
        seats,
      },
    };
  } catch (cause) {
    return { ok: false, error: "read-failed", cause };
  }
}

export interface VoteStateChanges {
  /** Another chain, dispute or account: compare nothing, re-read everything. */
  readonly subjectChanged: boolean;
  /** The same round went from drawing to drawn (C12). */
  readonly drawingCompleted: boolean;
  readonly periodChanged: boolean;
  readonly roundChanged: boolean;
  /** subcourtID or hiddenVotes differ (an appeal can move a dispute to its parent court). */
  readonly courtChanged: boolean;
  /** The account's seats differ: which seats, or a seat's commit, voted flag or choice. */
  readonly seatsChanged: boolean;
  readonly any: boolean;
}

const sameSeats = (a: readonly VoteSlot[], b: readonly VoteSlot[]) =>
  a.length === b.length &&
  a.every((seat, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      seat.appeal === other.appeal &&
      seat.voteID === other.voteID &&
      seat.commit.toLowerCase() === other.commit.toLowerCase() &&
      seat.voted === other.voted &&
      seat.choice === other.choice
    );
  });

const EVERYTHING_CHANGED: VoteStateChanges = {
  subjectChanged: true,
  drawingCompleted: false,
  periodChanged: true,
  roundChanged: true,
  courtChanged: true,
  seatsChanged: true,
  any: true,
};

/** What changed from one read to the next (pure). Values that are not two readVoteState states: everything changed. */
export function voteStateChanges(previous: VoteState, next: VoteState): VoteStateChanges {
  try {
    return changesBetween(previous, next);
  } catch {
    return EVERYTHING_CHANGED;
  }
}

function changesBetween(previous: VoteState, next: VoteState): VoteStateChanges {
  const subjectChanged =
    previous.chainId !== next.chainId ||
    previous.disputeId !== next.disputeId ||
    previous.account.toLowerCase() !== next.account.toLowerCase();
  const roundChanged = subjectChanged || previous.round !== next.round;
  const changes = {
    subjectChanged,
    drawingCompleted: !roundChanged && !previous.drawingComplete && next.drawingComplete,
    periodChanged: subjectChanged || previous.period !== next.period,
    roundChanged,
    courtChanged:
      subjectChanged || previous.subcourtID !== next.subcourtID || previous.hiddenVotes !== next.hiddenVotes,
    seatsChanged: subjectChanged || roundChanged || !sameSeats(previous.seats, next.seats),
  };
  return { ...changes, any: Object.values(changes).some(Boolean) };
}

export type VoteAction = "commit" | "reveal" | "vote";

export interface VoteStatus {
  /** The account holds a seat in the current round. */
  readonly drawn: boolean;
  /** What the period lets this account send: commit (commit period), reveal (vote period, hidden court), vote (vote
   * period, open court); null in other periods or when the account holds no seat. */
  readonly action: VoteAction | null;
  /** C22: the seats that action sends: commit = not committed; reveal = committed and not voted; vote = not voted. In
   * ascending vote ID order. Empty = nothing to send. */
  readonly sendList: readonly bigint[];
  /** Reveal (P11): the committed, not voted seats grouped by on-chain commit, groups ordered by their first seat. */
  readonly commitGroups: readonly { readonly commit: Hex; readonly voteIDs: readonly bigint[] }[];
  /** Hidden court: seats with no commit (in the vote period they cannot be revealed any more); empty otherwise. */
  readonly uncommitted: readonly bigint[];
  /** S-A5: every seat committed (hidden court) or voted; false when the account holds no seat. */
  readonly allCommitted: boolean;
  readonly allVoted: boolean;
}

const isCommitted = (seat: VoteSlot) => seat.commit.toLowerCase() !== ZERO_COMMIT;

const NO_STATUS: VoteStatus = {
  drawn: false,
  action: null,
  sendList: [],
  commitGroups: [],
  uncommitted: [],
  allCommitted: false,
  allVoted: false,
};

/** The panel's status from a state (pure). Every seat counts, not one (C22, S-A5). A value that is not a
 * readVoteState state: no seat, nothing to send. */
export function voteStatus(state: VoteState): VoteStatus {
  try {
    return statusOf(state);
  } catch {
    return NO_STATUS;
  }
}

function statusOf(state: VoteState): VoteStatus {
  const seats = [...state.seats].sort((a, b) => (a.voteID < b.voteID ? -1 : a.voteID > b.voteID ? 1 : 0));
  const drawn = seats.length > 0;
  const action: VoteAction | null = !drawn
    ? null
    : state.period === Period.commit
      ? "commit"
      : state.period === Period.vote
        ? state.hiddenVotes
          ? "reveal"
          : "vote"
        : null;
  const open = seats.filter((seat) => !seat.voted);
  const committedOpen = open.filter(isCommitted);
  const groups = new Map<string, { commit: Hex; voteIDs: bigint[] }>();
  for (const seat of committedOpen) {
    const key = seat.commit.toLowerCase();
    const group = groups.get(key) ?? { commit: seat.commit, voteIDs: [] };
    group.voteIDs.push(seat.voteID);
    groups.set(key, group);
  }
  const sendList =
    action === "commit"
      ? open.filter((seat) => !isCommitted(seat))
      : action === "reveal"
        ? committedOpen
        : action === "vote"
          ? open
          : [];
  return {
    drawn,
    action,
    sendList: sendList.map((seat) => seat.voteID),
    commitGroups: action === "reveal" ? [...groups.values()] : [],
    uncommitted: state.hiddenVotes ? seats.filter((seat) => !isCommitted(seat)).map((seat) => seat.voteID) : [],
    allCommitted: drawn && seats.every(isCommitted),
    allVoted: drawn && seats.every((seat) => seat.voted),
  };
}
