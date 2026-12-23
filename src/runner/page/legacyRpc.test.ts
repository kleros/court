import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirectLegacyRpc } from "./legacyRpc.ts";

const TARGET = "https://rpc-1.invalid/our-key";
const LEGACY = "https://mainnet.infura.io/v3/0123456789abcdef0123456789abcdef";
const { open } = XMLHttpRequest.prototype;

const nativeOpen = vi.fn();
const nativeFetch = vi.fn();

beforeEach(() => {
  XMLHttpRequest.prototype.open = nativeOpen;
  vi.stubGlobal("fetch", nativeFetch);
});

afterEach(() => {
  XMLHttpRequest.prototype.open = open;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const INIT = { method: "POST", headers: { "content-type": "application/json" }, body: '{"id":1}' };

/** What reaches the browser's own open and fetch when a script calls each with `url`. */
function sentTo(url: string | URL) {
  const request = new XMLHttpRequest();
  request.open("POST", url, true);
  void window.fetch(url, INIT);
  expect(nativeOpen.mock.contexts).toEqual([request]);
  return { open: nativeOpen.mock.calls, fetch: nativeFetch.mock.calls };
}

describe("redirectLegacyRpc", () => {
  for (const url of [LEGACY, "https://mainnet.infura.io/v3/another1key"]) {
    it(`sends a request for the provider's Mainnet address to our RPC, whatever the key: ${url.slice(-4)}`, () => {
      redirectLegacyRpc(TARGET);
      expect(sentTo(url)).toEqual({ open: [["POST", TARGET, true]], fetch: [[TARGET, INIT]] });
    });
  }

  it("keeps the arguments of an open that names no async flag", () => {
    redirectLegacyRpc(TARGET);
    new XMLHttpRequest().open("GET", LEGACY);
    expect(nativeOpen.mock.calls).toEqual([["GET", TARGET]]);
  });

  for (const [name, url] of [
    ["another host", "https://rpc.invalid/v3/0123456789abcdef"],
    ["another network of the provider", "https://sepolia.infura.io/v3/0123456789abcdef"],
    ["a host that only starts like it", "https://mainnet.infura.io.elsewhere.invalid/v3/0123456789abcdef"],
    ["a host that only ends like it", "https://notmainnet.infura.io/v3/0123456789abcdef"],
    ["the address inside another", `https://elsewhere.invalid/?${LEGACY}`],
    ["plain http", LEGACY.replace("https:", "http:")],
    ["a longer path", `${LEGACY}/archive`],
    ["a query", `${LEGACY}?id=1`],
    ["no key", "https://mainnet.infura.io/v3/"],
    ["a URL object", new URL(LEGACY)],
  ] as const) {
    it(`leaves every other request alone: ${name}`, () => {
      redirectLegacyRpc(TARGET);
      expect(sentTo(url)).toEqual({ open: [["POST", url, true]], fetch: [[url, INIT]] });
    });
  }

  it("changes nothing when we have no RPC to send to", () => {
    redirectLegacyRpc(null);
    expect(XMLHttpRequest.prototype.open).toBe(nativeOpen);
    expect(window.fetch).toBe(nativeFetch);
  });
});
