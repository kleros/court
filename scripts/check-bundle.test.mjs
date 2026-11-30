// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { moduleIds } from "../vite-plugins/moduleIds.ts";
import { checkBundle, indexHtmlProblems, MODULE_IDS_FILE, moduleListProblems } from "./check-bundle.mjs";

const SCRIPT = fileURLToPath(new URL("./check-bundle.mjs", import.meta.url));

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <link rel="icon" href="/favicon.ico" />
    <title>Kleros · Court</title>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-abc.js">
    <link rel="stylesheet" crossorigin href="/assets/index-abc.css">
  </head>
  <body>
    <noscript>You need to enable JavaScript to run this app.</noscript>
    <div id="root"></div>
  </body>
</html>`;

const CLEAN_LIST = {
  chunks: [
    { file: "assets/index-abc.js", modules: ["src/App.tsx", "src/core/index.ts", "src/main.tsx"] },
    { file: "assets/lazy-abc.js", modules: ["src/core/unicode-confusables.ts"] },
  ],
};

const scratch = await mkdtemp(path.join(tmpdir(), "check-bundle-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));
let counter = 0;

/** A dist directory with the given index.html and module list; `null` leaves that file out. */
async function makeDist({ html = INDEX_HTML, list = CLEAN_LIST } = {}) {
  counter += 1;
  const dist = path.join(scratch, `dist-${String(counter)}`);
  await mkdir(path.join(dist, path.dirname(MODULE_IDS_FILE)), { recursive: true });
  if (html !== null) await writeFile(path.join(dist, "index.html"), html);
  if (list !== null)
    await writeFile(path.join(dist, MODULE_IDS_FILE), typeof list === "string" ? list : JSON.stringify(list));
  return dist;
}

function withChunkModules(file, modules) {
  return { chunks: CLEAN_LIST.chunks.map((chunk) => (chunk.file === file ? { ...chunk, modules } : chunk)) };
}

function headWith(markup) {
  return INDEX_HTML.replace("</head>", `  ${markup}\n  </head>`);
}

describe("the module list", () => {
  it("accepts a build without test modules", () => {
    expect(moduleListProblems(CLEAN_LIST)).toEqual([]);
  });

  it("rejects a chunk that bundles a module from src/test", () => {
    const list = withChunkModules("assets/lazy-abc.js", [
      "src/core/unicode-confusables.ts",
      "src/test/wallet/doubles.ts",
    ]);
    expect(moduleListProblems(list)).toEqual([
      "dist/assets/lazy-abc.js bundles the test module src/test/wallet/doubles.ts.",
    ]);
  });

  it("rejects a chunk that bundles a module from src/core/testing", () => {
    const list = withChunkModules("assets/index-abc.js", ["src/core/testing/rpc-fixture.ts", "src/main.tsx"]);
    expect(moduleListProblems(list)).toEqual([
      "dist/assets/index-abc.js bundles the test module src/core/testing/rpc-fixture.ts.",
    ]);
  });

  it("accepts modules whose names only start like the test folders", () => {
    const list = withChunkModules("assets/lazy-abc.js", [
      "src/testimony.ts",
      "src/core/testing-notes.ts",
      "node_modules/test/index.js",
    ]);
    expect(moduleListProblems(list)).toEqual([]);
  });

  it("rejects something that is not a module list", () => {
    for (const list of [undefined, null, [], {}, { chunks: [{ file: "a.js" }] }, { chunks: [{ modules: [] }] }]) {
      expect(moduleListProblems(list)).toEqual([`dist/${MODULE_IDS_FILE} is not a module list.`]);
    }
  });
});

describe("dist/index.html", () => {
  it("accepts the page's own scripts, preloads and stylesheets", () => {
    expect(indexHtmlProblems(INDEX_HTML)).toEqual([]);
  });

  it("accepts an empty script element and a link to another origin that loads no stylesheet", () => {
    expect(
      indexHtmlProblems(
        headWith('<script src="/theme-init.js"> </script><link rel="preconnect" href="https://rpc.invalid">'),
      ),
    ).toEqual([]);
  });

  it("accepts a script element that loads the page's own file and holds a comment", () => {
    expect(indexHtmlProblems(headWith('<script type="module" src="/assets/boot-abc.js">/* boot */</script>'))).toEqual(
      [],
    );
  });

  it("rejects an inline script", () => {
    expect(indexHtmlProblems(headWith("<script>document.documentElement.dataset.theme = 'dark';</script>"))).toEqual([
      "dist/index.html has an inline script.",
    ]);
  });

  it("rejects an inline module script and an inline script inside noscript", () => {
    const html = headWith('<script type="module">import "/x.js";</script>').replace(
      "</noscript>",
      "<script>window.x = 1;</script></noscript>",
    );
    expect(indexHtmlProblems(html)).toEqual([
      "dist/index.html has an inline script.",
      "dist/index.html has an inline script.",
    ]);
  });

  for (const src of [
    "https://cdn.invalid/app.js",
    "//cdn.invalid/app.js",
    "\\\\cdn.invalid/app.js",
    "/\\cdn.invalid/app.js",
    "data:text/javascript,1",
    " https://cdn.invalid/a.js",
  ]) {
    it(`rejects a script from another origin: ${JSON.stringify(src)}`, () => {
      expect(indexHtmlProblems(headWith(`<script src="${src}"></script>`))).toEqual([
        "dist/index.html loads a script from another origin.",
      ]);
    });
  }

  for (const [rel, href] of [
    ["stylesheet", "https://fonts.invalid/css"],
    ["preload stylesheet", "//fonts.invalid/css"],
    ["STYLESHEET", "https://fonts.invalid/css"],
  ]) {
    it(`rejects a stylesheet from another origin: rel=${JSON.stringify(rel)} href=${JSON.stringify(href)}`, () => {
      expect(indexHtmlProblems(headWith(`<link rel="${rel}" href="${href}">`))).toEqual([
        "dist/index.html loads a stylesheet from another origin.",
      ]);
    });
  }

  it("rejects a module preload from another origin, as a script", () => {
    expect(indexHtmlProblems(headWith('<link rel="modulepreload" href="https://cdn.invalid/vendor.js">'))).toEqual([
      "dist/index.html loads a script from another origin.",
    ]);
  });

  it("resolves relative scripts and stylesheets against the page's base URL", () => {
    const html = INDEX_HTML.replace("<head>", '<head>\n    <base href="https://cdn.invalid/">');
    expect(indexHtmlProblems(html)).toEqual([
      "dist/index.html loads a script from another origin.",
      "dist/index.html loads a script from another origin.",
      "dist/index.html loads a stylesheet from another origin.",
    ]);
    expect(indexHtmlProblems(INDEX_HTML.replace("<head>", '<head>\n    <base href="/court/">'))).toEqual([]);
  });
});

describe("checkBundle", () => {
  it("accepts a clean dist directory", async () => {
    expect(await checkBundle(await makeDist())).toEqual({ problems: [], chunks: 2, modules: 4 });
  });

  it("rejects a dist directory without a module list, so a build without the plugin cannot pass", async () => {
    const { problems } = await checkBundle(await makeDist({ list: null }));
    expect(problems).toEqual([`dist/${MODULE_IDS_FILE} is missing: the build ran without vite-plugins/moduleIds.ts.`]);
  });

  it("rejects a module list that is not JSON", async () => {
    const { problems } = await checkBundle(await makeDist({ list: "{" }));
    expect(problems).toEqual([`dist/${MODULE_IDS_FILE} is not a module list.`]);
  });

  it("rejects a dist directory without index.html", async () => {
    expect((await checkBundle(await makeDist({ html: null }))).problems).toEqual(["dist/index.html is missing."]);
  });

  it("rejects a missing dist directory", async () => {
    expect((await checkBundle(path.join(scratch, "nowhere"))).problems).toEqual([
      "dist/ does not exist. Run yarn build first.",
    ]);
  });

  it("reports every problem at once", async () => {
    const dist = await makeDist({
      html: headWith("<script>1</script>"),
      list: withChunkModules("assets/lazy-abc.js", ["src/test/data/services.ts"]),
    });
    expect((await checkBundle(dist)).problems).toEqual([
      "dist/assets/lazy-abc.js bundles the test module src/test/data/services.ts.",
      "dist/index.html has an inline script.",
    ]);
  });
});

describe("the command", () => {
  const run = (...args) =>
    promisify(execFile)(process.execPath, [SCRIPT, ...args]).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
    );

  it("exits 0 on a clean dist directory", async () => {
    const { code, stdout } = await run(await makeDist());
    expect(code).toBe(0);
    expect(stdout).toMatch(/^Bundle check passed: 2 chunks, 4 modules/);
  });

  for (const [markup, problem] of [
    ["<script>1</script>", "dist/index.html has an inline script."],
    ['<script src="https://cdn.invalid/app.js"></script>', "dist/index.html loads a script from another origin."],
    [
      '<link rel="stylesheet" href="https://fonts.invalid/css">',
      "dist/index.html loads a stylesheet from another origin.",
    ],
    [
      '<link rel="modulepreload" href="https://cdn.invalid/vendor.js">',
      "dist/index.html loads a script from another origin.",
    ],
  ]) {
    it(`exits 1 and prints the problem for ${markup}`, async () => {
      const { code, stderr } = await run(await makeDist({ html: headWith(markup) }));
      expect(code).toBe(1);
      expect(stderr).toBe(`${problem}\nBundle check failed: 1 problem(s).\n`);
    });
  }

  it("exits 1 on a page whose base URL is another origin", async () => {
    const html = INDEX_HTML.replace("<head>", '<head>\n    <base href="https://cdn.invalid/">');
    const { code, stderr } = await run(await makeDist({ html }));
    expect(code).toBe(1);
    expect(stderr).toBe(
      [
        "dist/index.html loads a script from another origin.",
        "dist/index.html loads a script from another origin.",
        "dist/index.html loads a stylesheet from another origin.",
        "Bundle check failed: 3 problem(s).",
        "",
      ].join("\n"),
    );
  });

  it("exits 1 on a dist directory whose module list names a test module", async () => {
    const { code, stderr } = await run(
      await makeDist({ list: withChunkModules("assets/lazy-abc.js", ["src/core/testing/http-fixture.ts"]) }),
    );
    expect(code).toBe(1);
    expect(stderr).toBe(
      "dist/assets/lazy-abc.js bundles the test module src/core/testing/http-fixture.ts.\nBundle check failed: 1 problem(s).\n",
    );
  });
});

describe("a real build with vite-plugins/moduleIds.ts", { timeout: 60_000 }, () => {
  /** Builds a small app whose entry imports `imports`, with the module id plugin, and returns its dist directory. */
  async function buildApp(imports) {
    counter += 1;
    const root = path.join(scratch, `app-${String(counter)}`);
    const files = {
      "index.html":
        '<!doctype html><html><head><script type="module" src="/src/main.js"></script></head><body></body></html>',
      "src/main.js": `${imports}\nconsole.log("main");\nimport("./lazy.js").then((m) => m.run());\n`,
      "src/lazy.js": 'export function run() { console.log("lazy"); }\n',
      "src/test/doubles.js": 'export const double = "test double";\n',
      "src/core/testing/fixture.js": 'export const fixture = "core fixture";\n',
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await writeFile(path.join(root, name), content);
    }
    await build({ root, configFile: false, envDir: false, logLevel: "silent", plugins: [moduleIds()] });
    return path.join(root, "dist");
  }

  it("passes when no test module is imported", async () => {
    const dist = await buildApp("");
    expect((await checkBundle(dist)).problems).toEqual([]);
  });

  it("fails when the app imports a module from src/test or src/core/testing", async () => {
    const dist = await buildApp(
      'import { double } from "./test/doubles.js";\nimport { fixture } from "./core/testing/fixture.js";\nconsole.log(double, fixture);',
    );
    const { problems } = await checkBundle(dist);
    expect(problems).toHaveLength(2);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^dist\/assets\/[\w-]+\.js bundles the test module src\/test\/doubles\.js\.$/),
        expect.stringMatching(/^dist\/assets\/[\w-]+\.js bundles the test module src\/core\/testing\/fixture\.js\.$/),
      ]),
    );
  });
});
