import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, CourtLogo, FrameLayout, LiveNotice, Page, SCREEN_PAGE } from "../ui/index.ts";
import { reportRenderError } from "./sentry.ts";

interface RootErrorBoundaryProps {
  readonly children: ReactNode;
}

/**
 * The boundary around the whole app: a render error nothing below caught replaces the app with the crash screen, and is
 * reported once. Its Reload is the app's one reload: the user's way out once nothing else works; nothing reloads by
 * itself.
 */
export class RootErrorBoundary extends Component<RootErrorBoundaryProps, { readonly failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    reportRenderError(error, errorInfo);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    // The crash screen needs nothing the crash may have taken (no router, theme store or wallet) and never shows the
    // error's text.
    return (
      <FrameLayout
        header={
          <div className="mx-auto flex h-18 w-full max-w-6xl items-center px-4">
            <span role="img" aria-label="Kleros Court">
              <CourtLogo />
            </span>
          </div>
        }
      >
        <Page gap={4} className={SCREEN_PAGE}>
          <LiveNotice
            variant="error"
            title="Something went wrong"
            msg="Kleros Court stopped working on this page. Reload it to try again."
          />
          <div>
            <Button
              text="Reload"
              onPress={() => {
                window.location.reload();
              }}
            />
          </div>
        </Page>
      </FrameLayout>
    );
  }
}
