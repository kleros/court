/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { classicScripts } from "./vite-plugins/classicScripts.ts";
import { headers } from "./vite-plugins/headers.ts";
import { moduleIds } from "./vite-plugins/moduleIds.ts";

/** package.json's version, the one part of the file the app uses: read here, so the file itself is never bundled. */
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  // The theme before the first paint: index.html loads /theme-init.js in <head>, ahead of the app's module script.
  plugins: [
    react(),
    classicScripts([{ path: "/theme-init.js", entry: "src/shell/theme-init.ts" }]),
    headers(),
    moduleIds(),
  ],
  define: { __COURT_VERSION__: JSON.stringify(version) },
  // The REACT_APP_* names the deployed site sets, read from .env at the repository root.
  envPrefix: "REACT_APP_",
  build: { sourcemap: true },
  test: {
    environment: "jsdom",
    // Tests under scripts/ and vite-plugins/ run in Node: each starts with a `@vitest-environment node` comment.
    include: ["src/**/*.test.{ts,tsx}", "vite-plugins/**/*.test.ts", "scripts/**/*.test.mjs"],
    setupFiles: ["src/test/setup.ts"],
    // The UI library's JavaScript imports its own CSS, which Node cannot load: Vite processes the library instead.
    server: { deps: { inline: ["@kleros/ui-components-library"] } },
  },
});
