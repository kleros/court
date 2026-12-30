// @vitest-environment node
import { expect, it, vi } from "vitest";
import { TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { startAtlasPress } from "./atlasOutcomes.ts";

it("keeps none of the caller's other fields: the settings a press sends never enter the store", () => {
  const settings = vi.fn();
  const press = Object.defineProperty({ account: TEST_ACCOUNT, label: "save", origin: "view" } as const, "settings", {
    enumerable: true,
    get: settings,
  });

  expect(startAtlasPress(press)).toBeDefined();
  expect(settings).not.toHaveBeenCalled();
});
