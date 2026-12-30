import { act } from "@testing-library/react";

/** The viewport width a test renders at unless it sets one: wide, the header in one row. */
const DEFAULT_WIDTH = 1024;

let width = DEFAULT_WIDTH;
const listeners = new Set<{ readonly query: string; readonly listener: () => void }>();

/**
 * What a browser at `at` px answers: `(min-width: Nrem)` by the width at the default 16 px per rem (jsdom has no font
 * setting), every other query no.
 */
function matchesAt(query: string, at: number): boolean {
  const minWidth = /^\(min-width: (\d+(?:\.\d+)?)rem\)$/.exec(query);
  return minWidth !== null && at >= Number(minWidth[1]) * 16;
}

function matchMedia(query: string): MediaQueryList {
  const own = new Map<() => void, { readonly query: string; readonly listener: () => void }>();
  const list = {
    get matches() {
      return matchesAt(query, width);
    },
    media: query,
    onchange: null,
    addEventListener: (_type: "change", listener: () => void) => {
      const entry = { query, listener };
      own.set(listener, entry);
      listeners.add(entry);
    },
    removeEventListener: (_type: "change", listener: () => void) => {
      const entry = own.get(listener);
      if (entry !== undefined) listeners.delete(entry);
      own.delete(listener);
    },
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };
  return list as unknown as MediaQueryList;
}

/**
 * jsdom has no matchMedia: this one answers rem min-width queries for the width a test sets. Installed on the window by
 * the setup file, so vi.unstubAllGlobals() keeps it; a file's own vi.stubGlobal("matchMedia") still overrides it.
 */
export function installMatchMedia(): void {
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: matchMedia });
}

/** Resizes the viewport to `next` px wide: each query whose answer changes tells its listeners, inside act. */
export function setViewportWidth(next: number): void {
  const before = width;
  width = next;
  act(() => {
    for (const { query, listener } of [...listeners])
      if (matchesAt(query, before) !== matchesAt(query, next)) listener();
  });
}

/** Back to the default width, with nothing listening (after cleanup has unmounted the test's tree). */
export function resetViewport(): void {
  width = DEFAULT_WIDTH;
  listeners.clear();
}

/** Sets document.hidden as a browser does when the tab is left, and tells the page. */
export function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}
