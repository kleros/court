import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, runnerImport, type Plugin } from "vite";
import type * as AppCsp from "../src/routing/headers/appCsp.ts";

const HEADERS_FILE = "_headers";

/** The prefix of the settings src/env.ts reads. */
const ENV_PREFIX = "REACT_APP_";

/**
 * Loaded with Vite's module runner when the build writes its output, because Node cannot load the TypeScript of the
 * policy and of core behind it, and so that no dev server or test run loads them with the config.
 */
const APP_CSP_MODULE = fileURLToPath(new URL("../src/routing/headers/appCsp.ts", import.meta.url));

/**
 * Fills the app's policy into the built `_headers`, from the build's settings (the `.env` files of `envDir` and the
 * process environment, through `loadEnv`, as the app's own settings are read). A setting that fails is named, never its
 * value. Every failure fails the build: no headers file ships without the policy.
 */
export function headers(): Plugin {
  let outDir: string | undefined;
  let root = process.cwd();
  let env: Readonly<Record<string, string>> = {};
  return {
    name: "court:headers",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
      env = loadEnv(config.mode, config.envDir, ENV_PREFIX);
    },
    async writeBundle() {
      if (outDir === undefined) throw new Error("court:headers: the build configuration was not resolved.");
      const file = path.join(outDir, HEADERS_FILE);
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch {
        throw new Error(
          `court:headers: ${HEADERS_FILE} is missing from the build output; public/${HEADERS_FILE} must be copied.`,
        );
      }
      const { module } = await runnerImport<typeof AppCsp>(APP_CSP_MODULE, { root, logLevel: "error" });
      await writeFile(file, module.applyAppCsp(text, module.buildAppCsp(env)), "utf8");
    },
  };
}
