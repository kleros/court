import { vi } from "vitest";
import { mockedCore } from "../courts/coreMocks.ts";

// What the vi.mock of the core barrel in a test of the home page or My Cases puts in place of core's reads. Like
// coreMocks.ts, it imports nothing of the app at run time.

export const readApy = vi.fn();
export const loadCaseFile = vi.fn();

export const mockedHomeCore = <T extends object>(original: T): T => ({
  ...mockedCore(original),
  readApy,
  loadCaseFile,
});
