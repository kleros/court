import { describe, expect, it } from "vitest";
import { selectedMenuItem } from "./menuItem.ts";

describe("the menu item a page selects", () => {
  for (const [pathname, item] of [
    ["/1/", "home"],
    ["/1", "home"],
    ["/100/", "home"],
    ["/1/courts", "courts"],
    ["/1/courts/x", "courts"],
    ["/1/cases", "cases"],
    ["/1/cases/5", "cases"],
    ["/1/cases/0156", "cases"],
    ["/1/tokens", undefined],
    ["/1/convert-pnk", undefined],
    ["/1/nope", undefined],
    ["/1/courtsx", undefined],
    ["/nope", undefined],
    ["/137/courts", undefined],
    ["/courts", "courts"],
  ] as const) {
    it(`${pathname} selects ${String(item)}`, () => {
      expect(selectedMenuItem(pathname)).toBe(item);
    });
  }
});
