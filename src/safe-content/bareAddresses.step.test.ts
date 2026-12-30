// @vitest-environment node
import remarkParse from "remark-parse";
import { unified } from "unified";
import { describe, expect, it } from "vitest";
import { linkBareAddresses, type MarkdownNode } from "./bareAddresses.ts";

const parser = unified().use(remarkParse);

/** Every node of `tree`, the tree included. */
function nodesOf(tree: MarkdownNode): MarkdownNode[] {
  const all: MarkdownNode[] = [];
  const pending = [tree];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    all.push(node);
    for (const child of node.children ?? []) pending.push(child);
  }
  return all;
}

/** The words of `tree`'s text, in order. */
function wordsOf(node: MarkdownNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(wordsOf).join("");
}

describe("the bare-address step", () => {
  // Pieces of court text and of Markdown syntax, joined at random (a fixed seed) into texts of every mix.
  const PIECES = [
    "https://site.invalid/a",
    "HTTPS://SITE.INVALID/B",
    "http://site.invalid/(c)", // NOSONAR: an http address the test proves is linked as written
    "mailto:someone@site.invalid",
    "tel:+10000000000",
    "blob:",
    "*",
    "_",
    "**",
    "`c`",
    "(",
    ")",
    ".",
    ",",
    "&amp;",
    "&#104;",
    "\\_",
    " ",
    "\n",
    "[",
    "](",
    "<b>",
    "> ",
    "- ",
    "x",
    ":",
  ];
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const TEXTS = Array.from({ length: 2000 }, () =>
    Array.from({ length: 10 }, () => PIECES[Math.floor(random() * PIECES.length)]).join(""),
  );

  it("makes only links whose one child is the address they open, and keeps every word", () => {
    let made = 0;
    for (const text of TEXTS) {
      const tree: MarkdownNode = parser.parse(text);
      const before = new Set(nodesOf(tree));
      const words = wordsOf(tree);
      linkBareAddresses(tree);
      for (const node of nodesOf(tree)) {
        if (before.has(node) || node.type !== "link") continue;
        made += 1;
        expect(node.children).toEqual([{ type: "text", value: node.url }]);
      }
      expect(wordsOf(tree)).toBe(words);
    }
    expect(made).toBeGreaterThan(1000);
  });
});

describe("the bare-address step's time", () => {
  const MI = 1024 * 1024;
  const BARE = "https://site.invalid/a";
  const fill = (unit: string) => unit.repeat(Math.ceil((2 * MI) / unit.length)).slice(0, 2 * MI);
  /**
   * The step's bound on a 2 Mi text, the longest that is formatted at all. Measured 2026-12-02 on Node 22 at 250 ms or
   * less for each text below (the densest, the shortest addresses, at 241 ms); four times that leaves room for a slower
   * machine, while a step that read a text node again per address would take minutes.
   */
  const STEP_BOUND_MS = 1_000;
  it.each([
    ["short addresses", fill(`${BARE} `), 91_181],
    ["addresses cut at a parenthesis", fill("https://a)"), 209_715],
    ["the shortest addresses", fill("tel:1 "), 349_525],
    ["a scheme, repeated", fill("https://"), 1],
    ["one address with a long run of dots", `${BARE}${".".repeat(2 * MI - BARE.length)}`, 1],
    ["one address with a long run of open parentheses", `${BARE}${"(".repeat(2 * MI - BARE.length)}`, 1],
    ["addresses each cut by a code span", fill(`${BARE}\`y\` `), 1],
    ["schemes joined to a word", fill(`x${BARE}`), 0],
  ])("links 2 Mi of %s within the bound", (_name, text, count) => {
    const tree: MarkdownNode = parser.parse(text);
    const start = performance.now();
    linkBareAddresses(tree);
    const elapsed = performance.now() - start;
    expect(nodesOf(tree).filter((node) => node.type === "link")).toHaveLength(count);
    expect(elapsed).toBeLessThan(STEP_BOUND_MS);
  });
});
