import { afterEach, describe, expect, it, vi } from "vitest";
import { KLEROSBOARD_URLS } from "./core/config.ts";

// Every name src/env.ts reads is stubbed with a dummy value, so nothing from a real .env reaches this test.
const names = {
  REACT_APP_WALLETCONNECT_PROJECT_ID: "project",
  REACT_APP_WEB3_FALLBACK_HTTPS_URL: "rpc-1",
  REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL: "rpc-100",
  REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL: "rpc-11155111",
  REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL: "rpc-10200",
  REACT_APP_WEB3_FALLBACK_UNICHAIN_HTTPS_URL: "rpc-130",
  REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL: "rpc-137",
  REACT_APP_WEB3_FALLBACK_BASE_HTTPS_URL: "rpc-8453",
  REACT_APP_KLEROS_LIQUID_ADDRESS: "kl-1",
  REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER: "1001",
  REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_ADDRESS: "ev-1",
  REACT_APP_PINAKION_ADDRESS: "pnk-1",
  REACT_APP_POLICY_REGISTRY_ADDRESS: "pr-1",
  REACT_APP_UNISWAP_V2_ROUTER_02_ADDRESS: "router-1",
  REACT_APP_UNISWAP_V2_FACTORY_ADDRESS: "factory-1",
  REACT_APP_KLEROS_LIQUID_XDAI_ADDRESS: "kl-100",
  REACT_APP_KLEROS_LIQUID_XDAI_BLOCK_NUMBER: "1002",
  REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_XDAI_ADDRESS: "ev-100",
  REACT_APP_PINAKION_XDAI_ADDRESS: "pnk-100",
  REACT_APP_POLICY_REGISTRY_XDAI_ADDRESS: "pr-100",
  REACT_APP_RAW_PINAKION_XDAI_ADDRESS: "xpnk-100",
  REACT_APP_KLEROS_LIQUID_CHIADO_ADDRESS: "kl-10200",
  REACT_APP_KLEROS_LIQUID_CHIADO_BLOCK_NUMBER: "1003",
  REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_CHIADO_ADDRESS: "ev-10200",
  REACT_APP_PINAKION_CHIADO_ADDRESS: "pnk-10200",
  REACT_APP_POLICY_REGISTRY_CHIADO_ADDRESS: "pr-10200",
  REACT_APP_KLEROS_LIQUID_SEPOLIA_ADDRESS: "kl-11155111",
  REACT_APP_KLEROS_LIQUID_SEPOLIA_BLOCK_NUMBER: "1004",
  REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_SEPOLIA_ADDRESS: "ev-11155111",
  REACT_APP_PINAKION_SEPOLIA_ADDRESS: "pnk-11155111",
  REACT_APP_POLICY_REGISTRY_SEPOLIA_ADDRESS: "pr-11155111",
  REACT_APP_SUBGRAPH_MAINNET_DISPLAY: "subgraph-1",
  REACT_APP_SUBGRAPH_GNOSIS_DISPLAY: "subgraph-100",
  REACT_APP_SUBGRAPH_CHIADO_DISPLAY: "subgraph-10200",
  REACT_APP_SUBGRAPH_SEPOLIA_DISPLAY: "subgraph-11155111",
  REACT_APP_METAEVIDENCE_URL: "metaevidence",
  REACT_APP_JUSTIFICATIONS_URL: "justifications",
  REACT_APP_ATLAS_URI: "atlas",
};

async function loadEnv(overrides: Partial<Record<keyof typeof names, string>> = {}) {
  for (const [name, value] of Object.entries({ ...names, ...overrides })) vi.stubEnv(name, value);
  vi.resetModules();
  return import("./env.ts");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("courtConfig", () => {
  it("maps master's env names to each chain's read RPC and contracts, with master's IPFS gateway", async () => {
    const { courtConfig } = await loadEnv();
    expect(courtConfig.rpcUrls).toEqual({
      1: "rpc-1",
      100: "rpc-100",
      130: "rpc-130",
      137: "rpc-137",
      8453: "rpc-8453",
      10200: "rpc-10200",
      11155111: "rpc-11155111",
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

  it("reads a deploy block as master does, so text that is not a number reaches the scan as NaN", async () => {
    const { courtConfig } = await loadEnv({ REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER: "1,001" });
    expect(courtConfig.klerosLiquidBlockNumbers?.[1]).toBeNaN();
  });
});
