import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { describeConnect } from "../test/shell/connectSuite.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";

const reports = vi.hoisted(() => ({ embedded: vi.fn() }));

vi.mock("./sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sentry.ts")>()),
  reportEmbeddedWallet: reports.embedded,
}));

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reports.embedded.mockReset();
});

describeConnect("Connect Wallet in the header", {
  control: () => within(screen.getByRole("banner")).getByRole("button", { name: /^Connect/ }),
  queryControl: () =>
    within(screen.getByRole("banner", { hidden: true })).queryByRole("button", { name: /^Connect/, hidden: true }),
  path: "/1/courts",
  movedTo: "/100/courts",
  drawnWhileWaiting: true,
  reportEmbedded: reports.embedded,
  whenConnected: () => {
    expect(
      within(screen.getByRole("banner", { hidden: true })).getByRole("button", { name: /^Account /, hidden: true }),
    ).toBeTruthy();
  },
});
