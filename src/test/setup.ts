import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { stubTestEnv } from "./env.ts";
import { installMatchMedia, resetViewport } from "./viewport.ts";

// Vitest loads the repository's .env; every name the app reads gets a test value before any test file is imported.
stubTestEnv();

// Tests under scripts/ and vite-plugins/ run in Node, with no window.
if (typeof window !== "undefined") installMatchMedia();

// Testing Library unmounts after each test by itself only when the test framework's globals are on; they are off here.
afterEach(() => {
  cleanup();
  resetViewport();
});
