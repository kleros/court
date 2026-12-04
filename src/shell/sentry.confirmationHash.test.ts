import { describe, expect, it, vi } from "vitest";
import { stubTestEnv } from "../test/env.ts";
import { sentEvents } from "../test/sentry/stubTransport.ts";

// The real SDK, its init handed a transport that keeps each envelope in the test instead of sending it. One document
// per file: the SDK keeps its state on the page for good, as a browser tab does.
vi.mock("@sentry/browser", async (importOriginal) => {
  const sentry = await importOriginal<typeof import("@sentry/browser")>();
  const stub = await import("../test/sentry/stubTransport.ts");
  return {
    ...sentry,
    init: (options: Parameters<typeof sentry.init>[0] = {}) => {
      stub.initOptions.push(options);
      return sentry.init({ ...options, transport: stub.stubTransport(sentry.createTransport) });
    },
  };
});

describe("a document opened with the confirmation link in the hash", () => {
  // The helper imports the SDK, boot and the reporter one after another once the link is in the address bar, which
  // can take longer than vitest's 5 s default on a busy machine.
  it("reports a render error whose envelope holds neither the address nor the token, in any part", async () => {
    // src/env.ts reads the settings when it is first imported: by sentry.ts, through the helper below.
    stubTestEnv({ REACT_APP_SENTRY_ENDPOINT: "https://testpublickey@sentry.invalid/42" });
    const { CONFIRMATION_ADDRESS, CONFIRMATION_TOKEN, reportAfterBootAt } =
      await import("../test/sentry/confirmationReport.ts");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const sent = await reportAfterBootAt(
      `/1/#/settings/email-confirmation?address=${CONFIRMATION_ADDRESS}&token=${CONFIRMATION_TOKEN}`,
    );
    const [event] = sentEvents() as { exception?: unknown; request?: { url?: string }; breadcrumbs?: unknown[] }[];
    expect(event?.exception).toBeDefined();
    expect(event?.request?.url).toBe(`${window.location.origin}/1/`);
    expect(sent.toLowerCase()).not.toContain(CONFIRMATION_ADDRESS.toLowerCase());
    expect(sent.toLowerCase()).not.toContain(CONFIRMATION_ADDRESS.slice(2).toLowerCase());
    expect(sent).not.toContain(CONFIRMATION_TOKEN);
  }, 30_000);
});
