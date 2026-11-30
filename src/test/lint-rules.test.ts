// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Each fixture is linted as if it sat at the given path, because the rules depend on where a file lives; the fixture
// folder itself is outside `eslint .`, so `yarn lint` never sees the failing ones.
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./lint-fixtures/", import.meta.url));
const eslint = new ESLint({ cwd: ROOT });

/** The rule id of every message ESLint reports for `text` linted at `at` (a parse error shows as its text). */
async function reportedFor(text: string, at: string): Promise<string[]> {
  const results = await eslint.lintText(text, { filePath: path.join(ROOT, at) });
  return results.flatMap((result) => result.messages.map((message) => message.ruleId ?? message.message));
}

const fixtureText = (fixture: string) => readFileSync(path.join(FIXTURES, fixture), "utf8");
const reported = (fixture: string, at: string) => reportedFor(fixtureText(fixture), at);

/** The relative module paths a fixture imports or re-exports, statically or through import(). */
function relativeSources(text: string): string[] {
  return [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)].map((match) => match[1] ?? "");
}

interface RuleCase {
  readonly name: string;
  readonly fixture: string;
  /** The rule of each break in the failing fixture, in line order (import() is caught by no-restricted-syntax). */
  readonly reports: readonly string[];
  /** A shipped file the rule applies to. */
  readonly at: string;
  /** Shipped files where the rule is lifted or does not apply. */
  readonly allowedAt: readonly string[];
  /** The rule also holds in tests and test support (default: they may break it). */
  readonly alsoInTests?: boolean;
}

const CASES: readonly RuleCase[] = [
  {
    name: "outside src/core, core is imported only through src/core/index.ts",
    fixture: "core-barrel",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: ["src/core/dispute.ts"],
  },
  {
    name: "shipped code never imports src/test or src/core/testing",
    fixture: "test-code",
    reports: ["no-restricted-imports", "no-restricted-imports", "no-restricted-syntax"],
    at: "src/core/rules/vote.ts",
    allowedAt: [],
  },
  {
    name: "only src/wallet imports @reown packages",
    fixture: "reown",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: ["src/wallet/setup.ts", "src/wallet/adapter.ts"],
  },
  {
    name: "only src/shell/sentry.ts imports @sentry/browser",
    fixture: "sentry",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/shell/boot.ts",
    allowedAt: ["src/shell/sentry.ts"],
  },
  {
    name: "shipped code uses no wagmi read hook or read action",
    fixture: "wagmi-reads",
    reports: ["no-restricted-imports", "no-restricted-imports", "no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: [],
  },
  {
    name: "outside src/core, shipped code holds no address literal",
    fixture: "address-literal",
    reports: ["no-restricted-syntax", "no-restricted-syntax"],
    at: "src/pages/tokens/Tokens.tsx",
    allowedAt: ["src/core/chains.ts"],
  },
  {
    name: "outside src/wallet, the wallet layer is imported only through src/wallet/index.ts",
    fixture: "wallet-index",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: [],
  },
  {
    name: "outside src/data, the data layer is imported only through src/data/index.ts",
    fixture: "data-index",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: [],
  },
  {
    name: "src/wallet imports only core, src/env.ts, React, wagmi, wagmi/actions and @reown packages",
    fixture: "wallet-imports",
    reports: ["no-restricted-imports", "no-restricted-imports", "no-restricted-imports", "no-restricted-syntax"],
    at: "src/wallet/connect/Connect.ts",
    allowedAt: ["src/pages/case/Votes.tsx"],
  },
  {
    name: "src/data imports only core, the wallet layer, the runner, src/env.ts, React and TanStack Query",
    fixture: "data-imports",
    reports: ["no-restricted-imports", "no-restricted-imports", "no-restricted-imports", "no-restricted-syntax"],
    at: "src/data/sends/stake.ts",
    allowedAt: ["src/pages/case/Votes.tsx"],
  },
  {
    name: "src/core uses no React, wagmi, Reown, TanStack, UI library, browser global or import.meta",
    fixture: "core-libraries",
    reports: [
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-syntax",
      "no-restricted-globals",
      "no-restricted-globals",
      "no-restricted-globals",
      "no-restricted-syntax",
    ],
    at: "src/core/rules/vote.ts",
    allowedAt: ["src/pages/case/Votes.tsx"],
  },
  {
    name: "only src/env.ts reads import.meta.env",
    fixture: "import-meta-env",
    reports: ["no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: ["src/env.ts"],
  },
  {
    name: "shipped code runs no code from text",
    fixture: "eval",
    reports: ["no-eval", "no-new-func", "no-implied-eval"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: [],
  },
  {
    name: "src/routing imports only core, the wallet layer, ui, src/env.ts, React and react-router",
    fixture: "routing-imports",
    reports: ["no-restricted-imports", "no-restricted-imports", "no-restricted-imports", "no-restricted-syntax"],
    at: "src/routing/headers/appCsp.ts",
    allowedAt: ["src/pages/case/Votes.tsx"],
  },
  {
    name: "src/ui imports only core, safe-content, React, react-aria-components and the UI library",
    fixture: "ui-imports",
    // react-router is reported twice: by the ui row and by the rule that keeps react-router to its own folders.
    reports: [
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-syntax",
      "no-restricted-imports",
    ],
    at: "src/ui/SwitchButtons/SwitchButtons.tsx",
    allowedAt: ["src/pages/case/Votes.tsx"],
  },
  {
    name: "src/shell imports only core, ui, safe-content, routing, the wallet and data layers, atlas, widgets, src/env.ts, React and react-router",
    fixture: "shell-imports",
    reports: [
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-imports",
      "no-restricted-syntax",
      "no-restricted-imports",
    ],
    at: "src/shell/frame/Header.tsx",
    allowedAt: ["src/pages/case/Votes.tsx"],
  },
  {
    name: "only src/ui imports react-aria-components",
    fixture: "react-aria",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: ["src/ui/HeaderPopover.tsx", "src/ui/HeaderPopover/HeaderPopover.tsx"],
  },
  {
    name: "react-router only in routing, the shell, atlas, widgets, the pages, AppRoutes.tsx and App.tsx",
    fixture: "react-router",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/format.ts",
    allowedAt: [
      "src/routing/AppRouting.tsx",
      "src/shell/boot.ts",
      "src/atlas/EmailPopover.tsx",
      "src/widgets/CaseCard.tsx",
      "src/pages/case/Votes.tsx",
      "src/AppRoutes.tsx",
      "src/App.tsx",
    ],
  },
  {
    name: "shipped code never reloads the page, but for the root fallback's Reload button",
    fixture: "reload",
    reports: ["no-restricted-syntax", "no-restricted-syntax", "no-restricted-syntax", "no-restricted-syntax"],
    at: "src/routing/AppRouting.tsx",
    allowedAt: ["src/shell/RootErrorBoundary.tsx"],
  },
  {
    name: "no value is typed any",
    fixture: "explicit-any",
    reports: ["@typescript-eslint/no-explicit-any"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: [],
    alsoInTests: true,
  },
];

describe("lint rules of the import table", () => {
  for (const { name, fixture, reports, at, allowedAt, alsoInTests = false } of CASES) {
    describe(name, () => {
      it(`reports each break in ${fixture}.fail.ts`, async () => {
        expect(await reported(`${fixture}.fail.ts`, at)).toEqual(reports);
      });

      it(`accepts ${fixture}.pass.ts`, async () => {
        expect(await reported(`${fixture}.pass.ts`, at)).toEqual([]);
      });

      it(`resolves every relative import of ${fixture}.fail.ts and ${fixture}.pass.ts to a file under src from ${at}`, () => {
        for (const file of [`${fixture}.fail.ts`, `${fixture}.pass.ts`]) {
          for (const source of relativeSources(fixtureText(file))) {
            const target = path.resolve(ROOT, path.dirname(at), source);
            expect(`${source} -> ${path.relative(ROOT, target)}`).toMatch(/ -> src\//);
            expect(existsSync(target), `${file}: ${source}`).toBe(true);
          }
        }
      });

      for (const allowed of allowedAt) {
        it(`accepts ${fixture}.fail.ts in ${allowed}`, async () => {
          expect(await reported(`${fixture}.fail.ts`, allowed)).toEqual([]);
        });
      }

      it(`${alsoInTests ? "reports" : "accepts"} ${fixture}.fail.ts in a test file and in test support`, async () => {
        const test = at.replace(/\.(tsx?)$/, ".test.$1");
        const expected = alsoInTests ? reports : [];
        expect(await reported(`${fixture}.fail.ts`, test)).toEqual(expected);
        expect(await reported(`${fixture}.fail.ts`, "src/test/wallet/doubles.ts")).toEqual(expected);
        expect(await reported(`${fixture}.fail.ts`, "src/core/testing/vote-fixture.ts")).toEqual(expected);
      });
    });
  }

  it("judges core and test-support imports written from the project root as the relative ones", async () => {
    const at = "src/pages/case/Votes.tsx";
    expect(await reportedFor('export { words } from "/src/core/ipfs.ts";\n', at)).toEqual(["no-restricted-imports"]);
    expect(await reportedFor('export const load = () => import("/src/core/ipfs.ts");\n', at)).toEqual([
      "no-restricted-syntax",
    ]);
    expect(await reportedFor('import "/src/test/setup.ts";\n', at)).toEqual(["no-restricted-imports"]);
    expect(
      await reportedFor('export { words } from "/src/core/testing/rpc-fixture.ts";\n', "src/core/rules/vote.ts"),
    ).toEqual(["no-restricted-imports"]);
    expect(await reportedFor('export { words } from "/src/core/index.ts";\n', at)).toEqual([]);
  });

  it("applies the wallet and data rows to the files directly in those directories", async () => {
    expect(await reportedFor('export { createServices } from "../data/index.ts";\n', "src/wallet/adapter.ts")).toEqual([
      "no-restricted-imports",
    ]);
    expect(
      await reportedFor(
        'export { readClient } from "../core/index.ts";\nexport { env } from "../env.ts";\n',
        "src/wallet/adapter.ts",
      ),
    ).toEqual([]);
    expect(await reportedFor('export { App } from "../App.tsx";\n', "src/data/services.ts")).toEqual([
      "no-restricted-imports",
    ]);
    expect(
      await reportedFor('export { createCoreWallet } from "../wallet/index.ts";\n', "src/data/services.ts"),
    ).toEqual([]);
  });

  it("applies the ui row to the files directly in src/ui, safe-content and the library's own paths included", async () => {
    const at = "src/ui/index.ts";
    for (const line of [
      'export { Button } from "@kleros/ui-components-library";',
      'export { Spinner } from "@kleros/ui-components-library/kit";',
      'export { chainName } from "../core/index.ts";',
      'export { SafeText } from "../safe-content/index.ts";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toEqual([]);
    for (const line of [
      'export { env } from "../env.ts";',
      'export { createServices } from "../data/index.ts";',
      'export { createRoot } from "react-dom/client";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toEqual(["no-restricted-imports"]);
  });

  it("lets a file in a folder below src/wallet or src/data import its own directory through ../, and judges what leaves it", async () => {
    const at = { wallet: "src/wallet/connect/Connect.ts", data: "src/data/sends/stake.ts" };
    expect(await reportedFor('export { createCoreWallet } from "../adapter.ts";\n', at.wallet)).toEqual([]);
    expect(await reportedFor('export { createServices } from "../services.ts";\n', at.data)).toEqual([]);
    expect(await reportedFor('export const load = () => import("../services.ts");\n', at.data)).toEqual([]);
    expect(
      await reportedFor('export { createServices } from "../../services.ts";\n', "src/data/sends/votes/commit.ts"),
    ).toEqual([]);
    expect(await reportedFor('export { readClient } from "../../core/index.ts";\n', at.data)).toEqual([]);
    expect(await reportedFor('export { App } from "../../App.tsx";\n', at.data)).toEqual(["no-restricted-imports"]);
    expect(await reportedFor('export const load = () => import("../../App.tsx");\n', at.data)).toEqual([
      "no-restricted-syntax",
    ]);
    expect(await reportedFor('export { env } from "../../../env.ts";\n', at.wallet)).toEqual(["no-restricted-imports"]);
    // Deeper than the rows reach: held to the directory's own row, which reports more.
    expect(
      await reportedFor('export { createServices } from "../../../services.ts";\n', "src/data/sends/votes/a/commit.ts"),
    ).toEqual(["no-restricted-imports"]);
  });

  it("keeps every other rule in the folders below src/wallet and src/data", async () => {
    for (const at of [
      "src/wallet/connect/Connect.ts",
      "src/wallet/connect/votes/Connect.ts",
      "src/data/sends/stake.ts",
      "src/data/sends/votes/commit.ts",
    ]) {
      const up = "../".repeat(at.split("/").length - 2);
      // The core barrel and test-code rules, and the directory's row, each report these.
      expect(await reportedFor(`export { castVote } from "${up}core/vote.ts";\n`, at)).toEqual([
        "no-restricted-imports",
        "no-restricted-imports",
      ]);
      expect(await reportedFor(`export { TEST_ENV } from "${up}test/env.ts";\n`, at)).toEqual([
        "no-restricted-imports",
        "no-restricted-imports",
      ]);
      expect(await reported("address-literal.fail.ts", at)).toEqual(["no-restricted-syntax", "no-restricted-syntax"]);
      expect(await reported("import-meta-env.fail.ts", at)).toEqual(["no-restricted-syntax"]);
    }
    for (const at of ["src/wallet/connect/Connect.ts", "src/wallet/connect/votes/Connect.ts"]) {
      expect(await reportedFor('export { readContract } from "wagmi/actions";\n', at)).toEqual([
        "no-restricted-imports",
      ]);
      expect(await reportedFor('export { getAccount } from "wagmi/actions";\n', at)).toEqual([]);
    }
  });

  it("holds src/env.ts to the core barrel and src/wallet to wagmi's non-read actions too", async () => {
    expect(await reported("core-barrel.fail.ts", "src/env.ts")).toEqual([
      "no-restricted-imports",
      "no-restricted-syntax",
    ]);
    expect(await reportedFor('export { readContract } from "wagmi/actions";\n', "src/wallet/adapter.ts")).toEqual([
      "no-restricted-imports",
    ]);
  });

  // Inline: a fixture file's paths, written from src/, would not resolve for the type check where fixtures live.
  it("holds src/AppRoutes.tsx to routing, ui, the shell, the pages, React and react-router", async () => {
    const at = "src/AppRoutes.tsx";
    const allowed = [
      'export { createAppRoutes } from "./routing/index.ts";',
      'export { boot } from "./shell/boot.ts";',
      'export { Courts } from "./pages/courts/Courts.tsx";',
      'export { useState } from "react";',
      'export { Link } from "react-router";',
    ];
    for (const line of allowed) expect(await reportedFor(`${line}\n`, at), line).toEqual([]);
    for (const line of [
      'export { chainName } from "./core/index.ts";',
      'export { useWallet } from "./wallet/index.ts";',
      'export { createServices } from "./data/index.ts";',
      'export { paths } from "./routing/paths.ts";',
      'export { useAccount } from "wagmi";',
      'export { chainName } from "/src/core/index.ts";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toContain("no-restricted-imports");
    expect(await reportedFor('export const load = () => import("./core/index.ts");\n', at)).toEqual([
      "no-restricted-syntax",
    ]);
    // The same lines elsewhere in src are not held to this row.
    expect(await reportedFor('export { createServices } from "./data/index.ts";\n', "src/main.tsx")).toEqual([]);
  });

  it("holds every other file of src/shell to the no-reload rule, and the root fallback to the shell row", async () => {
    const reloads = ["no-restricted-syntax", "no-restricted-syntax", "no-restricted-syntax", "no-restricted-syntax"];
    expect(await reported("reload.fail.ts", "src/shell/Header.tsx")).toEqual(reloads);
    expect(await reported("reload.fail.ts", "src/shell/frame/Frame.tsx")).toEqual(reloads);
    expect(await reportedFor('export { useAccount } from "wagmi";\n', "src/shell/RootErrorBoundary.tsx")).toEqual([
      "no-restricted-imports",
    ]);
  });

  it("reports react-aria-components in src/routing, by its row and by the rule that keeps it to src/ui", async () => {
    expect(
      await reportedFor('export { Popover } from "react-aria-components";\n', "src/routing/AppRouting.tsx"),
    ).toEqual(["no-restricted-imports", "no-restricted-imports"]);
  });

  // Inline, as the AppRoutes.tsx row: a fixture file's paths, written from src/, would not resolve where fixtures live.
  it("holds src/App.tsx to the data and wallet layers, the shell, AppRoutes.tsx, React and react-router", async () => {
    const at = "src/App.tsx";
    for (const line of [
      'export { createQueryClient } from "./data/index.ts";',
      'export { readOnlyWallet } from "./wallet/index.ts";',
      'export { boot } from "./shell/boot.ts";',
      'export { AppRoutes } from "./AppRoutes.tsx";',
      'export { StrictMode } from "react";',
      'export { BrowserRouter } from "react-router";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toEqual([]);
    for (const line of [
      'export { WagmiProvider } from "wagmi";',
      'export { QueryClientProvider } from "@tanstack/react-query";',
      'export { chainName } from "./core/index.ts";',
      'export { paths } from "./routing/index.ts";',
      'export { env } from "./env.ts";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toContain("no-restricted-imports");
  });

  it("holds src/main.tsx to App.tsx, the shell, the data and wallet layers, the settings, the stylesheets, React and React DOM", async () => {
    const at = "src/main.tsx";
    for (const line of [
      'export { App } from "./App.tsx";',
      'export { boot } from "./shell/boot.ts";',
      'export { createWallet } from "./wallet/index.ts";',
      'export { browserStorage } from "./data/index.ts";',
      'export { env } from "./env.ts";',
      'import "@kleros/ui-components-library/style.css";',
      'import "./index.css";',
      'export { StrictMode } from "react";',
      'export { createRoot } from "react-dom/client";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toEqual([]);
    for (const line of [
      'export { useAccount } from "wagmi";',
      'export { QueryClient } from "@tanstack/react-query";',
      'export { paths } from "./routing/index.ts";',
      'export { AppRoutes } from "./AppRoutes.tsx";',
      'import "@kleros/ui-components-library/theme.css";',
    ])
      expect(await reportedFor(`${line}\n`, at), line).toContain("no-restricted-imports");
  });

  it("uses every fixture file", () => {
    const named = CASES.flatMap(({ fixture }) => [`${fixture}.fail.ts`, `${fixture}.pass.ts`]).sort();
    expect(readdirSync(FIXTURES).sort()).toEqual(named);
  });
});
