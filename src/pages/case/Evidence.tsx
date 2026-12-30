import { Fragment, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { EVIDENCE_PAGE_SIZE, type CaseFileLoad, type EvidenceList, type UnverifiableReason } from "../../core/index.ts";
import { useEvidenceFiles, type CaseEvidence, type CaseSnapshot } from "../../data/index.ts";
import {
  CAPS_LABEL,
  cn,
  CollapseCard,
  FailedLine,
  InfoLine,
  StandardPagination,
  StatusBadge,
  StrokeIcon,
  TextButton,
} from "../../ui/index.ts";
import { EvidenceItem } from "./EvidenceItem.tsx";
import { PASSING_REASONS } from "./notices.tsx";
import { BodySkeleton } from "./skeletons.tsx";

const LABEL = cn(CAPS_LABEL, "text-klerosUIComponentsSecondaryText");
const DISPUTE_CREATED = <StatusBadge tone="accent">Dispute Created</StatusBadge>;

const Incomplete = ({ reason }: { readonly reason: UnverifiableReason }) => (
  <InfoLine muted>
    Some evidence may be missing from this list.
    {PASSING_REASONS.includes(reason) && " Refresh the page to check again."}
  </InfoLine>
);

interface ListProps {
  readonly snapshot: CaseSnapshot;
  readonly evidence: CaseEvidence;
  readonly list: EvidenceList;
  /** The case's file, when it may be shown. */
  readonly shown: CaseFileLoad | undefined;
  /** What the jurors or the court decided, at the head of the list. */
  readonly pill?: ReactNode;
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/** The entries of one page, newest first; the button at each end moves to the other, and the pager to the first. */
function EntryList({ snapshot, evidence, list, shown, pill, onError }: ListProps) {
  const [chosen, setPage] = useState<number>();
  // A list read again may have fewer pages.
  const page = Math.min(chosen ?? 1, list.pageCount);
  const items = useEvidenceFiles(snapshot, list, page, "This evidence did not load.");
  const head = useRef<HTMLDivElement>(null);
  // Not before the chosen page is drawn: a browser can keep the foot in view while the list grows.
  useLayoutEffect(() => {
    if (chosen !== undefined) head.current?.scrollIntoView({ block: "nearest" });
  }, [chosen]);
  const toBottom = useRef<HTMLButtonElement>(null);
  const toTop = useRef<HTMLButtonElement>(null);
  const { incomplete, onRetryDates } = evidence;
  const start = (page - 1) * EVIDENCE_PAGE_SIZE;
  const isFirst = page === 1;
  const isLast = page === list.pageCount;
  // Without the place of the case's creation, it stands under all entries.
  const { sinceDispute = list.entries.length } = list;
  return (
    <>
      {/* Its margin keeps the card's title in view with it. */}
      <div ref={head} className="mb-6 flex scroll-mt-16 flex-wrap items-center gap-3 sm:flex-nowrap">
        <span className={cn(LABEL, "flex-1")}>{isFirst && "Latest"}</span>
        {isFirst && pill !== undefined && <span className="max-sm:order-last max-sm:w-full">{pill}</span>}
        <span className="flex sm:flex-1 sm:justify-end">
          <TextButton ref={toBottom} onPress={() => toTop.current?.focus()}>
            Scroll to Bottom <StrokeIcon name="chevronDown" className="size-4" />
          </TextButton>
        </span>
      </div>
      {(incomplete !== undefined || onRetryDates !== undefined) && (
        <div className="mb-6 flex flex-col gap-2">
          {incomplete !== undefined && <Incomplete reason={incomplete} />}
          {onRetryDates !== undefined && (
            <FailedLine text="Submission dates could not load." retryLabel="Retry dates" onRetry={onRetryDates} />
          )}
        </div>
      )}
      <ol>
        {items.map((item, index) => {
          const { log } = item.entry;
          return (
            <Fragment key={log === undefined ? start + index : `${log.blockNumber} ${log.logIndex}`}>
              {start + index === sinceDispute && <li className="mb-6 text-center">{DISPUTE_CREATED}</li>}
              <EvidenceItem
                chainId={snapshot.chainId}
                item={item}
                shown={shown}
                datesFailed={onRetryDates !== undefined}
                onError={onError}
              />
            </Fragment>
          );
        })}
      </ol>
      {list.pageCount > 1 && (
        <nav aria-label="Evidence pages" className="mb-6 flex justify-center">
          <StandardPagination
            currentPage={page}
            numPages={list.pageCount}
            callback={(next) => {
              if (next !== page) setPage(next);
            }}
          />
        </nav>
      )}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <span className={cn(LABEL, "sm:flex-1")}>{isLast && "Start"}</span>
        {isLast && sinceDispute === list.entries.length && (
          <span className="max-sm:flex max-sm:flex-1 max-sm:justify-center">{DISPUTE_CREATED}</span>
        )}
        <span className="ml-auto flex sm:flex-1 sm:justify-end">
          <TextButton ref={toTop} onPress={() => toBottom.current?.focus()}>
            Scroll to Top <StrokeIcon name="chevronDown" className="size-4 rotate-180" />
          </TextButton>
        </span>
      </div>
    </>
  );
}

/** A list with nothing in it: there is nothing to scroll to. */
function EmptyList({ evidence: { incomplete }, pill }: Pick<ListProps, "evidence" | "pill">) {
  return (
    <>
      {pill !== undefined && (
        <div className="mb-6 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
          <span className={cn(LABEL, "sm:flex-1")}>Latest</span>
          {pill}
          <span className="flex-1 max-sm:hidden" />
        </div>
      )}
      {incomplete === undefined ? (
        <p className="text-klerosUIComponentsSecondaryText text-base">No evidence was submitted.</p>
      ) : (
        <Incomplete reason={incomplete} />
      )}
    </>
  );
}

interface CardProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
}

/** The evidence card while the case itself is read. */
export function EvidenceSkeleton(props: CardProps) {
  return (
    <CollapseCard icon={<StrokeIcon name="folder" />} title="Evidence" {...props}>
      <BodySkeleton />
    </CollapseCard>
  );
}

type EvidenceProps = CardProps & Omit<ListProps, "list">;

/** The evidence of a case in a folding card; the files are read while it is open. */
export function Evidence({ isOpen, onOpenChange, ...rest }: EvidenceProps) {
  const { data: list, isError, errorTitle, onRetry, incomplete } = rest.evidence;
  let title = "Evidence";
  let content = <BodySkeleton />;
  if (list !== undefined) {
    const { length } = list.entries;
    // An empty list the chain did not confirm does not say that there is none.
    if (length > 0 || incomplete === undefined) title = `Evidence (${length})`;
    content = length > 0 ? <EntryList {...rest} list={list} /> : <EmptyList {...rest} />;
  } else if (isError) content = <FailedLine text={errorTitle} retryLabel="Retry evidence" onRetry={onRetry} />;
  return (
    <CollapseCard icon={<StrokeIcon name="folder" />} title={title} isOpen={isOpen} onOpenChange={onOpenChange}>
      {content}
    </CollapseCard>
  );
}
