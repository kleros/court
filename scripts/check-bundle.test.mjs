// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { moduleIds } from "../vite-plugins/moduleIds.ts";
import {
  checkBundle,
  commandPaths,
  headersProblems,
  indexHtmlProblems,
  MODULE_IDS_FILE,
  moduleListProblems,
} from "./check-bundle.mjs";

const SCRIPT = fileURLToPath(new URL("./check-bundle.mjs", import.meta.url));
const PROJECT = fileURLToPath(new URL("..", import.meta.url));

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

/** A built dist/_headers: the policy filled in, as the headers plugin writes it. */
const CLEAN_HEADERS = `# Netlify response headers.
/*
  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`;

const CLEAN_LIST = {
  chunks: [
    { file: "assets/index-abc.js", modules: ["src/App.tsx", "src/core/index.ts", "src/main.tsx"] },
    { file: "assets/lazy-abc.js", modules: ["src/core/unicode-confusables.ts"] },
  ],
};

const scratch = await mkdtemp(path.join(tmpdir(), "check-bundle-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));
let counter = 0;

/**
 * A build: a dist directory with the given index.html, _headers and chunk files (by default the clean list's), and its
 * module list beside it; `null` leaves that file out.
 */
async function makeBuild({
  html = INDEX_HTML,
  headers = CLEAN_HEADERS,
  list = CLEAN_LIST,
  files = CLEAN_LIST.chunks.map((chunk) => chunk.file),
} = {}) {
  counter += 1;
  const root = path.join(scratch, `build-${String(counter)}`);
  const dist = path.join(root, "dist");
  const listFile = path.join(root, MODULE_IDS_FILE);
  await mkdir(path.dirname(listFile), { recursive: true });
  await mkdir(path.join(dist, "assets"), { recursive: true });
  for (const file of files) await writeFile(path.join(dist, file), 'console.log("chunk");\n');
  if (html !== null) await writeFile(path.join(dist, "index.html"), html);
  if (headers !== null) await writeFile(path.join(dist, "_headers"), headers);
  if (list !== null) await writeFile(listFile, typeof list === "string" ? list : JSON.stringify(list));
  return { dist, listFile };
}

/** checkBundle of a made build. */
async function checkMade(options) {
  const { dist, listFile } = await makeBuild(options);
  return checkBundle(dist, listFile);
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
      expect(moduleListProblems(list)).toEqual([`${MODULE_IDS_FILE} is not a module list.`]);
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

describe("dist/_headers", () => {
  it("accepts one rule for /* with one policy, DENY, nosniff and the referrer policy", () => {
    expect(headersProblems(CLEAN_HEADERS)).toEqual([]);
  });

  it("rejects headers whose policy placeholder was never filled in", () => {
    expect(headersProblems(CLEAN_HEADERS.replace("default-src 'self'; frame-ancestors 'none'", "__APP_CSP__"))).toEqual(
      ["dist/_headers still holds __APP_CSP__: the build did not fill in the app's policy."],
    );
  });

  it("rejects a rule other than /*", () => {
    expect(headersProblems(`${CLEAN_HEADERS}/__runner/*\n  X-Frame-Options: SAMEORIGIN\n`)).toEqual([
      "dist/_headers has a rule for /__runner/*; only the rule for /* is expected.",
    ]);
  });

  it("rejects the four headers split between two rules for /*", () => {
    const split = CLEAN_HEADERS.replace("  X-Content-Type-Options", "/*\n  X-Content-Type-Options");
    expect(headersProblems(split)).toEqual(["dist/_headers has 2 rules for /* instead of one."]);
  });

  for (const [line, problem] of [
    [
      "  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'\n",
      "dist/_headers gives /* 0 Content-Security-Policy policies instead of one.",
    ],
    ["  X-Frame-Options: DENY\n", "dist/_headers does not give /* exactly X-Frame-Options: DENY."],
    ["  X-Content-Type-Options: nosniff\n", "dist/_headers does not give /* exactly X-Content-Type-Options: nosniff."],
    [
      "  Referrer-Policy: strict-origin-when-cross-origin\n",
      "dist/_headers does not give /* exactly Referrer-Policy: strict-origin-when-cross-origin.",
    ],
  ]) {
    it(`rejects a /* rule without ${line.trim().split(":")[0]}`, () => {
      expect(headersProblems(CLEAN_HEADERS.replace(line, ""))).toEqual([problem]);
    });
  }

  it("rejects a framing header other than DENY", () => {
    expect(headersProblems(CLEAN_HEADERS.replace("X-Frame-Options: DENY", "X-Frame-Options: SAMEORIGIN"))).toEqual([
      "dist/_headers does not give /* exactly X-Frame-Options: DENY.",
    ]);
  });

  it("rejects two policies, in two header lines or in one", () => {
    const problem = "dist/_headers gives /* 2 Content-Security-Policy policies instead of one.";
    const twoLines = CLEAN_HEADERS.replace(
      "  X-Frame-Options",
      "  Content-Security-Policy: img-src 'self'\n  X-Frame-Options",
    );
    expect(headersProblems(twoLines)).toEqual([problem]);
    expect(
      headersProblems(CLEAN_HEADERS.replace("frame-ancestors 'none'", "frame-ancestors 'none', img-src *")),
    ).toEqual([problem]);
  });

  it("rejects a policy that allows 'unsafe-eval'", () => {
    expect(headersProblems(CLEAN_HEADERS.replace("default-src 'self'", "script-src 'self' 'unsafe-eval'"))).toEqual([
      "dist/_headers gives /* a Content-Security-Policy that allows 'unsafe-eval'.",
    ]);
  });

  it("rejects a file that is not a headers file", () => {
    expect(headersProblems("  X-Frame-Options: DENY\n")).toEqual(["dist/_headers is not a headers file."]);
  });
});

describe("checkBundle", () => {
  it("accepts a clean build", async () => {
    expect(await checkMade()).toEqual({ problems: [], chunks: 2, modules: 4 });
  });

  it("rejects a build without a module list, so a build without the plugin cannot pass", async () => {
    const { problems } = await checkMade({ list: null });
    expect(problems).toEqual([`${MODULE_IDS_FILE} is missing: the build ran without vite-plugins/moduleIds.ts.`]);
  });

  it("rejects a module list that is not JSON", async () => {
    const { problems } = await checkMade({ list: "{" });
    expect(problems).toEqual([`${MODULE_IDS_FILE} is not a module list.`]);
  });

  it("rejects a dist directory without index.html", async () => {
    expect((await checkMade({ html: null })).problems).toEqual(["dist/index.html is missing."]);
  });

  it("rejects a dist directory without _headers", async () => {
    expect((await checkMade({ headers: null })).problems).toEqual(["dist/_headers is missing."]);
  });

  it("rejects a module list that names a chunk the dist directory lacks: the list is another build's", async () => {
    const { problems } = await checkMade({ files: ["assets/index-abc.js"] });
    expect(problems).toEqual([
      `${MODULE_IDS_FILE} names dist/assets/lazy-abc.js, which this build lacks: the list is another build's.`,
    ]);
  });

  it("rejects a module list that leaves out the module entry index.html loads: the list is another build's", async () => {
    const html = INDEX_HTML.replace("/assets/index-abc.js", "/assets/index-new.js");
    const { problems } = await checkMade({
      html,
      files: ["assets/index-abc.js", "assets/lazy-abc.js", "assets/index-new.js"],
    });
    expect(problems).toEqual([
      `dist/index.html loads dist/assets/index-new.js, which ${MODULE_IDS_FILE} does not name: the list is another build's.`,
    ]);
  });

  it("accepts files in dist that the module list does not name, as classic scripts are", async () => {
    const files = [...CLEAN_LIST.chunks.map((chunk) => chunk.file), "theme-init.js"];
    expect((await checkMade({ files, html: headWith('<script src="/theme-init.js"></script>') })).problems).toEqual([]);
  });

  it("rejects a missing dist directory", async () => {
    expect((await checkBundle(path.join(scratch, "nowhere"), path.join(scratch, MODULE_IDS_FILE))).problems).toEqual([
      "dist/ does not exist. Run yarn build first.",
    ]);
  });

  it("reports every problem at once", async () => {
    const made = await checkMade({
      html: headWith("<script>1</script>"),
      list: withChunkModules("assets/lazy-abc.js", ["src/test/data/services.ts"]),
    });
    expect(made.problems).toEqual([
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

  /** The command run on a made build, given its dist directory and module list. */
  const runMade = async (options) => {
    const { dist, listFile } = await makeBuild(options);
    return run(dist, listFile);
  };

  it("exits 0 on a clean build", async () => {
    const { code, stdout } = await runMade();
    expect(code).toBe(0);
    expect(stdout).toMatch(/^Bundle check passed: 2 chunks, 4 modules/);
  });

  it("given only a dist directory, checks it against the module list in the project's build-meta folder", () => {
    expect(commandPaths(["elsewhere/dist"])).toEqual({
      distDirectory: path.resolve("elsewhere/dist"),
      moduleIdsFile: path.join(PROJECT, MODULE_IDS_FILE),
    });
    expect(commandPaths([])).toEqual({
      distDirectory: path.join(PROJECT, "dist"),
      moduleIdsFile: path.join(PROJECT, MODULE_IDS_FILE),
    });
  });

  it("exits 1 and prints its usage when given more than a dist directory and a module list", async () => {
    const { code, stderr } = await run("dist", "list.json", "extra");
    expect(code).toBe(1);
    expect(stderr).toBe("Usage: node scripts/check-bundle.mjs [distDirectory] [moduleIdsFile]\n");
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
      const { code, stderr } = await runMade({ html: headWith(markup) });
      expect(code).toBe(1);
      expect(stderr).toBe(`${problem}\nBundle check failed: 1 problem(s).\n`);
    });
  }

  it("exits 1 on a page whose base URL is another origin", async () => {
    const html = INDEX_HTML.replace("<head>", '<head>\n    <base href="https://cdn.invalid/">');
    const { code, stderr } = await runMade({ html });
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

  it("exits 1 on a dist directory whose _headers still holds the policy placeholder", async () => {
    const { code, stderr } = await runMade({ headers: "/*\n  Content-Security-Policy: __APP_CSP__\n" });
    expect(code).toBe(1);
    expect(stderr).toBe(
      "dist/_headers still holds __APP_CSP__: the build did not fill in the app's policy.\nBundle check failed: 1 problem(s).\n",
    );
  });

  it("exits 1 on a dist directory whose module list names a test module", async () => {
    const { code, stderr } = await runMade({
      list: withChunkModules("assets/lazy-abc.js", ["src/core/testing/http-fixture.ts"]),
    });
    expect(code).toBe(1);
    expect(stderr).toBe(
      "dist/assets/lazy-abc.js bundles the test module src/core/testing/http-fixture.ts.\nBundle check failed: 1 problem(s).\n",
    );
  });
});

describe("a real build with vite-plugins/moduleIds.ts", { timeout: 60_000 }, () => {
  /** Builds a small app whose entry imports `imports`, with the module id plugin; returns its root. */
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
      "public/_headers": CLEAN_HEADERS,
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await writeFile(path.join(root, name), content);
    }
    await build({ root, configFile: false, envDir: false, logLevel: "silent", plugins: [moduleIds()] });
    return root;
  }

  const check = (root, listRoot = root) => checkBundle(path.join(root, "dist"), path.join(listRoot, MODULE_IDS_FILE));

  it("passes when no test module is imported, with the list beside the build output and nothing of it in dist", async () => {
    const root = await buildApp("");
    expect((await check(root)).problems).toEqual([]);
    await expect(stat(path.join(root, "dist", ".vite", "module-ids.json"))).rejects.toThrow();
  });

  it("fails on another build's module list", async () => {
    const first = await buildApp('console.log("first");');
    const second = await buildApp('console.log("second");');
    const { problems } = await check(second, first);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((problem) => problem.endsWith("the list is another build's."))).toBe(true);
  });

  it("fails when the app imports a module from src/test or src/core/testing", async () => {
    const root = await buildApp(
      'import { double } from "./test/doubles.js";\nimport { fixture } from "./core/testing/fixture.js";\nconsole.log(double, fixture);',
    );
    const { problems } = await check(root);
    expect(problems).toHaveLength(2);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^dist\/assets\/[\w-]+\.js bundles the test module src\/test\/doubles\.js\.$/),
        expect.stringMatching(/^dist\/assets\/[\w-]+\.js bundles the test module src\/core\/testing\/fixture\.js\.$/),
      ]),
    );
  });
});
