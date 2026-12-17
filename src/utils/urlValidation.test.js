import { isSafeNavigationUrl } from "./urlValidation";

describe("isSafeNavigationUrl", () => {
  it("accepts an https URL", () => {
    expect(isSafeNavigationUrl("https://example.com/x")).toBe(true);
    expect(isSafeNavigationUrl(" https://example.com/x ")).toBe(true);
  });

  it("rejects other schemes and non-string input", () => {
    expect(isSafeNavigationUrl("http://example.com/x")).toBe(false);
    expect(isSafeNavigationUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeNavigationUrl("data:text/html,x")).toBe(false);
    expect(isSafeNavigationUrl(42)).toBe(false);
    expect(isSafeNavigationUrl(undefined)).toBe(false);
  });

  it("rejects a URL with a username or password", () => {
    expect(isSafeNavigationUrl("https://cdn.kleros.link@evil.example/x")).toBe(false);
    expect(isSafeNavigationUrl("https://user:secret@example.com/x")).toBe(false);
    expect(isSafeNavigationUrl("https://:secret@example.com/x")).toBe(false);
  });
});
