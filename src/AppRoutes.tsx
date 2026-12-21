import { CourtsPage, JoinCourtPage } from "./pages/courts/index.ts";
import { EmailConfirmationPage } from "./pages/email-confirmation/index.ts";
import {
  createAppRoutes,
  type CasePageProps,
  type EmailConfirmationPageProps,
  type JoinCourtPageProps,
  type PageProps,
} from "./routing/index.ts";
import { reportRenderError } from "./shell/sentry.ts";
import { Page, PageHead, SCREEN_PAGE } from "./ui/index.ts";

/** A page's place until it is built: its head with its name and the chain it shows. */
function placeholder(name: string) {
  return function Placeholder({ chainLabel }: PageProps) {
    return (
      <Page gap={4} className={SCREEN_PAGE}>
        <PageHead title={name} chain={chainLabel} />
      </Page>
    );
  };
}

function CasePlaceholder({ chainLabel, caseId, followedFromLabel }: CasePageProps) {
  const id = caseId.toString();
  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <PageHead title={`Case ${id}`} chain={chainLabel}>
        {followedFromLabel !== undefined && (
          <p>
            This is case {id} on {chainLabel}. It is a different case from case {id} on {followedFromLabel}.
          </p>
        )}
      </PageHead>
    </Page>
  );
}

// The pages get the shell's reporter here, for their section boundaries, because pages never import the shell.
function Courts(props: PageProps) {
  return <CourtsPage {...props} onError={reportRenderError} />;
}

function JoinCourt(props: JoinCourtPageProps) {
  return <JoinCourtPage {...props} onError={reportRenderError} />;
}

function EmailConfirmation(props: EmailConfirmationPageProps) {
  return <EmailConfirmationPage {...props} onError={reportRenderError} />;
}

export const AppRoutes = createAppRoutes({
  Home: placeholder("Home"),
  EmailConfirmation,
  Courts,
  JoinCourt,
  Cases: placeholder("My Cases"),
  Case: CasePlaceholder,
  Tokens: placeholder("Buy PNK"),
  ConvertPnk: placeholder("Convert PNK"),
});
