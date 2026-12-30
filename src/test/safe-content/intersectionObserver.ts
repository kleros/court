import { act } from "@testing-library/react";
import { vi } from "vitest";

// jsdom has no layout and no IntersectionObserver, so a test says when what the page watches comes near the viewport.

interface Watched {
  readonly options: IntersectionObserverInit | undefined;
  readonly callback: IntersectionObserverCallback;
  readonly observer: IntersectionObserver;
}

const watched = new Set<Watched>();

/** Puts the double in place of `IntersectionObserver` (vi.unstubAllGlobals takes it out). */
export function installIntersectionObserver(): void {
  watched.clear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly #entry: Watched;
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.#entry = { options, callback, observer: this as unknown as IntersectionObserver };
      }
      observe() {
        watched.add(this.#entry);
      }
      disconnect() {
        watched.delete(this.#entry);
      }
    },
  );
}

/** The options of each observer that watches something now. */
export const watchedOptions = () => [...watched].map(({ options }) => options);

const report = (isIntersecting: boolean) =>
  act(async () => {
    for (const { callback, observer } of [...watched])
      callback([{ isIntersecting } as IntersectionObserverEntry], observer);
    await Promise.resolve();
  });

/** Everything watched is reported near the viewport. */
export const comesNear = () => report(true);

/** Everything watched is reported still away from it, as a browser does once when it starts to watch. */
export const staysAway = () => report(false);
