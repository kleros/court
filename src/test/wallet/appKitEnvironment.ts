import { vi } from "vitest";

/** A WebSocket that fails at once, so the WalletConnect relay never connects. */
class OfflineWebSocket extends EventTarget {
  constructor() {
    super();
    throw new Error("Unit tests have no network (WebSocket).");
  }
}

/** jsdom has no ResizeObserver; AppKit observes its own elements. */
class InertResizeObserver {
  observe(): void {
    // Nothing is laid out in jsdom.
  }
  unobserve(): void {
    // Nothing is observed.
  }
  disconnect(): void {
    // Nothing is observed.
  }
}

/** jsdom has no matchMedia; AppKit reads the colour scheme through it. No query matches. */
function matchNothing(query: string): MediaQueryList {
  return {
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };
}

/** Every fetch rejects at once, so no request leaves a test. Undo with vi.unstubAllGlobals(). Returns the stub. */
export function stubOfflineFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error("Unit tests have no network.")));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/**
 * The browser surface AppKit touches when it is created, with every network path failing at once: fetch rejects (the
 * remote project settings, usage, origin checks) and WebSocket throws. Left in place to the end of the file, because
 * AppKit keeps reading after the last test (a chain switch starts reads that retry); vitest runs each file on its own.
 */
export function installOfflineAppKitEnvironment(): void {
  vi.stubGlobal("matchMedia", matchNothing);
  stubOfflineFetch();
  vi.stubGlobal("WebSocket", OfflineWebSocket);
  vi.stubGlobal("ResizeObserver", InertResizeObserver);
}

/** AppKit's embedded (custodial) wallet, as the tests recognise it: a connector with id or type AUTH. */
export const isEmbeddedWalletConnector = (connector: { readonly id: string; readonly type: string }) =>
  connector.id === "AUTH" || connector.type.toUpperCase() === "AUTH";
