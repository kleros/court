import type { CourtConfig } from "../../core/index.ts";

// The app's config in the case page's tests: some hooks read src/env.ts's, others the services', and both are to reach
// the test's chain. It imports nothing at run time, because a vi.mock factory loads it.

/** The config of the page on screen; src/env.ts's own while it is undefined. */
export const onScreen: { config: CourtConfig | undefined } = { config: undefined };

/** src/env.ts with that config, for a test file's vi.mock factory. */
export function mockedEnv<T extends { readonly courtConfig: CourtConfig }>(original: T): T {
  return {
    ...original,
    get courtConfig() {
      return onScreen.config ?? original.courtConfig;
    },
  };
}
