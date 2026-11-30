/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { headers } from "./vite-plugins/headers.ts";
import { moduleIds } from "./vite-plugins/moduleIds.ts";

export default defineConfig({
  plugins: [react(), headers(), moduleIds()],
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
