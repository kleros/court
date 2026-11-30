import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Files that ship. Tests and test support may import anything. */
const SHIPPED = ["src/**/*.{ts,tsx}"];
const TEST_CODE = ["src/**/*.test.{ts,tsx}", "src/test/**", "src/core/testing/**"];

const WAGMI_READ_HOOKS = [
  "usePublicClient",
  "useReadContract",
  "useReadContracts",
  "useBalance",
  "useBlockNumber",
  "useClient",
];
const WAGMI_READ_ACTIONS = [
  "getPublicClient",
  "readContract",
  "readContracts",
  "getBalance",
  "getBlockNumber",
  "getClient",
];
const WAGMI_READS_MESSAGE =
  "Chain reads go through core; only the wallet adapter (src/wallet/adapter*) uses wagmi reads.";

const ADDRESS = "/^0x[0-9a-fA-F]{40}$/";
const ADDRESS_MESSAGE = "Contract and account addresses come from core, not literals.";

/**
 * The import table: each restriction applies to every shipped file except where a scope below lifts it. `patterns`
 * cover import and export declarations and, through the selectors built from them, import() expressions with a
 * string source; `paths` cover declarations only; `syntax` entries are no-restricted-syntax selectors. Relative paths
 * and paths from the project root (/src/...) are both matched.
 */
const RESTRICTIONS = {
  coreBarrel: {
    patterns: [
      {
        regex: String.raw`^\.{0,2}/(?:.*/)?core/(?!index(?:\.ts)?$)`,
        caseSensitive: true,
        message: "Outside src/core, import core through its barrel, src/core/index.ts.",
      },
    ],
  },
  testCode: {
    patterns: [
      {
        regex: String.raw`^\.{0,2}/(?:.*/)?(?:test|testing)(?:/|$)`,
        caseSensitive: true,
        message: "src/test and src/core/testing are for tests only.",
      },
    ],
  },
  reown: {
    patterns: [{ regex: "^@reown/", caseSensitive: true, message: "Only src/wallet imports @reown packages." }],
  },
  sentry: {
    patterns: [
      {
        regex: "^@sentry/browser(?:/|$)",
        caseSensitive: true,
        message: "Only src/shell/sentry.ts imports @sentry/browser; other code reports through it.",
      },
    ],
  },
  wagmiReads: {
    paths: [
      { name: "wagmi", importNames: WAGMI_READ_HOOKS, message: WAGMI_READS_MESSAGE },
      ...["wagmi/actions", "@wagmi/core", "@wagmi/core/actions"].map((name) => ({
        name,
        importNames: WAGMI_READ_ACTIONS,
        message: WAGMI_READS_MESSAGE,
      })),
    ],
    // import() yields the whole module, so the names it is used for cannot be checked: outside the adapter these
    // modules are imported statically.
    syntax: [
      {
        selector: String.raw`ImportExpression[source.value=/^(?:wagmi|wagmi\x2Factions|@wagmi\x2Fcore|@wagmi\x2Fcore\x2Factions)$/]`,
        message: WAGMI_READS_MESSAGE,
      },
    ],
  },
  addressLiteral: {
    syntax: [
      { selector: `Literal[value=${ADDRESS}]`, message: ADDRESS_MESSAGE },
      {
        selector: `TemplateLiteral[expressions.length=0] > TemplateElement[value.cooked=${ADDRESS}]`,
        message: ADDRESS_MESSAGE,
      },
    ],
  },
};

/** The selector for import() of a source the pattern's regex matches. Selector regexes cannot hold "/", so it is escaped. */
function dynamicImportSyntax({ regex, message }) {
  return { selector: `ImportExpression[source.value=/${regex.replaceAll("/", String.raw`\x2F`)}/]`, message };
}

/**
 * Where a restriction is lifted. ESLint gives a file the rule options of the last block that matches it, so each scope
 * lists everything it lifts, the scopes of its parent directories included, and comes after them.
 */
const SCOPES = [
  { files: SHIPPED, lifts: [] },
  { files: ["src/core/**"], lifts: ["coreBarrel", "addressLiteral"] },
  // src/env.ts builds the core config from core's own modules.
  { files: ["src/env.ts"], lifts: ["coreBarrel"] },
  { files: ["src/wallet.ts", "src/wallet/**"], lifts: ["reown"] },
  { files: ["src/wallet/adapter*"], lifts: ["reown", "wagmiReads"] },
  { files: ["src/shell/sentry.ts"], lifts: ["sentry"] },
];

const importTable = SCOPES.map(({ files, lifts }) => {
  const applied = Object.entries(RESTRICTIONS)
    .filter(([name]) => !lifts.includes(name))
    .map(([, restriction]) => restriction);
  const patterns = applied.flatMap((restriction) => restriction.patterns ?? []);
  const paths = applied.flatMap((restriction) => restriction.paths ?? []);
  const syntax = [...patterns.map(dynamicImportSyntax), ...applied.flatMap((restriction) => restriction.syntax ?? [])];
  return {
    files,
    ignores: TEST_CODE,
    rules: {
      "no-restricted-imports": ["error", { paths, patterns }],
      "no-restricted-syntax": ["error", ...syntax],
    },
  };
});

export default tseslint.config(
  { ignores: ["build", "dist", "coverage", "node_modules", "public", "src/test/lint-fixtures"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: SHIPPED,
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  ...importTable,
  {
    files: ["scripts/**/*.js"],
    languageOptions: { globals: globals.node, sourceType: "commonjs" },
    // The snapshot scripts are kept as they are on master, where some carry directives for the old lint setup.
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    files: ["scripts/**/*.mjs", "vite-plugins/**/*.ts", "vite.config.mts"],
    languageOptions: { globals: globals.node },
  },
);
