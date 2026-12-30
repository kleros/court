import type { ErrorInfo, ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import type { CaseGroup, CourtChainId } from "../../core/index.ts";
import { showsFailure, useMyCases, type DashboardRead, type MyCases } from "../../data/index.ts";
import { casesTab, paths, useSubject, type PageProps } from "../../routing/index.ts";
import {
  Card,
  cn,
  EmptyCard,
  FailedLine,
  Page,
  PageHead,
  SCREEN_PAGE,
  SectionBoundary,
  StaleNotice,
  Tabs,
} from "../../ui/index.ts";
import { useConnect, useWallet } from "../../wallet/index.ts";
import { ConnectCard } from "../../widgets/index.ts";
import { LoadingCard, MyCaseCard } from "./MyCaseCard.tsx";

export interface CasesPageProps extends PageProps {
  /** Reports a card that failed to draw, once; injected, so pages import no reporting code. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/** The tabs: each one's cases, its words, and what an empty one calls its cases. */
const TABS = [
  ["vote-pending", "Vote Pending", "pending"],
  ["active", "In Progress", "active"],
  ["closed", "Closed", "closed"],
] as const;

// The cards carry the space below them, because in Firefox a row gap of the list makes a card's own rows higher.
const Cards = ({ children }: { readonly children: ReactNode }) => (
  <div className="-mb-4 grid gap-x-4 *:mb-4 *:min-w-0 md:grid-cols-2 lg:-mb-6 lg:gap-x-6 lg:*:mb-6 xl:grid-cols-3">
    {children}
  </div>
);

const LoadingCards = () => (
  <Cards>
    <LoadingCard />
    <LoadingCard />
    <LoadingCard />
  </Cards>
);

interface CaseListProps {
  readonly chainId: CourtChainId;
  readonly read: DashboardRead<MyCases>;
  /** Which of the cases it lists, and what its empty sentence calls them. */
  readonly group: CaseGroup;
  readonly word: string;
  readonly onError: CasesPageProps["onError"];
}

/** The juror's cases of one tab. */
function CaseList({ chainId, read, group, word, onError }: CaseListProps) {
  if (showsFailure(read))
    return (
      <Card fluid className="p-4 sm:p-6">
        <FailedLine text={read.errorTitle} retryLabel="Retry cases" onRetry={read.onRetry} retrying={read.retrying} />
      </Card>
    );
  if (read.data === undefined) return <LoadingCards />;
  const cases = read.data.cases.filter((each) => each.group === group);
  if (cases.length === 0) return <EmptyCard icon="folder" title={`You don’t have any ${word} cases.`} />;
  return (
    <Cards>
      {cases.map((each) => (
        <SectionBoundary
          key={each.disputeId.toString()}
          failure="The case could not be shown."
          onError={onError}
          className="row-span-3"
        >
          <MyCaseCard chainId={chainId} myCase={each} />
        </SectionBoundary>
      ))}
    </Cards>
  );
}

/** My Cases: every case the connected account was drawn in, in the tab the address names. */
export function CasesPage({ chainLabel, onError }: Readonly<CasesPageProps>) {
  const subject = useSubject();
  const { chainId, account } = subject;
  const wallet = useWallet();
  const connect = useConnect();
  const { search } = useLocation();
  const navigate = useNavigate();
  const read = useMyCases(subject, "Your cases could not load.");

  let body: ReactNode;
  if (account !== undefined)
    body = (
      <Tabs
        selectedKey={casesTab(search)}
        onSelectionChange={(tab) => {
          void navigate(paths.cases(chainId, tab as CaseGroup), { replace: true });
        }}
        // The library drops its own classes for the bar when it is given any, so they stand here before the ground's.
        // The focus ring is drawn inside a tab, because the bar cuts what is outside.
        tabListProps={{
          "aria-label": "My Cases",
          className: cn(
            "box-border flex h-fit w-full flex-wrap overflow-hidden rounded-base border border-klerosUIComponentsStroke bg-klerosUIComponentsWhiteBackground",
            "*:data-focus-visible:outline-klerosUIComponentsPrimaryText *:data-focus-visible:outline-2 *:data-focus-visible:-outline-offset-2",
          ),
        }}
        panelClassName="pt-4 lg:pt-6"
        items={TABS.map(([group, text, word]) => ({
          id: group,
          text,
          value: group,
          content: <CaseList chainId={chainId} read={read} group={group} word={word} onError={onError} />,
        }))}
      />
    );
  else if (connect.waiting) body = <LoadingCards />;
  else if (wallet.kind !== "connected") body = <ConnectCard chainId={chainId} />;

  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <StaleNotice reads={[read]} />
      <PageHead title="My Cases" chain={chainLabel} compactOnPhone>
        <p>Select a case you have been drawn in, study the evidence, and vote.</p>
      </PageHead>
      {body}
    </Page>
  );
}
