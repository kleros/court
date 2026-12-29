import { browserTracingIntegration, captureException, captureMessage, init, withScope } from "@sentry/browser";
import type { ErrorInfo } from "react";
import { env } from "../env.ts";

/** A calendar names its days and its month, and the day a juror picks there can be the answer of a vote. */
function isInCalendar(target: unknown): boolean {
  return target instanceof Element && target.closest("[role='application']") !== null;
}

/**
 * Starts Sentry with the previous app's options, kept: the DSN and the deploy's name from the settings, the release
 * named by the app's version, browser tracing, and no sample rate. Only the clicks in a calendar are left out of the
 * trail that goes with a report. Without a DSN nothing starts, and every report below sends nothing. Boot runs it after
 * the email confirmation link has left the address bar, so no report or breadcrumb carries it.
 */
export function initSentry(): void {
  if (env.sentryDsn === undefined) return;
  init({
    dsn: env.sentryDsn,
    environment: env.sentryEnvironment,
    release: env.sentryRelease,
    integrations: [browserTracingIntegration()],
    beforeBreadcrumb: (breadcrumb, hint) =>
      isInCalendar((hint?.event as Event | undefined)?.target) ? null : breadcrumb,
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
