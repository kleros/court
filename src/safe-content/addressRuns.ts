/**
 * A run of address characters as text spells it: an absolute address's scheme (http(s)://, mailto: or tel:) and what
 * follows up to a space, a quote, an angle, square or curly bracket. One pass, linear in the text: the scheme is a fixed
 * word and the rest one run of a character class, so even a text of megabytes is scanned at once.
 */
const ADDRESS = /(?:https?:\/\/|mailto:|tel:)[^\s"'<>`[\]{}]+/gi;

/**
 * How an address starts once cut: its whole scheme and at least one character. A scheme with only punctuation after it
 * (`tel:.`) loses that punctuation and its own colon to the cut, and the word left is no address.
 */
const ADDRESS_START = /^(?:https?:\/\/|mailto:|tel:)./i;

/** A scheme alone: where the next address inside a run of address characters starts. */
const SCHEME = /https?:\/\/|mailto:|tel:/gi;

/** What comes right before a Markdown destination: `[words](`, `<` of an autolink, or a reference's `[name]:`. */
const DESTINATION_START = /(?:\]\(|<|\]:[ \t]?)$/;

/** What comes right before a destination whose character references the formatter decodes: all but an autolink's. */
const DECODED_START = /\](?:\(|:[ \t]?)<?$/;

/** A character reference as CommonMark reads one: the ampersand's names, or a decimal or hexadecimal code point. */
const REFERENCE = /&(?:(amp|AMP)|#(\d{1,7})|#[xX]([\da-fA-F]{1,6}));/g;

/** A code point the formatter (micromark) replaces with U+FFFD: controls, surrogates, noncharacters, past Unicode. */
function replaced(code: number): boolean {
  return (
    code < 9 ||
    code === 11 ||
    (code > 13 && code < 32) ||
    (code > 126 && code < 160) ||
    (code > 55_295 && code < 57_344) ||
    (code > 64_975 && code < 65_008) ||
    (code & 65_535) === 65_535 ||
    (code & 65_535) === 65_534 ||
    code > 1_114_111
  );
}

/**
 * The address a destination opens: its ampersand's and numeric character references decoded once, as the formatter
 * decodes them, so a `&amp;` between query parameters separates them in plain text too. Other named references stay
 * as written.
 */
function decodedReferences(address: string): string {
  return address.replace(REFERENCE, (_reference, name?: string, decimal?: string, hexadecimal?: string) => {
    if (name !== undefined) return "&";
    const code = decimal === undefined ? Number.parseInt(hexadecimal ?? "", 16) : Number.parseInt(decimal, 10);
    const character = replaced(code) ? "\uFFFD" : String.fromCodePoint(code);
    // The formatter escapes white space in an address; left as is, the address parser would drop it.
    return /[\t\n\f\r ]/.test(character) ? encodeURIComponent(character) : character;
  });
}

/** Punctuation that ends a sentence or Markdown's emphasis, not the address before it. */
export const TRAILING = ".,;:!?*_";

/**
 * Where the address that starts at `start` ends, as the formatter would link it, never past `end` (the end of its run of
 * address characters): at its first ")" without a "(" before it (a Markdown destination keeps balanced parentheses);
 * in running text the punctuation that ends it is dropped too, as GFM's autolinks do, while a destination keeps every
 * character. One pass forward and one back over the address alone, so the scan stays linear however long a run of
 * punctuation is.
 */
function addressEnd(text: string, start: number, end: number, isDestination: boolean): number {
  let depth = 0;
  let cut = end;
  for (let at = start; at < end; at += 1) {
    if (text[at] === "(") depth += 1;
    else if (text[at] === ")") {
      if (depth === 0) {
        cut = at;
        break;
      }
      depth -= 1;
    }
  }
  if (!isDestination) while (cut > start && TRAILING.includes(text.charAt(cut - 1))) cut -= 1;
  return cut;
}

/** Where the next scheme starts in the run from `from` to `end`; undefined for none. */
function nextScheme(text: string, from: number, end: number): number | undefined {
  SCHEME.lastIndex = from;
  const found = SCHEME.exec(text);
  return found !== null && found.index < end ? found.index : undefined;
}

/** A character that makes the match part of a longer word or address (`blob:https://…`), so it is no address of its own. */
const JOINED = /[\w:/.+-]/;

/** A piece of scanned text: words as written, or an address written in it with the address it opens. */
export type AddressRun = { readonly text: string } | { readonly address: string; readonly href: string };

/**
 * What `text` is:
 * - `markdown`: creator text as written, Markdown marks included (the unformatted text): an address right after `](`,
 *   `<` or `]:` is a destination, which keeps its trailing punctuation and, but for an autolink's, has its character
 *   references decoded as the formatter decodes them;
 * - `parsed`: the words of a text node the formatter has already read, so no Markdown mark and no character reference is
 *   left in it: every address is running text, and opens exactly as written.
 */
export type AddressSource = "markdown" | "parsed";

/**
 * The text cut into plain runs and the addresses written in it, each with the address it opens (`href`). A run of
 * address characters can hold several addresses, each cut at a ")" it did not open: the next one is looked for right
 * after the one before it, inside the run, so the run is read once. A candidate that is no address (joined to the word
 * before it, or a scheme with nothing left after the cut) stays text, and the scan goes on after it the same way, so no
 * address is read inside it (`blob:https://a/http://b` holds none) and none after it in the run is lost.
 */
export function addressRuns(text: string, source: AddressSource): readonly AddressRun[] {
  const runs: AddressRun[] = [];
  let from = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const runEnd = match.index + match[0].length;
    for (let start: number | undefined = match.index; start !== undefined;) {
      const isDestination = source === "markdown" && DESTINATION_START.test(text.slice(Math.max(0, start - 3), start));
      const end = addressEnd(text, start, runEnd, isDestination);
      const address = text.slice(start, end);
      if (!JOINED.test(text.charAt(start - 1)) && ADDRESS_START.test(address)) {
        if (start > from) runs.push({ text: text.slice(from, start) });
        const decoded = source === "markdown" && DECODED_START.test(text.slice(Math.max(0, start - 4), start));
        runs.push({ address, href: decoded ? decodedReferences(address) : address });
        from = end;
      }
      start = nextScheme(text, end, runEnd);
    }
  }
  if (from < text.length) runs.push({ text: text.slice(from) });
  return runs;
}
