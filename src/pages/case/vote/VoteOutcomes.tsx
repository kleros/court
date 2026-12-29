import type { Ref } from "react";
import {
  dismissUnsavedText,
  dismissVote,
  unsavedTextWords,
  voteProgressWords,
  voteResultWords,
  type useVoteOutcomes,
  type VoteOutcome,
} from "../../../data/index.ts";
import { BusyLine, ClosableAlert, InfoCard, shortenAddress, TransactionLine } from "../../../ui/index.ts";

export const EARLIER_OUT = "An earlier transaction may still go through. If it does, that one counts.";

/** What a press came to, and that its text was not saved: each until it is closed. */
function Outcome({ outcome }: { readonly outcome: VoteOutcome }) {
  const { id, chainId, hash, result } = outcome;
  const { tone, title, msg, transaction } = voteResultWords(outcome, result.code, shortenAddress);
  const unsaved = unsavedTextWords(outcome);
  return (
    <>
      {!result.dismissed && (
        <ClosableAlert
          variant={tone}
          title={title}
          msg={msg}
          role={tone === "success" || tone === "info" ? "status" : "alert"}
          onClose={() => {
            dismissVote(id);
          }}
        >
          {transaction && hash !== undefined ? (
            <p>
              <TransactionLine chainId={chainId} hash={hash} />
            </p>
          ) : undefined}
        </ClosableAlert>
      )}
      {unsaved !== undefined && (
        <ClosableAlert
          variant="warning"
          title={unsaved}
          role="status"
          onClose={() => {
            dismissUnsavedText(id);
          }}
        />
      )}
    </>
  );
}

export interface VoteOutcomesProps extends ReturnType<typeof useVoteOutcomes> {
  /** For the controls that a running vote turns off: the id of the line that says what it waits for. */
  readonly lineId: string;
  /** Stands around the line of a vote and its result, so a focus given to it at the press stays there. */
  readonly focusRef: Ref<HTMLDivElement>;
}

/** What the viewer's vote in the case waits for, and what became of the ones before. */
export function VoteOutcomes({ running, results, isEarlierOut, lineId, focusRef }: VoteOutcomesProps) {
  if (running === undefined && results.length === 0 && !isEarlierOut) return null;
  const unsaved = running && unsavedTextWords(running);
  return (
    <div ref={focusRef} tabIndex={-1} className="flex flex-col gap-4">
      {running !== undefined && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <BusyLine id={lineId} text={voteProgressWords(running.progress)} />
          {running.hash !== undefined && (
            <p>
              <TransactionLine chainId={running.chainId} hash={running.hash} />
            </p>
          )}
        </div>
      )}
      {unsaved !== undefined && (
        <div role="status">
          <InfoCard variant="warning" className="wrap-anywhere">
            {unsaved}
          </InfoCard>
        </div>
      )}
      {results.map((outcome) => (
        <Outcome key={outcome.id} outcome={outcome} />
      ))}
      {/* The result of a late answer of the wallet says it itself. */}
      {isEarlierOut && !results.some(({ result }) => result.code === "late" && !result.dismissed) && (
        <InfoCard className="wrap-anywhere">{EARLIER_OUT}</InfoCard>
      )}
    </div>
  );
}
