// A shipped file other than src/shell/sentry.ts importing Sentry, statically and lazily.
export { captureException } from "@sentry/browser";
export const loadSentry = () => import("@sentry/browser");
