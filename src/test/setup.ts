import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library unmounts after each test by itself only when the test framework's globals are on; they are off here.
afterEach(cleanup);
