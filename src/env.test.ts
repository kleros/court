import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KLEROSBOARD_URLS } from "./core/config.ts";
import { stubTestEnv, TEST_ENV, type TestEnvName } from "./test/env.ts";

async function loadEnv(overrides: Partial<Record<TestEnvName, string>> = {}) {
  stubTestEnv(overrides);
  vi.resetModules();
  return import("./env.ts");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("courtConfig", () => {
  it("maps the env names to each chain's read RPC and contracts, with the default IPFS gateway", async () => {
    const { courtConfig } = await loadEnv();
    expect(courtConfig.rpcUrls).toEqual({
      1: TEST_ENV.REACT_APP_WEB3_FALLBACK_HTTPS_URL,
      97: TEST_ENV.REACT_APP_WEB3_FALLBACK_BSC_TESTNET_HTTPS_URL,
      100: TEST_ENV.REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL,
      130: TEST_ENV.REACT_APP_WEB3_FALLBACK_UNICHAIN_HTTPS_URL,
      137: TEST_ENV.REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL,
      300: TEST_ENV.REACT_APP_WEB3_FALLBACK_ZKSYNCSEPOLIA_HTTPS_URL,
      1301: TEST_ENV.REACT_APP_WEB3_FALLBACK_UNICHAINSEPOLIA_HTTPS_URL,
      8453: TEST_ENV.REACT_APP_WEB3_FALLBACK_BASE_HTTPS_URL,
      10200: TEST_ENV.REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL,
      84532: TEST_ENV.REACT_APP_WEB3_FALLBACK_BASE_SEPOLIA_HTTPS_URL,
      421614: TEST_ENV.REACT_APP_WEB3_FALLBACK_ARBITRUMSEPOLIA_HTTPS_URL,
      11155111: TEST_ENV.REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL,
      11155420: TEST_ENV.REACT_APP_WEB3_FALLBACK_OPTIMISMSEPOLIA_HTTPS_URL,
    });
    expect(courtConfig.ipfsGateway).toBe("https://cdn.kleros.link");
    expect(courtConfig.metaEvidenceUrl).toBe("metaevidence");
    expect(courtConfig.justificationsUrl).toBe("justifications");
    expect(courtConfig.atlasUrl).toBe("atlas");
    expect(courtConfig.klerosLiquidBlockNumbers).toEqual({ 1: 1001, 100: 1002, 10200: 1003, 11155111: 1004 });
    expect(courtConfig.klerosboardUrls).toEqual(KLEROSBOARD_URLS);
    expect(courtConfig.displaySubgraphUrls).toEqual({
      1: "subgraph-1",
      100: "subgraph-100",
      10200: "subgraph-10200",
      11155111: "subgraph-11155111",
    });
    expect(courtConfig.contracts).toEqual({
      1: {
        klerosLiquid: "kl-1",
        klerosLiquidExtraViews: "ev-1",
        pinakion: "pnk-1",
        policyRegistry: "pr-1",
        uniswapV2Router02: "router-1",
        uniswapV2Factory: "factory-1",
        merkleRedeem: "0xdbc3088Dfebc3cc6A84B0271DaDe2696DB00Af38",
      },
      100: {
        klerosLiquid: "kl-100",
        klerosLiquidExtraViews: "ev-100",
        pinakion: "pnk-100",
        policyRegistry: "pr-100",
        rawPinakion: "xpnk-100",
        merkleRedeem: "0xf1A9589880DbF393F32A5b2d5a0054Fa10385074",
      },
      10200: {
        klerosLiquid: "kl-10200",
        klerosLiquidExtraViews: "ev-10200",
        pinakion: "pnk-10200",
        policyRegistry: "pr-10200",
      },
      11155111: {
        klerosLiquid: "kl-11155111",
        klerosLiquidExtraViews: "ev-11155111",
        pinakion: "pnk-11155111",
        policyRegistry: "pr-11155111",
      },
    });
  });

  it("leaves a blank setting out, so the read that needs it fails", async () => {
    const { courtConfig } = await loadEnv({
      REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL: "  ",
      REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL: "",
      REACT_APP_PINAKION_ADDRESS: "",
      REACT_APP_UNISWAP_V2_ROUTER_02_ADDRESS: " ",
      REACT_APP_SUBGRAPH_CHIADO_DISPLAY: " ",
      REACT_APP_METAEVIDENCE_URL: "",
      REACT_APP_JUSTIFICATIONS_URL: "   ",
      REACT_APP_ATLAS_URI: " ",
      REACT_APP_KLEROS_LIQUID_XDAI_BLOCK_NUMBER: " ",
    });
    expect(courtConfig.rpcUrls[100]).toBeUndefined();
    expect(courtConfig.rpcUrls[137]).toBeUndefined();
    expect(courtConfig.contracts[1]?.pinakion).toBeUndefined();
    expect(courtConfig.contracts[1]?.uniswapV2Router02).toBeUndefined();
    expect(courtConfig.displaySubgraphUrls?.[10200]).toBeUndefined();
    expect(courtConfig.metaEvidenceUrl).toBeUndefined();
    expect(courtConfig.justificationsUrl).toBeUndefined();
    expect(courtConfig.atlasUrl).toBeUndefined();
    expect(courtConfig.klerosLiquidBlockNumbers?.[100]).toBeUndefined();
  });

  it("reads a deploy block as the number of its text, so text that is not a number reaches the scan as NaN", async () => {
    const { courtConfig } = await loadEnv({ REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER: "1,001" });
    expect(courtConfig.klerosLiquidBlockNumbers?.[1]).toBeNaN();
  });
});

describe("the Sentry settings", () => {
  it("reads the DSN and the deploy's name, and names the release court@ package.json's version", async () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
      version: string;
    };
    const { env } = await loadEnv({
      REACT_APP_SENTRY_ENDPOINT: "https://public-key@sentry.invalid/42",
      REACT_APP_CONTEXT: "deploy-preview",
    });
    expect(env.sentryDsn).toBe("https://public-key@sentry.invalid/42");
    expect(env.sentryEnvironment).toBe("deploy-preview");
    expect(env.sentryRelease).toBe(`court@${version}`);
  });

  it("leaves a blank DSN and deploy name out, so Sentry does not start", async () => {
    const { env } = await loadEnv({ REACT_APP_SENTRY_ENDPOINT: " ", REACT_APP_CONTEXT: "" });
    expect(env.sentryDsn).toBeUndefined();
    expect(env.sentryEnvironment).toBeUndefined();
  });
});
