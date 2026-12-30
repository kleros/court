import { addressRuns, TRAILING } from "./addressRuns.ts";

/** A node of the parser's Markdown tree, as far as this step reads and writes it. */
export interface MarkdownNode {
  readonly type: string;
  readonly value?: string;
  readonly url?: string;
  children?: MarkdownNode[];
}

/**
 * Nodes whose words are never scanned: a link never holds a link. Code, inline code and raw HTML hold no text nodes, so
 * their words are never scanned either.
 */
const LINKS: ReadonlySet<string> = new Set(["link", "linkReference"]);

/**
 * Inline syntax that can start inside what was written as one address (`*`, `_` or a backtick with no space before it):
 * CommonMark ends the text node there, so the address the text node holds is only the start of the one written. It
 * stays text rather than become a link to another address than the words show.
 */
const CUTTING: ReadonlySet<string> = new Set(["emphasis", "strong", "inlineCode"]);

/** Whether `rest` is only punctuation that ends an address (addressRuns' TRAILING), or nothing. */
function onlyTrailing(rest: string): boolean {
  for (const character of rest) if (!TRAILING.includes(character)) return false;
  return true;
}

/**
 * A text node's `value` as text and links: each absolute address written in its words (addressRuns, `parsed`) becomes a
 * link to that address with the address as its words, except one that `next`, inline syntax right after it, cuts
 * (CUTTING). Undefined when nothing changes. The new nodes have no position: they are no source text of their own.
 */
function linkedText(value: string, next: MarkdownNode | undefined): MarkdownNode[] | undefined {
  const runs = addressRuns(value, "parsed");
  if (!runs.some((run) => "address" in run)) return undefined;
  const lastAddress = runs.findLastIndex((run) => "address" in run);
  const cut =
    next !== undefined &&
    CUTTING.has(next.type) &&
    onlyTrailing(
      runs
        .slice(lastAddress + 1)
        .map((run) => ("text" in run ? run.text : run.address))
        .join(""),
    );
  const nodes: MarkdownNode[] = [];
  let words = "";
  runs.forEach((run, index) => {
    if ("text" in run || (cut && index === lastAddress)) {
      words += "text" in run ? run.text : run.address;
      return;
    }
    if (words !== "") nodes.push({ type: "text", value: words });
    words = "";
    nodes.push({ type: "link", url: run.href, children: [{ type: "text", value: run.address }] });
  });
  if (words !== "") nodes.push({ type: "text", value: words });
  return nodes.some((child) => child.type === "link") ? nodes : undefined;
}

/**
 * Links the absolute addresses written as plain words in a parsed text (changed in place), as GFM's literal autolinks
 * do and CommonMark does not: court texts write addresses as plain words and expect them to open. In running text, headings,
 * lists, quotes and emphasis; never inside a link, code, inline code or raw HTML. Each becomes an ordinary Markdown
 * link, so it meets exactly the rules a written link meets (the formatter's address rule, TextLink, the page's
 * LeavingLink); a scheme other than http(s), mailto or tel is never read as an address. One pass over the tree with its
 * own stack (no recursion, so deep nesting cannot overflow it), and addressRuns is linear in each text, so the step is
 * linear in the text.
 */
export function linkBareAddresses(tree: MarkdownNode): void {
  const pending: MarkdownNode[] = [tree];
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    if (parent.children === undefined || LINKS.has(parent.type)) continue;
    const children: MarkdownNode[] = [];
    let changed = false;
    parent.children.forEach((child, index, all) => {
      const linked =
        child.type === "text" && child.value !== undefined ? linkedText(child.value, all[index + 1]) : undefined;
      if (linked === undefined) {
        children.push(child);
        pending.push(child);
        return;
      }
      // One by one: a text of many addresses would pass the engine's limit on spread arguments.
      for (const node of linked) children.push(node);
      changed = true;
    });
    if (changed) parent.children = children;
  }
}
