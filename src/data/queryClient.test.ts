import { describe, expect, it } from "vitest";
import { createQueryClient } from "./queryClient.tsx";

describe("createQueryClient", () => {
  it("never retries a query and never refetches on window focus or reconnect", () => {
    expect(createQueryClient().getDefaultOptions()).toEqual({
      queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    });
  });

  it("creates a new client on each call, so only the boot's one call makes the document's", () => {
    expect(createQueryClient()).not.toBe(createQueryClient());
  });
});
