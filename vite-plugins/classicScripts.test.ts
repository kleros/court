// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
import { build, type Connect } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { classicScripts } from "./classicScripts.ts";

const scratch = await mkdtemp(path.join(tmpdir(), "classic-scripts-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const SCRIPTS = [{ path: "/theme-init.js", entry: "src/init.ts" }] as const;

/** A small app: index.html loads the classic script, then the module entry; the script's entry imports a module. */
async function makeApp(name: string) {
  const root = path.join(scratch, name);
  const files: Record<string, string> = {
    "index.html":
      '<!doctype html><html><head><script src="/theme-init.js"></script><script type="module" src="/src/main.ts"></script></head><body></body></html>',
    "src/main.ts": 'console.log("app");\n',
    "src/init.ts": 'import { mark } from "./mark.ts";\nmark(document.documentElement);\n',
    "src/mark.ts": 'export function mark(root: HTMLElement) {\n  root.classList.add("marked");\n}\n',
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  return root;
}

describe("classic scripts in a real build", { timeout: 60_000 }, () => {
  it("writes each one to its path as one classic script, loaded in <head> before the module script", async () => {
    const root = await makeApp("build");
    await build({ root, configFile: false, envDir: false, logLevel: "silent", plugins: [classicScripts(SCRIPTS)] });
    const code = await readFile(path.join(root, "dist", "theme-init.js"), "utf8");
    // Compiles as a classic script: an import or export statement is a syntax error there.
    expect(() => new Script(code)).not.toThrow();
    expect(code).not.toMatch(/\bimport\s*[({*"'\w]|\bexport\b/);
    const html = await readFile(path.join(root, "dist", "index.html"), "utf8");
    const { document } = new JSDOM(html).window;
    const scripts = [...document.head.querySelectorAll("script")];
    expect(scripts.map((script) => [script.getAttribute("src"), script.getAttribute("type")])).toEqual([
      ["/theme-init.js", null],
      [expect.stringMatching(/^\/assets\/.+\.js$/), "module"],
    ]);

    // It runs, its imported module bundled in, before any module script.
    const page = new JSDOM("<!doctype html><html><head></head></html>", { runScripts: "outside-only" });
    page.window.eval(code);
    expect(page.window.document.documentElement.classList.contains("marked")).toBe(true);
  });

  it("serves the same script from memory in dev, rebuilt after a change to its folder", async () => {
    const root = await makeApp("dev");
    const middlewares: Connect.NextHandleFunction[] = [];
    const watcher = new EventEmitter();
    const server = {
      config: { root },
      watcher,
      middlewares: { use: (middleware: Connect.NextHandleFunction) => middlewares.push(middleware) },
    };
    const plugin = classicScripts(SCRIPTS);
    (plugin.configureServer as (server: unknown) => void)(server);
    const [middleware] = middlewares;
    const serve = (url: string) =>
      new Promise<{ headers: Record<string, string>; body: unknown; passed: boolean }>((resolve) => {
        const headers: Record<string, string> = {};
        const response = {
          setHeader: (name: string, value: string) => {
            headers[name.toLowerCase()] = value;
          },
          end: (body: unknown) => {
            resolve({ headers, body, passed: false });
          },
        };
        middleware?.({ url } as Connect.IncomingMessage, response as never, () => {
          resolve({ headers, body: undefined, passed: true });
        });
      });

    const first = await serve("/theme-init.js?v=1");
    expect(first.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(String(first.body)).toContain("marked");
    expect((await serve("/src/main.ts")).passed).toBe(true);

    await writeFile(
      path.join(root, "src/mark.ts"),
      'export function mark(root: HTMLElement) {\n  root.classList.add("changed");\n}\n',
    );
    watcher.emit("change", path.join(root, "src/mark.ts"));
    expect(String((await serve("/theme-init.js")).body)).toContain("changed");
  });
});
