// @vitest-environment node
import { serialize } from "node:v8";
import type { Element, Root } from "hast";
import { describe, expect, it } from "vitest";
import { elements, tree } from "../test/safe-content/hastTree.ts";
import { PLAIN_RUN } from "./formatProtocol.ts";
import { formatMarkdown, MAX_NESTING } from "./markdownParse.ts";

/** The deepest element nesting of a tree. */
function depth(node: Root | Element): number {
  let deepest = 0;
  for (const child of node.children) if (child.type === "element") deepest = Math.max(deepest, depth(child) + 1);
  return deepest;
}

describe("formatMarkdown (the worker's formatting)", () => {
  it("answers with the id it was given and react-markdown's tree, without positions", () => {
    const answer = formatMarkdown(41, "# Title\n\nSome *text*.");
    expect(answer.id).toBe(41);
    if (!("tree" in answer)) throw new Error("not formatted");
    expect(elements(answer.tree).map((element) => element.tagName)).toEqual(["h1", "p", "em"]);
    expect(JSON.stringify(answer.tree)).not.toContain('"position":{');
  });

  it("keeps raw HTML as raw nodes, never as elements", () => {
    const root = tree('<script>alert(1)</script>\n\n<img src="x" onerror="alert(1)">\n\n<!-- note -->');
    const tags = elements(root).map((element) => element.tagName);
    expect(tags).not.toContain("script");
    expect(tags).not.toContain("img");
    expect(root.children.filter((child) => child.type === "raw")).toHaveLength(3);
  });

  it("sends a picture's address to the page once, however many places name it", () => {
    const address = `data:image/png;base64,${"A".repeat(10_000)}`;
    const answer = formatMarkdown(3, `${"![x][r] ".repeat(50)}\n\n[r]: ${address}`);
    if (!("tree" in answer)) throw new Error("not formatted");
    const pictures = elements(answer.tree).filter((element) => element.tagName === "img");
    expect(pictures.map((picture) => picture.data?.address?.src)).toEqual(new Array(50).fill(address));
    expect(serialize(answer).length).toBeLessThan(2 * address.length);
  });

  for (const [name, text] of [
    ["2,000 nested quotes", "> ".repeat(2000) + "deep"],
    ["10,000 nested quotes", ">".repeat(10_000) + " deep"],
    [
      "lists nested 300 deep",
      Array.from({ length: 300 }, (_, i) => `${" ".repeat(i * 2)}- item ${String(i)}`).join("\n"),
    ],
  ] as const)
    it(`formats ${name} up to the bound and leaves the rest as source text, or fails without throwing`, () => {
      const answer = formatMarkdown(2, text);
      if (!("tree" in answer)) {
        expect(answer).toEqual({ id: 2, failed: true });
        return;
      }
      expect(depth(answer.tree)).toBeLessThanOrEqual(MAX_NESTING + 1);
      const runs = elements(answer.tree).filter((element) => element.tagName === PLAIN_RUN);
      expect(runs.length).toBeGreaterThan(0);
      expect(JSON.stringify(runs)).toContain(text.includes("deep") ? "deep" : "item 299");
      expect(() => structuredClone(answer)).not.toThrow();
    });

  it("leaves text nested exactly to the bound formatted", () => {
    expect(elements(tree("> ".repeat(MAX_NESTING - 1) + "x")).some((e) => e.tagName === PLAIN_RUN)).toBe(false);
  });
});
