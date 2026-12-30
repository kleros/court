import { beforeAll, describe, expect, it, vi } from "vitest";
import { initOptions, sentEnvelopes } from "../test/sentry/stubTransport.ts";

vi.mock("@sentry/browser", async (importOriginal) =>
  (await import("../test/sentry/stubTransport.ts")).withStubTransport(
    await importOriginal<typeof import("@sentry/browser")>(),
  ),
);

let sentry: typeof import("./sentry.ts");
let isInitialized: typeof import("@sentry/browser").isInitialized;
let flush: typeof import("@sentry/browser").flush;

beforeAll(async () => {
  // The test setup leaves the DSN blank, as a deploy without one.
  sentry = await import("./sentry.ts");
  ({ isInitialized, flush } = await import("@sentry/browser"));
});

describe("Sentry without a DSN", () => {
  it("does not start", () => {
    sentry.initSentry();
    expect(initOptions).toEqual([]);
    expect(isInitialized()).toBe(false);
  });

  it("sends nothing for a render error or the embedded wallet", async () => {
    sentry.initSentry();
    sentry.reportRenderError(new Error("render-error-sentinel"), { componentStack: "" });
    sentry.reportEmbeddedWallet();
    await flush(500);
    expect(sentEnvelopes).toEqual([]);
  });
});
