import { describe, it, vi } from "vitest";
import {
  CONFIRMATION_ADDRESS,
  CONFIRMATION_TOKEN,
  expectNoConfirmationLeak,
} from "../test/sentry/confirmationReport.ts";

// One document per file: the SDK keeps its state on the page for good, as a browser tab does.
vi.mock("@sentry/browser", async (importOriginal) =>
  (await import("../test/sentry/stubTransport.ts")).withStubTransport(
    await importOriginal<typeof import("@sentry/browser")>(),
  ),
);

describe("a document opened with the confirmation link in the hash", () => {
  // The helper imports the SDK, boot and the reporter one after another once the link is in the address bar, which
  // can take longer than vitest's 5 s default on a busy machine.
  it("reports a render error whose envelope holds neither the address nor the token, in any part", async () => {
    await expectNoConfirmationLeak(
      `/1/#/settings/email-confirmation?address=${CONFIRMATION_ADDRESS}&token=${CONFIRMATION_TOKEN}`,
    );
  }, 30_000);
});
