import { createAppRoutes, type CasePageProps, type PageProps } from "./routing/index.ts";
import { PageHead, ScreenPage } from "./ui/index.ts";

/** A page's place until it is built: its head with its name and the chain it shows. */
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

export const AppRoutes = createAppRoutes({
  Home: placeholder("Home"),
  EmailConfirmation: placeholder("Email confirmation"),
  Courts: placeholder("Courts"),
  Cases: placeholder("My Cases"),
  Case: CasePlaceholder,
  Tokens: placeholder("Buy PNK"),
  ConvertPnk: placeholder("Convert PNK"),
});
