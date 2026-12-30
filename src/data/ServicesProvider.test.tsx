import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { courtConfig } from "../env.ts";

/** The sessions that keep state in the browser's storage, watched: each is made by core's own function. */
const made = vi.hoisted(() => ({
  createVoteSession: vi.fn(),
  createCaseFileSession: vi.fn(),
  createClaimSession: vi.fn(),
  createAtlasSession: vi.fn(),
  createNotificationSession: vi.fn(),
}));

vi.mock("../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../core/index.ts")>();
  made.createVoteSession.mockImplementation(original.createVoteSession);
  made.createCaseFileSession.mockImplementation(original.createCaseFileSession);
  made.createClaimSession.mockImplementation(original.createClaimSession);
  made.createAtlasSession.mockImplementation(original.createAtlasSession);
  made.createNotificationSession.mockImplementation(original.createNotificationSession);
  return { ...original, ...made };
});
import { createTestWallet } from "../test/wallet/testWallet.ts";
import { createAppServices } from "./services.ts";
import { ServicesProvider, useServices } from "./ServicesProvider.tsx";

describe("the document's core sessions", () => {
  it("are made over the app's config itself and the boot's storage", () => {
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() } as unknown as Storage;
    const services = createAppServices(createTestWallet(), storage);
    expect(services.config).toBe(courtConfig);
    for (const create of [
      made.createVoteSession,
      made.createCaseFileSession,
      made.createClaimSession,
      made.createAtlasSession,
    ])
      expect(create).toHaveBeenCalledWith({ storage });
    expect(made.createNotificationSession).toHaveBeenCalledWith(courtConfig, { storage });
  });

  it("reach the screens through the provider, as the one object the boot made", () => {
    const services = createAppServices(createTestWallet(), undefined);
    const wrapper = ({ children }: { children?: ReactNode }) => (
      <ServicesProvider services={services}>{children}</ServicesProvider>
    );
    expect(renderHook(() => useServices(), { wrapper }).result.current).toBe(services);
  });

  it("are asked for only under the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useServices())).toThrow("useServices needs the ServicesProvider above it.");
    vi.restoreAllMocks();
  });
});
