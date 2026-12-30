import type { ReactNode } from "react";
import { decodeRuling, Period, voteStatus, type VoteState } from "../../../core/index.ts";
import type { CaseFileView, SectionData } from "../../../data/index.ts";
import { BusyLine, FailedLine, Skeleton } from "../../../ui/index.ts";
import { otherName, rulingLabel, rulingNumber, UNKNOWN_CHOICE, type Answers } from "../answers.ts";
import type { VoteCardRow } from "./voteCardRow.ts";

const NOT_DRAWN = "You were not drawn in the current round.";
const NOT_COMMITTED = "You did not commit a vote in the previous period. You cannot vote anymore.";
const NO_HIDDEN_VOTES = "This version cannot commit or reveal votes yet.";

/** The sentence of each row that has one of its own. */
const SENTENCES: Readonly<Record<Exclude<VoteCardRow, "reading" | "not-read">, string | undefined>> = {
  connect: "Connect your wallet to see whether you were drawn in this case.",
  nothing: undefined,
  "evidence-drawn": "Waiting for evidence.",
  "evidence-not-drawn": NOT_DRAWN,
  drawing: "Jurors are still being drawn for this round.",
  "commit-not-drawn": NOT_DRAWN,
  commit: NO_HIDDEN_VOTES,
  committed: NO_HIDDEN_VOTES,
  "vote-not-drawn": NOT_DRAWN,
  vote: undefined,
  reveal: NO_HIDDEN_VOTES,
  voted: undefined,
  "vote-not-committed": NOT_COMMITTED,
  "ended-not-drawn": NOT_DRAWN,
  "ended-voted": undefined,
  "ended-not-revealed": NO_HIDDEN_VOTES,
  "ended-not-committed": NOT_COMMITTED,
  "ended-not-cast": "You did not cast a vote.",
};

const Line = ({ children }: { readonly children: ReactNode }) => <p className="text-base wrap-anywhere">{children}</p>;

interface NamesProps {
  readonly file: CaseFileView;
  readonly answers: Answers;
}

interface EchoProps extends NamesProps {
  readonly ruling: bigint;
  /** " with 1 of your 2 votes", when not every vote has this answer. */
  readonly share: string;
}

/** The answer the viewer voted for; one without a name waits for a file that is loading, then goes by its number. */
function Echo({ ruling, share, file, answers }: EchoProps) {
  const label = rulingLabel(answers, ruling);
  if (label === undefined && file.status === "loading") return <Skeleton className="h-6 w-64 max-w-full" />;
  if (label === undefined && file.status === "loaded" && file.outcome !== "ok")
    return (
      <Line>
        You voted for answer number {ruling.toString()}
        {share}. Its name could not be loaded.
      </Line>
    );
  const second = otherName(decodeRuling(answers.options, ruling));
  return (
    <Line>
      You voted for:{" "}
      <b className="font-semibold">
        “<bdi>{label ?? UNKNOWN_CHOICE}</bdi>”{rulingNumber(answers, ruling)}
      </b>
      {second !== undefined && (
        <>
          {" "}
          (also named “<bdi>{second}</bdi>” in this case)
        </>
      )}
      {share}.
    </Line>
  );
}

interface CastVotesProps extends NamesProps {
  readonly votes: VoteState;
  readonly row: VoteCardRow;
}

/** The answers of the votes that were cast, each once, and the votes that can no longer be cast. */
function CastVotes({ votes, row, ...names }: CastVotesProps) {
  const { seats, period, hiddenVotes } = votes;
  const choices = seats.filter(({ voted }) => voted).map(({ choice }) => choice);
  const uncommitted = voteStatus(votes).uncommitted.length;
  const left = seats.length - choices.length - uncommitted;
  const outOf = (count: number) => `${count} of your ${seats.length} votes`;
  const were = (count: number) => `${outOf(count)} ${count === 1 ? "was" : "were"} not`;
  return (
    <>
      {[...new Set(choices)].map((ruling) => {
        const count = choices.filter((choice) => choice === ruling).length;
        const share = count === seats.length ? "" : ` with ${outOf(count)}`;
        return <Echo key={ruling.toString()} ruling={ruling} share={share} {...names} />;
      })}
      {row !== "vote" && period !== Period.execution && <Line>Waiting for the vote result.</Line>}
      {uncommitted > 0 && <Line>{were(uncommitted)} committed and cannot be cast anymore.</Line>}
      {row === "ended-voted" && left > 0 && (
        <Line>
          {were(left)} {hiddenVotes ? "revealed" : "cast"}.
        </Line>
      )}
    </>
  );
}

export interface VoteLinesProps extends NamesProps {
  /** For the controls that these lines explain. */
  readonly id?: string;
  readonly row: VoteCardRow;
  readonly votes: SectionData<VoteState>;
}

/** What the viewer's own votes in the case come to. Nothing for a juror who has every vote still to cast. */
export function VoteLines({ id, row, votes, ...names }: VoteLinesProps) {
  if (row === "reading") return <BusyLine id={id} text="Reading your votes…" />;
  if (row === "not-read")
    return (
      <div id={id}>
        <FailedLine
          className="text-base"
          text={votes.errorTitle}
          retryLabel="Retry reading your votes"
          onRetry={votes.onRetry}
        />
      </div>
    );
  const sentence = SENTENCES[row];
  let lines: ReactNode;
  if (sentence !== undefined) lines = <Line>{sentence}</Line>;
  else if (votes.data?.seats.some(({ voted }) => voted)) lines = <CastVotes votes={votes.data} row={row} {...names} />;
  else return null;
  return (
    <div id={id} role="status" className="flex flex-col gap-1">
      {lines}
    </div>
  );
}
