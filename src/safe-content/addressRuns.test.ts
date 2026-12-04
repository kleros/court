// @vitest-environment node
import type { Element, ElementContent, Root, RootContent } from "hast";
import { describe, expect, it } from "vitest";
import { addressRuns, type AddressSource } from "./addressRuns.ts";
import { formatMarkdown } from "./markdownParse.ts";

function wordsOf(node: Root | RootContent | ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element" && node.type !== "root") return "";
  return node.children.map((child: RootContent) => wordsOf(child)).join("");
}

function anchors(node: Root | Element): Element[] {
  return node.children.flatMap((child) =>
    child.type !== "element" ? [] : child.tagName === "a" ? [child, ...anchors(child)] : anchors(child),
  );
}

describe("addressRuns' two sources", () => {
  it("reads a destination and its character references only in Markdown as written", () => {
    const text = "[x](https://site.invalid/a?b=1&amp;c=2.)";
    expect(addressRuns(text, "markdown")).toContainEqual({
      address: "https://site.invalid/a?b=1&amp;c=2.",
      href: "https://site.invalid/a?b=1&c=2.",
    });
    expect(addressRuns(text, "parsed")).toContainEqual({
      address: "https://site.invalid/a?b=1&amp;c=2",
      href: "https://site.invalid/a?b=1&amp;c=2",
    });
  });

  it("links the same addresses formatted as unformatted, where no Markdown is written around them", () => {
    const text =
      "See https://site.invalid/a, http://site.invalid/b and mailto:someone@site.invalid (or tel:+10000000000)."; // NOSONAR: an http address the test proves is linked in both forms
    const answer = formatMarkdown(1, text);
    if (!("tree" in answer)) throw new Error("not formatted");
    const formatted = anchors(answer.tree).map((a) => [String(a.properties.href), wordsOf(a)]);
    const plain = addressRuns(text, "markdown").flatMap((run) => ("href" in run ? [[run.href, run.address]] : []));
    expect(formatted).toEqual(plain);
    expect(plain).toHaveLength(4);
  });
});

const A = "https://a.invalid/x";
const B = "https://b.invalid/y";
const C = "https://c.invalid/z";

/**
 * Texts with a candidate that is no address (a scheme with nothing but punctuation after it, or one joined to the word
 * before it), and the addresses each holds, the same in both sources: the scan goes on at the next scheme in the same
 * run of address characters, never inside the candidate it skipped.
 */
const CANDIDATES: readonly (readonly [string, string, readonly string[]])[] = [
  ["a telephone scheme before a sentence's dot", "Call tel:. now", []],
  ["a telephone scheme before a question mark", "tel:?", []],
  ["a telephone scheme before a comma", "tel:,", []],
  ["a mail scheme before an exclamation mark", "mail mailto:! please", []],
  ["a mail scheme before a sentence's dot", "Write to us: mailto:.", []],
  ["a web scheme alone", "https://", []],
  ["a mail scheme alone", "mailto:", []],
  ["a telephone scheme before a closing parenthesis", "see tel:)", []],
  ["a telephone scheme before a sentence's dot, in lower case", "call tel:.", []],
  ["a mail scheme before a comma", "write to mailto:, then", []],
  ["a telephone scheme alone after an address", `(${A})tel:`, [A]],
  ["a mail scheme alone after an address", `(${A})mailto:`, [A]],
  ["an address after one joined to a word by a colon", `Label:${A})${B}`, [B]],
  ["addresses around one joined to blob:", `(${A})(blob:${B})(${C})`, [A, C]],
  ["addresses around one joined to view-source:", `(${A})(view-source:${B})(${C})`, [A, C]],
  ["an address after one joined to blob:", `blob:${A})${B}`, [B]],
  ["Markdown links around one to an address joined to blob:", `[a](${A})[b](blob:${B})[c](${C})`, [A, C]],
  ["an address after a web scheme alone", `https://)${B}`, [B]],
  ["an address after a telephone scheme alone", `tel:)${B}`, [B]],
  ["an address after a mail scheme before an exclamation mark", `mailto:!)${B}`, [B]],
  ["no address inside one joined to a word", "x:https://a.invalid/p/http://b.invalid/y", []],
  [
    "an address holding another scheme",
    "https://a.invalid/p/http://b.invalid/y",
    ["https://a.invalid/p/http://b.invalid/y"],
  ],
  ["an address joined by a dot to the address before it", `${A}).${B}`, [A]],
];

describe.each<AddressSource>(["markdown", "parsed"])("addressRuns in %s text", (source) => {
  it.each(CANDIDATES)("%s", (_name, text, expected) => {
    const runs = addressRuns(text, source);
    expect(runs.flatMap((run) => ("address" in run ? [[run.href, run.address]] : []))).toEqual(
      expected.map((address) => [address, address]),
    );
    expect(runs.map((run) => ("text" in run ? run.text : run.address)).join("")).toBe(text);
  });
});
