import { vi } from "vitest";
import { mockedCore } from "../courts/coreMocks.ts";

// What a home page test's vi.mock of the core barrel puts in place of core's reads. Like coreMocks.ts, it imports
// nothing of the app at run time.

export const readApy = vi.fn();
export const loadCaseFile = vi.fn();

export const mockedHomeCore = <T extends object>(original: T): T => ({
  ...mockedCore(original),
  readApy,
  loadCaseFile,
});
