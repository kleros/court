/**
 * Checks a production build. Usage, after `yarn build`: node scripts/check-bundle.mjs [distDirectory] [moduleIdsFile]
 * The directory defaults to dist/ and the module list to build-meta/module-ids.json, both in this script's project.
 * Exit code 0 when the build is clean, 1 with one line per problem otherwise.
 *
 * Fails when:
 * - any chunk, a worker's included, bundles a module from src/test or src/core/testing (judged by module identity, not
 *   by text);
 * - a chunk bundles a worker inlined into the page (Vite's `?worker&inline`), which starts as a blob: worker that the
 *   app's policy refuses;
 * - a chunk of the page (not a worker's) bundles a module of a package whose exports map gives "worker" and "browser"
 *   different entries anywhere in it, or, with "worker" tried before its other keys, gives another entry than the
 *   page's own conditions: vite.config.mts puts "worker" first for every bundle, so such a package could load its
 *   worker file on the page;
 * - a chunk bundles a module of src/runner/page, which evaluates scripts and belongs to the runner page alone;
 * - dist/index.html has an inline script, or a script, module preload, stylesheet or font from another origin, or does
 *   not load /theme-init.js as a classic script in <head> before its module scripts;
 * - dist/theme-init.js, dist/__runner/bootstrap.js, dist/sw.js or dist/service-worker.js is missing or is no classic
 *   script (an import or export statement, or an import() call), or one of the two workers has a fetch handler;
 * - dist/__runner/index.html is missing, does not declare UTF-8 first in its <head>, or does not load
 *   /__runner/bootstrap.js as its one script;
 * - a stylesheet in dist imports a stylesheet, or loads a font, from another origin; or dist holds a font file;
 * - a chunk or source map holds a fingerprint of package.json: its description, its repository, or the quoted text
 *   "devDependencies" or "packageManager";
 * - dist/_headers is missing, still holds the policy placeholder, has other rules than one for /* and, after it, one for
 *   the runner page, or gives the runner page other headers than its own policy and SAMEORIGIN; or its /* rule does not
 *   give each of X-Frame-Options, X-Content-Type-Options and Referrer-Policy as exactly one field with its value (DENY,
 *   nosniff, the referrer policy), or gives other than one nonempty Content-Security-Policy policy (its field values
 *   split at commas), or one that holds 'unsafe-eval'.
 * It also fails when dist/ or dist/index.html is missing, or when the module list that vite-plugins/moduleIds.ts writes
 * is missing, unreadable or not a module list, because then there is nothing to check (so a build without the plugin
 * cannot pass); and when the list is not this build's: it names a chunk the dist directory lacks, or leaves out a module
 * entry dist/index.html loads.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";

const DEFAULT_DIST = fileURLToPath(new URL("../dist", import.meta.url));

/** The same path as MODULE_IDS_FILE in vite-plugins/moduleIds.ts, relative to the project root, written out so the
 * script loads without Node's TypeScript support; the real-build test fails if the two differ. */
export const MODULE_IDS_FILE = "build-meta/module-ids.json";

const DEFAULT_MODULE_IDS = fileURLToPath(new URL(`../${MODULE_IDS_FILE}`, import.meta.url));

const DEFAULT_PACKAGE = fileURLToPath(new URL("../package.json", import.meta.url));

/** The classic scripts the build writes from public/ and vite-plugins/classicScripts.ts; the last two are workers. */
const CLASSIC_SCRIPTS = ["theme-init.js", "__runner/bootstrap.js", "sw.js", "service-worker.js"];
const WORKERS = new Set(["sw.js", "service-worker.js"]);

const FONT_FILE = /\.(?:woff2?|ttf|otf|eot)$/i;

const TEST_MODULE = /^src\/(?:test|core\/testing)\//;

const RUNNER_PAGE_MODULE = /^src\/runner\/page\//;

/** Whether a module id carries Vite's query for a worker inlined into its importer (`?worker&inline`). */
function isInlineWorker(id) {
  const query = id.indexOf("?");
  if (query === -1) return false;
  const flags = new URLSearchParams(id.slice(query + 1));
  return flags.has("worker") && flags.has("inline");
}

/**
 * Any origin stands in for the page's own: a reference is from another origin when the browser's URL parser resolves it,
 * against the document's base URL (a <base href> included), elsewhere. That covers absolute and scheme-relative URLs,
 * the backslash forms browsers accept, and data: or blob: URLs.
 */
const PAGE = new URL("https://court.invalid/");

function isOtherOrigin(reference, base) {
  try {
    return new URL(reference, base).origin !== PAGE.origin;
  } catch {
    // A reference the URL parser rejects is not one of the page's own files either.
    return true;
  }
}

function isModuleList(list) {
  const chunks = list?.chunks;
  return (
    Array.isArray(chunks) &&
    chunks.every(
      (chunk) =>
        typeof chunk?.file === "string" &&
        Array.isArray(chunk.modules) &&
        (chunk.worker === undefined || chunk.worker === true),
    )
  );
}

/** Problems with the parsed module list. */
export function moduleListProblems(list) {
  if (!isModuleList(list)) return [`${MODULE_IDS_FILE} is not a module list.`];
  const problems = [];
  for (const chunk of list.chunks) {
    for (const module of chunk.modules.filter((id) => TEST_MODULE.test(id))) {
      problems.push(`dist/${chunk.file} bundles the test module ${module}.`);
    }
    for (const module of chunk.modules.filter((id) => RUNNER_PAGE_MODULE.test(id))) {
      problems.push(`dist/${chunk.file} bundles ${module}, which belongs to the runner page alone.`);
    }
    for (const module of chunk.modules.filter(isInlineWorker)) {
      problems.push(`dist/${chunk.file} inlines the worker ${module}, which would start as a blob: worker.`);
    }
  }
  return problems;
}

/** The folder of the package a module id under node_modules belongs to (the innermost one), or undefined. */
export function packageFolder(moduleId) {
  const marker = "node_modules/";
  const at = moduleId.lastIndexOf(marker);
  if (at === -1) return undefined;
  const parts = moduleId.slice(at + marker.length).split("/");
  const length = parts[0]?.startsWith("@") ? 2 : 1;
  if (parts.length <= length) return undefined;
  return `${moduleId.slice(0, at)}${marker}${parts.slice(0, length).join("/")}`;
}

/** The conditions the page's bundle resolves a package with, without the "worker" that vite.config.mts puts first. */
const PAGE_CONDITIONS = new Set(["import", "module", "browser", "production", "default"]);

/**
 * The file an exports value resolves to for the page: an object's keys in their order, the first matching condition
 * that resolves; an array's first entry that resolves. With `workerFirst`, an object's "worker" key is tried before all
 * its others, wherever it stands, so the comparison also flags a map whose "worker" entry comes after its "browser" one.
 * Undefined when nothing resolves.
 */
function exportTarget(value, workerFirst) {
  if (typeof value === "string" || value === null) return value;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const target = exportTarget(entry, workerFirst);
      if (target !== undefined) return target;
    }
    return undefined;
  }
  if (typeof value !== "object") return undefined;
  const keys = Object.keys(value).filter((key) => PAGE_CONDITIONS.has(key));
  if (workerFirst && Object.hasOwn(value, "worker")) keys.unshift("worker");
  for (const key of keys) {
    const target = exportTarget(value[key], workerFirst);
    if (target !== undefined) return target;
  }
  return undefined;
}

/** Whether an object anywhere in an exports value gives "worker" and "browser" different entries. */
function differingPair(value) {
  if (typeof value !== "object" || value === null) return false;
  if (
    !Array.isArray(value) &&
    Object.hasOwn(value, "worker") &&
    Object.hasOwn(value, "browser") &&
    JSON.stringify(value.worker) !== JSON.stringify(value.browser)
  )
    return true;
  return Object.values(value).some(differingPair);
}

/**
 * Whether the "worker" condition can change the file the page gets from an exports map. Either flags it: an object
 * anywhere in the map whose "worker" and "browser" entries differ, whichever condition leads to it (a page's require
 * gets the browser one, and the worker one with the worker condition); or an entry (each subpath, keys starting with
 * ".", or the whole map when its keys are conditions) that resolves to another file with the worker entries first than
 * without them, which covers the two conditions at different depths.
 */
export function workerConditionChanges(exports) {
  if (typeof exports !== "object" || exports === null) return false;
  if (differingPair(exports)) return true;
  const subpaths =
    !Array.isArray(exports) && Object.keys(exports).some((key) => key.startsWith("."))
      ? Object.values(exports)
      : [exports];
  return subpaths.some((entry) => exportTarget(entry, true) !== exportTarget(entry, false));
}

/**
 * Problems with the page's chunks: each package one of their modules comes from whose exports map the "worker"
 * condition resolves to another file (workerConditionChanges), read from its package.json under `projectRoot`. Worker
 * chunks are not judged: the condition is there for them.
 */
export async function workerConditionProblems(list, projectRoot) {
  const folders = new Set(
    list.chunks
      .filter((chunk) => chunk.worker !== true)
      .flatMap((chunk) => chunk.modules.map((id) => packageFolder(id.split("?")[0])))
      .filter((folder) => folder !== undefined),
  );
  const problems = [];
  for (const folder of [...folders].sort((a, b) => Number(a > b) - Number(a < b))) {
    const text = await readText(path.join(projectRoot, folder, "package.json"));
    let manifest;
    try {
      manifest = text === undefined ? undefined : JSON.parse(text);
    } catch {
      manifest = undefined;
    }
    if (workerConditionChanges(manifest?.exports))
      problems.push(
        `The page bundles ${folder}, whose exports give the "worker" condition another file: the page would load its worker file.`,
      );
  }
  return problems;
}

/**
 * Problems with dist/index.html. Parsed with scripting off, as jsdom does by default, so elements inside <noscript>
 * are checked too.
 */
export function indexHtmlProblems(html) {
  const { document } = new JSDOM(html, { url: PAGE.href }).window;
  const problems = [];
  for (const script of document.querySelectorAll("script")) {
    const src = script.getAttribute("src");
    // A script with a src runs that file; its own text is ignored.
    if (src === null) {
      if (script.textContent.trim() !== "") problems.push("dist/index.html has an inline script.");
    } else if (isOtherOrigin(src, document.baseURI)) {
      problems.push("dist/index.html loads a script from another origin.");
    }
  }
  for (const link of document.querySelectorAll("link[href]")) {
    // Link types are case-insensitive for the browser; jsdom's relList compares them as written.
    const types = [...link.relList].map((type) => type.toLowerCase());
    const font = types.includes("preload") && link.getAttribute("as")?.toLowerCase() === "font";
    const loads = types.includes("stylesheet")
      ? "stylesheet"
      : types.includes("modulepreload")
        ? "script"
        : font
          ? "font"
          : undefined;
    if (loads !== undefined && isOtherOrigin(link.getAttribute("href"), document.baseURI))
      problems.push(`dist/index.html loads a ${loads} from another origin.`);
  }
  if (!loadsThemeInitFirst(document))
    problems.push(
      "dist/index.html does not load /theme-init.js as a classic script in <head> before its module scripts, so the first paint is not in the stored theme.",
    );
  return problems;
}

/**
 * Whether <head> loads the page's own /theme-init.js as a blocking classic script (no module type, async, defer or
 * nomodule, which a browser that runs modules skips) before any module script, so it applies the theme before the app's
 * code and the first paint.
 */
function loadsThemeInitFirst(document) {
  for (const script of document.head.querySelectorAll("script[src]")) {
    const type = script.getAttribute("type")?.trim().toLowerCase() ?? "";
    if (type === "module") return false;
    const url = URL.parse(script.getAttribute("src"), document.baseURI);
    const classic = type === "" || type === "text/javascript";
    if (classic && url?.origin === PAGE.origin && url.pathname === "/theme-init.js")
      return !["async", "defer", "nomodule"].some((attribute) => script.hasAttribute(attribute));
  }
  return false;
}

/** Problems with dist/__runner/index.html, the page that runs dynamic scripts. */
export function runnerPageProblems(html) {
  const { document } = new JSDOM(html).window;
  const problems = [];
  if (!document.head.firstElementChild?.matches('meta[charset="utf-8" i]'))
    problems.push("dist/__runner/index.html does not declare UTF-8 first in its <head>.");
  const scripts = [...document.scripts].map((script) => script.outerHTML);
  if (scripts.join() !== '<script src="/__runner/bootstrap.js"></script>')
    problems.push("dist/__runner/index.html does not load exactly one script, /__runner/bootstrap.js.");
  return problems;
}

/** Problems with a classic script the build writes: it must run as a plain <script> or worker, without modules. */
export function classicScriptProblems(name, text) {
  if (text === undefined) return [`dist/${name} is missing.`];
  const problems = [];
  try {
    // Compiled, never run: an import or export statement is a syntax error in a classic script.
    new Script(text, { filename: name }); // NOSONAR: compiled to check its syntax, never run
  } catch {
    problems.push(`dist/${name} does not compile as a classic script: it holds an import or export statement.`);
  }
  if (/\bimport\s*\(/.test(text)) problems.push(`dist/${name} imports a module with import().`);
  if (WORKERS.has(name) && /addEventListener\(\s*["'`]fetch["'`]|\bonfetch\b/.test(text))
    problems.push(`dist/${name} has a fetch handler, so it could answer page requests from a cache.`);
  return problems;
}

/** Problems with a stylesheet in dist: it imports a stylesheet, or loads a font, from another origin. */
export function stylesheetProblems(name, text) {
  const problems = [];
  for (const [, reference] of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g))
    if (isOtherOrigin(reference, PAGE)) problems.push(`dist/${name} imports a stylesheet from another origin.`);
  for (const [block] of text.matchAll(/@font-face\s*\{[^}]*\}/g))
    for (const [, reference] of block.matchAll(/url\(\s*["']?([^"')\s]+)/g))
      if (isOtherOrigin(reference, PAGE)) problems.push(`dist/${name} loads a font from another origin.`);
  return problems;
}

/**
 * Text of package.json whose presence in a chunk or source map means the file itself was bundled: its description,
 * its repository and two of its own key names. The version alone is meant to be there, in the release's name.
 */
export function packageFingerprints(packageJson) {
  const repository = typeof packageJson.repository === "string" ? packageJson.repository : packageJson.repository?.url;
  return [packageJson.description, repository, '"devDependencies"', '"packageManager"'].filter(
    (text) => typeof text === "string" && text !== "",
  );
}

/** Problems with a chunk or source map: it holds package.json text other than the version. Names the file only. */
export function packageTextProblems(name, text, fingerprints) {
  return fingerprints.some((fingerprint) => text.includes(fingerprint))
    ? [`dist/${name} holds text of package.json other than its version.`]
    : [];
}

/** The headers every response gets, from dist/_headers' rule for /*; the policy's value is the build's. */
const REQUIRED_HEADERS = [
  ["X-Frame-Options", "DENY"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
];

const RUNNER_PAGE = "/__runner/index.html";

/** The runner page's own two headers, in the form parseHeaders gives. */
const RUNNER_PAGE_HEADERS = [
  [
    "content-security-policy",
    "sandbox allow-scripts; frame-ancestors 'self'; script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'none'",
  ],
  ["x-frame-options", "SAMEORIGIN"],
];

/**
 * Netlify's `_headers` format: a line at column 0 is a path pattern, each indented `Name: value` line below it is a
 * header of that pattern, `#` lines are comments. Undefined when a header line has no pattern or no colon.
 */
function parseHeaders(text) {
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const separator = line.indexOf(":");
    const rule = rules.at(-1);
    if (rule === undefined || separator === -1) return undefined;
    rule.headers.push([line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim()]);
  }
  return rules;
}

/** Problems with dist/_headers, the headers Netlify sends with every response. */
export function headersProblems(text) {
  if (text.includes("__APP_CSP__"))
    return ["dist/_headers still holds __APP_CSP__: the build did not fill in the app's policy."];
  const rules = parseHeaders(text);
  if (rules === undefined) return ["dist/_headers is not a headers file."];
  const problems = [];
  const patterns = rules.map((rule) => rule.pattern).join(", ");
  if (patterns !== `/*, ${RUNNER_PAGE}`)
    problems.push(
      `dist/_headers has rules for ${patterns}; expected are one for /* and, after it, one for ${RUNNER_PAGE}.`,
    );
  const headersOf = (pattern) => rules.filter((rule) => rule.pattern === pattern).flatMap((rule) => rule.headers);
  if (JSON.stringify(headersOf(RUNNER_PAGE)) !== JSON.stringify(RUNNER_PAGE_HEADERS))
    problems.push(`dist/_headers does not give ${RUNNER_PAGE} exactly its policy and X-Frame-Options: SAMEORIGIN.`);
  const all = headersOf("/*");
  const values = (name) => all.filter(([header]) => header === name.toLowerCase()).map(([, value]) => value);
  const policies = values("Content-Security-Policy")
    .flatMap((value) => value.split(","))
    .filter((p) => p.trim() !== "");
  if (policies.length !== 1)
    problems.push(`dist/_headers gives /* ${String(policies.length)} Content-Security-Policy policies instead of one.`);
  if (policies.some((policy) => policy.includes("'unsafe-eval'")))
    problems.push("dist/_headers gives /* a Content-Security-Policy that allows 'unsafe-eval'.");
  for (const [name, value] of REQUIRED_HEADERS) {
    if (values(name).length !== 1 || values(name)[0] !== value)
      problems.push(`dist/_headers does not give /* exactly ${name}: ${value}.`);
  }
  return problems;
}

/** The module scripts dist/index.html loads from its own origin, as paths in the dist directory. */
function moduleEntries(html) {
  const { document } = new JSDOM(html, { url: PAGE.href }).window;
  const entries = [];
  for (const script of document.querySelectorAll('script[type="module"][src]')) {
    if (isOtherOrigin(script.getAttribute("src"), document.baseURI)) continue;
    entries.push(decodeURIComponent(new URL(script.getAttribute("src"), document.baseURI).pathname).replace(/^\//, ""));
  }
  return entries;
}

/**
 * Problems that show the list is another build's: a chunk it names that the dist directory lacks, or a module entry
 * dist/index.html loads that it does not name. Not every file of the dist directory is a chunk (classic scripts are
 * not), so files the list leaves out are not judged.
 */
async function staleListProblems(list, distDirectory, html) {
  const problems = [];
  for (const { file } of list.chunks) {
    const exists = await stat(path.join(distDirectory, file)).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!exists)
      problems.push(`${MODULE_IDS_FILE} names dist/${file}, which this build lacks: the list is another build's.`);
  }
  const listed = new Set(list.chunks.map((chunk) => chunk.file));
  for (const entry of html === undefined ? [] : moduleEntries(html)) {
    if (!listed.has(entry))
      problems.push(
        `dist/index.html loads dist/${entry}, which ${MODULE_IDS_FILE} does not name: the list is another build's.`,
      );
  }
  return problems;
}

async function readText(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Every file in the dist directory, as paths relative to it with forward slashes. */
async function distFiles(distDirectory) {
  const entries = await readdir(distDirectory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(distDirectory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

/**
 * The build's problems. `packageFile` is the project's package.json; the packages its modules come from are read from
 * node_modules beside it.
 */
export async function checkBundle(distDirectory, moduleIdsFile, packageFile = DEFAULT_PACKAGE) {
  const isDirectory = await stat(distDirectory).then(
    (info) => info.isDirectory(),
    () => false,
  );
  if (!isDirectory) return { problems: ["dist/ does not exist. Run yarn build first."], chunks: 0, modules: 0 };
  const problems = [];
  let chunks = 0;
  let modules = 0;
  const html = await readText(path.join(distDirectory, "index.html"));

  const listText = await readText(moduleIdsFile);
  if (listText === undefined) {
    problems.push(`${MODULE_IDS_FILE} is missing: the build ran without vite-plugins/moduleIds.ts.`);
  } else {
    let list;
    try {
      list = JSON.parse(listText);
    } catch {
      list = undefined;
    }
    problems.push(...moduleListProblems(list));
    if (isModuleList(list)) {
      chunks = list.chunks.length;
      modules = new Set(list.chunks.flatMap((chunk) => chunk.modules)).size;
      problems.push(...(await staleListProblems(list, distDirectory, html)));
      problems.push(...(await workerConditionProblems(list, path.dirname(packageFile))));
    }
  }

  if (html === undefined) problems.push("dist/index.html is missing.");
  else problems.push(...indexHtmlProblems(html));

  const runnerPage = await readText(path.join(distDirectory, RUNNER_PAGE));
  if (runnerPage === undefined) problems.push(`dist${RUNNER_PAGE} is missing.`);
  else problems.push(...runnerPageProblems(runnerPage));

  const headers = await readText(path.join(distDirectory, "_headers"));
  if (headers === undefined) problems.push("dist/_headers is missing.");
  else problems.push(...headersProblems(headers));

  for (const name of CLASSIC_SCRIPTS)
    problems.push(...classicScriptProblems(name, await readText(path.join(distDirectory, name))));

  const packageText = await readText(packageFile);
  if (packageText === undefined) problems.push("package.json is missing: there is nothing to compare the chunks with.");
  const fingerprints = packageText === undefined ? [] : packageFingerprints(JSON.parse(packageText));
  for (const file of await distFiles(distDirectory)) {
    if (FONT_FILE.test(file)) problems.push(`dist/${file} is a font file: the app loads no font of its own.`);
    if (file.endsWith(".css"))
      problems.push(...stylesheetProblems(file, await readFile(path.join(distDirectory, file), "utf8")));
    if (/\.(?:m?js|map)$/.test(file))
      problems.push(...packageTextProblems(file, await readFile(path.join(distDirectory, file), "utf8"), fingerprints));
  }

  return { problems, chunks, modules };
}

/** What the command checks for its arguments, each one left out taking its default; undefined for more arguments. */
export function commandPaths(args) {
  const [distArgument, listArgument, ...extra] = args;
  if (extra.length > 0) return undefined;
  return {
    distDirectory: distArgument === undefined ? DEFAULT_DIST : path.resolve(distArgument),
    moduleIdsFile: listArgument === undefined ? DEFAULT_MODULE_IDS : path.resolve(listArgument),
  };
}

async function main() {
  const paths = commandPaths(process.argv.slice(2));
  if (paths === undefined) {
    console.error("Usage: node scripts/check-bundle.mjs [distDirectory] [moduleIdsFile]");
    return 1;
  }
  const { problems, chunks, modules } = await checkBundle(paths.distDirectory, paths.moduleIdsFile);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`Bundle check failed: ${String(problems.length)} problem(s).`);
    return 1;
  }
  console.info(
    `Bundle check passed: ${String(chunks)} chunks, ${String(modules)} modules, the module list is this build's, no test module, no inlined worker, no page module of a package whose worker condition picks another file, no inline script, no script, module preload, stylesheet or font from another origin, no font file, the theme script, the runner page's script and both workers classic, no worker fetch handler, the runner page whole and its code in no chunk, no package.json text but the version, the app's policy and DENY for every response and the runner page's own for that page.`,
  );
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
