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
  /** Shipped files where the rule is lifted. */
  readonly allowedAt: readonly string[];
}

const CASES: readonly RuleCase[] = [
  {
    name: "outside src/core, core is imported only through src/core/index.ts",
    fixture: "core-barrel",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/pages/case/Votes.tsx",
    allowedAt: ["src/core/dispute.ts", "src/env.ts"],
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
    at: "src/shell/Header.tsx",
    allowedAt: ["src/wallet.ts", "src/wallet/setup.ts", "src/wallet/adapter.ts"],
  },
  {
    name: "only src/shell/sentry.ts imports @sentry/browser",
    fixture: "sentry",
    reports: ["no-restricted-imports", "no-restricted-syntax"],
    at: "src/shell/boot.ts",
    allowedAt: ["src/shell/sentry.ts"],
  },
  {
    name: "wagmi read hooks and read actions are used only in src/wallet/adapter*",
    fixture: "wagmi-reads",
    reports: ["no-restricted-imports", "no-restricted-imports", "no-restricted-imports", "no-restricted-syntax"],
    at: "src/wallet/setup.ts",
    allowedAt: ["src/wallet/adapter.ts", "src/wallet/adapterReads.ts"],
  },
  {
    name: "outside src/core, shipped code holds no address literal",
    fixture: "address-literal",
    reports: ["no-restricted-syntax", "no-restricted-syntax"],
    at: "src/pages/tokens/Tokens.tsx",
    allowedAt: ["src/core/chains.ts"],
  },
];

describe("lint rules of the import table", () => {
  for (const { name, fixture, reports, at, allowedAt } of CASES) {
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

      it(`accepts ${fixture}.fail.ts in a test file and in test support`, async () => {
        const test = at.replace(/\.(tsx?)$/, ".test.$1");
        expect(await reported(`${fixture}.fail.ts`, test)).toEqual([]);
        expect(await reported(`${fixture}.fail.ts`, "src/test/wallet/doubles.ts")).toEqual([]);
        expect(await reported(`${fixture}.fail.ts`, "src/core/testing/vote-fixture.ts")).toEqual([]);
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

  it("uses every fixture file", () => {
    const named = CASES.flatMap(({ fixture }) => [`${fixture}.fail.ts`, `${fixture}.pass.ts`]).sort();
    expect(readdirSync(FIXTURES).sort()).toEqual(named);
  });
});
