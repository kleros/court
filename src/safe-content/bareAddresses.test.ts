// @vitest-environment node
import type { Element, ElementContent, Root, RootContent } from "hast";
import { describe, expect, it } from "vitest";
import { PLAIN_RUN } from "./formatProtocol.ts";
import { formatMarkdown, MAX_NESTING } from "./markdownParse.ts";

function tree(text: string): Root {
  const answer = formatMarkdown(1, text);
  if (!("tree" in answer)) throw new Error("not formatted");
  return answer.tree;
}

function wordsOf(node: Root | RootContent | ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element" && node.type !== "root") return "";
  return node.children.map((child: RootContent) => wordsOf(child)).join("");
}

function elements(node: Root | Element): Element[] {
  return node.children.flatMap((child) => (child.type === "element" ? [child, ...elements(child)] : []));
}

const anchors = (node: Root | Element) => elements(node).filter((element) => element.tagName === "a");

/** The links the worker's tree holds for `text`: each one's address and words, in order. */
const links = (text: string) => anchors(tree(text)).map((a) => [String(a.properties.href), wordsOf(a)]);

const BARE = "https://site.invalid/a";

/**
 * The behaviour table: a text, and the links the formatter makes in it (the address each opens, its words). Each link is
 * an ordinary Markdown link afterwards, so the address rule, TextLink and the page's LeavingLink judge it as any other.
 */
const TABLE: readonly (readonly [string, string, readonly (readonly [string, string])[]])[] = [
  // Shapes court texts hold.
  [
    "an address alone on a list item's second line",
    "- IPFS link to image. \nhttps://files.invalid/ipfs/Qm1/a.png",
    [["https://files.invalid/ipfs/Qm1/a.png", "https://files.invalid/ipfs/Qm1/a.png"]],
  ],
  [
    "an address ending a sentence before a line break",
    "Voted upon by holders at https://site.invalid. \nSee the lists at https://lists.invalid",
    [
      ["https://site.invalid", "https://site.invalid"],
      ["https://lists.invalid", "https://lists.invalid"],
    ],
  ],
  [
    "an address ending a paragraph",
    "See the lists at https://lists.invalid",
    [["https://lists.invalid", "https://lists.invalid"]],
  ],
  // Where an address ends.
  ["a sentence's dot after an address", `Go to ${BARE}.`, [[BARE, BARE]]],
  ["a comma after an address", `${BARE}, then more`, [[BARE, BARE]]],
  ["parentheses around an address", `(see ${BARE})`, [[BARE, BARE]]],
  [
    "balanced parentheses inside an address",
    "https://site.invalid/wiki/X_(y) next",
    [["https://site.invalid/wiki/X_(y)", "https://site.invalid/wiki/X_(y)"]],
  ],
  [
    "punctuation that ends a question or an exclamation",
    `Is it ${BARE}? Yes https://site.invalid/b!`,
    [
      [BARE, BARE],
      ["https://site.invalid/b", "https://site.invalid/b"],
    ],
  ],
  ["a run of dots after an address", `See ${BARE}...`, [[BARE, BARE]]],
  [
    "a quote ends an address",
    "https://site.invalid/it's here",
    [["https://site.invalid/it", "https://site.invalid/it"]],
  ],
  ["a square bracket ends an address", `${BARE}[1] here`, [[BARE, BARE]]],
  [
    "two addresses cut at a parenthesis",
    "https://a.invalid/x)https://b.invalid/y",
    [
      ["https://a.invalid/x", "https://a.invalid/x"],
      ["https://b.invalid/y", "https://b.invalid/y"],
    ],
  ],
  ["a hard line break after an address", `${BARE}  \nnext`, [[BARE, BARE]]],
  [
    "an address with a character reference",
    "https://site.invalid/?a=1&amp;b=2",
    [["https://site.invalid/?a=1&b=2", "https://site.invalid/?a=1&b=2"]],
  ],
  [
    "an address with a backslash escape",
    "https://site.invalid/a\\_b",
    [["https://site.invalid/a_b", "https://site.invalid/a_b"]],
  ],
  ["an address before an escaped angle bracket", `${BARE}&lt;b`, [[BARE, BARE]]],
  // Schemes.
  ["http", "Old site http://site.invalid/a here", [["http://site.invalid/a", "http://site.invalid/a"]]],
  [
    "mailto",
    "Write to mailto:someone@site.invalid now",
    [["mailto:someone@site.invalid", "mailto:someone@site.invalid"]],
  ],
  ["mailto without an @", "mailto:someone here", [["mailto:someone", "mailto:someone"]]],
  [
    "mailto with a query",
    "mailto:a@site.invalid?subject=x",
    [["mailto:a@site.invalid?subject=x", "mailto:a@site.invalid?subject=x"]],
  ],
  ["tel", "Call tel:+10000000000 now", [["tel:+10000000000", "tel:+10000000000"]]],
  [
    "an upper-case scheme mid-sentence",
    "see HTTPS://SITE.INVALID/A now",
    [["HTTPS://SITE.INVALID/A", "HTTPS://SITE.INVALID/A"]],
  ],
  [
    "an upper-case scheme starting a paragraph",
    "HTTPS://SITE.INVALID/A now",
    [["HTTPS://SITE.INVALID/A", "HTTPS://SITE.INVALID/A"]],
  ],
  [
    "the court's own origin (the page judges it)",
    "Back to https://court.invalid/1/courts now",
    [["https://court.invalid/1/courts", "https://court.invalid/1/courts"]],
  ],
  ["no address without a scheme: www", "Visit www.site.invalid now", []],
  ["no address without a scheme: an e-mail address", "Write to someone@site.invalid now", []],
  ["refused schemes", "javascript:alert(1) data:text/html,x ftp://files.invalid/x file:///etc/hosts vbscript:x", []],
  ["schemes alone", "https:// and mailto: and tel:", []],
  ["a scheme joined to blob:", "blob:https://court.invalid/0f3a", []],
  ["a scheme joined to a word by a colon", `Source:${BARE}`, []],
  ["a scheme joined to a word's letters", `x${BARE}`, []],
  ["a telephone scheme before a sentence's dot", "Call tel:. now", []],
  ["a telephone scheme before a question mark", "tel:?", []],
  ["a telephone scheme before a comma", "tel:,", []],
  ["a mail scheme before an exclamation mark", "mail mailto:! please", []],
  ["a mail scheme before a sentence's dot", "Write to us: mailto:.", []],
  ["a web scheme alone", "https://", []],
  ["a mail scheme alone", "mailto:", []],
  ["a telephone scheme before a closing parenthesis", "see tel:)", []],
  // The scan goes on after a candidate that is no address, at the next scheme in the same run of address characters.
  [
    "an address after one joined to a word by a colon",
    "Label:https://a.invalid/x)https://b.invalid/y",
    [["https://b.invalid/y", "https://b.invalid/y"]],
  ],
  [
    "addresses around one joined to blob:",
    "(https://a.invalid/x)(blob:https://b.invalid/y)(https://c.invalid/z)",
    [
      ["https://a.invalid/x", "https://a.invalid/x"],
      ["https://c.invalid/z", "https://c.invalid/z"],
    ],
  ],
  [
    "addresses around one joined to view-source:",
    "(https://a.invalid/x)(view-source:https://b.invalid/y)(https://c.invalid/z)",
    [
      ["https://a.invalid/x", "https://a.invalid/x"],
      ["https://c.invalid/z", "https://c.invalid/z"],
    ],
  ],
  [
    "an address after a web scheme alone",
    "https://)https://b.invalid/y",
    [["https://b.invalid/y", "https://b.invalid/y"]],
  ],
  [
    "an address after a telephone scheme alone",
    "tel:)https://b.invalid/y",
    [["https://b.invalid/y", "https://b.invalid/y"]],
  ],
  [
    "a telephone scheme alone after an address",
    "(https://a.invalid/x)tel:",
    [["https://a.invalid/x", "https://a.invalid/x"]],
  ],
  [
    "a mail scheme alone after an address",
    "(https://a.invalid/x)mailto:",
    [["https://a.invalid/x", "https://a.invalid/x"]],
  ],
  // Never inside a candidate that is no address.
  ["no address inside one joined to a word", "x:https://a.invalid/p/http://b.invalid/y", []],
  [
    "an address joined by a dot to the address before it",
    "https://a.invalid/x).https://b.invalid/y",
    [["https://a.invalid/x", "https://a.invalid/x"]],
  ],
  // Where addresses are read.
  ["in a heading", `# See ${BARE}`, [[BARE, BARE]]],
  ["in a quote", `> ${BARE}`, [[BARE, BARE]]],
  ["in strong emphasis", `**${BARE}**`, [[BARE, BARE]]],
  ["in emphasis in a list", `- *see ${BARE}*`, [[BARE, BARE]]],
  ["between inline HTML tags", `a <b>${BARE}</b> b`, [[BARE, BARE]]],
  ["with inline code after a space", `${BARE} \`b\``, [[BARE, BARE]]],
  ["with emphasis after a space", `${BARE} *b*`, [[BARE, BARE]]],
  ["bracketed, with no definition", `[${BARE}]`, [[BARE, BARE]]],
  // Where they are not.
  [
    "a written link's words",
    "[https://a.invalid/x](https://b.invalid/y)",
    [["https://b.invalid/y", "https://a.invalid/x"]],
  ],
  [
    "emphasis in a written link's words",
    "[*https://a.invalid/x*](https://b.invalid/y)",
    [["https://b.invalid/y", "https://a.invalid/x"]],
  ],
  ["an autolink", `<${BARE}>`, [[BARE, BARE]]],
  ["a reference's definition", `[x]: ${BARE}\n\n[x]`, [[BARE, "x"]]],
  ["a picture's words", `![${BARE}](https://site.invalid/p.png)`, []],
  ["a code span", `\`${BARE}\``, []],
  ["a fenced code block", `\`\`\`\n${BARE}\n\`\`\``, []],
  ["an indented code block", `    ${BARE}`, []],
  ["an HTML block", `<div>\n${BARE}\n</div>`, []],
  // An address that inline syntax cuts stays text.
  ["emphasis marks inside an address", "https://site.invalid/__init__/x", []],
  ["a code span right after an address", `${BARE}\`b\``, []],
  ["emphasis right after an address's dot", `${BARE}.*b*`, []],
];

describe("addresses written as plain words", () => {
  it.each(TABLE)("%s", (_name, text, expected) => {
    expect(links(text)).toEqual(expected);
  });

  // A zero-width space after each scheme keeps every address unlinked, with the same Markdown around it.
  const UNLINKED = "​";
  it.each(TABLE)("keeps every word of %s", (_name, text) => {
    const unlinked = text
      .replaceAll("://", `:${UNLINKED}//`)
      .replaceAll("mailto:", `mailto${UNLINKED}:`)
      .replaceAll("tel:", `tel${UNLINKED}:`);
    expect(wordsOf(tree(text))).toBe(wordsOf(tree(unlinked)).replaceAll(UNLINKED, ""));
  });

  it("makes links that hold no link", () => {
    for (const [, text] of TABLE) for (const a of anchors(tree(text))) expect(anchors(a)).toEqual([]);
  });

  it("leaves a link made past the nesting bound to the unformatted text, its address kept as written", () => {
    // The quotes and their paragraph reach the bound exactly, so only the new link is past it.
    const root = tree(`${"> ".repeat(MAX_NESTING - 1)}see ${BARE}`);
    const runs = elements(root).filter((element) => element.tagName === PLAIN_RUN);
    expect(runs.map((run) => wordsOf(run))).toEqual([BARE]);
    expect(anchors(root)).toEqual([]);
    // The quotes' line breaks aside.
    expect(wordsOf(root).trim()).toBe(`see ${BARE}`);
  });
});
