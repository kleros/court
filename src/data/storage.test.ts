import { afterEach, describe, expect, it, vi } from "vitest";
import { browserStorage } from "./storage.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("browserStorage", () => {
  it("is the browser's localStorage itself, unwrapped", () => {
    expect(browserStorage()).toBe(window.localStorage);
  });

  it("is undefined when the browser throws on reaching localStorage", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("The storage is blocked.", "SecurityError");
    });
    expect(browserStorage()).toBeUndefined();
  });

  it("is undefined when the browser has no localStorage", () => {
    vi.spyOn(window, "localStorage", "get").mockReturnValue(null as unknown as Storage);
    expect(browserStorage()).toBeUndefined();
  });
});
