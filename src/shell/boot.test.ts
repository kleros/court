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

/** A registration of a worker at `path`, recording its unregister in `calls`. */
function registration(path: string, calls: string[]) {
  return {
    active: { scriptURL: `${window.location.origin}${path}` },
    waiting: null,
    installing: null,
    unregister: vi.fn(() => {
      calls.push(`unregister ${path}`);
      return Promise.resolve(true);
    }),
  };
}

/**
 * The window boot gets: jsdom's own, through a proxy that answers `top` (jsdom's cannot be redefined) and `navigator`
 * with a service worker API holding `registrations`, which records each step it sees in `calls`.
 */
function testWindow(
  calls: string[],
  { top = () => window as unknown, registrations = () => Promise.resolve([] as unknown[]) } = {},
): Window {
  const serviceWorker = {
    getRegistrations: vi.fn(() => {
      calls.push("service workers");
      return registrations();
    }),
  };
  const navigator = new Proxy(window.navigator, {
    get: (target, property) =>
      property === "serviceWorker" ? serviceWorker : (Reflect.get(target, property) as unknown),
  });
  return new Proxy(window, {
    get(target, property) {
      if (property === "top") return top();
      if (property === "navigator") return navigator;
      const value: unknown = Reflect.get(target, property, target);
      return value;
    },
  });
}

function factories(calls: string[] = []) {
  const seenLocations: string[] = [];
  const storage = { storage: true } as unknown as Storage;
  const theme = {
    mode: "dark" as "light" | "dark",
    listeners: [] as (() => void)[],
    get() {
      return theme.mode;
    },
    subscribe(listener: () => void) {
      theme.listeners.push(listener);
      return () => undefined;
    },
  };
  return {
    seenLocations,
    storage,
    theme,
    initSentry: vi.fn(() => {
      calls.push("sentry");
      seenLocations.push(window.location.href);
    }),
    browserStorage: vi.fn(() => {
      calls.push("storage");
      return storage;
    }),
    createTheme: vi.fn<(storage: Storage | undefined) => typeof theme>(() => {
      calls.push("theme");
      return theme;
    }),
    createWallet: vi.fn((origin: string, themeMode: "light" | "dark") => {
      calls.push("wallet");
      seenLocations.push(window.location.href);
      return { origin, themeMode, setThemeMode: vi.fn() };
    }),
    createServices: vi.fn((wallet: unknown, givenStorage: Storage | undefined) => {
      calls.push("services");
      return { services: true, wallet, storage: givenStorage };
    }),
    createQueryClient: vi.fn(() => {
      calls.push("query client");
      return { client: true };
    }),
    render: vi.fn<(root: HTMLElement, app: unknown) => void>(() => {
      calls.push("render");
    }),
  };
}

/** Nothing after the stopping step ran: no Sentry, worker step, storage, theme, wallet, QueryClient or render. */
function expectNothingStarted(made: ReturnType<typeof factories>, calls: readonly string[]) {
  expect(calls).toEqual([]);
  expect(made.initSentry).not.toHaveBeenCalled();
  expect(made.browserStorage).not.toHaveBeenCalled();
  expect(made.createTheme).not.toHaveBeenCalled();
  expect(made.createWallet).not.toHaveBeenCalled();
  expect(made.createServices).not.toHaveBeenCalled();
  expect(made.createQueryClient).not.toHaveBeenCalled();
  expect(made.render).not.toHaveBeenCalled();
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
      const calls: string[] = [];
      const made = factories(calls);
      boot(testWindow(calls, { top }), made);
      const link = root().querySelector("a");
      expect(root().children).toHaveLength(1);
      expect(link?.getAttribute("href")).toBe("/");
      expect(link?.getAttribute("target")).toBe("_blank");
      expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
      expectNothingStarted(made, calls);
      expect(fetchStub).not.toHaveBeenCalled();
    });
  }

  it("at the top level, runs Sentry, the worker step, storage, the theme, the wallet, core's sessions and the QueryClient once each, in order, and renders once", () => {
    const calls: string[] = [];
    const made = factories(calls);
    boot(testWindow(calls), made);
    expect(calls).toEqual([
      "sentry",
      "service workers",
      "storage",
      "theme",
      "wallet",
      "services",
      "query client",
      "render",
    ]);
    expect(made.createTheme).toHaveBeenCalledWith(made.storage);
    expect(made.createWallet).toHaveBeenCalledWith(window.location.origin, "dark");
    const wallet = made.createWallet.mock.results[0]?.value;
    expect(made.createServices).toHaveBeenCalledWith(wallet, made.storage);
    expect(made.render).toHaveBeenCalledWith(root(), {
      theme: made.theme,
      wallet: expect.objectContaining({ origin: window.location.origin }) as unknown,
      storage: made.storage,
      services: { services: true, wallet, storage: made.storage },
      queryClient: { client: true },
    });
  });
});

describe("boot steps 4 to 6", () => {
  it("Sentry that throws on start leaves the rest of the boot running", () => {
    const calls: string[] = [];
    const made = factories(calls);
    made.initSentry.mockImplementation(() => {
      calls.push("sentry");
      throw new Error("Sentry failed to start.");
    });
    boot(testWindow(calls), made);
    expect(calls).toEqual([
      "sentry",
      "service workers",
      "storage",
      "theme",
      "wallet",
      "services",
      "query client",
      "render",
    ]);
  });

  it("a browser that refuses the worker registrations leaves the rest of the boot running", async () => {
    const calls: string[] = [];
    const made = factories(calls);
    // A refusal left unhandled fails the whole run: vitest reports every unhandled rejection as an error.
    boot(testWindow(calls, { registrations: () => Promise.reject(new Error("The browser refused.")) }), made);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([
      "sentry",
      "service workers",
      "storage",
      "theme",
      "wallet",
      "services",
      "query client",
      "render",
    ]);
  });

  it("a browser without the worker API, or one whose API throws, starts the app all the same", () => {
    for (const navigator of [
      {},
      {
        get serviceWorker() {
          throw new Error("Blocked.");
        },
      },
    ]) {
      const made = factories();
      const win = new Proxy(window, {
        get: (target, property) =>
          property === "navigator" ? navigator : (Reflect.get(target, property, target) as unknown),
      });
      boot(win, made);
      expect(made.render).toHaveBeenCalledTimes(1);
    }
  });

  it("unregisters Court's own workers, /sw.js and /service-worker.js, and keeps any other", async () => {
    const calls: string[] = [];
    const registrations = [
      registration("/sw.js", calls),
      registration("/service-worker.js", calls),
      registration("/other.js", calls),
    ];
    boot(testWindow(calls, { registrations: () => Promise.resolve(registrations) }), factories(calls));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((call) => call.startsWith("unregister"))).toEqual([
      "unregister /sw.js",
      "unregister /service-worker.js",
    ]);
    expect(registrations[2]?.unregister).not.toHaveBeenCalled();
  });

  it("a theme store that throws over the boot's storage is made again without it", () => {
    const made = factories();
    made.createTheme.mockImplementationOnce(() => {
      throw new Error("The storage misbehaved.");
    });
    boot(testWindow([]), made);
    expect(made.createTheme.mock.calls).toEqual([[made.storage], [undefined]]);
    expect(made.render).toHaveBeenCalledTimes(1);
  });

  it("gives the theme store and the app the one storage object, made once", () => {
    const made = factories();
    boot(testWindow([]), made);
    expect(made.browserStorage).toHaveBeenCalledTimes(1);
    expect(made.createTheme.mock.calls[0]?.[0]).toBe(made.storage);
    expect(made.render.mock.calls[0]?.[1]).toMatchObject({ storage: made.storage });
  });

  it("puts AppKit's window in each later theme", () => {
    const made = factories();
    boot(testWindow([]), made);
    const wallet = made.createWallet.mock.results[0]?.value as { setThemeMode: ReturnType<typeof vi.fn> };
    made.theme.mode = "light";
    for (const listener of made.theme.listeners) listener();
    expect(wallet.setThemeMode.mock.calls).toEqual([["light"]]);
  });
});

describe("boot step 2: the email confirmation link", () => {
  it("is out of the address bar before Sentry starts and before the wallet is created", () => {
    window.history.replaceState(null, "", `/1/#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`);
    const made = factories();
    boot(window, made);
    // Sentry's start, then the wallet's.
    expect(made.seenLocations).toHaveLength(2);
    for (const seen of made.seenLocations) {
      expect(seen).not.toContain(TOKEN);
      expect(seen).not.toContain(ADDRESS);
    }
  });

  it("a pair in the search without the link's hash is out of the address bar before Sentry starts", () => {
    window.history.replaceState(null, "", `/1/?address=${ADDRESS}&token=${TOKEN}`);
    const made = factories();
    boot(window, made);
    expect(made.seenLocations).toHaveLength(2);
    for (const seen of made.seenLocations) expect(seen).not.toContain(TOKEN);
    expect(`${window.location.pathname}${window.location.search}`).toBe("/1/");
  });

  it("that cannot be taken out of the address bar shows a plain message and starts nothing", () => {
    window.history.replaceState(null, "", `/1/#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`);
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new Error("The browser refused.");
    });
    const calls: string[] = [];
    const made = factories(calls);
    boot(testWindow(calls), made);
    expect(root().querySelector("a")).toBeNull();
    expect(root().textContent).toBe("Kleros Court could not open this link. Open Kleros Court from its home page.");
    expect(root().innerHTML).not.toContain(TOKEN);
    expectNothingStarted(made, calls);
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
      expect(window.history).toHaveLength(length);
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
