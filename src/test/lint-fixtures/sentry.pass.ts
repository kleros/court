// Reporting through a function the caller passes in, with no Sentry import.
export function report(capture: (error: unknown) => void, error: unknown): void {
  capture(error);
}
