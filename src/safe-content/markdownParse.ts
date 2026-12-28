import type { Element, ElementContent, Root, RootContent } from "hast";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { VFile } from "vfile";
import { linkBareAddresses } from "./bareAddresses.ts";
import { PLAIN_RUN, type FormatAnswer } from "./formatProtocol.ts";

/**
 * How deep elements may nest before the rest is left unformatted. Measured 2026-12-01 on Node 22 (one thread, its
 * default stack): 1,000 nested quotes or lists fail to draw (RangeError in hast-util-to-jsx-runtime with React's
 * renderer), 2,000 fail to pass to the page (structuredClone), 10,000 fail to parse; 500 draw. 100 leaves a margin of
 * ten for a smaller stack, and only text nested a hundred levels deep, which no real policy is, stays unformatted.
 */
export const MAX_NESTING = 100;

/**
 * react-markdown 9.1.0's own parse steps (CommonMark, no plugin), raw HTML kept as nodes the page shows as text; between
 * them formatMarkdown links the addresses written as plain words (linkBareAddresses).
 */
const processor = unified().use(remarkParse).use(remarkRehype, { allowDangerousHtml: true });

/** The source text of `node`, from its position in `text`, or its text nodes when it has no position. */
function sourceOf(node: Element, text: string): string {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start !== undefined && end !== undefined) return text.slice(start, end);
  const parts: string[] = [];
  const pending: (Element | ElementContent)[] = [node];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.type === "text" || next.type === "raw") parts.push(next.value);
    else if (next.type === "element") pending.push(...[...next.children].reverse());
  }
  return parts.join("");
}

/**
 * The tree with every element deeper than MAX_NESTING replaced by a PLAIN_RUN element holding its source text, no
 * positions (the page needs none, and they would double what is sent), and each picture's address in its `data`, one
 * object for every place with that address (formatProtocol). It never walks below the bound, so its own stack stays as
 * shallow.
 */
function bounded(root: Root, text: string): Root {
  const addresses = new Map<string, { readonly src: string }>();
  const visit = <T extends Root | Element>(node: T, depth: number): T => {
    const children: (RootContent | ElementContent)[] = node.children.map((child) => {
      if (child.type !== "element") return { ...child, position: undefined };
      if (depth >= MAX_NESTING)
        return {
          type: "element",
          tagName: PLAIN_RUN,
          properties: {},
          children: [{ type: "text", value: sourceOf(child, text) }],
        };
      if (child.tagName === "img") {
        const { src = "", ...properties } = child.properties;
        const address = addresses.get(src) ?? { src };
        addresses.set(src, address);
        return { ...child, position: undefined, properties, data: { address } };
      }
      return visit(child, depth + 1);
    });
    return { ...node, position: undefined, children } as T;
  };
  return visit(root, 0);
}

/**
 * Formats one text for the page: its bounded tree, with the addresses written as plain words linked, or `failed` when
 * parsing throws (a stack overflow included).
 */
export function formatMarkdown(id: number, text: string): FormatAnswer {
  try {
    const file = new VFile();
    file.value = text;
    const markdown = processor.parse(file);
    linkBareAddresses(markdown);
    return { id, tree: bounded(processor.runSync(markdown, file), text) };
  } catch {
    return { id, failed: true };
  }
}
