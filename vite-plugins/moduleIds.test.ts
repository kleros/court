// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { MODULE_IDS_FILE, moduleIds, relativeModuleId, type ModuleIdsList } from "./moduleIds.ts";

describe("relativeModuleId", () => {
  it("makes a file path relative to the project root, with forward slashes", () => {
    expect(relativeModuleId("/work/court", "/work/court/src/main.tsx")).toBe("src/main.tsx");
    expect(relativeModuleId("/work/court", "/work/court/node_modules/viem/_esm/index.js")).toBe(
      "node_modules/viem/_esm/index.js",
    );
  });

  it("keeps a virtual module's name without the leading NUL", () => {
    expect(relativeModuleId("/work/court", "\0vite/preload-helper.js")).toBe("vite/preload-helper.js");
    expect(relativeModuleId("/work/court", "vite/modulepreload-polyfill.js")).toBe("vite/modulepreload-polyfill.js");
  });
});

describe("moduleIds plugin", { timeout: 60_000 }, () => {
  const scratch = mkdtemp(path.join(tmpdir(), "module-ids-"));
  afterAll(async () => rm(await scratch, { recursive: true, force: true }));

  /** A small app with an entry, a static import and a lazy one, in a folder of its own. */
  async function app(
    name: string,
    main = 'import { greet } from "./greet.js";\ngreet();\nimport("./lazy.js").then((m) => m.run());\n',
  ) {
    const root = path.join(await scratch, name);
    const files: Record<string, string> = {
      "index.html": '<!doctype html><html><head><script type="module" src="/src/main.js"></script></head></html>',
      "src/main.js": main,
      "src/greet.js": 'export function greet() { console.log("hello"); }\n',
      "src/lazy.js": 'export function run() { console.log("lazy"); }\n',
    };
    for (const [file, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), content);
    }
    return root;
  }

  const buildIn = (root: string) =>
    build({ root, configFile: false, envDir: false, logLevel: "silent", plugins: [moduleIds()] });

  it("lists every chunk's modules relative to the root, beside the build output and not in it", async () => {
    const root = await app("app");
    await buildIn(root);

    await expect(stat(path.join(root, "dist", ".vite", "module-ids.json"))).rejects.toThrow();
    const text = await readFile(path.join(root, MODULE_IDS_FILE), "utf8");
    const list = JSON.parse(text) as ModuleIdsList;
    expect(text).not.toContain(root);
    expect(list.chunks.map((chunk) => Object.keys(chunk).sort())).toEqual(list.chunks.map(() => ["file", "modules"]));
    const main = list.chunks.find((chunk) => chunk.modules.includes("src/main.js"));
    expect(main?.modules).toEqual(expect.arrayContaining(["src/greet.js", "src/main.js"]));
    expect(main?.modules).not.toContain("src/lazy.js");
    const lazy = list.chunks.find((chunk) => chunk.modules.includes("src/lazy.js"));
    expect(lazy).not.toBe(main);
    expect(lazy?.file).toMatch(/^assets\/lazy-[\w-]+\.js$/);
    for (const chunk of list.chunks) expect(chunk.modules).toEqual([...chunk.modules].sort());
  });

  it("deletes an earlier build's list, so a build that fails on a missing import leaves none", async () => {
    const root = await app("failing", 'import { missing } from "./missing.js";\nmissing();\n');
    await mkdir(path.join(root, path.dirname(MODULE_IDS_FILE)), { recursive: true });
    await writeFile(path.join(root, MODULE_IDS_FILE), '{"chunks":[]}\n');
    await expect(buildIn(root)).rejects.toThrow();
    await expect(stat(path.join(root, MODULE_IDS_FILE))).rejects.toThrow();
  });
});
