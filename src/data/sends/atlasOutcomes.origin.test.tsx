import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { OTHER_ACCOUNT, TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { deliverAtlas, startAtlasPress, useAtlasOrigin } from "./atlasOutcomes.ts";

const LINE = { tone: "success", text: "Saved." } as const;

it("drops the view's line when the mounted view presents another account", () => {
  const view = renderHook(({ account }: { account: string }) => useAtlasOrigin(account), {
    initialProps: { account: TEST_ACCOUNT },
  });
  const { origin } = view.result.current;
  act(() => {
    const id = startAtlasPress({ account: TEST_ACCOUNT, label: "save", origin });
    if (id !== undefined) deliverAtlas(id, LINE, TEST_ACCOUNT);
  });
  expect(view.result.current.line?.line).toEqual(LINE);

  view.rerender({ account: OTHER_ACCOUNT });
  expect(view.result.current).toEqual({ origin });
});
