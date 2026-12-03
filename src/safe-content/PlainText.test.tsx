import { isValidElement } from "react";
import { describe, expect, it } from "vitest";
import { plainNodes } from "./PlainText.tsx";

/** The addresses plainNodes makes links of in `text`, in order. */
const linked = (text: string) =>
  plainNodes(text).flatMap((node) => (isValidElement<{ readonly href: string }>(node) ? [node.props.href] : []));

/** The text plainNodes shows: its plain runs and its links' words, in order. */
const shown = (text: string) =>
  plainNodes(text)
    .map((node) => (isValidElement<{ readonly children: string }>(node) ? node.props.children : String(node)))
    .join("");

describe("plain text's addresses", () => {
  it.each([
    "(https://a.invalid/x)(https://b.invalid/y)",
    "see (https://a.invalid/x),(https://b.invalid/y)",
    "https://a.invalid/x)https://b.invalid/y",
  ])("links both addresses of %s: the scan goes on right after an address cut at a closing parenthesis", (text) => {
    expect(linked(text)).toEqual(["https://a.invalid/x", "https://b.invalid/y"]);
    expect(shown(text)).toBe(text);
  });

  it.each(["Call tel:. now", "tel:?", "tel:,", "mail mailto:! please", "Write to us: mailto:.", "https://", "mailto:"])(
    "keeps a scheme with nothing but punctuation after it as text in %s",
    (text) => {
      expect(linked(text)).toEqual([]);
      expect(shown(text)).toBe(text);
    },
  );

  it("links an address after one joined to a word in the same run of address characters", () => {
    const text = "Label:https://a.invalid/x)https://b.invalid/y";
    expect(linked(text)).toEqual(["https://b.invalid/y"]);
    expect(shown(text)).toBe(text);
  });

  it("scans a megabyte of addresses, each cut at a closing parenthesis right before the next, in one pass", () => {
    // A scan that read the rest of the run again after each address would pass the test's time limit many times over.
    const one = "https://a.invalid/x)";
    const count = Math.ceil((1024 * 1024) / one.length);
    const addresses = linked(one.repeat(count));
    expect(addresses).toHaveLength(count);
    expect(new Set(addresses)).toEqual(new Set(["https://a.invalid/x"]));
  });

  it("scans a megabyte of addresses, each after one joined to a word in the same run, in one pass", () => {
    const one = "a:https://a.invalid/x)https://b.invalid/y)";
    const count = Math.ceil((1024 * 1024) / one.length);
    const addresses = linked(one.repeat(count));
    expect(addresses).toHaveLength(count);
    expect(new Set(addresses)).toEqual(new Set(["https://b.invalid/y"]));
  });
});
