import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";

// boot holds the confirmation link in a module, once per document: each test imports a fresh copy.
let boot: typeof import("./boot.ts").boot;
let fetchStub: ReturnType<typeof stubOfflineFetch>;

beforeEach(async () => {
  vi.resetModules();
  ({ boot } = await import("./boot.ts"));
  fetchStub = stubOfflineFetch();
  document.body.innerHTML = '<div id="root"><p>before boot</p></div>';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

const ADDRESS = "0x00000000000000000000000000000000000A11cE";
const TOKEN = "sentinel-token-91be";

/** jsdom's window.top cannot be redefined, so boot gets the window through a proxy that answers `top` itself. */
function windowWithTop(top: () => unknown): Window {
  return new Proxy(window, {
    get(target, property) {
      if (property === "top") return top();
      const value: unknown = Reflect.get(target, property, target);
      return value;
    },
  });
}

function factories() {
  const seenLocations: string[] = [];
  return {
    seenLocations,
    browserStorage: vi.fn(() => undefined),
    createWallet: vi.fn((origin: string) => {
      seenLocations.push(window.location.href);
      return { origin };
    }),
    createQueryClient: vi.fn(() => ({ client: true })),
    render: vi.fn(),
  };
}

const root = () => document.getElementById("root") as HTMLElement;

describe("boot step 1: a framed page", () => {
  for (const [name, top] of [
    ["inside a frame", () => ({ another: "window" })],
    [
      "when the browser will not say whether it is framed",
      () => {
        throw new Error("Blocked a frame from accessing a cross-origin frame.");
      },
    ],
  ] as const) {
    it(`${name}, shows only a link that opens Court in a new tab, and starts nothing`, () => {
      const made = factories();
      boot(windowWithTop(top), made);
      const link = root().querySelector("a");
      expect(root().children).toHaveLength(1);
      expect(link?.getAttribute("href")).toBe("/");
      expect(link?.getAttribute("target")).toBe("_blank");
      expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(made.browserStorage).not.toHaveBeenCalled();
      expect(made.createWallet).not.toHaveBeenCalled();
      expect(made.createQueryClient).not.toHaveBeenCalled();
      expect(made.render).not.toHaveBeenCalled();
      expect(fetchStub).not.toHaveBeenCalled();
    });
  }

  it("at the top level, creates storage, the wallet and the QueryClient once each and renders once", () => {
    const made = factories();
    boot(
      windowWithTop(() => window),
      made,
    );
    expect(made.browserStorage).toHaveBeenCalledTimes(1);
    expect(made.createWallet).toHaveBeenCalledTimes(1);
    expect(made.createWallet).toHaveBeenCalledWith(window.location.origin);
    expect(made.createQueryClient).toHaveBeenCalledTimes(1);
    expect(made.render).toHaveBeenCalledTimes(1);
    expect(made.render).toHaveBeenCalledWith(root(), {
      wallet: { origin: window.location.origin },
      storage: undefined,
      queryClient: { client: true },
    });
  });
});

describe("boot step 2: the email confirmation link", () => {
  it("is out of the address bar before the wallet is created", () => {
    window.history.replaceState(null, "", `/1/#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`);
    const made = factories();
    boot(window, made);
    expect(made.seenLocations).toHaveLength(1);
    expect(made.seenLocations[0]).not.toContain(TOKEN);
    expect(made.seenLocations[0]).not.toContain(ADDRESS);
  });

  it("a pair in the search without the link's hash is out of the address bar before the wallet is created", () => {
    window.history.replaceState(null, "", `/1/?address=${ADDRESS}&token=${TOKEN}`);
    const made = factories();
    boot(window, made);
    expect(made.seenLocations[0]).not.toContain(TOKEN);
    expect(`${window.location.pathname}${window.location.search}`).toBe("/1/");
  });

  it("that cannot be taken out of the address bar shows a plain message and starts nothing", () => {
    window.history.replaceState(null, "", `/1/#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`);
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new Error("The browser refused.");
    });
    const made = factories();
    boot(window, made);
    expect(root().querySelector("a")).toBeNull();
    expect(root().textContent).toBe("Kleros Court could not open this link. Open Kleros Court from its home page.");
    expect(root().innerHTML).not.toContain(TOKEN);
    expect(made.browserStorage).not.toHaveBeenCalled();
    expect(made.createWallet).not.toHaveBeenCalled();
    expect(made.createQueryClient).not.toHaveBeenCalled();
    expect(made.render).not.toHaveBeenCalled();
  });
});

describe("boot step 3: a percent-encoded chain segment", () => {
  for (const [url, after] of [
    ["/%31%30%30/courts", "/100/courts"],
    ["/%31/cases/%35?x=%41#h", "/1/cases/%35?x=%41#h"],
    ["/%31%30/courts", "/%31%30/courts"],
    ["/%E0%A4%A/courts", "/%E0%A4%A/courts"],
    ["/100/courts", "/100/courts"],
  ] as const) {
    it(`${url} is ${url === after ? "left as it is" : `rewritten to ${after}`}, and the app starts`, () => {
      window.history.replaceState({ kept: true }, "", url);
      const length = window.history.length;
      const made = factories();
      boot(window, made);
      expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(after);
      expect(window.history.length).toBe(length);
      expect(window.history.state).toEqual({ kept: true });
      expect(made.render).toHaveBeenCalledTimes(1);
    });
  }

  it("a rewrite the browser refuses leaves the URL to the router, and the app starts", () => {
    window.history.replaceState(null, "", "/%31%30%30/courts");
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new Error("The browser refused.");
    });
    const made = factories();
    boot(window, made);
    expect(made.render).toHaveBeenCalledTimes(1);
  });
});
