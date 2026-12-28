import { vi } from "vitest";

/**
 * What the page opens by itself from here on, oldest first: the arguments of each window.open, and the address, target
 * and rel of each link it presses. Nothing opens (vi.restoreAllMocks ends it).
 */
export function recordOpened(): readonly (readonly string[])[] {
  const opened: string[][] = [];
  vi.spyOn(window, "open").mockImplementation((...args) => {
    opened.push(args.map(String));
    return null;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    opened.push([this.href, this.target, this.rel]);
  });
  return opened;
}
