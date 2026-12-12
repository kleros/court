import { expect, vi } from "vitest";
import { stubTestEnv } from "../env.ts";
import { sentEnvelopes, sentEvents } from "./stubTransport.ts";

/** Distinct sentinels: the confirmation link's address and token, and the account a wallet connected with. */
export const CONFIRMATION_ADDRESS = "0x00000000000000000000000000000000C0ffEe01";
export const CONFIRMATION_TOKEN = "confirmation-token-sentinel-5e1";
const CONNECTED_ACCOUNT = "0x000000000000000000000000000000000A11Ce02";

/**
 * Opens `url` as a document whose boot starts the real Sentry (with the test's stub transport), the other factories
 * doubles; then logs a console line naming a connected account (not the confirmation address), reports a render error
 * as a boundary reports it, and flushes the SDK. Returns every envelope sent, as text. The address bar holds `url`
 * before the SDK, boot or the reporter is imported, as in a browser, so a module that reads the location when it is
 * imported sees the link too.
 */
export async function reportAfterBootAt(url: string): Promise<string> {
  window.history.replaceState(null, "", url);
  const { initSentry, reportRenderError } = await import("../../shell/sentry.ts");
  const { boot } = await import("../../shell/boot.ts");
  const { flush } = await import("@sentry/browser");
  document.body.innerHTML = '<div id="root"></div>';
  boot(window, {
    initSentry,
    browserStorage: () => undefined,
    createTheme: () => ({ get: () => "light" as const, subscribe: () => () => undefined }),
    createWallet: () => ({ setThemeMode: () => undefined }),
    createServices: () => ({}),
    createQueryClient: () => ({}),
    render: () => undefined,
  });
  console.info(`Connected ${CONNECTED_ACCOUNT}`);
  reportRenderError(new Error("render-error-after-boot"), { componentStack: "\n    at Page" });
  await flush(2000);
  return sentEnvelopes.join("\n");
}

/**
 * Starts Sentry with a DSN in a document opened at `url` (reportAfterBootAt) and checks what it sent: the render error,
 * its request URL as `url`'s origin and path (resolved on the window's origin; no search or hash), the console line's
 * connected account, and neither the confirmation address (with or without 0x, any case) nor the token in the text.
 */
export async function expectNoConfirmationLeak(url: string): Promise<void> {
  // src/env.ts reads the settings when it is first imported: by sentry.ts, inside reportAfterBootAt.
  stubTestEnv({ REACT_APP_SENTRY_ENDPOINT: "https://testpublickey@sentry.invalid/42" });
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const page = new URL(url, window.location.origin);
  const sent = await reportAfterBootAt(url);
  const [event] = sentEvents() as { exception?: unknown; request?: { url?: string } }[];
  expect(event?.exception).toBeDefined();
  expect(event?.request?.url).toBe(`${page.origin}${page.pathname}`);
  expect(sent).toContain(CONNECTED_ACCOUNT);
  expect(sent.toLowerCase()).not.toContain(CONFIRMATION_ADDRESS.toLowerCase());
  expect(sent.toLowerCase()).not.toContain(CONFIRMATION_ADDRESS.slice(2).toLowerCase());
  expect(sent).not.toContain(CONFIRMATION_TOKEN);
}
