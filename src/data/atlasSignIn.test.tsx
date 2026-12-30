import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { atlasServices, storedSignIn } from "../test/atlas/atlasServices.tsx";
import { testStorage } from "../test/routing/renderRouting.tsx";
import { coreWalletDouble } from "../test/wallet/coreWalletDouble.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { useAtlasSignInState } from "./atlasSignIn.ts";

describe("useAtlasSignInState", () => {
  it("reads the sign-in again just after its token's exp, and not before", async () => {
    const storage = testStorage();
    const t = atlasServices({ wallet: coreWalletDouble(TEST_ACCOUNT).wallet, storage });
    const expiresAt = t.clock.now() + 60_000;
    for (const [key, value] of Object.entries(storedSignIn(TEST_ACCOUNT, expiresAt))) storage.items.set(key, value);
    const reads = vi.spyOn(storage, "getItem");
    const view = renderHook(() => useAtlasSignInState(TEST_ACCOUNT), { wrapper: t.Wrapper });
    expect(view.result.current).toEqual({ signedIn: true, account: TEST_ACCOUNT, expiresAt });
    const mounted = reads.mock.calls.length;
    await t.clock.advance(59_999);
    expect(reads.mock.calls.length).toBe(mounted);
    await t.clock.advance(1);
    expect(reads.mock.calls.length).toBe(mounted);
    await t.clock.advance(1);
    expect(reads.mock.calls.length).toBeGreaterThan(mounted);
    expect(view.result.current).toEqual({ signedIn: false, reason: "expired" });
  });
});
