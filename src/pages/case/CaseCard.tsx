import { type ErrorInfo, type ReactNode } from "react";
import type { CaseFileLoad } from "../../core/index.ts";
import {
  showsFailure,
  useServices,
  type CaseFileView,
  type CaseSnapshot,
  type FirstCourt,
  type SectionData,
} from "../../data/index.ts";
import { paths } from "../../routing/index.ts";
import { Attachment, EvidenceDisplayFrame, SafeMarkdown } from "../../safe-content/index.ts";
import {
  CARD_LINK,
  CardFrame,
  CourtPath,
  FailedLine,
  InfoLine,
  PageLink,
  Skeleton,
  StrokeIcon,
} from "../../ui/index.ts";
import { numberedCourt, RouterLink, usePolicyNavigate, type CourtLabel } from "../../widgets/index.ts";
import type { Answers } from "./answers.ts";
import { CaseLink } from "./caseLinks.tsx";
import { caseView } from "./caseView.ts";
import { caseNotices, PASSING_REASONS } from "./notices.tsx";
import { BodySkeleton, TitleSkeleton } from "./skeletons.tsx";

interface FrameProps {
  /** The case's title and its court. */
  readonly head: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

function Frame({ head, actions, children }: FrameProps) {
  return (
    <CardFrame
      icon={<StrokeIcon name="gavel" />}
      head={
        <>
          <div className="min-w-0 flex-1 px-4 py-3 sm:pl-0">{head}</div>
          {actions !== undefined && <div className="px-4 pb-3 sm:py-2 sm:pr-6 sm:pl-0">{actions}</div>}
        </>
      }
    >
      {children}
    </CardFrame>
  );
}

export function CaseCardSkeleton() {
  return (
    <Frame
      head={
        <>
          <TitleSkeleton />
          <Skeleton className="mt-1 h-4 w-56 max-w-full" />
        </>
      }
    >
      <BodySkeleton lines={2} />
    </Frame>
  );
}

interface CaseCourtProps {
  readonly courtId: bigint;
  readonly path: SectionData<readonly bigint[]>;
  /** The names of the path's courts, in its order. */
  readonly labels: readonly CourtLabel[];
}

/** The courts from the General Court down to the case's own, each by its name. */
function CaseCourt({ courtId, path, labels }: CaseCourtProps) {
  const failed = [showsFailure(path) ? path : undefined, ...labels.map((label) => label.failed)].filter(
    (read) => read !== undefined,
  );
  if (path.isPending) return <Skeleton className="mt-1 h-4 w-56 max-w-full" />;
  return (
    <>
      <CourtPath
        strongEnd
        courts={
          path.data === undefined
            ? [{ id: courtId.toString(), name: numberedCourt(courtId) }]
            : path.data.map((id, index) => ({ id: id.toString(), name: labels[index]?.name }))
        }
        className="text-klerosUIComponentsSecondaryText mt-0.5 text-sm"
      />
      {failed.length > 0 && (
        <FailedLine
          text={path.errorTitle}
          retryLabel="Retry court name"
          onRetry={() => {
            for (const read of failed) read.onRetry();
          }}
        />
      )}
    </>
  );
}

const FIRST_COURT_UNKNOWN = "The court this case started in could not be read.";

/** Why the policies are not those of the court the case started in; nothing while that court is known or being read. */
function FirstCourtNotice({ firstCourt }: { readonly firstCourt: FirstCourt }) {
  if (firstCourt.status === "failed")
    return <FailedLine text={FIRST_COURT_UNKNOWN} retryLabel="Retry the first court" onRetry={firstCourt.onRetry} />;
  if (firstCourt.status !== "unbound") return null;
  return (
    <div role="status">
      <InfoLine muted>
        {FIRST_COURT_UNKNOWN}
        {PASSING_REASONS.includes(firstCourt.reason) && " Refresh the page to check again."}
      </InfoLine>
    </div>
  );
}

interface CaseCardProps extends Pick<CaseCourtProps, "path" | "labels"> {
  readonly snapshot: CaseSnapshot;
  /** The court the case started in, whose policies are the case's. */
  readonly firstCourt: FirstCourt;
  readonly file: CaseFileView;
  /** `file`, when it may be shown. */
  readonly shown: CaseFileLoad | undefined;
  readonly answers: Answers;
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/** What the case is about, as its case file says it, and the court that decides it. */
export function CaseCard(props: CaseCardProps) {
  const { snapshot, path, labels, firstCourt, file, shown, answers, onError } = props;
  const { chainId, dispute } = snapshot;
  const { config } = useServices();
  const onNavigate = usePolicyNavigate();
  const notices = caseNotices(snapshot, file, shown, answers.lookAlikes);
  const view = shown === undefined ? undefined : caseView(config, snapshot, shown);
  const isLoading = file.status === "loading" && view === undefined;

  let title: ReactNode = <div aria-hidden="true" className="h-7 max-sm:hidden" />;
  if (isLoading) title = <TitleSkeleton />;
  else if (view?.title !== undefined)
    title = <h2 className="text-lg font-semibold text-pretty wrap-anywhere sm:text-xl">{view.title}</h2>;

  let display: ReactNode;
  if (view?.questionPage !== undefined)
    display = (
      <div>
        <CaseLink href={view.questionPage} className={CARD_LINK}>
          View on reality.eth
        </CaseLink>
      </div>
    );
  else if (view?.display?.kind === "frame")
    display = <EvidenceDisplayFrame src={view.display.src} reviewed={view.display.reviewed} />;
  else if (view?.display !== undefined)
    display = (
      <InfoLine>
        This case has a page on another website:{" "}
        <CaseLink href={new URL(view.display.url).href} className={CARD_LINK}>
          {view.display.url.replace("https://", "")}
        </CaseLink>
      </InfoLine>
    );

  return (
    <Frame
      head={
        <>
          {title}
          <CaseCourt courtId={dispute.subcourtID} path={path} labels={labels} />
        </>
      }
      actions={
        firstCourt.status === "loading" ? (
          <Skeleton className="h-9 w-32" />
        ) : (
          <PageLink
            to={paths.joinCourt(chainId, firstCourt.status === "known" ? firstCourt.courtId : dispute.subcourtID)}
            linkAs={RouterLink}
            variant="outlined"
            icon="document"
            className="gap-2"
          >
            {firstCourt.status === "known" ? "Policies" : "Policies of the current court"}
          </PageLink>
        )
      }
    >
      <FirstCourtNotice firstCourt={firstCourt} />
      {notices}
      {isLoading && <BodySkeleton lines={2} />}
      {view?.description !== undefined && (
        <SafeMarkdown
          text={view.description}
          onNavigate={onNavigate}
          LeavingLink={CaseLink}
          onError={onError}
          className="text-base sm:text-lg"
        />
      )}
      {display}
      {(view?.application !== undefined || view?.document !== undefined) && (
        <div className="border-klerosUIComponentsStroke flex flex-col items-start gap-x-12 gap-y-2 border-t pt-4 sm:flex-row sm:items-center">
          {view.application !== undefined && (
            <CaseLink href={view.application} className={CARD_LINK}>
              Go to the Arbitrable Application
            </CaseLink>
          )}
          {view.document !== undefined && (
            <Attachment
              uri={view.document.uri}
              fileType={view.document.fileType}
              label="Primary Documents"
              LeavingLink={CaseLink}
              Icon={StrokeIcon}
            />
          )}
        </div>
      )}
    </Frame>
  );
}
