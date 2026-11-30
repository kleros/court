import path from "node:path";
import { build, type Plugin } from "vite";

/** A classic script index.html loads: the path it is served at and the module it is built from, from the root. */
interface ClassicScript {
  readonly path: `/${string}.js`;
  readonly entry: string;
}

/**
 * One classic script, built from `entry` as a single IIFE with no module syntax, so it runs as a plain `<script>`
 * before the app's module script. Built on its own (no config file, no env files, no public folder), so none of the
 * app's plugins, the headers plugin with its settings included, runs for it.
 */
export async function buildClassicScript(root: string, entry: string): Promise<string> {
  const result = await build({
    configFile: false,
    envDir: false,
    publicDir: false,
    root,
    logLevel: "warn",
    build: {
      write: false,
      emptyOutDir: false,
      copyPublicDir: false,
      sourcemap: false,
      minify: true,
      lib: { entry: path.resolve(root, entry), formats: ["iife"], name: "courtClassicScript", fileName: () => "x.js" },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunks = outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((item) => item.type === "chunk");
  const [chunk] = chunks;
  if (chunk === undefined || chunks.length !== 1)
    throw new Error(`The classic script ${entry} built to ${String(chunks.length)} chunks instead of one.`);
  return chunk.code;
}

/**
 * Builds each classic script into the output at its path, and serves it from memory in dev, rebuilt after a change to
 * its folder.
 */
export function classicScripts(scripts: readonly ClassicScript[]): Plugin {
  let root = process.cwd();
  return {
    name: "court:classic-scripts",
    configResolved(config) {
      root = config.root;
    },
    async generateBundle() {
      for (const script of scripts)
        this.emitFile({
          type: "asset",
          fileName: script.path.slice(1),
          source: await buildClassicScript(root, script.entry),
        });
    },
    configureServer(server) {
      const built = new Map<string, Promise<string>>();
      server.watcher.on("change", (file) => {
        for (const script of scripts)
          if (path.resolve(file).startsWith(path.dirname(path.resolve(server.config.root, script.entry))))
            built.delete(script.path);
      });
      server.middlewares.use((request, response, next) => {
        const script = scripts.find(
          ({ path: served }) => new URL(request.url ?? "/", "https://dev.invalid").pathname === served,
        );
        if (script === undefined) {
          next();
          return;
        }
        const code = built.get(script.path) ?? buildClassicScript(server.config.root, script.entry);
        built.set(script.path, code);
        code.then(
          (text) => {
            response.setHeader("Content-Type", "text/javascript; charset=utf-8");
            response.setHeader("Cache-Control", "no-store");
            response.end(text);
          },
          (error: unknown) => {
            built.delete(script.path);
            next(error);
          },
        );
      });
    },
  };
}
