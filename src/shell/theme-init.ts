import { applyTheme, initialTheme } from "./theme.ts";

// The page's theme before its first paint. vite-plugins/classicScripts.ts builds this file into /theme-init.js, a classic
// script that index.html loads in <head> before the app's module script; the app's theme store then reads the theme
// with the same function, so the first paint and the app agree. The one place that reads window.localStorage itself,
// because it runs before the app creates the boot's storage object.
let storage: Storage | undefined;
try {
  storage = window.localStorage ?? undefined;
} catch {
  storage = undefined;
}
try {
  applyTheme(window, initialTheme(window, storage));
} catch {
  // The theme store applies it when the app starts.
}
