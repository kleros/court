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

/** Every value of header `name` (case-insensitive) that the rules matching `path` add, in file order. */
export function headerValues(rules: readonly HeaderRule[], path: string, name: string): readonly string[] {
  const wanted = name.toLowerCase();
  return rules
    .filter((rule) => matchesPattern(rule.pattern, path))
    .flatMap((rule) => rule.headers.filter(([header]) => header.toLowerCase() === wanted).map(([, value]) => value));
}

/**
 * The policies a browser enforces for `path`: Netlify joins the values of every matching rule with commas, and a comma
 * separates policies in one header.
 */
export function policies(rules: readonly HeaderRule[], path: string): readonly string[] {
  return headerValues(rules, path, "Content-Security-Policy")
    .join(",")
    .split(",")
    .map((policy) => policy.trim())
    .filter((policy) => policy !== "");
}

/** The response paths the headers are checked for: every route, the files the build publishes, and unknown paths. */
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
  "/__runner/index.html",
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
