import type { Element, ElementContent, Root, RootContent } from "hast";
import { formatMarkdown } from "../../safe-content/markdownParse.ts";

/** The worker's tree for `text`; throws when the formatter fails. */
export function tree(text: string): Root {
  const answer = formatMarkdown(1, text);
  if (!("tree" in answer)) throw new Error("not formatted");
  return answer.tree;
}

/** The values of the text nodes in a node, in order; any other leaf, raw HTML included, adds nothing. */
export function wordsOf(node: Root | RootContent | ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element" && node.type !== "root") return "";
  return node.children.map((child: RootContent) => wordsOf(child)).join("");
}

/** Every element under a node, each before its descendants. */
export function elements(node: Root | Element): Element[] {
  return node.children.flatMap((child) => (child.type === "element" ? [child, ...elements(child)] : []));
}
