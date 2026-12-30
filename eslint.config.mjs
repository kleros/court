import js from "@eslint/js";
import klerosUI from "@kleros/ui-components-library/eslint";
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
const WAGMI_READS_MESSAGE = "Chain reads go through core, never through wagmi's read hooks or actions.";

const ADDRESS = "/^0x[0-9a-fA-F]{40}$/";
const ADDRESS_MESSAGE = "Contract and account addresses come from core, not literals.";

/** Browser globals core runs without: the app passes core what it needs (storage, fetch, location values). */
const CORE_GLOBALS = [
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
  "navigator",
  "self",
  "top",
  "parent",
  "frames",
];

/** A string parsed as HTML, which would run creator HTML: nowhere in shipped code or in the build plugins. */
const INNER_HTML_MESSAGE = "No string is parsed as HTML; React draws every element.";
const INNER_HTML = [
  'JSXAttribute[name.name="dangerouslySetInnerHTML"]',
  'Property[key.name="dangerouslySetInnerHTML"]',
  "MemberExpression[property.name=/^(?:innerHTML|outerHTML|insertAdjacentHTML)$/]",
  "MemberExpression[property.value=/^(?:innerHTML|outerHTML|insertAdjacentHTML)$/]",
  'MemberExpression[object.name="document"][property.name=/^write(?:ln)?$/]',
  'MemberExpression[object.property.name="document"][property.name=/^write(?:ln)?$/]',
].map((selector) => ({ selector, message: INNER_HTML_MESSAGE }));

/** A directory's imports from outside it: only its index. */
function indexOnly(directory) {
  return {
    patterns: [
      {
        regex: String.raw`^\.{0,2}/(?:.*/)?${directory}/(?!index(?:\.ts)?$)`,
        caseSensitive: true,
        message: `Outside src/${directory}, import it through its index, src/${directory}/index.ts.`,
      },
    ],
  };
}

/**
 * What a directory's shipped files may import: the packages `packages` matches, their own directory, and the modules of
 * src `modules` matches (paths from src, e.g. core/index). Import paths are matched as written, not resolved, so a row
 * is built for the files `depth` folders below the directory: a relative path climbing at most `depth` folders stays
 * in the directory, one climbing one more reaches src and is judged by what follows its run of ../, and one climbing
 * further leaves src. A path from the project root is judged by what follows /src/.
 */
function importRow(directory, packages, modules, message, depth) {
  return {
    patterns: [
      { regex: String.raw`^(?![./])(?!${packages})`, caseSensitive: true, message },
      { regex: String.raw`^(?:\./)?(?:\.\./){${depth + 1}}(?!\.\./)(?!${modules})`, caseSensitive: true, message },
      { regex: String.raw`^(?:\./)?(?:\.\./){${depth + 2},}`, caseSensitive: true, message },
      { regex: String.raw`^/src/(?!${modules}|${directory}/)`, caseSensitive: true, message },
    ],
  };
}

/**
 * The import table: each restriction applies to every shipped file except where a scope below lifts it, and a scope
 * can add restrictions of its own. `patterns` cover import and export declarations and, through the selectors built
 * from them, import() expressions with a string source; `paths` cover declarations only; `syntax` entries are
 * no-restricted-syntax selectors. Relative paths and paths from the project root (/src/...) are both matched.
 */
const STAKE_SENDS_MESSAGE =
  "Only src/data starts stake sends: press through its useStakeSend and disable the controls with its useSendLock.";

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
    // import() yields the whole module, so the names it is used for cannot be checked: these modules are imported
    // statically.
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
  importMetaEnv: {
    syntax: [
      {
        selector: 'MemberExpression[object.type="MetaProperty"][property.name="env"]',
        message: "Only src/env.ts reads import.meta.env; other code takes its settings from there.",
      },
    ],
  },
  walletIndex: indexOnly("wallet"),
  dataIndex: indexOnly("data"),
  routingIndex: indexOnly("routing"),
  runnerIndex: indexOnly("runner"),
  reactRouter: {
    patterns: [
      {
        regex: "^react-router(?:/|$)",
        caseSensitive: true,
        message:
          "react-router is used only by src/routing, src/shell, src/atlas, src/widgets, src/pages, AppRoutes.tsx and App.tsx.",
      },
    ],
  },
  // The app never reloads itself: a chain change shows the page on the new chain in place. The one reload is the root
  // fallback's Reload button, pressed by the user after a crash left nothing else working (ROOT_FALLBACK below).
  reload: {
    syntax: [
      {
        selector: 'MemberExpression[property.name="reload"][object.name="location"]',
        message: "The app does not reload the page; routing shows the page on the new chain in place.",
      },
      {
        selector: 'MemberExpression[property.name="reload"][object.property.name="location"]',
        message: "The app does not reload the page; routing shows the page on the new chain in place.",
      },
    ],
  },
  reactAria: {
    patterns: [
      {
        regex: "^react-aria-components(?:/|$)",
        caseSensitive: true,
        message: "Only src/ui imports react-aria-components; other code takes its parts through src/ui/index.ts.",
      },
    ],
  },
  // Creator text is formatted in one place, which shows raw HTML as text and judges every link and picture.
  markdown: {
    patterns: [
      {
        regex: String.raw`^(?:react-markdown|unified|remark-[^/]+|rehype-[^/]+|hast-util-[^/]+|html-url-attributes|unist-util-[^/]+|vfile)(?:/|$)`,
        caseSensitive: true,
        message: "Only src/safe-content formats Markdown; other code shows creator text through its SafeMarkdown.",
      },
    ],
  },
  // An HTML renderer and the library's file viewer would draw creator HTML: nowhere, safe content included.
  rawHtmlRenderers: {
    patterns: [
      {
        regex: "^rehype-raw(?:/|$)",
        caseSensitive: true,
        message: "rehype-raw draws creator HTML; the app shows it as text.",
      },
    ],
    paths: [
      {
        name: "@kleros/ui-components-library",
        importNames: ["FileViewer"],
        message: "FileViewer draws a creator file in the page; the app links to files instead.",
      },
    ],
  },
  // A link or frame written as raw JSX: links and frames of creator content are drawn only in src/safe-content.
  rawAnchor: {
    syntax: [
      {
        selector: 'JSXOpeningElement[name.name="a"] > JSXAttribute[name.name="href"]',
        message:
          "Only src/safe-content draws a raw <a href>; app links are the router's Link, creator links safe content's.",
      },
      {
        selector: 'JSXOpeningElement[name.name="iframe"]',
        message: "Only src/safe-content draws an <iframe>.",
      },
    ],
  },
  innerHtml: { syntax: INNER_HTML },
  // A stake-family send starts only in src/data: its one hook plans from the shown read, sends through a press's own
  // observer and follows the result, and its lock rule disables the controls. Pages and the shell press through them.
  // Names are checked on import and export declarations; import() of the barrels stays allowed (coreBarrel,
  // walletIndex), and yields no name to check.
  stakeSends: {
    patterns: [
      {
        regex: String.raw`(?:^|/)core/index(?:\.ts)?$`,
        importNames: [
          "createStakeSession",
          "planStake",
          "planUnstakeAll",
          "sendStake",
          "sendUnstakeAll",
          "stakeInFlight",
          "watchStakeReceipt",
        ],
        caseSensitive: true,
        message: STAKE_SENDS_MESSAGE,
      },
      {
        regex: String.raw`(?:^|/)wallet/index(?:\.ts)?$`,
        importNames: ["observeSend"],
        caseSensitive: true,
        message: STAKE_SENDS_MESSAGE,
      },
    ],
  },
  // A period is passed and a ruling executed only in src/data, for the same reasons.
  periodSends: {
    patterns: [
      {
        regex: String.raw`(?:^|/)core/index(?:\.ts)?$`,
        importNames: ["planPeriodAction", "sendPeriodAction"],
        caseSensitive: true,
        message:
          "Only src/data passes a period or executes a ruling: press through its usePeriodSend and disable the button with its useSendLock.",
      },
    ],
  },
  // A vote is sent only in src/data, for the same reasons; the one session there holds the lock of every press.
  voteSends: {
    patterns: [
      {
        regex: String.raw`(?:^|/)core/index(?:\.ts)?$`,
        importNames: ["createVoteSession", "recoverCommittedVote", "submitVote"],
        caseSensitive: true,
        message:
          "Only src/data sends votes: press through its useVoteSend and disable the controls with its useVoteLock.",
      },
    ],
  },
};

/** The file of the root error boundary, whose fallback holds the app's one Reload button. */
const ROOT_FALLBACK = "src/shell/RootErrorBoundary.tsx";

/** Added in src/core. */
const CORE_LIBRARIES = {
  patterns: [
    {
      regex: String.raw`^(?:react(?:-dom)?|wagmi)(?:/|$)|^@(?:wagmi|reown|tanstack)/|^@kleros/ui-components-library(?:/|$)`,
      caseSensitive: true,
      message: "Core is plain TypeScript over viem: no React, wagmi, Reown, TanStack or the UI library.",
    },
  ],
  syntax: [
    {
      selector: 'MetaProperty[meta.name="import"]',
      message: "Core reads no import.meta: the app passes its settings in (src/env.ts).",
    },
  ],
};

const walletRow = (depth) =>
  importRow(
    "wallet",
    String.raw`(?:react|wagmi|wagmi/actions)$|@reown/`,
    String.raw`(?:core/index|env)(?:\.ts)?$`,
    "src/wallet imports only core (through its index), src/env.ts, React, wagmi, wagmi/actions and @reown packages.",
    depth,
  );

const dataRow = (depth) =>
  importRow(
    "data",
    String.raw`(?:react|@tanstack/react-query)$`,
    String.raw`(?:(?:core|wallet|runner)/index|env)(?:\.ts)?$`,
    "src/data imports only core, the wallet layer and the runner (each through its index), src/env.ts, React and TanStack Query.",
    depth,
  );

/** Few on purpose: the runner page's script is built from these files, apart from the app and as one small file. */
const runnerRow = (depth) =>
  importRow(
    "runner",
    "$",
    String.raw`core/index(?:\.ts)?$`,
    "src/runner imports only core, through its index, and no package.",
    depth,
  );

const routingRow = (depth) =>
  importRow(
    "routing",
    String.raw`(?:react|react-router)$`,
    String.raw`(?:(?:core|wallet|ui)/index|env)(?:\.ts)?$`,
    "src/routing imports only core, the wallet layer and ui (each through its index), src/env.ts, React and react-router.",
    depth,
  );

const uiRow = (depth) =>
  importRow(
    "ui",
    String.raw`(?:react$|react-aria-components$|@kleros/ui-components-library(?:/|$))`,
    String.raw`(?:core|safe-content)/index(?:\.ts)?$`,
    "src/ui imports only core and safe-content (each through its index), React, react-aria-components and the UI library.",
    depth,
  );

const safeContentRow = (depth) =>
  importRow(
    "safe-content",
    String.raw`(?:react|react/jsx-runtime|react-markdown|unified|remark-parse|remark-rehype|vfile|hast|hast-util-to-jsx-runtime|html-url-attributes|unist-util-visit)$|@kleros/ui-components-library(?:/|$)`,
    String.raw`(?:core/index|env)(?:\.ts)?$`,
    "src/safe-content imports only core (through its index), src/env.ts, React, the UI library, react-markdown and the Markdown parse packages.",
    depth,
  );

const shellRow = (depth) =>
  importRow(
    "shell",
    String.raw`(?:react|react-router|@sentry/browser(?:/.*)?)$`,
    String.raw`(?:(?:core|ui|safe-content|routing|wallet|data|atlas|widgets)/index|env)(?:\.ts)?$`,
    "src/shell imports only core, ui, safe-content, routing, the wallet and data layers, atlas and widgets (each through its index), src/env.ts, React and react-router; the UI library comes through src/ui.",
    depth,
  );

const atlasRow = (depth) =>
  importRow(
    "atlas",
    String.raw`(?:react|react-router)$`,
    String.raw`(?:(?:core|ui|safe-content|wallet|data)/index|env)(?:\.ts)?$`,
    "src/atlas imports only core, ui, safe-content, the wallet and data layers (each through its index), src/env.ts, React and react-router; the UI library comes through src/ui.",
    depth,
  );

const widgetsRow = (depth) =>
  importRow(
    "widgets",
    String.raw`(?:react|react-router)$`,
    String.raw`(?:(?:core|ui|safe-content|data|wallet|routing)/index|env)(?:\.ts)?$`,
    "src/widgets imports only core, ui, safe-content, data, the wallet layer and routing (each through its index), src/env.ts, React and react-router; the UI library comes through src/ui.",
    depth,
  );

/** The folders of src a page may import, each through its index. */
const PAGE_MODULES = String.raw`(?:(?:core|ui|safe-content|data|wallet|routing|widgets)/index|env)(?:\.ts)?$`;
const PAGES_MESSAGE =
  "src/pages imports only core, ui, safe-content, data, the wallet layer, routing and widgets (each through its index), src/env.ts, React and react-router; never another page or the shell.";

/**
 * The import row of a page's files `depth` folders below its own folder (src/pages/<page>/): as importRow, one level
 * deeper, so a path that climbs into src/pages and down again is another page's and always reported.
 */
function pagesRow(depth) {
  return {
    patterns: [
      { regex: String.raw`^(?![./])(?!(?:react|react-router)$)`, caseSensitive: true, message: PAGES_MESSAGE },
      { regex: String.raw`^(?:\./)?(?:\.\./){${depth + 1}}(?!\.\./)`, caseSensitive: true, message: PAGES_MESSAGE },
      {
        regex: String.raw`^(?:\./)?(?:\.\./){${depth + 2}}(?!\.\./)(?!${PAGE_MODULES})`,
        caseSensitive: true,
        message: PAGES_MESSAGE,
      },
      { regex: String.raw`^(?:\./)?(?:\.\./){${depth + 3},}`, caseSensitive: true, message: PAGES_MESSAGE },
      { regex: String.raw`^/src/(?!${PAGE_MODULES})`, caseSensitive: true, message: PAGES_MESSAGE },
    ],
  };
}

/**
 * What a file directly in src may import: the packages `packages` matches and the modules of src `modules` matches
 * (paths from src), written as ./ or /src/ paths; nothing above src.
 */
function srcFileRow(packages, modules, message) {
  return {
    patterns: [
      { regex: String.raw`^(?![./])(?!${packages})`, caseSensitive: true, message },
      { regex: String.raw`^\./(?!${modules})`, caseSensitive: true, message },
      { regex: String.raw`^\.\./`, caseSensitive: true, message },
      { regex: String.raw`^/src/(?!${modules})`, caseSensitive: true, message },
    ],
  };
}

/** AppRoutes.tsx puts the pages under routing: routing, ui, the shell and the pages, React and react-router. */
const APP_ROUTES_ROW = srcFileRow(
  String.raw`(?:react|react-router)$`,
  String.raw`(?:(?:routing|ui)/index(?:\.ts)?$|shell/|pages/)`,
  "src/AppRoutes.tsx imports only routing and ui (through their index), the shell, the pages, React and react-router.",
);

/** App.tsx puts the routes under the providers: the wallet and data layers give theirs, so wagmi and TanStack stay there. */
const APP_ROW = srcFileRow(
  String.raw`(?:react|react-router)$`,
  String.raw`(?:(?:data|wallet)/index(?:\.ts)?$|shell/|AppRoutes\.tsx$)`,
  "src/App.tsx imports only the data and wallet layers (through their index), the shell, AppRoutes.tsx, React and react-router.",
);

/** main.tsx boots the document: the boot's factories, the stylesheets in their order, and the app. */
const MAIN_ROW = srcFileRow(
  String.raw`(?:react|react-dom/client|@kleros/ui-components-library/style\.css)$`,
  String.raw`(?:(?:data|wallet)/index(?:\.ts)?$|shell/|App\.tsx$|env(?:\.ts)?$|index\.css$)`,
  "src/main.tsx imports only App.tsx, the shell, the data and wallet layers (through their index), src/env.ts, the UI library's style.css, index.css, React and React DOM.",
);

/** How many folders below a directory with an import row a file can sit and still get the row of its own depth. */
const NESTING = 2;

/**
 * A directory's scopes, each adding `row` built for the depth of its files: one for every file of the directory, then
 * one for the files exactly each depth from 1 to NESTING below it. A file deeper than NESTING keeps the row of the
 * directory's own files, which reports every import the row of its depth would, and more.
 */
function directoryScopes(directory, lifts, row) {
  return Array.from({ length: NESTING + 1 }, (_, depth) => ({
    files: [depth === 0 ? `src/${directory}/**` : `src/${directory}/${"*/".repeat(depth)}*`],
    lifts,
    adds: [row(depth)],
  }));
}

/** The selector for import() of a source the pattern's regex matches. Selector regexes cannot hold "/", so it is escaped. */
function dynamicImportSyntax({ regex, message }) {
  return { selector: `ImportExpression[source.value=/${regex.replaceAll("/", String.raw`\x2F`)}/]`, message };
}

/**
 * Where a restriction is lifted or added. ESLint gives a file the rule options of the last block that matches it, so
 * each scope lists everything it lifts, the scopes of its parent directories included, and comes after them.
 */
const SCOPES = [
  { files: SHIPPED, lifts: [] },
  {
    files: ["src/core/**"],
    lifts: ["coreBarrel", "addressLiteral", "stakeSends", "periodSends", "voteSends"],
    adds: [CORE_LIBRARIES],
  },
  ...directoryScopes("wallet", ["reown", "walletIndex"], walletRow),
  ...directoryScopes("data", ["dataIndex", "stakeSends", "periodSends", "voteSends"], dataRow),
  ...directoryScopes("runner", ["runnerIndex"], runnerRow),
  ...directoryScopes("routing", ["routingIndex", "reactRouter"], routingRow),
  ...directoryScopes("shell", ["reactRouter"], shellRow),
  ...directoryScopes("atlas", ["reactRouter"], atlasRow),
  ...directoryScopes("widgets", ["reactRouter"], widgetsRow),
  ...directoryScopes("ui", ["reactAria"], uiRow),
  ...directoryScopes("safe-content", ["markdown", "rawAnchor"], safeContentRow),
  { files: ["src/env.ts"], lifts: ["importMetaEnv"] },
  { files: ["src/shell/sentry.ts"], lifts: ["sentry", "reactRouter"], adds: [shellRow(0)] },
  { files: [ROOT_FALLBACK], lifts: ["reload", "reactRouter"], adds: [shellRow(0)] },
  { files: ["src/AppRoutes.tsx"], lifts: ["reactRouter"], adds: [APP_ROUTES_ROW] },
  { files: ["src/App.tsx"], lifts: ["reactRouter"], adds: [APP_ROW] },
  { files: ["src/main.tsx"], lifts: [], adds: [MAIN_ROW] },
  // A page's files: its own folder's row for every file, then the row of each depth below the folder (directoryScopes).
  ...Array.from({ length: NESTING + 1 }, (_, depth) => ({
    files: [depth === 0 ? "src/pages/**" : `src/pages/*/${"*/".repeat(depth)}*`],
    lifts: ["reactRouter"],
    adds: [pagesRow(depth)],
  })),
];

const importTable = SCOPES.map(({ files, lifts, adds = [] }) => {
  const applied = [
    ...Object.entries(RESTRICTIONS)
      .filter(([name]) => !lifts.includes(name))
      .map(([, restriction]) => restriction),
    ...adds,
  ];
  const patterns = applied.flatMap((restriction) => restriction.patterns ?? []);
  const paths = applied.flatMap((restriction) => restriction.paths ?? []);
  // A pattern limited to some names leaves the module's other names free, so it holds no import() (see stakeSends).
  const syntax = [
    ...patterns.filter((pattern) => pattern.importNames === undefined).map(dynamicImportSyntax),
    ...applied.flatMap((restriction) => restriction.syntax ?? []),
  ];
  return {
    files,
    ignores: TEST_CODE,
    rules: {
      "no-restricted-imports": ["error", { paths, patterns }],
      "no-restricted-syntax": ["error", ...syntax],
    },
  };
});

const app = tseslint.config(
  { ignores: ["build-meta", "dist", "public", "src/test/lint-fixtures"] },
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
    files: SHIPPED,
    ignores: TEST_CODE,
    rules: { "no-eval": "error", "no-implied-eval": "error", "no-new-func": "error" },
  },
  // Dynamic scripts arrive as text; the runner page, a frame without an origin, evaluates them here and nowhere else.
  { files: ["src/runner/page/evaluate.ts"], rules: { "no-eval": "off" } },
  {
    files: ["src/core/**"],
    ignores: TEST_CODE,
    rules: {
      "no-restricted-globals": [
        "error",
        ...CORE_GLOBALS.map((name) => ({
          name,
          message: "Core runs without a browser: the app passes it what it needs.",
        })),
      ],
    },
  },
  {
    files: ["scripts/**/*.js"],
    languageOptions: { globals: globals.node, sourceType: "commonjs" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    files: ["scripts/**/*.mjs", "vite-plugins/**/*.ts", "vite.config.mts"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["vite-plugins/**/*.ts"],
    ignores: ["vite-plugins/**/*.test.ts"],
    rules: { "no-restricted-syntax": ["error", ...INNER_HTML] },
  },
);

// The UI library's own lint preset, last, so its rules hold every UI file: all of src but src/core, which holds no UI
// (it runs without a browser, see the core block above).
export default [
  ...app,
  ...klerosUI({ cssEntry: "src/index.css", files: ["src/*.{js,jsx,ts,tsx}", "src/!(core)/**/*.{js,jsx,ts,tsx}"] }),
];
