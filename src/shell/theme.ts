export type Theme = "light" | "dark";

/** Where the theme a visitor picked is kept, as JSON: the key and form returning visitors already hold. */
const THEME_KEY = "@kleros/court/theme";

function parseTheme(text: string): Theme | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value === "light" || value === "dark" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The stored theme. Any other stored value is removed, so the next visit does not read it again; storage that is missing
 * or throws counts as nothing stored.
 */
function storedTheme(storage: Storage | undefined): Theme | undefined {
  let text: string | null | undefined;
  try {
    text = storage?.getItem(THEME_KEY);
  } catch {
    return undefined;
  }
  if (text === null || text === undefined) return undefined;
  const theme = parseTheme(text);
  if (theme === undefined) {
    try {
      storage?.removeItem(THEME_KEY);
    } catch {
      // The value stays; it is ignored on every read.
    }
  }
  return theme;
}

/** Whether the system prefers dark at this moment; false where the browser cannot say. */
function systemPrefersDark(win: Window): boolean {
  try {
    return win.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/**
 * The theme a page opens in: the stored one, else the system's preference as the page loads. A later change of the
 * system's preference is not followed. The one reading of the theme: the pre-paint script and the store both use it.
 */
export function initialTheme(win: Window, storage: Storage | undefined): Theme {
  return storedTheme(storage) ?? (systemPrefersDark(win) ? "dark" : "light");
}

/** The library's dark tokens apply under the `dark` class on `<html>`. */
export function applyTheme(win: Window, theme: Theme): void {
  win.document.documentElement.classList.toggle("dark", theme === "dark");
}

export interface ThemeStore {
  get(): Theme;
  /** Called after each change, by the toggle or by another tab; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Flips the theme and stores the new one. */
  toggle(): void;
}

/**
 * Boot step 6: the page's theme over the boot's storage, applied as the pre-paint script applied it. Other tabs follow a
 * toggle through the storage event; a value there that is no theme is ignored. Never throws for storage that is
 * missing, full or throws: the theme then holds for this page only.
 */
export function createThemeStore(win: Window, storage: Storage | undefined): ThemeStore {
  let theme = initialTheme(win, storage);
  applyTheme(win, theme);
  const listeners = new Set<() => void>();
  const set = (next: Theme) => {
    if (next === theme) return;
    theme = next;
    applyTheme(win, next);
    for (const listener of listeners) listener();
  };
  win.addEventListener("storage", (event) => {
    if (event.storageArea !== storage || event.key !== THEME_KEY || event.newValue === null) return;
    const next = parseTheme(event.newValue);
    if (next !== undefined) set(next);
  });
  return {
    get: () => theme,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle() {
      const next = theme === "dark" ? "light" : "dark";
      try {
        storage?.setItem(THEME_KEY, JSON.stringify(next));
      } catch {
        // Kept for this page only.
      }
      set(next);
    },
  };
}
