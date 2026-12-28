// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build, defaultClientConditions } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import config from "../vite.config.mts";
import { moduleIds } from "../vite-plugins/moduleIds.ts";
import {
  checkBundle,
  classicScriptProblems,
  commandPaths,
  headersProblems,
  indexHtmlProblems,
  MODULE_IDS_FILE,
  moduleListProblems,
  packageFingerprints,
  packageFolder,
  packageTextProblems,
  runnerPageProblems,
  stylesheetProblems,
  workerConditionChanges,
  workerConditionProblems,
} from "./check-bundle.mjs";

const SCRIPT = fileURLToPath(new URL("./check-bundle.mjs", import.meta.url));
const PROJECT = fileURLToPath(new URL("..", import.meta.url));

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <link rel="icon" href="/favicon.ico" />
    <title>Kleros · Court</title>
    <script src="/theme-init.js"></script>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-abc.js">
    <link rel="stylesheet" crossorigin href="/assets/index-abc.css">
  </head>
  <body>
    <noscript>You need to enable JavaScript to run this app.</noscript>
    <div id="root"></div>
  </body>
</html>`;

/** A built dist/_headers: the app's own file, with the policy filled in as the headers plugin does. */
const CLEAN_HEADERS = (await readFile(path.join(PROJECT, "public", "_headers"), "utf8")).replace(
  "__APP_CSP__",
  "default-src 'self'; frame-ancestors 'none'",
);

/** The runner page, which the build copies as it is. */
const RUNNER_PAGE = await readFile(path.join(PROJECT, "public", "__runner", "index.html"), "utf8");

const CLEAN_LIST = {
  chunks: [
    { file: "assets/index-abc.js", modules: ["src/App.tsx", "src/core/index.ts", "src/main.tsx"] },
    { file: "assets/lazy-abc.js", modules: ["src/core/unicode-confusables.ts"] },
  ],
};

/** The classic scripts as the build writes them: the theme's, the runner page's and the two retirement workers. */
const CLEAN_CLASSIC = {
  "theme-init.js": '(function(){document.documentElement.classList.toggle("dark",false)})();\n',
  "__runner/bootstrap.js": '(function(){window.addEventListener("message",()=>{})})();\n',
  "sw.js": 'self.addEventListener("install",()=>{self.skipWaiting()});\n',
  "service-worker.js": 'self.addEventListener("activate",()=>{self.registration.unregister()});\n',
};

const PACKAGE_TEXT = await readFile(path.join(fileURLToPath(new URL("..", import.meta.url)), "package.json"), "utf8");

const scratch = await mkdtemp(path.join(tmpdir(), "check-bundle-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));
let counter = 0;

/**
 * A build: a dist directory with the given index.html, _headers, runner page, chunk files (by default the clean
 * list's), classic scripts (by default the clean ones; a `null` value leaves one out) and other files by content, and
 * its module list beside it; `null` leaves that file out.
 */
async function makeBuild({
  html = INDEX_HTML,
  headers = CLEAN_HEADERS,
  runnerPage = RUNNER_PAGE,
  list = CLEAN_LIST,
  files = CLEAN_LIST.chunks.map((chunk) => chunk.file),
  classic = {},
  other = {},
} = {}) {
  counter += 1;
  const root = path.join(scratch, `build-${String(counter)}`);
  const dist = path.join(root, "dist");
  const listFile = path.join(root, MODULE_IDS_FILE);
  await mkdir(path.dirname(listFile), { recursive: true });
  await mkdir(path.join(dist, "assets"), { recursive: true });
  await mkdir(path.join(dist, "__runner"), { recursive: true });
  for (const file of files) await writeFile(path.join(dist, file), 'console.log("chunk");\n');
  for (const [file, text] of Object.entries({ ...CLEAN_CLASSIC, ...classic }))
    if (text !== null) await writeFile(path.join(dist, file), text);
  for (const [file, text] of Object.entries(other)) {
    await mkdir(path.dirname(path.join(dist, file)), { recursive: true });
    await writeFile(path.join(dist, file), text);
  }
  if (html !== null) await writeFile(path.join(dist, "index.html"), html);
  if (headers !== null) await writeFile(path.join(dist, "_headers"), headers);
  if (runnerPage !== null) await writeFile(path.join(dist, "__runner", "index.html"), runnerPage);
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

const THEME_INIT_PROBLEM =
  "dist/index.html does not load /theme-init.js as a classic script in <head> before its module scripts, so the first paint is not in the stored theme.";

const WITHOUT_THEME_INIT = INDEX_HTML.replace('    <script src="/theme-init.js"></script>\n', "");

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

  it("rejects a chunk that bundles a module of the runner page, and accepts the app's side of the runner", () => {
    const app = ["src/runner/host.ts", "src/runner/messages.ts"];
    const list = withChunkModules("assets/index-abc.js", [...app, "src/runner/page/evaluate.ts"]);
    expect(moduleListProblems(list)).toEqual([
      "dist/assets/index-abc.js bundles src/runner/page/evaluate.ts, which belongs to the runner page alone.",
    ]);
    expect(moduleListProblems(withChunkModules("assets/index-abc.js", app))).toEqual([]);
  });

  it("accepts modules whose names only start like the test folders", () => {
    const list = withChunkModules("assets/lazy-abc.js", [
      "src/testimony.ts",
      "src/core/testing-notes.ts",
      "node_modules/test/index.js",
    ]);
    expect(moduleListProblems(list)).toEqual([]);
  });

  it("rejects a worker's chunk that bundles a module from src/test", () => {
    const list = {
      chunks: [
        ...CLEAN_LIST.chunks,
        { file: "assets/format.worker-abc.js", modules: ["src/test/double.ts"], worker: true },
      ],
    };
    expect(moduleListProblems(list)).toEqual([
      "dist/assets/format.worker-abc.js bundles the test module src/test/double.ts.",
    ]);
  });

  it("rejects a worker inlined into a chunk, and accepts a worker loaded from its own file", () => {
    const list = withChunkModules("assets/index-abc.js", ["src/format.worker.ts?worker&inline", "src/main.tsx"]);
    expect(moduleListProblems(list)).toEqual([
      "dist/assets/index-abc.js inlines the worker src/format.worker.ts?worker&inline, which would start as a blob: worker.",
    ]);
    expect(
      moduleListProblems(withChunkModules("assets/index-abc.js", ["src/format.worker.ts?worker_file&type=module"])),
    ).toEqual([]);
  });

  it("rejects a chunk whose worker mark is anything but true", () => {
    const list = { chunks: [{ file: "assets/index-abc.js", modules: [], worker: "yes" }] };
    expect(moduleListProblems(list)).toEqual([`${MODULE_IDS_FILE} is not a module list.`]);
  });

  it("rejects something that is not a module list", () => {
    for (const list of [undefined, null, [], {}, { chunks: [{ file: "a.js" }] }, { chunks: [{ modules: [] }] }]) {
      expect(moduleListProblems(list)).toEqual([`${MODULE_IDS_FILE} is not a module list.`]);
    }
  });
});

describe("packages with a worker entry", () => {
  it("finds the package folder of a module, scoped and nested ones included", () => {
    expect(packageFolder("node_modules/micromark/lib/index.js")).toBe("node_modules/micromark");
    expect(packageFolder("node_modules/@scope/name/dist/x.js")).toBe("node_modules/@scope/name");
    expect(packageFolder("node_modules/a/node_modules/b/index.js")).toBe("node_modules/a/node_modules/b");
    expect(packageFolder("src/main.tsx")).toBeUndefined();
    expect(packageFolder("node_modules/@scope")).toBeUndefined();
  });

  /** An exports map whose differing worker and browser entries are reached through a CommonJS require. */
  const REQUIRED_DIFFERING = { require: { worker: "./worker.cjs", browser: "./page.cjs" }, import: "./shared.mjs" };

  it("tells an exports map in which the worker condition picks another file, at any depth", () => {
    expect(workerConditionChanges({ worker: "./index.js", browser: "./index.dom.js", default: "./index.js" })).toBe(
      true,
    );
    expect(workerConditionChanges({ ".": { import: { worker: "./a.js", browser: "./b.js" } } })).toBe(true);
    // The two conditions at different depths: the worker entry wins first, the page's would be the browser one.
    expect(workerConditionChanges({ worker: "./w.js", import: { browser: "./b.js", default: "./d.js" } })).toBe(true);
    expect(
      workerConditionChanges({
        "./server": { browser: "./s.js", default: "./n.js" },
        ".": { worker: "./w.js", default: "./i.js" },
      }),
    ).toBe(true);
    expect(workerConditionChanges({ "./server": { worker: "./s.js", browser: "./s.js", default: "./n.js" } })).toBe(
      false,
    );
    // A browser entry before a different worker one counts too, whatever the order of its keys.
    expect(workerConditionChanges({ browser: "./b.js", worker: "./w.js", default: "./a.js" })).toBe(true);
    expect(workerConditionChanges({ browser: "./b.js", worker: "./b.js", default: "./a.js" })).toBe(false);
    expect(workerConditionChanges({ browser: "./b.js", default: "./a.js" })).toBe(false);
    // Differing entries reached through require: Vite gives a page's require the browser one, and the worker one with
    // the worker condition.
    expect(workerConditionChanges(REQUIRED_DIFFERING)).toBe(true);
    expect(workerConditionChanges({ ".": REQUIRED_DIFFERING })).toBe(true);
    // Under a condition the page never resolves with, still flagged: a pair that differs anywhere in the map counts.
    expect(workerConditionChanges({ node: { worker: "./w.js", browser: "./b.js" }, default: "./d.js" })).toBe(true);
    expect(workerConditionChanges(["./index.js"])).toBe(false);
    expect(workerConditionChanges("./index.js")).toBe(false);
    expect(workerConditionChanges(undefined)).toBe(false);
  });

  /** A made build whose project holds node_modules/<name>/package.json for each entry of `packages`. */
  async function checkWithPackages(list, packages) {
    const { dist, listFile } = await makeBuild({ list, files: list.chunks.map((chunk) => chunk.file) });
    const root = path.dirname(dist);
    for (const [name, exports] of Object.entries(packages)) {
      await mkdir(path.join(root, "node_modules", name), { recursive: true });
      await writeFile(path.join(root, "node_modules", name, "package.json"), JSON.stringify({ name, exports }));
    }
    await writeFile(path.join(root, "package.json"), PACKAGE_TEXT);
    return checkBundle(dist, listFile, path.join(root, "package.json"));
  }

  const DIFFERING = { worker: "./index.js", browser: "./index.dom.js", default: "./index.js" };
  const SAME = { worker: "./index.js", browser: "./index.js" };

  it("rejects a page chunk with a module of a package whose worker condition picks another file", async () => {
    const list = withChunkModules("assets/index-abc.js", ["node_modules/decoder/index.js", "src/main.tsx"]);
    expect((await checkWithPackages(list, { decoder: DIFFERING })).problems).toEqual([
      'The page bundles node_modules/decoder, whose exports give the "worker" condition another file: the page would load its worker file.',
    ]);
  });

  it("rejects a page chunk with a module of a package whose differing entries are reached through require", async () => {
    const list = withChunkModules("assets/index-abc.js", ["node_modules/required/page.cjs", "src/main.tsx"]);
    expect((await checkWithPackages(list, { required: REQUIRED_DIFFERING })).problems).toEqual([
      'The page bundles node_modules/required, whose exports give the "worker" condition another file: the page would load its worker file.',
    ]);
  });

  it("accepts that package in a worker's chunk, and a package whose two entries are the same on the page", async () => {
    const list = {
      chunks: [
        ...withChunkModules("assets/index-abc.js", ["node_modules/same/index.js", "src/main.tsx"]).chunks,
        { file: "assets/format.worker-abc.js", modules: ["node_modules/decoder/index.js"], worker: true },
      ],
    };
    expect((await checkWithPackages(list, { decoder: DIFFERING, same: SAME })).problems).toEqual([]);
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
      "dist/index.html loads a script from another origin.",
      "dist/index.html loads a stylesheet from another origin.",
      THEME_INIT_PROBLEM,
    ]);
    expect(indexHtmlProblems(INDEX_HTML.replace("<head>", '<head>\n    <base href="/court/">'))).toEqual([]);
  });
});

describe("dist/_headers", () => {
  it("accepts the app's own file: a rule for /*, then the runner page's", () => {
    expect(headersProblems(CLEAN_HEADERS)).toEqual([]);
  });

  it("rejects headers whose policy placeholder was never filled in", () => {
    expect(headersProblems(CLEAN_HEADERS.replace("default-src 'self'; frame-ancestors 'none'", "__APP_CSP__"))).toEqual(
      ["dist/_headers still holds __APP_CSP__: the build did not fill in the app's policy."],
    );
  });

  const rulesProblem = (found) =>
    `dist/_headers has rules for ${found}; expected are one for /* and, after it, one for /__runner/index.html.`;

  it("rejects a third rule", () => {
    expect(headersProblems(`${CLEAN_HEADERS}/__runner/*\n  X-Frame-Options: SAMEORIGIN\n`)).toEqual([
      rulesProblem("/*, /__runner/index.html, /__runner/*"),
    ]);
  });

  it("rejects the headers split between two rules for /*", () => {
    const split = CLEAN_HEADERS.replace("  X-Content-Type-Options", "/*\n  X-Content-Type-Options");
    expect(headersProblems(split)).toEqual([rulesProblem("/*, /*, /__runner/index.html")]);
  });

  it("rejects the runner page's rule before the one for /*", () => {
    const at = CLEAN_HEADERS.indexOf("/__runner/index.html\n");
    expect(headersProblems(`${CLEAN_HEADERS.slice(at)}${CLEAN_HEADERS.slice(0, at)}`)).toEqual([
      rulesProblem("/__runner/index.html, /*"),
    ]);
  });

  for (const [name, from, to] of [
    ["a sandbox that keeps the origin", "sandbox allow-scripts;", "sandbox allow-scripts allow-same-origin;"],
    ["no sandbox", "sandbox allow-scripts; ", ""],
    ["framing by any page", "frame-ancestors 'self'", "frame-ancestors *"],
    ["scripts from any https address", "script-src 'self'", "script-src https:"],
    ["scripts without eval", " 'unsafe-eval'", ""],
    ["inline scripts", "'unsafe-eval'", "'unsafe-eval' 'unsafe-inline'"],
    ["another framing header", "X-Frame-Options: SAMEORIGIN", "X-Frame-Options: DENY"],
    ["a header more", "X-Frame-Options: SAMEORIGIN", "X-Frame-Options: SAMEORIGIN\n  Cache-Control: no-store"],
  ]) {
    it(`rejects a runner page rule with ${name}`, () => {
      expect(headersProblems(CLEAN_HEADERS.replace(from, to))).toEqual([
        "dist/_headers does not give /__runner/index.html exactly its policy and X-Frame-Options: SAMEORIGIN.",
      ]);
    });
  }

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
    [
      "  Cross-Origin-Opener-Policy: same-origin-allow-popups\n",
      "dist/_headers does not give /* exactly Cross-Origin-Opener-Policy: same-origin-allow-popups.",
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

  it.each(["same-origin", "noopener-allow-popups", "unsafe-none"])("rejects the opener policy %s", (value) => {
    expect(headersProblems(CLEAN_HEADERS.replace("same-origin-allow-popups", value))).toEqual([
      "dist/_headers does not give /* exactly Cross-Origin-Opener-Policy: same-origin-allow-popups.",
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

describe("dist/__runner/index.html", () => {
  const CHARSET = '<meta charset="utf-8" />';
  const SCRIPT_TAG = '<script src="/__runner/bootstrap.js"></script>';
  const charsetProblem = "dist/__runner/index.html does not declare UTF-8 first in its <head>.";
  const scriptProblem = "dist/__runner/index.html does not load exactly one script, /__runner/bootstrap.js.";

  for (const [name, from, to, problem] of [
    ["without a charset", CHARSET, "", charsetProblem],
    ["with another charset", CHARSET, '<meta charset="windows-1252">', charsetProblem],
    ["with its charset on an element that sets none", CHARSET, '<title charset="utf-8"></title>', charsetProblem],
    ["with its charset after another element", "<head>", '<head><link rel="icon" href="/x.ico">', charsetProblem],
    ["without the script", SCRIPT_TAG, "", scriptProblem],
    ["with a second script", SCRIPT_TAG, `${SCRIPT_TAG}<script>1</script>`, scriptProblem],
    ["with the script as a module", "<script src", '<script type="module" src', scriptProblem],
    ["with the script async", "<script src", "<script async src", scriptProblem],
  ]) {
    it(`rejects a page ${name}`, () => {
      expect(runnerPageProblems(RUNNER_PAGE.replace(from, to))).toEqual([problem]);
    });
  }

  it("rejects a dist directory without the page or its script", async () => {
    expect((await checkMade({ runnerPage: null })).problems).toEqual(["dist/__runner/index.html is missing."]);
    expect((await checkMade({ classic: { "__runner/bootstrap.js": null } })).problems).toEqual([
      "dist/__runner/bootstrap.js is missing.",
    ]);
  });
});

describe("the theme script in dist/index.html", () => {
  for (const [name, html] of [
    ["missing", WITHOUT_THEME_INIT],
    ["deferred", INDEX_HTML.replace('<script src="/theme-init.js">', '<script defer src="/theme-init.js">')],
    ["async", INDEX_HTML.replace('<script src="/theme-init.js">', '<script async src="/theme-init.js">')],
    ["marked nomodule", INDEX_HTML.replace('<script src="/theme-init.js">', '<script nomodule src="/theme-init.js">')],
    ["a module", INDEX_HTML.replace('<script src="/theme-init.js">', '<script type="module" src="/theme-init.js">')],
    ["in <body>", WITHOUT_THEME_INIT.replace("</body>", '<script src="/theme-init.js"></script></body>')],
  ]) {
    it(`rejects the theme script ${name}`, () => {
      expect(indexHtmlProblems(html)).toContain(THEME_INIT_PROBLEM);
    });
  }

  it("rejects the theme script after the module script", () => {
    const html = WITHOUT_THEME_INIT.replace("</head>", '<script src="/theme-init.js"></script></head>');
    expect(indexHtmlProblems(html)).toEqual([THEME_INIT_PROBLEM]);
  });

  it("rejects a theme script from another origin, and the script itself", () => {
    const html = INDEX_HTML.replace('src="/theme-init.js"', 'src="https://cdn.invalid/theme-init.js"');
    expect(indexHtmlProblems(html)).toEqual([
      "dist/index.html loads a script from another origin.",
      THEME_INIT_PROBLEM,
    ]);
  });

  it("rejects a font preloaded from another origin", () => {
    expect(
      indexHtmlProblems(headWith('<link rel="preload" as="font" href="https://fonts.invalid/a.woff2" crossorigin>')),
    ).toEqual(["dist/index.html loads a font from another origin."]);
  });
});

describe("the classic scripts", () => {
  for (const [name, text] of Object.entries(CLEAN_CLASSIC)) {
    it(`accepts dist/${name} as the build writes it`, () => {
      expect(classicScriptProblems(name, text)).toEqual([]);
    });
  }

  it("rejects a missing one", () => {
    expect(classicScriptProblems("sw.js", undefined)).toEqual(["dist/sw.js is missing."]);
  });

  for (const [kind, text] of [
    ["an import statement", 'import "/x.js";\n'],
    ["an export statement", "export const theme = 1;\n"],
  ]) {
    it(`rejects ${kind}`, () => {
      expect(classicScriptProblems("theme-init.js", text)).toEqual([
        "dist/theme-init.js does not compile as a classic script: it holds an import or export statement.",
      ]);
    });
  }

  it("rejects an import() call", () => {
    expect(classicScriptProblems("theme-init.js", 'import("/x.js");\n')).toEqual([
      "dist/theme-init.js imports a module with import().",
    ]);
  });

  for (const handler of ['self.addEventListener("fetch", (event) => {});', "self.onfetch = () => {};"]) {
    it(`rejects a worker with a fetch handler: ${handler}`, () => {
      for (const name of ["sw.js", "service-worker.js"])
        expect(classicScriptProblems(name, `${handler}\n`)).toEqual([
          `dist/${name} has a fetch handler, so it could answer page requests from a cache.`,
        ]);
    });
  }
});

describe("stylesheets and fonts", () => {
  it("accepts a stylesheet with the page's own fonts and no import", () => {
    expect(
      stylesheetProblems("assets/a.css", "@font-face{font-family:x;src:url(/assets/x.woff2)}body{color:red}"),
    ).toEqual([]);
  });

  for (const css of ['@import url("https://fonts.invalid/css");', "@import '//fonts.invalid/css';"]) {
    it(`rejects a stylesheet that imports one from another origin: ${css}`, () => {
      expect(stylesheetProblems("assets/a.css", css)).toEqual([
        "dist/assets/a.css imports a stylesheet from another origin.",
      ]);
    });
  }

  it("rejects a font loaded from another origin", () => {
    expect(
      stylesheetProblems(
        "assets/a.css",
        "@font-face{font-family:x;src:url(https://fonts.invalid/x.woff2) format('woff2')}",
      ),
    ).toEqual(["dist/assets/a.css loads a font from another origin."]);
  });

  it("finds a stylesheet's problem and a font file in a build", async () => {
    const { problems } = await checkMade({
      other: { "assets/a.css": "@import url(https://fonts.invalid/css);", "assets/x.woff2": "font" },
    });
    expect(problems).toEqual([
      "dist/assets/a.css imports a stylesheet from another origin.",
      "dist/assets/x.woff2 is a font file: the app loads no font of its own.",
    ]);
  });
});

describe("package.json text in chunks and source maps", () => {
  const fingerprints = packageFingerprints(JSON.parse(PACKAGE_TEXT));
  const { version } = JSON.parse(PACKAGE_TEXT);

  it("takes the description, the repository and two of the file's own key names", () => {
    expect(fingerprints).toHaveLength(4);
    expect(fingerprints.slice(2)).toEqual(['"devDependencies"', '"packageManager"']);
  });

  it("accepts a chunk that holds the version only, as the release name", () => {
    expect(packageTextProblems("assets/index-abc.js", `const release = "court@${version}";`, fingerprints)).toEqual([]);
  });

  it("rejects a source map whose sources hold package.json, naming the map and not the text", async () => {
    const map = JSON.stringify({
      version: 3,
      sources: ["../package.json"],
      sourcesContent: [PACKAGE_TEXT],
      mappings: "",
    });
    const { problems } = await checkMade({ other: { "assets/index-abc.js.map": map } });
    expect(problems).toEqual(["dist/assets/index-abc.js.map holds text of package.json other than its version."]);
    for (const fingerprint of fingerprints) expect(problems.join("\n")).not.toContain(fingerprint);
  });

  it("rejects a chunk that holds the repository", async () => {
    const repository = fingerprints[1];
    const { problems } = await checkMade({
      other: { "assets/lazy-def.js": `console.log(${JSON.stringify(repository)});` },
    });
    expect(problems).toEqual(["dist/assets/lazy-def.js holds text of package.json other than its version."]);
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

  it("rejects a dist directory without the theme script or either retirement worker", async () => {
    const { problems } = await checkMade({
      classic: { "theme-init.js": null, "sw.js": null, "service-worker.js": null },
    });
    expect(problems).toEqual([
      "dist/theme-init.js is missing.",
      "dist/sw.js is missing.",
      "dist/service-worker.js is missing.",
    ]);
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
        "dist/index.html loads a script from another origin.",
        "dist/index.html loads a stylesheet from another origin.",
        THEME_INIT_PROBLEM,
        "Bundle check failed: 5 problem(s).",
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
  async function buildApp(imports, extra = {}) {
    counter += 1;
    const root = path.join(scratch, `app-${String(counter)}`);
    const files = {
      "index.html":
        '<!doctype html><html><head><script src="/theme-init.js"></script><script type="module" src="/src/main.js"></script></head><body></body></html>',
      ...Object.fromEntries(Object.entries(CLEAN_CLASSIC).map(([file, text]) => [`public/${file}`, text])),
      "src/main.js": `${imports}\nconsole.log("main");\nimport("./lazy.js").then((m) => m.run());\n`,
      "src/lazy.js": 'export function run() { console.log("lazy"); }\n',
      "src/test/doubles.js": 'export const double = "test double";\n',
      "src/core/testing/fixture.js": 'export const fixture = "core fixture";\n',
      "public/_headers": CLEAN_HEADERS,
      "public/__runner/index.html": RUNNER_PAGE,
      ...extra,
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await writeFile(path.join(root, name), content);
    }
    const ids = moduleIds();
    await build({
      root,
      configFile: false,
      envDir: false,
      logLevel: "silent",
      plugins: [ids],
      worker: { plugins: () => [ids.worker()] },
    });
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

  const WORKER = 'new Worker(new URL("./format.worker.js", import.meta.url), { type: "module" });';

  it("lists a worker's modules as a worker chunk, and passes", async () => {
    const root = await buildApp(WORKER, {
      "src/format.worker.js": 'self.onmessage = () => self.postMessage("done");\n',
    });
    const list = JSON.parse(await readFile(path.join(root, MODULE_IDS_FILE), "utf8"));
    const workers = list.chunks.filter((chunk) => chunk.worker === true);
    expect(workers).toEqual([
      {
        file: expect.stringMatching(/^assets\/format\.worker-[\w-]+\.js$/),
        modules: ["src/format.worker.js"],
        worker: true,
      },
    ]);
    expect(list.chunks.filter((chunk) => chunk.worker === undefined).flatMap((chunk) => chunk.modules)).not.toContain(
      "src/format.worker.js",
    );
    expect((await check(root)).problems).toEqual([]);
  });

  it("fails when a worker imports a module from src/test", async () => {
    const root = await buildApp(WORKER, {
      "src/format.worker.js":
        'import { double } from "./test/doubles.js";\nself.onmessage = () => self.postMessage(double);\n',
    });
    expect((await check(root)).problems).toEqual([
      expect.stringMatching(
        /^dist\/assets\/format\.worker-[\w-]+\.js bundles the test module src\/test\/doubles\.js\.$/,
      ),
    ]);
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

describe("the app's Markdown formatter in a production build", { timeout: 120_000 }, () => {
  /** The packages that parse Markdown: they belong in the worker, never on the page. */
  const PARSE_PACKAGE =
    /node_modules\/(?:unified|remark-[\w-]+|micromark[\w-]*|mdast-util-[\w-]+|vfile|decode-named-character-reference)\//;
  const SAFE_CONTENT = path.join(PROJECT, "src", "safe-content", "index.ts");

  it("uses the app's resolve conditions: the worker condition first, then Vite's own", () => {
    expect(config.resolve?.conditions).toEqual(["worker", ...defaultClientConditions]);
  });

  it("parses in a worker of its own with the decoder's worker file, keeps the parser off the page, and passes", async () => {
    counter += 1;
    const root = path.join(scratch, `formatter-${String(counter)}`);
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "index.html"),
      '<!doctype html><html><head><script type="module" src="/main.js"></script></head><body></body></html>',
    );
    await writeFile(
      path.join(root, "main.js"),
      `import { SafeMarkdown } from ${JSON.stringify(SAFE_CONTENT)};\nconsole.log(SafeMarkdown);\n`,
    );
    // The app's own module-id plugin and worker plugins, so the build lists the worker as the app's build does.
    const ids = config.plugins?.flat().find((plugin) => plugin?.name === "court:module-ids");
    expect(ids).toBeDefined();
    await build({
      root,
      configFile: false,
      envDir: false,
      logLevel: "silent",
      resolve: { conditions: config.resolve?.conditions },
      plugins: [ids],
      worker: config.worker,
    });
    const list = JSON.parse(await readFile(path.join(root, MODULE_IDS_FILE), "utf8"));
    const workers = list.chunks.filter((chunk) => chunk.worker === true);
    const workerModules = workers.flatMap((chunk) => chunk.modules);
    const pageModules = list.chunks.filter((chunk) => chunk.worker !== true).flatMap((chunk) => chunk.modules);
    expect(workers).toHaveLength(1);
    expect(workerModules.some((id) => id.endsWith("src/safe-content/markdown.worker.ts"))).toBe(true);
    expect(workerModules.some((id) => /node_modules\/remark-parse\//.test(id))).toBe(true);
    expect(workerModules.filter((id) => id.includes("decode-named-character-reference/"))).toEqual([
      expect.stringMatching(/decode-named-character-reference\/index\.js$/),
    ]);
    expect(pageModules.some((id) => id.endsWith("src/safe-content/SafeMarkdown.tsx"))).toBe(true);
    expect(pageModules.filter((id) => PARSE_PACKAGE.test(id))).toEqual([]);
    expect(await workerConditionProblems(list, root)).toEqual([]);
  });
});

describe("the runner page in a production build", { timeout: 60_000 }, () => {
  it("is published with the one script the app's own config builds for it, which evaluates text", async () => {
    counter += 1;
    const root = path.join(scratch, `runner-${String(counter)}`);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "main.js"), 'console.log("main");\n');
    const outDir = path.join(root, "dist");
    // The app's own public folder and classic scripts around a small entry.
    await build({
      root: PROJECT,
      configFile: false,
      envDir: false,
      logLevel: "silent",
      build: { outDir, emptyOutDir: true, rollupOptions: { input: path.join(root, "main.js") } },
      plugins: [config.plugins?.flat().find((plugin) => plugin?.name === "court:classic-scripts")],
    });
    expect(runnerPageProblems(await readFile(path.join(outDir, "__runner", "index.html"), "utf8"))).toEqual([]);
    const bootstrap = await readFile(path.join(outDir, "__runner", "bootstrap.js"), "utf8");
    expect(classicScriptProblems("__runner/bootstrap.js", bootstrap)).toEqual([]);
    // Indirect, so it evaluates in the global scope: a plain eval(...) would do so inside the bootstrap's function.
    expect(bootstrap.match(/\beval\b/g)).toHaveLength(1);
    expect(bootstrap).toMatch(/\(0,\s*eval\)\(/);
    // It takes types from core, no code: with core's code it would be many times as large.
    expect(bootstrap.length).toBeLessThan(5000);
  });
});
