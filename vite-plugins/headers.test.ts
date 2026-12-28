// @vitest-environment node
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAppCsp, ENDPOINT_SETTINGS } from "../src/routing/headers/appCsp.ts";
import { headerValues, parseNetlifyHeaders, policies, SAMPLE_PATHS } from "../src/test/routing/netlifyHeaders.ts";
import { headers } from "./headers.ts";

const PUBLIC_HEADERS = fileURLToPath(new URL("../public/_headers", import.meta.url));
const scratch = await mkdtemp(path.join(tmpdir(), "headers-plugin-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));
let counter = 0;

// Vite's loadEnv lets process variables override env files, and the test setup gives every setting a stand-in value:
// each build here sets or deletes every endpoint setting itself.
beforeEach(() => {
  for (const name of ENDPOINT_SETTINGS) vi.stubEnv(name, undefined);
});

/**
 * Builds a small app from its own root with the real public/_headers and the headers plugin, the settings in `env` in
 * the root's own .env file; returns the built `_headers`, or the build's error message.
 */
async function buildWith(env: Record<string, string>, headersText?: string) {
  counter += 1;
  const root = path.join(scratch, `app-${String(counter)}`);
  await mkdir(path.join(root, "public"), { recursive: true });
  await writeFile(path.join(root, "index.html"), '<!doctype html><script type="module" src="/main.js"></script>');
  await writeFile(path.join(root, "main.js"), 'console.log("main");\n');
  if (headersText === undefined) await copyFile(PUBLIC_HEADERS, path.join(root, "public", "_headers"));
  else await writeFile(path.join(root, "public", "_headers"), headersText);
  await writeFile(
    path.join(root, ".env"),
    Object.entries(env)
      .map(([name, value]) => `${name}=${value}`)
      .join("\n"),
  );
  try {
    await build({ root, configFile: false, envDir: root, logLevel: "silent", plugins: [headers()] });
    return { headers: await readFile(path.join(root, "dist", "_headers"), "utf8") };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const policyOf = (built: { headers?: string }) => /Content-Security-Policy: (.*)/.exec(built.headers ?? "")?.[1];

describe("the headers plugin in a real build", { timeout: 120_000 }, () => {
  it("fills in the policy for the build's settings, from the env file and from the process", async () => {
    vi.stubEnv("REACT_APP_ATLAS_URI", "https://atlas-from-process.example/graphql");
    const built = await buildWith({ REACT_APP_METAEVIDENCE_URL: "https://case-files.example/api" });
    expect(built.error).toBeUndefined();
    expect(policyOf(built)).toBe(
      buildAppCsp({
        REACT_APP_ATLAS_URI: "https://atlas-from-process.example",
        REACT_APP_METAEVIDENCE_URL: "https://case-files.example",
      }),
    );
    expect(built.headers).not.toContain("__APP_CSP__");
    const rules = parseNetlifyHeaders(built.headers ?? "");
    for (const samplePath of SAMPLE_PATHS) {
      const found = policies(rules, samplePath);
      expect(found, samplePath).toEqual([policyOf(built)]);
      expect(found[0]).toContain("frame-ancestors 'none'");
      expect(found[0]).not.toContain("'unsafe-eval'");
      expect(headerValues(rules, samplePath, "X-Frame-Options"), samplePath).toEqual(["DENY"]);
      expect(headerValues(rules, samplePath, "X-Content-Type-Options"), samplePath).toEqual(["nosniff"]);
      expect(headerValues(rules, samplePath, "Referrer-Policy"), samplePath).toEqual([
        "strict-origin-when-cross-origin",
      ]);
      expect(headerValues(rules, samplePath, "Cross-Origin-Opener-Policy"), samplePath).toEqual([
        "same-origin-allow-popups",
      ]);
      expect(headerValues(rules, samplePath, "Content-Security-Policy-Report-Only"), samplePath).toEqual([]);
    }
    // The runner page's rule is published as it is: no setting reaches it.
    const published = parseNetlifyHeaders(await readFile(PUBLIC_HEADERS, "utf8"));
    expect(rules.slice(1)).toEqual(published.slice(1));
  });

  for (const name of ENDPOINT_SETTINGS) {
    describe(name, () => {
      const origin = `https://${name.toLowerCase().replaceAll("_", "-")}.example`;
      const without = buildAppCsp({});

      it("set with a user and password: its origin is in the policy, its user, password and keys nowhere", async () => {
        // Word-character keys and a number as the last path segment: the value also has the form of a Sentry DSN.
        const built = await buildWith({
          [name]: `https://KEY0001:KEY0006@${origin.slice(8)}:8443/v3/KEY-0002/42?k=KEY-0003#KEY-0004`,
        });
        expect(built.error).toBeUndefined();
        expect(policyOf(built)).toContain(` ${origin}:8443`);
        expect(built.headers).not.toContain("KEY");
        expect(built.headers).not.toContain("@");
      });

      it("blank: the policy is the one without it", async () => {
        const built = await buildWith({ [name]: "" });
        expect(policyOf(built)).toBe(without);
      });

      for (const [kind, value] of [
        ["plain http", `http://${origin.slice(8)}/KEY-0005`],
        ["another scheme", `ftp://${origin.slice(8)}/KEY-0005`],
        ["a wildcard host", "https://*.example/KEY-0005"],
        ["not a URL", "KEY-0005 not a url"],
        ["a host with a semicolon", `https://a;${origin.slice(8)}/KEY-0005`],
        ["a host with a comma", `https://a,${origin.slice(8)}/KEY-0005`],
      ] as const) {
        it(`${kind}: the build fails naming it, never its value`, async () => {
          const built = await buildWith({ [name]: value });
          expect(built.headers).toBeUndefined();
          expect(built.error).toContain(name);
          expect(built.error).not.toContain("KEY-");
          expect(built.error).not.toContain(".example");
        });
      }
    });
  }

  describe("REACT_APP_SENTRY_ENDPOINT", () => {
    const name = "REACT_APP_SENTRY_ENDPOINT";
    const ingest = "https://o1.ingest.sentry.invalid";
    const without = buildAppCsp({});

    it("set to a DSN: the ingest origin is in the policy, the public key nowhere", async () => {
      const dsn = "https://KEY0020@o1.ingest.sentry.invalid/4242";
      const built = await buildWith({ [name]: dsn });
      expect(built.error).toBeUndefined();
      expect(policyOf(built)).toBe(buildAppCsp({ [name]: dsn }));
      expect(policyOf(built)).toContain(` ${ingest}`);
      expect(built.headers).not.toContain("KEY");
      expect(built.headers).not.toContain("@");
    });

    it("absent: the policy is the one without it", async () => {
      const built = await buildWith({});
      expect(policyOf(built)).toBe(without);
    });

    for (const [kind, value] of [
      ["not a URL", "KEY-0021 not a url"],
      ["an https URL that is no DSN", "https://sentry.invalid/KEY-0021"],
    ] as const) {
      it(`${kind}: the build fails naming it, never its value`, async () => {
        const built = await buildWith({ [name]: value });
        expect(built.headers).toBeUndefined();
        expect(built.error).toContain(name);
        expect(built.error).not.toContain("KEY-");
        expect(built.error).not.toContain("sentry.invalid");
      });
    }
  });

  it("fails the build when public/_headers has no placeholder", async () => {
    const built = await buildWith({}, "/*\n  X-Frame-Options: DENY\n");
    expect(built.error).toContain("placeholder");
  });

  it("fails the build when public/_headers is missing", async () => {
    counter += 1;
    const root = path.join(scratch, `app-${String(counter)}`);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "index.html"), "<!doctype html><p>no headers</p>");
    await expect(
      build({ root, configFile: false, envDir: root, logLevel: "silent", plugins: [headers()] }),
    ).rejects.toThrow("_headers is missing");
  });

  it("does not run outside a build", () => {
    expect(headers().apply).toBe("build");
  });
});
