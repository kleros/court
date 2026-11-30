import { createAppRoutes, type CasePageProps, type PageProps } from "./routing/index.ts";

/** A page's place until it is built: its name and the chain it shows. */
function placeholder(name: string) {
  return function Placeholder({ chainLabel }: PageProps) {
    return (
      <main>
        <h1>{name}</h1>
        <p>{chainLabel}</p>
      </main>
    );
  };
}

function CasePlaceholder({ chainLabel, caseId, followedFromLabel }: CasePageProps) {
  const id = caseId.toString();
  return (
    <main>
      <h1>Case {id}</h1>
      <p>{chainLabel}</p>
      {followedFromLabel !== undefined && (
        <p>
          This is case {id} on {chainLabel}. It is a different case from case {id} on {followedFromLabel}.
        </p>
      )}
    </main>
  );
}

/** The app's routes over its pages. */
export const AppRoutes = createAppRoutes({
  Home: placeholder("Home"),
  EmailConfirmation: placeholder("Email confirmation"),
  Courts: placeholder("Courts"),
  Cases: placeholder("My Cases"),
  Case: CasePlaceholder,
  Tokens: placeholder("Buy PNK"),
  ConvertPnk: placeholder("Convert PNK"),
});
