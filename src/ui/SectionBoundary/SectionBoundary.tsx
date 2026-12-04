import { ErrorState } from "@kleros/ui-components-library/kit";
import { Component, type ErrorInfo, type ReactNode } from "react";

export interface SectionBoundaryProps {
  /** What failed, as the fallback says it: "The header could not be shown." */
  failure: string;
  /** Reports the error once; injected, so src/ui imports no reporting code. */
  onError: (error: unknown, errorInfo: ErrorInfo) => void;
  children: ReactNode;
  /** Extra classes for the fallback, merged last. */
  className?: string;
}

interface SectionBoundaryState {
  readonly failed: boolean;
}

/**
 * A part of the frame that fails alone: when a child throws while rendering, the part shows the library's ErrorState
 * with a fixed sentence and Retry (render the children again), announced as an alert, and the rest of the page keeps
 * working. The error's own text is never shown.
 */
export class SectionBoundary extends Component<SectionBoundaryProps, SectionBoundaryState> {
  override state: SectionBoundaryState = { failed: false };

  static getDerivedStateFromError(): SectionBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    this.props.onError(error, errorInfo);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className={this.props.className}>
        <ErrorState
          title={this.props.failure}
          onRetry={() => {
            this.setState({ failed: false });
          }}
        />
      </div>
    );
  }
}
