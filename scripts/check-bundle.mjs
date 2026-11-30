/**
 * Checks a production build. Usage, after `yarn build`: node scripts/check-bundle.mjs [distDirectory]
 * The directory defaults to dist/. Exit code 0 when the build is clean, 1 with one line per problem otherwise.
 *
 * Fails when:
 * - any chunk bundles a module from src/test or src/core/testing (judged by module identity, not by text);
 * - dist/index.html has an inline script, or a script, module preload or stylesheet from another origin.
 * It also fails when dist/ or dist/index.html is missing, or when the module list that vite-plugins/moduleIds.ts writes
 * is missing, unreadable or not a module list, because then there is nothing to check (so a build without the plugin
 * cannot pass).
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const DEFAULT_DIST = fileURLToPath(new URL("../dist", import.meta.url));

/** The same path as MODULE_IDS_FILE in vite-plugins/moduleIds.ts, written out so the script loads without Node's
 * TypeScript support; the real-build test fails if the two differ. */
export const MODULE_IDS_FILE = ".vite/module-ids.json";

const TEST_MODULE = /^src\/(?:test|core\/testing)\//;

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

/** Problems with the parsed module list. */
export function moduleListProblems(list) {
  const where = `dist/${MODULE_IDS_FILE}`;
  const chunks = list?.chunks;
  if (
    !Array.isArray(chunks) ||
    chunks.some((chunk) => typeof chunk?.file !== "string" || !Array.isArray(chunk.modules))
  ) {
    return [`${where} is not a module list.`];
  }
  const problems = [];
  for (const chunk of chunks) {
    for (const module of chunk.modules.filter((id) => TEST_MODULE.test(id))) {
      problems.push(`dist/${chunk.file} bundles the test module ${module}.`);
    }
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
    const loads = types.includes("stylesheet") ? "stylesheet" : types.includes("modulepreload") ? "script" : undefined;
    if (loads !== undefined && isOtherOrigin(link.getAttribute("href"), document.baseURI))
      problems.push(`dist/index.html loads a ${loads} from another origin.`);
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

export async function checkBundle(distDirectory = DEFAULT_DIST) {
  const isDirectory = await stat(distDirectory).then(
    (info) => info.isDirectory(),
    () => false,
  );
  if (!isDirectory) return { problems: ["dist/ does not exist. Run yarn build first."], chunks: 0, modules: 0 };
  const problems = [];
  let chunks = 0;
  let modules = 0;

  const listText = await readText(path.join(distDirectory, MODULE_IDS_FILE));
  if (listText === undefined) {
    problems.push(`dist/${MODULE_IDS_FILE} is missing: the build ran without vite-plugins/moduleIds.ts.`);
  } else {
    let list;
    try {
      list = JSON.parse(listText);
    } catch {
      list = undefined;
    }
    problems.push(...moduleListProblems(list));
    if (Array.isArray(list?.chunks)) {
      chunks = list.chunks.length;
      modules = new Set(list.chunks.flatMap((chunk) => (Array.isArray(chunk?.modules) ? chunk.modules : []))).size;
    }
  }

  const html = await readText(path.join(distDirectory, "index.html"));
  if (html === undefined) problems.push("dist/index.html is missing.");
  else problems.push(...indexHtmlProblems(html));

  return { problems, chunks, modules };
}

async function main() {
  const [argument, ...extra] = process.argv.slice(2);
  if (extra.length > 0) {
    console.error("Usage: node scripts/check-bundle.mjs [distDirectory]");
    return 1;
  }
  const { problems, chunks, modules } = await checkBundle(
    argument === undefined ? DEFAULT_DIST : path.resolve(argument),
  );
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`Bundle check failed: ${String(problems.length)} problem(s).`);
    return 1;
  }
  console.info(
    `Bundle check passed: ${String(chunks)} chunks, ${String(modules)} modules, no test module, no inline script, no script, module preload or stylesheet from another origin.`,
  );
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
