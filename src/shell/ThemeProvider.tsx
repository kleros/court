import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { Theme, ThemeStore } from "./theme.ts";

const ThemeContext = createContext<ThemeStore | null>(null);

/** Gives the frame the theme store the boot created for the document. */
export function ThemeProvider({ store, children }: { readonly store: ThemeStore; readonly children?: ReactNode }) {
  return <ThemeContext.Provider value={store}>{children}</ThemeContext.Provider>;
}

/** The page's theme, re-rendering on each change, and the toggle. */
export function useTheme(): { readonly theme: Theme; readonly toggle: () => void } {
  const store = useContext(ThemeContext);
  if (store === null) throw new Error("useTheme is used outside ThemeProvider.");
  return { theme: useSyncExternalStore(store.subscribe, store.get), toggle: store.toggle };
}
