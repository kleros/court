import { Component, type ErrorInfo, type ReactNode } from "react";
import { CrashScreen } from "../ui/index.ts";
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
    return (
      <CrashScreen
        onReload={() => {
          window.location.reload();
        }}
      />
    );
  }
}
