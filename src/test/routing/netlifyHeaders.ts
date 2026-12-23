interface HeaderRule {
  readonly pattern: string;
  readonly headers: readonly (readonly [name: string, value: string])[];
}

/**
 * Parses Netlify's `_headers` format: a line starting at column 0 is a path pattern, each indented `Name: value` line
 * below it is a header of that pattern, and `#` lines are comments.
 */
export function parseNetlifyHeaders(text: string): readonly HeaderRule[] {
  const rules: { pattern: string; headers: (readonly [string, string])[] }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const current = rules.at(-1);
    const separator = line.indexOf(":");
    if (current === undefined || separator === -1) throw new Error(`Unexpected line in the headers file: ${line}`);
    current.headers.push([line.slice(0, separator).trim(), line.slice(separator + 1).trim()]);
  }
  return rules;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** Whether a Netlify pattern matches `path`: `:placeholder` is one segment, a trailing `*` is the rest of the path. */
function matchesPattern(pattern: string, path: string): boolean {
  const source = pattern
    .split("/")
    .map((segment) => {
      if (segment === "*") return ".*";
      if (segment.startsWith(":")) return "[^/]+";
      return escapeRegExp(segment);
    })
    .join("/");
  return new RegExp(`^${source}$`).test(path);
}

/** The values of header `name` (case-insensitive) in each rule that matches `path` and sets it, in file order. */
function valuesByRule(rules: readonly HeaderRule[], path: string, name: string): readonly (readonly string[])[] {
  const wanted = name.toLowerCase();
  return rules
    .filter((rule) => matchesPattern(rule.pattern, path))
    .map((rule) => rule.headers.filter(([header]) => header.toLowerCase() === wanted).map(([, value]) => value))
    .filter((values) => values.length > 0);
}

/** Every value of header `name` for `path`. Throws when two rules set it: Netlify does not say what it sends then. */
export function headerValues(rules: readonly HeaderRule[], path: string, name: string): readonly string[] {
  const [values = [], ...others] = valuesByRule(rules, path, name);
  if (others.length > 0) throw new Error(`Two rules set ${name} for ${path}.`);
  return values;
}

/**
 * The values of header `name` for the runner page, whose own rule, the last one, is meant to win over the rule for every
 * path. An assumption: only the headers of a deploy show whether Netlify applies it so.
 */
export function runnerPageValues(rules: readonly HeaderRule[], name: string): readonly string[] {
  return valuesByRule(rules, RUNNER_PAGE, name).at(-1) ?? [];
}

/** The policies a browser enforces for `path`: Netlify joins a rule's equal names with commas, which separate policies. */
export function policies(rules: readonly HeaderRule[], path: string): readonly string[] {
  return headerValues(rules, path, "Content-Security-Policy")
    .join(",")
    .split(",")
    .map((policy) => policy.trim())
    .filter((policy) => policy !== "");
}

/** The one path with a rule of its own. */
export const RUNNER_PAGE = "/__runner/index.html";

/**
 * The response paths checked for the app's headers: every route, the files the build publishes, and unknown paths, those
 * beside the runner page included.
 */
export const SAMPLE_PATHS = [
  "/",
  "/index.html",
  "/1",
  "/1/",
  "/100/courts",
  "/1/cases/5",
  "/10200/convert-pnk",
  "/11155111/tokens",
  "/a/b/c",
  "/137/courts",
  "/%31%30%30/courts",
  "/__runner/bootstrap.js",
  "/__runner/",
  "/__runner/x",
  "/assets/x.js",
  "/manifest.json",
  "/snapshots.json",
  "/favicon.ico",
] as const;

/** Endpoint settings with keys in their path, query, fragment and user part, as a deploy's carry; reserved names only. */
export const KEYED_ENV = {
  REACT_APP_WEB3_FALLBACK_HTTPS_URL: "https://rpc-1.example/v3/KEY-0001",
  REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL: "https://rpc-100.example:8545/rpc/KEY-0002?token=KEY-0003#KEY-0004",
  REACT_APP_SUBGRAPH_GNOSIS_DISPLAY: "https://subgraph.example/api/KEY-0005/subgraphs/id/x",
  REACT_APP_ATLAS_URI: "https://KEY-0006:KEY-0007@atlas.example/graphql",
} as const;

/** Parts of KEYED_ENV that only a path, query, fragment or user part carries. */
export const KEY_PARTS = ["KEY-", "token=", "/v3/", "/graphql"] as const;
