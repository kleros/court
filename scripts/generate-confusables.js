#!/usr/bin/env node
/**
 * Writes src/core/unicode-confusables.ts, the table core/look-alike.ts maps characters with (UTS #39 skeletons), from
 * Unicode's confusables.txt version 18.0.0 and only from that exact file:
 *
 *   node scripts/generate-confusables.js --source <confusables.txt> --license <license.txt>
 *
 * --source: confusables.txt of Unicode 18.0.0 (SOURCE_URL below); its SHA-256 must be SOURCE_SHA256.
 * --license: the Unicode License v3 text (LICENSE_URL below); its SHA-256 must be LICENSE_SHA256. The licence asks
 *   that its copyright and permission notice appear with all copies of the data, so the generated module carries it.
 * Any other file is refused and nothing is written. The output is the same bytes on every run (entries ordered by
 * code point, no dates or paths of this machine), ASCII data only (code points in hex), laid out as prettier would
 * lay it out. Plain Node, no dependency.
 */
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE_VERSION = "18.0.0";
const SOURCE_URL = "https://www.unicode.org/Public/18.0.0/security/confusables.txt";
const SOURCE_SHA256 = "6ed3ee967c9dfdf6677d563c9985182fbc50a2efb7d6059cd57b2e2ce18f5b92";
const LICENSE_URL = "https://www.unicode.org/license.txt";
const LICENSE_SHA256 = "e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96";
const OUTPUT = path.join(__dirname, "..", "src", "core", "unicode-confusables.ts");
const SCRIPT = "scripts/generate-confusables.js";

/** Characters of one data string: 120 (prettier's printWidth) minus indent, quotes and comma, with room to spare. */
const LINE_DATA = 110;

/** A data line: source ; prototype code points ; MA # comment (the file's only mapping type since Unicode 8). */
const ENTRY = /^([0-9A-F]{4,6}) ;\t([0-9A-F]{4,6}(?: [0-9A-F]{4,6})*) ;\tMA\t#/;

function fail(message) {
  process.stderr.write(`generate-confusables: ${message}\n`);
  process.exit(1);
}

function argument(name) {
  const args = process.argv.slice(2);
  const index = args.indexOf(`--${name}`);
  const value = index === -1 ? undefined : args[index + 1];
  if (value === undefined || value.startsWith("--")) fail(`--${name} <path> is required`);
  return value;
}

function readPinned(file, sha256, what) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    fail(`cannot read the ${what}: ${error.message}`);
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) fail(`the ${what} has SHA-256 ${actual}, expected ${sha256}: refused, nothing written`);
  return bytes.toString("utf8");
}

const hex = (codePoint) => codePoint.toString(16).toUpperCase().padStart(4, "0");

function parse(text) {
  const lines = text.split("\n");
  const header = [];
  let index = 0;
  while (index < lines.length && lines[index].startsWith("#")) header.push(lines[index++]);
  if (!header.includes(`# Version: ${SOURCE_VERSION}`))
    fail(`the source header does not name version ${SOURCE_VERSION}`);
  const entries = new Map();
  let total;
  for (; index < lines.length; index++) {
    const line = lines[index];
    if (line === "") continue;
    const stated = /^# total: ([0-9]+)$/.exec(line);
    if (stated) {
      total = Number(stated[1]);
      continue;
    }
    if (line.startsWith("#")) continue;
    const match = ENTRY.exec(line);
    if (!match) fail(`line ${index + 1} is not a mapping: ${JSON.stringify(line.slice(0, 40))}`);
    const source = Number.parseInt(match[1], 16);
    if (entries.has(source)) fail(`line ${index + 1} maps ${match[1]} a second time`);
    entries.set(
      source,
      match[2].split(" ").map((point) => Number.parseInt(point, 16)),
    );
  }
  if (total === undefined || total !== entries.size) fail(`${entries.size} mappings, the file states ${total}`);
  return { header, entries };
}

/** The entries as "<source>:<prototype> <prototype>..." joined by ";", cut into strings of at most LINE_DATA. */
function dataLines(entries) {
  const lines = [];
  let current = "";
  for (const source of [...entries.keys()].sort((a, b) => a - b)) {
    const entry = `${hex(source)}:${entries.get(source).map(hex).join(" ")}`;
    if (current !== "" && current.length + 1 + entry.length > LINE_DATA) {
      lines.push(current);
      current = "";
    }
    current = current === "" ? entry : `${current};${entry}`;
  }
  if (current !== "") lines.push(current);
  return lines;
}

/**
 * The module: a few lines for readers; a comment block holding the source file's header and the licence verbatim;
 * the same text as CONFUSABLES_NOTICE, which core/look-alike.ts requires with the data, so a minified build (which
 * drops comments) still carries the notice with every copy of the data; then the data.
 */
function moduleText(header, entries, license) {
  const licenseLines = license.replace(/\n$/, "").split("\n");
  const notice = [...header, "", ...licenseLines];
  if (notice.some((line) => line.includes("*/") || /[`\\]|\$\{/.test(line)))
    fail("the source header or the licence holds */, a backtick, a backslash or ${");
  return [
    `// Generated by ${SCRIPT} from Unicode's confusables.txt; do not edit by hand. Regenerate with`,
    `//   node ${SCRIPT} --source <confusables.txt> --license <license.txt>`,
    `// Source: confusables.txt, Unicode ${SOURCE_VERSION} (UTS #39 security data), ${SOURCE_URL}`,
    `// Source SHA-256: ${SOURCE_SHA256}`,
    "// Data: one entry per mapped character, `<source>:<prototype> <prototype> ...` in hex code points, entries joined",
    "// by `;`, ordered by source code point.",
    `// Below: the source file's header, then the Unicode License v3 (${LICENSE_URL}), both verbatim; the licence`,
    "// covers the data in this file. CONFUSABLES_NOTICE holds the same text for built copies of the data.",
    "/*!",
    ...notice,
    "*/",
    "",
    "export const CONFUSABLES_NOTICE = `" + notice.join("\n") + "\n`;",
    "",
    "export const CONFUSABLES_SOURCE = {",
    `  version: "${SOURCE_VERSION}",`,
    `  sha256: "${SOURCE_SHA256}",`,
    `  url: "${SOURCE_URL}",`,
    `  entries: ${entries.size},`,
    "} as const;",
    "",
    "export const CONFUSABLES: readonly string[] = [",
    ...dataLines(entries).map((line) => `  "${line}",`),
    "];",
    "",
  ].join("\n");
}

const source = readPinned(argument("source"), SOURCE_SHA256, "source");
const license = readPinned(argument("license"), LICENSE_SHA256, "licence");
const { header, entries } = parse(source);
const text = moduleText(header, entries, license);
fs.writeFileSync(OUTPUT, text);
const digest = createHash("sha256").update(text).digest("hex");
process.stdout.write(`wrote ${path.relative(process.cwd(), OUTPUT)}: ${entries.size} mappings, sha256 ${digest}\n`);
