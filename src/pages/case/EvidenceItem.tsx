import type { ErrorInfo, ReactNode } from "react";
import { explorerAddressUrl, isSenderAddress, type CaseFileLoad, type CourtChainId } from "../../core/index.ts";
import type { EvidenceFile, ShownEvidence } from "../../data/index.ts";
import { Attachment, PlainText, SafeMarkdown } from "../../safe-content/index.ts";
import {
  CARD_LINK,
  cn,
  ExternalLink,
  FailedLine,
  InfoLine,
  shortenAddress,
  Skeleton,
  StrokeIcon,
} from "../../ui/index.ts";
import { usePolicyNavigate } from "../../widgets/index.ts";
import { CaseLink } from "./caseLinks.tsx";
import { fieldsOf, textOf } from "./caseView.ts";
import { aliasOf, submissionDate } from "./evidenceView.ts";

type OnError = (error: unknown, errorInfo: ErrorInfo) => void;

interface SenderProps {
  readonly chainId: CourtChainId;
  /** The sender as the index gives it, unchecked. */
  readonly sender: unknown;
  readonly shown: CaseFileLoad | undefined;
}

/** Who submitted it. The address always shows: a name in the case file is its creator's word. */
function Sender({ chainId, sender, shown }: SenderProps) {
  if (!isSenderAddress(sender)) return <span>Sender not readable</span>;
  const alias = aliasOf(sender, shown);
  return (
    <span className="min-w-0 wrap-anywhere">
      {"Submitted By: "}
      {alias !== undefined && (
        <>
          <bdi>{alias}</bdi>
          {" (name from the case file), "}
        </>
      )}
      {/* The kit link's trailing arrow (its last span) is hidden. */}
      <ExternalLink href={explorerAddressUrl(chainId, sender)} className={cn(CARD_LINK, "[&>span:last-child]:hidden")}>
        {shortenAddress(sender)}
      </ExternalLink>
    </span>
  );
}

const NOT_EVIDENCE = <InfoLine muted>This file is not in the evidence format.</InfoLine>;

/** The submission's own words and file. */
function LoadedFile({ json, onError }: { readonly json: unknown; readonly onError: OnError }) {
  const onNavigate = usePolicyNavigate();
  const fields = fieldsOf(json);
  // Core lets a number stand for a text in these.
  const words = (name: string) => (typeof fields[name] === "number" ? String(fields[name]) : textOf(fields, name));
  const title = words("title") ?? words("name");
  const description = words("description");
  const uri = textOf(fields, "fileURI");
  if (title === undefined && description === undefined && uri === undefined) return NOT_EVIDENCE;
  return (
    <div className="flex flex-col gap-1">
      {title !== undefined && <h3 className="text-base font-semibold wrap-anywhere">{title}</h3>}
      {description !== undefined && (
        <SafeMarkdown
          text={description}
          picturesAsLinks
          onNavigate={onNavigate}
          LeavingLink={CaseLink}
          onError={onError}
          className="text-base"
        />
      )}
      {uri !== undefined && (
        <div className="mt-2">
          <Attachment
            uri={uri}
            fileType={textOf(fields, "fileTypeExtension")}
            label="Evidence file"
            labelHidden
            LeavingLink={CaseLink}
            Icon={StrokeIcon}
          />
        </div>
      )}
    </div>
  );
}

function fileContent(uri: string | undefined, file: EvidenceFile, onError: OnError): ReactNode {
  if (file.state === "loaded") return <LoadedFile json={file.evidenceJSON} onError={onError} />;
  if (file.state === "too-large") return <InfoLine muted>This evidence file is too large to show.</InfoLine>;
  if (file.state === "not-json" || file.state === "invalid") return NOT_EVIDENCE;
  if (uri === undefined || uri.trim() === "") return <InfoLine muted>This evidence has no readable address.</InfoLine>;
  // Outside SafeMarkdown, so PlainText makes no link of an address in it.
  return (
    <>
      <p className="text-klerosUIComponentsSecondaryText text-sm">Not a file: this is what was submitted</p>
      <PlainText text={uri} className="bg-klerosUIComponentsMediumPurple rounded-base mt-1 px-4 py-3 text-base" />
    </>
  );
}

interface EvidenceItemProps {
  readonly chainId: CourtChainId;
  readonly item: ShownEvidence;
  /** The case's file, when it may be shown, for the names it has for addresses. */
  readonly shown: CaseFileLoad | undefined;
  /** The list says that no date could be read, so the item does not. */
  readonly datesFailed: boolean;
  readonly onError: OnError;
}

/** One submission: its date and sender, then its file or what stands for it. */
export function EvidenceItem({ chainId, item, shown, datesFailed, onError }: EvidenceItemProps) {
  const { entry, file } = item;
  const date = submissionDate(entry.submittedAt);
  let content: ReactNode;
  if (file.data !== undefined) content = fileContent(entry.uri, file.data, onError);
  else if (file.isError)
    content = <FailedLine text={file.errorTitle} retryLabel="Reload this evidence" onRetry={file.onRetry} />;
  else
    content = (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-5 w-64 max-w-full" />
        <Skeleton className="h-4 w-full" />
      </div>
    );
  return (
    <li className="relative pb-6 pl-6 sm:pl-8">
      <span
        aria-hidden="true"
        className="bg-klerosUIComponentsStroke absolute top-5 bottom-0 left-2 w-0.5 -translate-x-1/2"
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 16 10"
        className="fill-klerosUIComponentsSecondaryPurple absolute top-1 left-0 h-2.5 w-4"
      >
        <polygon points="5,0 16,0 11,10 0,10" />
      </svg>
      <div className="text-klerosUIComponentsSecondaryText flex flex-wrap items-baseline gap-x-4 text-sm">
        {date !== undefined && <span className="text-klerosUIComponentsPrimaryText font-semibold">{date}</span>}
        {date === undefined && !datesFailed && <span>Date not available</span>}
        <Sender chainId={chainId} sender={entry.submittedBy} shown={shown} />
      </div>
      <div className="mt-2">{content}</div>
    </li>
  );
}
