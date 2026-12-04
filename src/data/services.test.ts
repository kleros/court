import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationsResult } from "../core/index.ts";
import { memoryStorage } from "../core/testing/vote-fixture.ts";
import { courtConfig } from "../env.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createTestWallet, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createCoreWallet } from "../wallet/index.ts";
import { createServices, type Services } from "./services.ts";

const wallet = () => createCoreWallet(createTestWallet().config);

/** "Mark all as read" over a load with no rows: the notification session's record, which it keeps only in storage. */
function markAllRead(services: Services) {
  const loaded: NotificationsResult = {
    status: "ok",
    chainId: 1,
    account: TEST_ACCOUNT,
    filter: "all",
    pages: 1,
    headBlock: 100,
    rows: [],
    more: false,
    unread: 0,
    unreadExact: true,
    appealsComplete: true,
    unchecked: false,
    trimmed: false,
  };
  return services.notifications.markAllRead(loaded);
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createServices", () => {
  it("holds the court config and the wallet themselves, not copies", () => {
    const coreWallet = wallet();
    const services = createServices(courtConfig, memoryStorage(), coreWallet);
    expect(services.config).toBe(courtConfig);
    expect(services.wallet).toBe(coreWallet);
  });

  it("gives the passed storage to every session that stores records", () => {
    const storage = memoryStorage();
    const services = createServices(courtConfig, storage, wallet());
    expect(services.vote.storage).toBe(storage);
    expect(services.caseFile.storage).toBe(storage);
    expect(services.claims.storage).toBe(storage);
    expect(services.atlas.storage).toBe(storage);
    expect(storage).toHaveLength(0);
    expect(markAllRead(services)).toEqual({ status: "ok" });
    expect(storage.length).toBeGreaterThan(0);
  });

  it("holds one stake session for every stake-family send, beside one of each other session", () => {
    const services = createServices(courtConfig, memoryStorage(), wallet());
    expect(Object.keys(services).sort()).toEqual(
      [
        "appeal",
        "atlas",
        "caseFile",
        "claims",
        "config",
        "dashboard",
        "evidenceReloads",
        "notifications",
        "stake",
        "vote",
        "wallet",
      ].sort(),
    );
    expect(services.stake.inFlight).toBeInstanceOf(Map);
    // Each read must give the same object: a getter that built a fresh session per read would fail here.
    for (const name of Object.keys(services) as (keyof Services)[]) expect(services[name]).toBe(services[name]);
  });

  it("works without storage: nothing is stored", () => {
    const services = createServices(courtConfig, undefined, wallet());
    expect(services.vote.storage).toBeUndefined();
    expect(services.caseFile.storage).toBeUndefined();
    expect(services.claims.storage).toBeUndefined();
    expect(services.atlas.storage).toBeUndefined();
    expect(markAllRead(services)).toEqual({ status: "error", kind: "storage-unavailable" });
  });
});
