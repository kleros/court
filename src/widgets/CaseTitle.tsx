import { showsFailure, type CaseTitleRead } from "../data/index.ts";
import { FailedLine, Skeleton } from "../ui/index.ts";

interface CaseTitleProps {
  readonly read: CaseTitleRead;
  readonly disputeId: bigint;
}

/** The title of a case in a list, or what stands for it: while it loads, when it did not load, and of a flagged file. */
export function CaseTitle({ read, disputeId }: CaseTitleProps) {
  const title = read.data?.title ?? "";
  return (
    <>
      {read.isPending && <Skeleton className="mt-2 h-5 w-2/3" />}
      {showsFailure(read) && (
        <FailedLine
          className="mt-1"
          text={read.errorTitle}
          retryLabel={`Retry the title of case #${disputeId}`}
          onRetry={read.onRetry}
          retrying={read.retrying}
        />
      )}
      {read.data?.flagged === true && <p className="mt-1 text-base">Invalid or tampered case data.</p>}
      {title !== "" && (
        <p className="text-klerosUIComponentsPrimaryBlue mt-1 line-clamp-2 text-base font-semibold">
          {/* A creator's text: isolated, so its own direction cannot reorder what is around it. */}
          <bdi>{title}</bdi>
        </p>
      )}
      {title !== "" && read.data?.unchecked === true && (
        <p className="text-klerosUIComponentsSecondaryText text-sm">Not checked on the chain</p>
      )}
    </>
  );
}

/** The name of a link to a case in a list: `words`, then its title, and that the title is not checked, when shown. */
export function caseLinkName(words: string, { data }: CaseTitleRead): string {
  if (data === undefined || data.title === "") return words;
  return [words, data.title, ...(data.unchecked ? ["not checked on the chain"] : [])].join(", ");
}
