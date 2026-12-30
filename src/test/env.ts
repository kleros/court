import { vi } from "vitest";

/**
 * A made-up value for every name src/env.ts reads: the project id is a fake, every RPC is on the reserved .invalid
 * domain and Sentry's DSN is blank, so nothing from a real .env reaches a test and nothing a test builds can reach a
 * network.
 */
export const TEST_ENV = {
  REACT_APP_WALLETCONNECT_PROJECT_ID: "test-project-id",
  // Blank: no test starts Sentry unless it sets a DSN itself.
  REACT_APP_SENTRY_ENDPOINT: "",
  REACT_APP_CONTEXT: "test-context",
  REACT_APP_WEB3_FALLBACK_HTTPS_URL: "https://rpc-1.invalid",
  REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL: "https://rpc-100.invalid",
  REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL: "https://rpc-11155111.invalid",
  REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL: "https://rpc-10200.invalid",
  REACT_APP_WEB3_FALLBACK_BSC_TESTNET_HTTPS_URL: "https://rpc-97.invalid",
  REACT_APP_WEB3_FALLBACK_UNICHAIN_HTTPS_URL: "https://rpc-130.invalid",
  REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL: "https://rpc-137.invalid",
  REACT_APP_WEB3_FALLBACK_BASE_HTTPS_URL: "https://rpc-8453.invalid",
  REACT_APP_WEB3_FALLBACK_ZKSYNCSEPOLIA_HTTPS_URL: "https://rpc-300.invalid",
  REACT_APP_WEB3_FALLBACK_UNICHAINSEPOLIA_HTTPS_URL: "https://rpc-1301.invalid",
  REACT_APP_WEB3_FALLBACK_BASE_SEPOLIA_HTTPS_URL: "https://rpc-84532.invalid",
  REACT_APP_WEB3_FALLBACK_ARBITRUMSEPOLIA_HTTPS_URL: "https://rpc-421614.invalid",
  REACT_APP_WEB3_FALLBACK_OPTIMISMSEPOLIA_HTTPS_URL: "https://rpc-11155420.invalid",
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
} as const;

export type TestEnvName = keyof typeof TEST_ENV;

/**
 * Stubs every name of TEST_ENV, with `overrides` on top. src/env.ts reads them when it is first imported, so a test that
 * needs other values calls this, then vi.resetModules(), then imports the modules under test.
 */
export function stubTestEnv(overrides: Partial<Record<TestEnvName, string>> = {}): void {
  for (const [name, value] of Object.entries({ ...TEST_ENV, ...overrides })) vi.stubEnv(name, value);
}
