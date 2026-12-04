// Types only: the tests' mock of @sentry/browser imports this module, so a value import of the SDK here would wait on
// that mock.
import type { BrowserOptions, createTransport } from "@sentry/browser";

/** Every envelope the SDK sent, as text, in order; the test's stand-in for Sentry's ingest. */
export const sentEnvelopes: string[] = [];

/** The options of every init call, as the app passed them (before the stub transport is added). */
export const initOptions: BrowserOptions[] = [];

/**
 * A transport, built with the SDK's own createTransport, that keeps each envelope here and answers as Sentry's ingest
 * does, so nothing leaves the test.
 */
export function stubTransport(create: typeof createTransport): NonNullable<BrowserOptions["transport"]> {
  return (options) =>
    create(options, (request) => {
      sentEnvelopes.push(typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body));
      return Promise.resolve({ statusCode: 200 });
    });
}

/** The JSON items of the envelopes sent so far: each envelope's header, item headers and payloads. */
function envelopeItems(): Record<string, unknown>[] {
  return sentEnvelopes.flatMap((envelope) =>
    envelope
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>),
  );
}

/** The events (errors and messages) among the envelopes sent so far. */
export function sentEvents(): Record<string, unknown>[] {
  return envelopeItems().filter((item) => "exception" in item || "message" in item);
}
