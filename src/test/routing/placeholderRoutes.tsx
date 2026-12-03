import { createAppRoutes, type CasePageProps, type PageProps } from "../../routing/index.ts";
import { PageHead, ScreenPage } from "../../ui/index.ts";

// Test support only: the app's routes with every page a placeholder that shows its name and chain, for tests of
// routing itself, so a page's own reads and controls (and the providers they need) are not part of what they check.

function placeholder(name: string) {
  return function Placeholder({ chainLabel }: PageProps) {
    return (
      <ScreenPage>
        <PageHead title={name} chain={chainLabel} />
      </ScreenPage>
    );
  };
}

function CasePlaceholder({ chainLabel, caseId, followedFromLabel }: CasePageProps) {
  const id = caseId.toString();
  return (
    <ScreenPage>
      <PageHead title={`Case ${id}`} chain={chainLabel}>
        {followedFromLabel !== undefined && (
          <p>
            This is case {id} on {chainLabel}. It is a different case from case {id} on {followedFromLabel}.
          </p>
        )}
      </PageHead>
    </ScreenPage>
  );
}

export const PlaceholderRoutes = createAppRoutes({
  Home: placeholder("Home"),
  EmailConfirmation: placeholder("Email confirmation"),
  Courts: placeholder("Courts"),
  JoinCourt: placeholder("Join a Court"),
  Cases: placeholder("My Cases"),
  Case: CasePlaceholder,
  Tokens: placeholder("Buy PNK"),
  ConvertPnk: placeholder("Convert PNK"),
});
