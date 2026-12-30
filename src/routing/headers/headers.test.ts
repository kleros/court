// @vitest-environment node
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  headerValues,
  KEY_PARTS,
  KEYED_ENV,
  parseNetlifyHeaders,
  policies,
  RUNNER_PAGE,
  runnerPageValues,
  SAMPLE_PATHS,
} from "../../test/routing/netlifyHeaders.ts";
import { DEFAULT_IPFS_GATEWAY, KLEROSBOARD_URLS } from "../../core/index.ts";
import { KLEROS_FILE_SERVERS } from "../klerosHosts.ts";
import {
  APP_CSP_PLACEHOLDER,
  applyAppCsp,
  buildAppCsp,
  connectSources,
  ENDPOINT_SETTINGS,
  WALLET_CONNECT_SOURCES,
  WALLET_FRAME_SOURCES,
} from "./appCsp.ts";

const read = (path: string) => readFile(new URL(`../../../${path}`, import.meta.url), "utf8");
const HEADERS_TEXT = await read("public/_headers");
const RULES = parseNetlifyHeaders(HEADERS_TEXT);
const ENV_SOURCE = await read("src/env.ts");

/** Settings src/env.ts reads that are no endpoint: the project id, contract addresses, deploy blocks, the deploy's name. */
const NOT_ENDPOINTS = [
  "REACT_APP_CONTEXT",
  "REACT_APP_KLEROS_LIQUID_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER",
  "REACT_APP_KLEROS_LIQUID_CHIADO_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_CHIADO_BLOCK_NUMBER",
  "REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_CHIADO_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_SEPOLIA_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_XDAI_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_SEPOLIA_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_SEPOLIA_BLOCK_NUMBER",
  "REACT_APP_KLEROS_LIQUID_XDAI_ADDRESS",
  "REACT_APP_KLEROS_LIQUID_XDAI_BLOCK_NUMBER",
  "REACT_APP_PINAKION_ADDRESS",
  "REACT_APP_PINAKION_CHIADO_ADDRESS",
  "REACT_APP_PINAKION_SEPOLIA_ADDRESS",
  "REACT_APP_PINAKION_XDAI_ADDRESS",
  "REACT_APP_POLICY_REGISTRY_ADDRESS",
  "REACT_APP_POLICY_REGISTRY_CHIADO_ADDRESS",
  "REACT_APP_POLICY_REGISTRY_SEPOLIA_ADDRESS",
  "REACT_APP_POLICY_REGISTRY_XDAI_ADDRESS",
  "REACT_APP_RAW_PINAKION_XDAI_ADDRESS",
  "REACT_APP_UNISWAP_V2_FACTORY_ADDRESS",
  "REACT_APP_UNISWAP_V2_ROUTER_02_ADDRESS",
  "REACT_APP_WALLETCONNECT_PROJECT_ID",
];

/** RPCs src/env.ts reads for dynamic scripts and evidence displays alone, in frames the app's policy does not cover. */
const SCRIPT_RPC_SETTINGS = [
  "REACT_APP_WEB3_FALLBACK_ARBITRUMSEPOLIA_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_BASE_SEPOLIA_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_OPTIMISMSEPOLIA_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_UNICHAINSEPOLIA_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_ZKSYNCSEPOLIA_HTTPS_URL",
];

/**
 * The wallet stack's fixed endpoints, written out so removing one fails: AppKit's API and remote configuration, its
 * RPC, its analytics events and WalletConnect's relay; and the frame of WalletConnect's verify server.
 */
const WALLET_CONNECT_ROLES = [
  "https://api.web3modal.org",
  "https://rpc.walletconnect.org",
  "https://pulse.walletconnect.org",
  "wss://relay.walletconnect.org",
];
const WALLET_FRAME_ROLES = ["https://verify.walletconnect.org"];

/** Every setting name a source mentions, however it reads the setting. */
const settingNames = (source: string) => [...new Set(source.match(/\bREACT_APP_[A-Z0-9_]+/g) ?? [])];

const APP_HEADERS = [
  ["Content-Security-Policy", APP_CSP_PLACEHOLDER],
  ["X-Frame-Options", "DENY"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["Cross-Origin-Opener-Policy", "same-origin-allow-popups"],
];

const RUNNER_PAGE_HEADERS = [
  [
    "Content-Security-Policy",
    "sandbox allow-scripts; frame-ancestors 'self'; script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'none'",
  ],
  ["X-Frame-Options", "SAMEORIGIN"],
] as const;

/** The message the policy build fails with; the test fails if it does not throw. */
function failureOf(env: Record<string, string>): string {
  try {
    buildAppCsp(env);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("The policy was built.");
}

describe("public/_headers", () => {
  it("is one rule for every path with the policy placeholder and the four fixed headers, then the runner page's", () => {
    expect(RULES).toEqual([
      { pattern: "/*", headers: APP_HEADERS },
      { pattern: RUNNER_PAGE, headers: RUNNER_PAGE_HEADERS },
    ]);
    expect(HEADERS_TEXT).not.toMatch(/Report-Only/i);
  });

  describe("built", () => {
    const built = parseNetlifyHeaders(applyAppCsp(HEADERS_TEXT, buildAppCsp(KEYED_ENV)));
    for (const path of SAMPLE_PATHS) {
      it(`gives ${path} exactly one enforced policy, framing refused, with the four fixed headers`, () => {
        const [policy = ""] = policies(built, path);
        expect(policies(built, path)).toHaveLength(1);
        expect(policy).toBe(buildAppCsp(KEYED_ENV));
        expect(policy).toContain("frame-ancestors 'none'");
        expect(policy).not.toContain("'unsafe-eval'");
        expect(headerValues(built, path, "X-Frame-Options")).toEqual(["DENY"]);
        expect(headerValues(built, path, "X-Content-Type-Options")).toEqual(["nosniff"]);
        expect(headerValues(built, path, "Referrer-Policy")).toEqual(["strict-origin-when-cross-origin"]);
        expect(headerValues(built, path, "Cross-Origin-Opener-Policy")).toEqual(["same-origin-allow-popups"]);
        expect(headerValues(built, path, "Content-Security-Policy-Report-Only")).toEqual([]);
      });
    }

    it("gives the runner page its own policy and framing header, and the other three of every path", () => {
      for (const [name, value] of RUNNER_PAGE_HEADERS) {
        expect(runnerPageValues(built, name), name).toEqual([value]);
        expect(() => headerValues(built, RUNNER_PAGE, name), name).toThrow("Two rules set");
      }
      expect(headerValues(built, RUNNER_PAGE, "X-Content-Type-Options")).toEqual(["nosniff"]);
      expect(headerValues(built, RUNNER_PAGE, "Referrer-Policy")).toEqual(["strict-origin-when-cross-origin"]);
      expect(headerValues(built, RUNNER_PAGE, "Cross-Origin-Opener-Policy")).toEqual(["same-origin-allow-popups"]);
    });
  });
});

describe("the app's policy", () => {
  it("is the strict policy with the generated sources", () => {
    expect(buildAppCsp(KEYED_ENV)).toBe(
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' https: data: blob:",
        "font-src 'self'",
        `connect-src 'self' ${connectSources(KEYED_ENV).join(" ")}`,
        `frame-src 'self' ${DEFAULT_IPFS_GATEWAY} ${WALLET_FRAME_ROLES.join(" ")}`,
        "frame-ancestors 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
      ].join("; "),
    );
  });

  it("connect-src holds the origins of the configured endpoints only, without any key, and the wallet's", () => {
    const sources = connectSources(KEYED_ENV);
    expect(sources).toEqual(
      expect.arrayContaining([
        "https://rpc-1.example",
        "https://rpc-100.example:8545",
        "https://subgraph.example",
        "https://atlas.example",
        ...WALLET_CONNECT_ROLES,
      ]),
    );
    for (const source of sources) {
      expect(source).toMatch(/^(?:https|wss):\/\/[^/?#@*]+$/);
      for (const part of KEY_PARTS) expect(source).not.toContain(part);
    }
    expect(new Set(sources).size).toBe(sources.length);
  });

  it("without any setting holds Kleros' file servers, klerosboard and the wallet's origins", () => {
    const core = [...KLEROS_FILE_SERVERS, ...Object.values(KLEROSBOARD_URLS)].map((url) => new URL(url).origin);
    expect(connectSources({})).toEqual(
      [...new Set([...core, ...WALLET_CONNECT_ROLES])].sort((a, b) => a.localeCompare(b)),
    );
  });

  it("lists every file server the link policy checks, core's file server among them, from the one shared list", () => {
    // Two different servers, each an origin: core's first, then the older one policies link to.
    expect(KLEROS_FILE_SERVERS).toHaveLength(2);
    expect(KLEROS_FILE_SERVERS[0]).toBe(DEFAULT_IPFS_GATEWAY);
    expect(new Set(KLEROS_FILE_SERVERS.map((server) => new URL(server).host)).size).toBe(2);
    for (const server of KLEROS_FILE_SERVERS) expect(server).toBe(new URL(server).origin);
    // connect-src's file-server entries are exactly that list: what is left once klerosboard's and the wallet's are out.
    const others = new Set([
      ...Object.values(KLEROSBOARD_URLS).map((url) => new URL(url).origin),
      ...WALLET_CONNECT_SOURCES,
    ]);
    expect(connectSources({}).filter((source) => !others.has(source))).toEqual(
      [...KLEROS_FILE_SERVERS].sort((a, b) => a.localeCompare(b)),
    );
  });

  it("allows each of the wallet stack's fixed endpoints, and no other", () => {
    expect(WALLET_CONNECT_SOURCES).toEqual(WALLET_CONNECT_ROLES);
    expect(WALLET_FRAME_SOURCES).toEqual(WALLET_FRAME_ROLES);
  });

  it("frame-src is never https: alone", () => {
    expect(buildAppCsp({})).not.toMatch(/frame-src[^;]* https:(?:;| )/);
  });

  for (const name of ENDPOINT_SETTINGS) {
    describe(name, () => {
      const origin = `https://${name.toLowerCase().replaceAll("_", "-")}.example`;
      it("set with a user and password: its origin, and only that, is added", () => {
        // Word-character keys and a number as the last path segment: the value also has the form of a Sentry DSN.
        const value = `https://KEY6:KEY5@${origin.slice(8)}/path/KEY-9/42?q=KEY-8#KEY-7`;
        expect(connectSources({ [name]: value })).toEqual(
          [...connectSources({}), origin].sort((a, b) => a.localeCompare(b)),
        );
        expect(buildAppCsp({ [name]: value })).not.toMatch(/KEY|@/);
      });

      for (const [kind, value] of [
        ["missing", undefined],
        ["blank", "  "],
      ] as const) {
        it(`${kind}: nothing is added`, () => {
          expect(connectSources(value === undefined ? {} : { [name]: value })).toEqual(connectSources({}));
        });
      }

      for (const [kind, value] of [
        ["plain http", "http://host.example/KEY-1"],
        ["plain ws", "ws://host.example/KEY-1"],
        ["another scheme", "ftp://host.example/KEY-1"],
        ["a wildcard host", "https://*.example/KEY-1"],
        ["not a URL", "KEY-1 host.example"],
        ["a host with a semicolon, which would end the directive", "https://a;img-src.host.example/KEY-1"],
        ["a host with a comma, which would start another policy", "https://a,b.host.example/KEY-1"],
        ["a host with a quote", "https://a'b.host.example/KEY-1"],
        ["a host with an encoded semicolon", "https://a%3Bb.host.example/KEY-1"],
      ] as const) {
        it(`${kind}: fails the build naming the setting, never its value`, () => {
          const message = failureOf({ [name]: value });
          expect(message).toContain(name);
          expect(message).not.toContain("KEY-1");
          expect(message).not.toContain("host.example");
        });
      }
    });
  }

  describe("REACT_APP_SENTRY_ENDPOINT", () => {
    const name = "REACT_APP_SENTRY_ENDPOINT";

    it("set to a DSN: the origin the SDK sends reports to is added, its public key nowhere", () => {
      const sources = connectSources({ [name]: "https://KEY0010@o1.ingest.sentry.invalid/4242" });
      expect(sources).toEqual(
        [...connectSources({}), "https://o1.ingest.sentry.invalid"].sort((a, b) => a.localeCompare(b)),
      );
      expect(buildAppCsp({ [name]: "https://KEY0010@o1.ingest.sentry.invalid/4242" })).not.toMatch(/KEY|@/);
    });

    it("set to a DSN under a path: only its origin is added", () => {
      expect(connectSources({ [name]: "https://KEY0010@sentry.invalid/KEY-0011/4242" })).toContain(
        "https://sentry.invalid",
      );
    });

    for (const [kind, value] of [
      ["an https URL without a public key", "https://sentry.invalid/KEY-0012/4242"],
      ["a public key the SDK's pattern rejects", "https://KEY-0012@sentry.invalid/4242"],
      ["a secret the SDK's pattern rejects", "https://KEY0012:KEY-0013@sentry.invalid/4242"],
      ["an https URL whose last segment is no project number", "https://KEY0012@sentry.invalid/KEY-0013"],
      ["a project number followed by letters", "https://KEY0012@sentry.invalid/4242KEY"],
      ["an https URL with no path", "https://KEY0012@sentry.invalid"],
      ["a DSN over plain http", "http://KEY0012@sentry.invalid/4242"],
      // A browser's URL parser reads each of these as a DSN; the SDK, which parses the text as written, rejects it or
      // reads another project number.
      ["one slash after the scheme", "https:/KEY0012@sentry.invalid/4242"],
      ["no slash after the scheme", "https:KEY0012@sentry.invalid/4242"],
      ["backslashes after the scheme", "https:\\\\KEY0012@sentry.invalid/4242"],
      ["a backslash before the project number", "https://KEY0012@sentry.invalid\\4242"],
      ["a tab inside the project number", "https://KEY0012@sentry.invalid/42\t42"],
    ] as const) {
      it(`${kind}: fails the build naming the setting, before any source is made, never its value`, () => {
        const message = failureOf({ [name]: value });
        expect(message).toBe(`${name} is not a Sentry DSN of the form https://<public key>@<host>/<project number>.`);
        expect(message).not.toContain("KEY");
        expect(message).not.toContain("sentry.invalid");
      });
    }
  });

  it("a user part, path, query or fragment never reaches the policy", () => {
    const policy = buildAppCsp(KEYED_ENV);
    for (const part of KEY_PARTS) expect(policy).not.toContain(part);
    expect(policy).not.toContain("@");
  });
});

describe("applyAppCsp", () => {
  it("refuses headers without the placeholder", () => {
    expect(() => applyAppCsp("/*\n  X-Frame-Options: DENY\n", "default-src 'self'")).toThrow("placeholder");
  });

  it("refuses a policy that is not one header value, or holds the placeholder", () => {
    expect(() => applyAppCsp(HEADERS_TEXT, "default-src 'self'\n/evil\n  X: y")).toThrow("not a single header value");
    expect(() => applyAppCsp(HEADERS_TEXT, `default-src ${APP_CSP_PLACEHOLDER}`)).toThrow("not a single header value");
  });

  it("writes a $ in the policy as it is", () => {
    expect(applyAppCsp(`/*\n  Content-Security-Policy: ${APP_CSP_PLACEHOLDER}\n`, "img-src $& $1")).toContain(
      "img-src $& $1",
    );
  });
});

describe("the endpoint settings and src/env.ts", () => {
  const read = settingNames(ENV_SOURCE);

  it("finds a setting however a source reads it", () => {
    const source = [
      "import.meta.env.REACT_APP_DOT_URL;",
      'import.meta.env["REACT_APP_BRACKET_URL"];',
      "const { REACT_APP_DESTRUCTURED_URL } = import.meta.env;",
    ].join("\n");
    expect(settingNames(source)).toEqual(["REACT_APP_DOT_URL", "REACT_APP_BRACKET_URL", "REACT_APP_DESTRUCTURED_URL"]);
  });

  it("every setting read by src/env.ts is classified as an app endpoint, a frame RPC or a non-endpoint", () => {
    const known = [...ENDPOINT_SETTINGS, ...SCRIPT_RPC_SETTINGS, ...NOT_ENDPOINTS];
    for (const name of read) expect(known, name).toContain(name);
  });

  it("an RPC for scripts and displays is one src/env.ts reads, and changes nothing in the app's policy", () => {
    for (const name of SCRIPT_RPC_SETTINGS) {
      expect(read, name).toContain(name);
      expect(buildAppCsp({ [name]: "https://script-rpc.example" }), name).toBe(buildAppCsp({}));
    }
  });

  it("every endpoint setting is one src/env.ts reads", () => {
    for (const name of ENDPOINT_SETTINGS) expect(read, name).toContain(name);
  });
});

describe("netlify.toml", () => {
  it("keeps the snapshots CORS header, the single-page fallback and the legacy redirect, as they are and in order", async () => {
    const toml = await read("netlify.toml");
    const rules = toml.slice(toml.indexOf("[[headers]]"));
    expect(rules).toBe(
      [
        "[[headers]]",
        '  for = "/snapshots.json"',
        "  [headers.values]",
        '    Access-Control-Allow-Origin = "*"',
        "",
        "[[redirects]]",
        '  from = "/*"',
        '  to = "/index.html"',
        "  status = 200",
        "",
        "[[redirects]]",
        '  from = "https://kleros-court.netlify.com/*"',
        '  to = "https://court.kleros.io/:splat"',
        "  status = 301",
        "  force = true",
        "",
      ].join("\n"),
    );
  });
});
