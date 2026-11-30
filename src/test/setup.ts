import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { stubTestEnv } from "./env.ts";

// Vitest loads the repository's .env; every name the app reads gets a test value before any test file is imported.
stubTestEnv();

// Testing Library unmounts after each test by itself only when the test framework's globals are on; they are off here.
afterEach(cleanup);
