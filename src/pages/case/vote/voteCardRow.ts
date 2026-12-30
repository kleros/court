import { Period, voteStatus, type VoteState } from "../../../core/index.ts";
import type { SectionData } from "../../../data/index.ts";

/** What the vote card says and lets the viewer do: always exactly one of these. */
export type VoteCardRow =
  /** No account, in a case that is not closed. */
  | "connect"
  /** No account, in a closed case: the viewer has no line. */
  | "nothing"
  /** The votes are being read, or the wallet the browser connected before is being restored. */
  | "reading"
  | "not-read"
  | "evidence-drawn"
  /** Every seat is drawn, none of them the viewer's. */
  | "evidence-not-drawn"
  /** No seat yet, and seats are still to be drawn. */
  | "drawing"
  | "commit-not-drawn"
  | "commit"
  /** Every seat committed. */
  | "committed"
  | "vote-not-drawn"
  /** Open votes: a seat to vote with. */
  | "vote"
  /** Hidden votes: a committed seat to reveal. */
  | "reveal"
  /** A seat voted and none left to vote with. */
  | "voted"
  /** Hidden votes: no seat was committed, so none can vote. */
  | "vote-not-committed"
  /** The Voting period is over; so for each row below. */
  | "ended-not-drawn"
  | "ended-voted"
  /** Hidden votes: committed, never revealed. */
  | "ended-not-revealed"
  | "ended-not-committed"
  /** Open votes: never cast. */
  | "ended-not-cast";

const isCommitted = ({ commit }: VoteState["seats"][number]) => BigInt(commit) !== 0n;

/**
 * Whether the contract allows this state: a case leaves the evidence period once its jurors are drawn, only a court
 * with hidden votes has a Commit period and commits, and a vote is cast from the Voting period on, with a commit where
 * votes are hidden.
 */
function isPossible({ period, drawingComplete, hiddenVotes, seats }: VoteState): boolean {
  if (period !== Period.evidence && !drawingComplete) return false;
  if (period === Period.commit && !hiddenVotes) return false;
  return seats.every((seat) => {
    if (isCommitted(seat) && (!hiddenVotes || period === Period.evidence)) return false;
    return !seat.voted || (period >= Period.vote && isCommitted(seat) === hiddenVotes);
  });
}

function rowOfVotes(votes: VoteState): VoteCardRow {
  const { period, hiddenVotes, drawingComplete, seats } = votes;
  const { drawn, sendList } = voteStatus(votes);
  // By the flag: a vote for Refuse to Arbitrate is ruling 0.
  const voted = seats.some((seat) => seat.voted);
  if (period === Period.evidence) {
    if (drawn) return "evidence-drawn";
    return drawingComplete ? "evidence-not-drawn" : "drawing";
  }
  if (period === Period.commit) {
    if (!drawn) return "commit-not-drawn";
    return sendList.length > 0 ? "commit" : "committed";
  }
  if (period === Period.vote) {
    if (!drawn) return "vote-not-drawn";
    if (sendList.length > 0) return hiddenVotes ? "reveal" : "vote";
    return voted ? "voted" : "vote-not-committed";
  }
  if (!drawn) return "ended-not-drawn";
  if (voted) return "ended-voted";
  if (!hiddenVotes) return "ended-not-cast";
  return seats.some(isCommitted) ? "ended-not-revealed" : "ended-not-committed";
}

/**
 * The vote card's row. With an account it comes from the votes read on the chain alone; `period` is the page's own, for
 * a viewer without one. `waiting`: a wallet connected before is being restored. Votes kept from before a failed read
 * keep their row, and a state the contract does not allow counts as not read.
 */
export function voteCardRow(
  {
    account,
    waiting,
    period,
  }: { readonly account: string | undefined; readonly waiting: boolean; readonly period: number },
  { data: votes, isError }: Pick<SectionData<VoteState>, "data" | "isError">,
): VoteCardRow {
  if (account === undefined) {
    if (period === Period.execution) return "nothing";
    return waiting ? "reading" : "connect";
  }
  if (votes === undefined) return isError ? "not-read" : "reading";
  return isPossible(votes) ? rowOfVotes(votes) : "not-read";
}
