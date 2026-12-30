import { Period, type VoteState } from "../../../core/index.ts";
import { useCastDraftRemoval, type CaseFileView, type SectionData } from "../../../data/index.ts";
import { useSubject } from "../../../routing/index.ts";
import type { Answers } from "../answers.ts";
import { voteCardRow } from "./voteCardRow.ts";
import { VoteLines } from "./VoteLines.tsx";

export interface OwnVotesProps {
  /** The viewer's votes in the case; `errorTitle` says that they could not be read. */
  readonly votes: SectionData<VoteState>;
  readonly file: CaseFileView;
  readonly answers: Answers;
}

/** What the viewer's own votes in a closed case came to; nothing without an account. */
export function OwnVotes({ votes, ...names }: OwnVotesProps) {
  const { account } = useSubject();
  useCastDraftRemoval(votes.data);
  const row = voteCardRow({ account, waiting: false, period: Period.execution }, votes);
  return <VoteLines row={row} votes={votes} {...names} />;
}
