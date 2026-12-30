import { useEffect, useState, type ErrorInfo } from "react";
import { confirmEmail, type EmailConfirmationOutcome } from "../../core/index.ts";
import { useEmailSettingsInvalidation, useServices } from "../../data/index.ts";
import { startEmailConfirmation, type EmailConfirmationPageProps as RoutedProps } from "../../routing/index.ts";
import { BusyLine, LiveNotice, Page, PageHead, QueryState, SCREEN_PAGE, SectionBoundary } from "../../ui/index.ts";
import { confirmationLine } from "./confirmationWords.ts";

interface EmailConfirmationPageProps extends RoutedProps {
  /** Reports a section that failed to draw, once; injected, so pages import no reporting code. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/**
 * The confirmation of the link this document was opened with: sent once per document, so a remount or Back to its
 * entry shows the same outcome. A confirmed email makes an open view of that account's settings read them again.
 */
export function EmailConfirmationPage({ chainLabel, entryId, onError }: Readonly<EmailConfirmationPageProps>) {
  const services = useServices();
  const invalidate = useEmailSettingsInvalidation();
  const [outcome, setOutcome] = useState<EmailConfirmationOutcome>();
  useEffect(() => {
    // Routing shows this page only for the entry that owns the confirmation, so a promise always comes back.
    void startEmailConfirmation(entryId, async (params) => {
      const result = await confirmEmail(services.atlas, services.config, params);
      if (result.outcome === "confirmed") invalidate(result.address);
      return result;
    })?.then(setOutcome);
  }, [entryId, services, invalidate]);
  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <PageHead
        title="Email confirmation"
        chain={chainLabel}
        below={
          <SectionBoundary failure="The confirmation could not be shown." onError={onError}>
            <QueryState
              isLoading={outcome === undefined}
              data={outcome}
              loading={<BusyLine text="Confirming email..." />}
            >
              {(shown) => (
                <LiveNotice
                  {...confirmationLine(shown)}
                  // The address is one 42-character word with no break: on a phone it would run past the card.
                  className={shown.outcome === "confirmed" ? "wrap-anywhere" : undefined}
                />
              )}
            </QueryState>
          </SectionBoundary>
        }
      />
    </Page>
  );
}
