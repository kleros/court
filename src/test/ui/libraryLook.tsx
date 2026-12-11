import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect } from "vitest";
import { InfoCard } from "../../ui/index.ts";

// Test support only: the UI library's parts (AlertMessage, InfoCard, StatusBadge, PushMessage) show app-wide as the
// library ships them, so nothing on them or around them recolours their words or their fill or gives their controls a
// focus ring of the app's own; the app's own lines carry their colour themselves. These checks read the Tailwind
// classes in className: the app's lint forbids colour set any other way, and the computed look is measured in real
// browsers.

/** A class that sets a colour, read as Tailwind reads it. */
interface Colour {
  /** The class as written. */
  readonly name: string;
  /** What it colours: the words (text), the fill behind (bg), the border, or a drawing (fill, stroke). */
  readonly utility: string;
  /** The library token it sets ("Warning" for the library's Warning colour); null for any other value. */
  readonly token: string | null;
  /** Under a child or arbitrary variant ("*:", "[&_small]:", "[&>p]:"): it applies to the elements inside. */
  readonly inside: boolean;
}

/**
 * The utility after the variants: an optional "!" before or after it, the utility and its value, and an optional
 * opacity ("/50", "/100", "/[...]", "/(...)"), which keeps the token.
 */
const UTILITY = /^!?(text|bg|border|fill|stroke)-(.+?)(?:\/(?:[\d.]+|\[[^\]]*\]|\([^)]*\)))?!?$/;
const TOKEN = /^klerosUIComponents([A-Za-z\d]+)$/;

/** `name` as Tailwind reads it: its variants, then the utility after them. */
function splitClass(name: string): { readonly variants: string[]; readonly utility: string } {
  // The variants end at each ":" outside brackets and parentheses: "[&:hover]:" is one variant.
  const variants: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < name.length; at += 1) {
    const char = name[at];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (char === ":" && depth === 0) {
      variants.push(name.slice(start, at));
      start = at + 1;
    }
  }
  return { variants, utility: name.slice(start) };
}

/** Under a child or arbitrary variant ("*:", "[&_small]:", "[&>p]:"): the class applies to the elements inside. */
const appliesInside = (variants: readonly string[]) =>
  variants.some((variant) => variant.startsWith("[&") || variant === "*" || variant === "**");

/** `name` read as a colour class, or null when it sets none. */
function readColour(name: string): Colour | null {
  const { variants, utility: written } = splitClass(name);
  const [, utility, value] = UTILITY.exec(written) ?? [];
  if (utility === undefined || value === undefined) return null;
  return { name, utility, token: TOKEN.exec(value)?.[1] ?? null, inside: appliesInside(variants) };
}

const coloursOf = (element: Element) => [...element.classList].flatMap((name) => readColour(name) ?? []);
/** Code-unit order, the default sort's, without a locale: the lists are compared exactly. */
const byCodeUnit = (a: string, b: string) => Number(a > b) - Number(a < b);
const names = (colours: readonly Colour[]) => colours.map((colour) => colour.name).sort(byCodeUnit);

/** Words in the Warning or Error colour. */
const isToneText = (colour: Colour) => colour.utility === "text" && /^(?:Warning|Error)$/.test(colour.token ?? "");
/** Words or a drawing in the Warning, Error or Success colour, or their light forms. */
const isToneInk = (colour: Colour) =>
  ["text", "fill", "stroke"].includes(colour.utility) &&
  /^(?:Warning|Error|Success)(?:Light)?$/.test(colour.token ?? "");
/** Words or a drawing in a library colour. */
const isInk = (colour: Colour) => ["text", "fill", "stroke"].includes(colour.utility) && colour.token !== null;
/** A text colour that can recolour words inside: from the library's tokens, or any under a child or arbitrary variant. */
const isRecolour = (colour: Colour) => colour.utility === "text" && (colour.token !== null || colour.inside);

/** The elements around `element`, nearest first. */
function around(element: Element): Element[] {
  const found: Element[] = [];
  for (let node = element.parentElement; node !== null; node = node.parentElement) found.push(node);
  return found;
}

/** The colour classes that elements around `element` apply to the elements inside them, so to `element` too. */
const reachingIn = (element: Element) =>
  around(element)
    .flatMap(coloursOf)
    .filter((colour) => colour.inside);

/**
 * What colours `element`, one layer per element from `element` up, nearest first: on `element`, its own colour classes
 * and those that reach in from around it; on each element around it, its others, which `element` inherits or is drawn
 * on.
 */
function layers(element: Element): { readonly node: Element; readonly colours: Colour[] }[] {
  return [
    { node: element, colours: [...coloursOf(element), ...reachingIn(element)] },
    ...around(element).map((node) => ({ node, colours: coloursOf(node).filter((colour) => !colour.inside) })),
  ];
}

/** The layers of `element` up to `part`, the outer element of the part it belongs to, `part` included. */
function layersInPart(element: Element, part: Element) {
  expect(part.contains(element), "the element is inside its part").toBe(true);
  const all = layers(element);
  return all.slice(0, all.findIndex((layer) => layer.node === part) + 1);
}

/**
 * The receipt that shows `title` and holds `line`: the nearest element around both, found by the two and never by a
 * selector, so a role or a class on an element inside the receipt cannot make that element the boundary. It is the
 * receipt's outer element, the one with its status or alert role.
 */
export function receiptAround(title: Element, line: Element): Element {
  const receipt = [title, ...around(title)].find((node) => node.contains(line));
  expect(["status", "alert"], "the receipt around its title and line").toContain(receipt?.getAttribute("role"));
  return receipt as Element;
}

/** The colour classes of `element` itself, sorted. */
export const colourClasses = (element: Element) => names(coloursOf(element).filter((colour) => colour.token !== null));

/** The outer element of `part` rendered on its own, outside the page: a library part as the library ships it. */
export function stockRender(part: ReactElement): Element {
  const { container } = render(part, { container: document.createElement("div") });
  const outer = container.firstElementChild;
  if (outer === null) throw new Error("The part rendered nothing.");
  return outer;
}

/** The colour classes of the outer element of `part` as the library renders it on its own. */
export const stockColours = (part: ReactElement) => colourClasses(stockRender(part));

/**
 * The Warning or Error text classes that colour `words` whose colour a library part sets (a toast's title or message,
 * a note's words, a badge, an AlertMessage's words), from the words up to `part`, the part they belong to: none for
 * words in stock colours. Above `part` only a class that applies inside counts: the part's own colour overrides a
 * plain text colour there.
 */
export const toneTextAround = (words: Element, part: Element) =>
  names(layersInPart(words, part).flatMap((layer) => layer.colours.filter(isToneText)));

/**
 * The Warning or Error text classes on `line` and on everything above it, up to the top of the page, for a line that
 * sets no colour of its own (a receipt's Requested change or Transaction line): it inherits its colour from above, so
 * such a class anywhere above counts, the window and its results area included. None for a line in the text colour.
 */
export const inheritedToneText = (line: Element) =>
  names(layers(line).flatMap((layer) => layer.colours.filter(isToneText)));

/**
 * The classes around `words` (not on `words` themselves), up to `part`, that could recolour them: none for words as
 * the library ships them.
 */
export const recolouringAround = (words: Element, part: Element) =>
  names(
    [
      ...reachingIn(words),
      ...layersInPart(words, part)
        .slice(1)
        .flatMap((layer) => layer.colours),
    ].filter(isRecolour),
  );

/**
 * The colour classes that colour `element` in its line: the library colours of every layer from `element` itself up to
 * the nearest one, within `line`, that sets a text or drawing colour, that one included, so a fill or a border on the
 * way shows beside that colour. Empty when none up to `line` sets one.
 */
export function nearestInk(element: Element, line: Element): string[] {
  const walked = layersInPart(element, line);
  const inked = walked.findIndex((layer) => layer.colours.some(isInk));
  return inked === -1
    ? []
    : names(walked.slice(0, inked + 1).flatMap((layer) => layer.colours.filter((colour) => colour.token !== null)));
}

/** The element `element` is drawn on: the nearest one, from `element` itself up, that a background class paints. */
export const surfaceOf = (element: Element) =>
  layers(element).find((layer) => layer.colours.some((colour) => colour.utility === "bg"))?.node ?? null;

/** The fill classes from the library's tokens on `element` and on every element inside it. */
export const fillClasses = (element: Element) =>
  names(
    [element, ...element.querySelectorAll("*")]
      .flatMap(coloursOf)
      .filter((colour) => colour.utility === "bg" && colour.token !== null),
  );

// The two comments below name no whole class: Tailwind scans every source file, test files and comments included, and
// builds a rule for each class name it finds.

/** An outline or ring utility, bare or with a value: its width, style, colour or offset, a negative offset included. */
const RING = /^!?-?(?:inset-)?(?:outline|ring)(?:-.+|!)?$/;

/**
 * The outline and ring classes that reach `control`: its own, under any variant, and those that elements around it
 * apply to the elements inside them (under a "[&>button]:" variant). None for a control that keeps the browser's own
 * focus ring, as the library ships it.
 */
export const ringClasses = (control: Element) =>
  [control, ...around(control)]
    .flatMap((node) =>
      [...node.classList].filter((name) => {
        const { variants, utility } = splitClass(name);
        return RING.test(utility) && (node === control || appliesInside(variants));
      }),
    )
    .sort(byCodeUnit);

/**
 * `words` are in a warning note as the library ships it: the kit InfoCard's warning box, nothing on them, around them
 * or anywhere in the note's words recolouring them. Only the note's own mark carries the warning colour.
 */
export function expectStockWarningNote(words: Element) {
  const note = words.closest('[role="note"]');
  expect(note, "a note around the words").not.toBeNull();
  expect(colourClasses(note as Element)).toEqual(stockColours(<InfoCard variant="warning">words</InfoCard>));
  expect(toneTextAround(words, note as Element)).toEqual([]);
  const mark = (note as Element).querySelector(":scope > svg");
  const inWords = [...(note as Element).querySelectorAll("*")].filter((node) => mark?.contains(node) !== true);
  expect(
    names([...reachingIn(note as Element), ...inWords.flatMap(coloursOf)].filter(isToneInk)),
    "tone classes in the note's words",
  ).toEqual([]);
}
