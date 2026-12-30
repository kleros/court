// @vitest-environment node
import { JSDOM } from "jsdom";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildClassicScript } from "../../vite-plugins/classicScripts.ts";
import { createThemeStore, type Theme } from "./theme.ts";

/** The key returning visitors already hold their theme under. */
const THEME_KEY = "@kleros/court/theme";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** /theme-init.js as the build writes it. */
let themeInit = "";
beforeAll(async () => {
  themeInit = await buildClassicScript(ROOT, "src/shell/theme-init.ts");
}, 60_000);

interface Row {
  readonly name: string;
  /** What localStorage holds under the theme key; undefined for nothing. */
  readonly stored?: string;
  /** The browser refuses storage: the accessor throws (before the app) and so does every use. */
  readonly storageThrows?: boolean;
  readonly systemDark: boolean;
  readonly theme: Theme;
  /** The stored value is gone afterwards. */
  readonly removed?: boolean;
}

const ROWS: readonly Row[] = [
  { name: "stored light, the system dark", stored: '"light"', systemDark: true, theme: "light" },
  { name: "stored dark, the system light", stored: '"dark"', systemDark: false, theme: "dark" },
  { name: "a value that is not JSON", stored: "dark", systemDark: false, theme: "light", removed: true },
  { name: "JSON that is no theme", stored: '"blue"', systemDark: true, theme: "dark", removed: true },
  { name: "JSON that is not a string", stored: '{"theme":"dark"}', systemDark: false, theme: "light", removed: true },
  { name: "storage that throws, the system dark", storageThrows: true, systemDark: true, theme: "dark" },
  { name: "nothing stored, the system dark", systemDark: true, theme: "dark" },
  { name: "nothing stored, the system light", systemDark: false, theme: "light" },
];

/** A page with this row's storage and system preference, before any script ran. */
function page(row: Pick<Row, "stored" | "storageThrows" | "systemDark">) {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://court.invalid/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  if (row.stored !== undefined) window.localStorage.setItem(THEME_KEY, row.stored);
  const matchMedia = vi.fn((query: string) => ({
    matches: query === "(prefers-color-scheme: dark)" && row.systemDark,
  }));
  Object.defineProperty(window, "matchMedia", { value: matchMedia, configurable: true });
  const realStorage = window.localStorage;
  const throwing = new Proxy(realStorage, {
    get() {
      throw new Error("The browser denies storage.");
    },
  });
  if (row.storageThrows === true)
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("The browser denies storage.");
      },
    });
  return {
    window,
    realStorage,
    /** The boot's storage object: undefined when the accessor throws, as browserStorage() gives it. */
    storage: row.storageThrows === true ? undefined : realStorage,
    /** Storage whose every use throws, as a browser that blocks site data after the page got the object. */
    throwing,
    dark: () => window.document.documentElement.classList.contains("dark"),
  };
}

describe("the theme a page opens in, the same before the first paint and in the app", () => {
  for (const row of ROWS) {
    it(`${row.name}: ${row.theme}`, () => {
      const script = page(row);
      script.window.eval(themeInit);
      expect(script.dark()).toBe(row.theme === "dark");
      if (row.removed === true) expect(script.realStorage.getItem(THEME_KEY)).toBeNull();

      const app = page(row);
      const store = createThemeStore(app.window as unknown as Window, app.storage);
      expect(store.get()).toBe(row.theme);
      expect(app.dark()).toBe(row.theme === "dark");
      if (row.removed === true) expect(app.realStorage.getItem(THEME_KEY)).toBeNull();
    });
  }

  it("storage whose every use throws: the app opens in the system's theme without throwing", () => {
    const app = page({ systemDark: true });
    const store = createThemeStore(app.window as unknown as Window, app.throwing);
    expect(store.get()).toBe("dark");
  });

  it("a page without matchMedia opens light, before the first paint and in the app", () => {
    const script = page({ systemDark: true });
    Object.defineProperty(script.window, "matchMedia", { value: undefined });
    script.window.eval(themeInit);
    expect(script.dark()).toBe(false);
    const app = page({ systemDark: true });
    Object.defineProperty(app.window, "matchMedia", { value: undefined });
    expect(createThemeStore(app.window as unknown as Window, app.storage).get()).toBe("light");
  });
});

describe("the theme store", () => {
  function opened(systemDark = false) {
    const app = page({ systemDark });
    const store = createThemeStore(app.window as unknown as Window, app.storage);
    const changed = vi.fn(() => store.get());
    store.subscribe(changed);
    return { ...app, store, changed };
  }

  it("toggle flips the class, stores the new theme as JSON and tells each subscriber once", () => {
    const { store, changed, dark, realStorage } = opened();
    store.toggle();
    expect(dark()).toBe(true);
    expect(realStorage.getItem(THEME_KEY)).toBe('"dark"');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveReturnedWith("dark");
    store.toggle();
    expect(dark()).toBe(false);
    expect(realStorage.getItem(THEME_KEY)).toBe('"light"');
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("toggle over storage that throws still flips the page, without throwing", () => {
    const app = page({ systemDark: false });
    const store = createThemeStore(app.window as unknown as Window, app.throwing);
    expect(() => {
      store.toggle();
    }).not.toThrow();
    expect(store.get()).toBe("dark");
    expect(app.dark()).toBe(true);
  });

  /** Another tab's write, as the browser reports it to this one. */
  function fromAnotherTab(app: ReturnType<typeof opened>, key: string | null, newValue: string | null) {
    app.window.dispatchEvent(new app.window.StorageEvent("storage", { key, newValue, storageArea: app.realStorage }));
  }

  it("follows another tab's toggle", () => {
    const app = opened();
    fromAnotherTab(app, THEME_KEY, '"dark"');
    expect(app.store.get()).toBe("dark");
    expect(app.dark()).toBe(true);
    expect(app.changed).toHaveBeenCalledTimes(1);
  });

  for (const [name, key, value] of [
    ["a value that is not JSON", THEME_KEY, "dark"],
    ["JSON that is no theme", THEME_KEY, '"__proto__"'],
    ["the key removed", THEME_KEY, null],
    ["another key", "@kleros/court/other", '"dark"'],
    ["the whole storage cleared", null, null],
  ] as const) {
    it(`ignores another tab's event with ${name}`, () => {
      const app = opened();
      fromAnotherTab(app, key, value);
      expect(app.store.get()).toBe("light");
      expect(app.dark()).toBe(false);
      expect(app.changed).not.toHaveBeenCalled();
    });
  }

  it("ignores the same key in another storage area", () => {
    const app = opened();
    app.window.dispatchEvent(
      new app.window.StorageEvent("storage", {
        key: THEME_KEY,
        newValue: '"dark"',
        storageArea: app.window.sessionStorage,
      }),
    );
    expect(app.store.get()).toBe("light");
  });

  it("stops telling a subscriber that unsubscribed", () => {
    const app = page({ systemDark: false });
    const store = createThemeStore(app.window as unknown as Window, app.storage);
    const changed = vi.fn();
    store.subscribe(changed)();
    store.toggle();
    expect(changed).not.toHaveBeenCalled();
  });
});
