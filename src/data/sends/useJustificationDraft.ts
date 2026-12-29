import { useEffect, useState } from "react";
import {
  clearJustificationDraft,
  readJustificationDraft,
  voteStatus,
  writeJustificationDraft,
  type CourtChainId,
  type VoteState,
} from "../../core/index.ts";
import { useServices } from "../ServicesProvider.tsx";
import { warnVoter } from "./voteOutcomes.ts";

const isCast = (votes: VoteState | undefined) => votes !== undefined && voteStatus(votes).allVoted;

/** Removes the text that the browser kept for an account's votes in a case once they are read all cast. */
export function useCastDraftRemoval(votes: VoteState | undefined): void {
  const { storage } = useServices().vote;
  useEffect(() => {
    if (votes !== undefined && isCast(votes))
      clearJustificationDraft(storage, votes.chainId, votes.account, votes.disputeId);
  }, [storage, votes]);
}

/**
 * The text an account gives with its votes in a case, and what sets it. The browser keeps each change, and it goes once
 * `votes` are all cast. It is read when the component mounts, so another account, chain or case needs a new mount.
 */
export function useJustificationDraft(
  chainId: CourtChainId,
  account: `0x${string}` | undefined,
  disputeId: bigint,
  votes: VoteState | undefined,
): readonly [text: string, write: (text: string) => void] {
  const { storage } = useServices().vote;
  const [text, setText] = useState(() => readJustificationDraft(storage, chainId, account, disputeId));
  if (isCast(votes) && text !== "") setText("");
  useCastDraftRemoval(votes);
  const write = (next: string) => {
    setText(next);
    const warning = writeJustificationDraft(storage, chainId, account, disputeId, next);
    if (warning !== undefined && account !== undefined) warnVoter(chainId, account, [warning]);
  };
  return [text, write];
}
