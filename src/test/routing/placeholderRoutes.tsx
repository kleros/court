import { createAppRoutes, type AppPages, type CasePageProps, type PageProps } from "../../routing/index.ts";
import { Page, PageHead, SCREEN_PAGE } from "../../ui/index.ts";

// The app's routes with every page a placeholder that shows its name and chain, for tests of
// routing itself, so a page's own reads and controls (and the providers they need) are not part of what they check.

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

/** The pages themselves, for a test that puts one real page among them. */
export const PLACEHOLDERS: AppPages = {
  Home: placeholder("Home"),
  EmailConfirmation: placeholder("Email confirmation"),
  Courts: placeholder("Courts"),
  JoinCourt: placeholder("Join a Court"),
  Cases: placeholder("My Cases"),
  Case: CasePlaceholder,
  Tokens: placeholder("Buy PNK"),
  ConvertPnk: placeholder("Convert PNK"),
};

export const PlaceholderRoutes = createAppRoutes(PLACEHOLDERS);
