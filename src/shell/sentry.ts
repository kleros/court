import { browserTracingIntegration, captureException, captureMessage, init, withScope } from "@sentry/browser";
import type { ErrorInfo } from "react";
import { env } from "../env.ts";

/**
 * Boot step 4: Sentry as the court has always started it, with the DSN and the deploy's name from the settings, the
 * release named by the app's version, browser tracing and the SDK's default integrations, and no sample rate. Without a
 * DSN nothing starts, and every report below does nothing. Boot runs it after the email confirmation link has left the
 * address bar, so no report or breadcrumb carries it.
 */
export function initSentry(): void {
  if (env.sentryDsn === undefined) return;
  init({
    dsn: env.sentryDsn,
    environment: env.sentryEnvironment,
    release: env.sentryRelease,
    integrations: [browserTracingIntegration()],
  });
}

/** Reports an error a boundary caught, with each key of React's errorInfo as an extra. */
export function reportRenderError(error: unknown, errorInfo: ErrorInfo): void {
  withScope((scope) => {
    for (const [key, value] of Object.entries(errorInfo)) scope.setExtra(key, value);
    captureException(error);
  });
}

/**
 * Reports that AppKit has registered its embedded wallet, which keeps Connect off: a setting on the Reown dashboard
 * turned it on. The message names no account.
 */
export function reportEmbeddedWallet(): void {
  captureMessage(
    "Connect is off: AppKit registered its embedded wallet, which the Reown dashboard turned on.",
    "error",
  );
}
