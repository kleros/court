import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");

/** The app's source files, tests and test helpers left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path.endsWith(join("src", "test")) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** A Tailwind class with an arbitrary value: `name-[value]` or `name-(--variable)`, with any variants before it. */
const ARBITRARY = /(?<=^|[\s"'`])(?:[\w-]+:)*-?[a-z][\w-]*-(?:\[[^\]\s"'`]+\]|\(--[\w-]+\))(?=$|[\s"'`])/gm;

describe("arbitrary Tailwind values in the app's source", () => {
  it("are only the values the library's scale lacks", () => {
    const found = sourceFiles(join(ROOT, "src")).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(ARBITRARY)].map((match) => `${relative(ROOT, file)} ${match[0]}`),
    );
    expect(found.sort()).toEqual(
      [
        // The library has no full-width popover: below 640 px, the viewport less its two 16 px gutters.
        "src/ui/HeaderPopover/HeaderPopover.tsx max-sm:max-w-[calc(100vw-2rem)]",
        "src/ui/HeaderPopover/HeaderPopover.tsx max-sm:w-[calc(100vw-2rem)]",
        // react-aria's trigger width, which the library's own Select uses.
        "src/ui/ChainMenu/ChainMenu.tsx min-w-(--trigger-width)",
      ].sort(),
    );
  });
});
