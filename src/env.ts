import { DEFAULT_IPFS_GATEWAY, KLEROSBOARD_URLS, MERKLE_REDEEM_ADDRESSES, type CourtConfig } from "./core/index.ts";

/** A setting from .env, or undefined when it is missing or blank. */
function setting(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** A block number setting as Number of its text (NaN when the text is not a number); undefined when missing or blank. */
function blockNumber(value: string | undefined): number | undefined {
  const text = setting(value);
  return text === undefined ? undefined : Number(text);
}

/** Build-time settings from .env, under the names the deployed site already sets, so a deploy needs no new settings. */
export const env = {
  walletConnectProjectId: setting(import.meta.env.REACT_APP_WALLETCONNECT_PROJECT_ID),
  /** Where errors are reported; without it nothing is. */
  sentryDsn: setting(import.meta.env.REACT_APP_SENTRY_ENDPOINT),
  /** The deploy the reports come from. */
  sentryEnvironment: setting(import.meta.env.REACT_APP_CONTEXT),
  /** The release the reports name: the app's version from package.json, which the build puts in as text. */
  sentryRelease: `court@${__COURT_VERSION__}`,
  rpcUrls: {
    1: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_HTTPS_URL),
    100: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL),
    11155111: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL),
    10200: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL),
    // Reality.eth chains of cross-chain registry proxies, read by the question lookup (core/reality-question.ts).
    97: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_BSC_TESTNET_HTTPS_URL),
    130: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_UNICHAIN_HTTPS_URL),
    137: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL),
    8453: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_BASE_HTTPS_URL),
    // Test networks that case files on Sepolia name. Only their scripts and evidence displays read them, in frames
    // the app's policy does not cover, so the app's policy leaves them out.
    300: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_ZKSYNCSEPOLIA_HTTPS_URL),
    1301: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_UNICHAINSEPOLIA_HTTPS_URL),
    84532: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_BASE_SEPOLIA_HTTPS_URL),
    421614: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_ARBITRUMSEPOLIA_HTTPS_URL),
    11155420: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_OPTIMISMSEPOLIA_HTTPS_URL),
  },
} as const;

/**
 * What core reads with (CourtConfig, core/config.ts). A missing setting is left out here, and only the read that needs
 * it fails. The IPFS gateway, the reward claims' MerkleRedeem addresses and klerosboard's subgraphs are constants, not
 * settings.
 */
export const courtConfig: CourtConfig = {
  rpcUrls: env.rpcUrls,
  ipfsGateway: DEFAULT_IPFS_GATEWAY,
  metaEvidenceUrl: setting(import.meta.env.REACT_APP_METAEVIDENCE_URL),
  justificationsUrl: setting(import.meta.env.REACT_APP_JUSTIFICATIONS_URL),
  atlasUrl: setting(import.meta.env.REACT_APP_ATLAS_URI),
  klerosLiquidBlockNumbers: {
    1: blockNumber(import.meta.env.REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER),
    100: blockNumber(import.meta.env.REACT_APP_KLEROS_LIQUID_XDAI_BLOCK_NUMBER),
    10200: blockNumber(import.meta.env.REACT_APP_KLEROS_LIQUID_CHIADO_BLOCK_NUMBER),
    11155111: blockNumber(import.meta.env.REACT_APP_KLEROS_LIQUID_SEPOLIA_BLOCK_NUMBER),
  },
  klerosboardUrls: KLEROSBOARD_URLS,
  displaySubgraphUrls: {
    1: setting(import.meta.env.REACT_APP_SUBGRAPH_MAINNET_DISPLAY),
    100: setting(import.meta.env.REACT_APP_SUBGRAPH_GNOSIS_DISPLAY),
    10200: setting(import.meta.env.REACT_APP_SUBGRAPH_CHIADO_DISPLAY),
    11155111: setting(import.meta.env.REACT_APP_SUBGRAPH_SEPOLIA_DISPLAY),
  },
  contracts: {
    1: {
      klerosLiquid: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_ADDRESS),
      klerosLiquidExtraViews: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_ADDRESS),
      pinakion: setting(import.meta.env.REACT_APP_PINAKION_ADDRESS),
      policyRegistry: setting(import.meta.env.REACT_APP_POLICY_REGISTRY_ADDRESS),
      uniswapV2Router02: setting(import.meta.env.REACT_APP_UNISWAP_V2_ROUTER_02_ADDRESS),
      uniswapV2Factory: setting(import.meta.env.REACT_APP_UNISWAP_V2_FACTORY_ADDRESS),
      merkleRedeem: MERKLE_REDEEM_ADDRESSES[1],
    },
    100: {
      klerosLiquid: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_XDAI_ADDRESS),
      klerosLiquidExtraViews: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_XDAI_ADDRESS),
      pinakion: setting(import.meta.env.REACT_APP_PINAKION_XDAI_ADDRESS),
      policyRegistry: setting(import.meta.env.REACT_APP_POLICY_REGISTRY_XDAI_ADDRESS),
      rawPinakion: setting(import.meta.env.REACT_APP_RAW_PINAKION_XDAI_ADDRESS),
      merkleRedeem: MERKLE_REDEEM_ADDRESSES[100],
    },
    10200: {
      klerosLiquid: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_CHIADO_ADDRESS),
      klerosLiquidExtraViews: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_CHIADO_ADDRESS),
      pinakion: setting(import.meta.env.REACT_APP_PINAKION_CHIADO_ADDRESS),
      policyRegistry: setting(import.meta.env.REACT_APP_POLICY_REGISTRY_CHIADO_ADDRESS),
    },
    11155111: {
      klerosLiquid: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_SEPOLIA_ADDRESS),
      klerosLiquidExtraViews: setting(import.meta.env.REACT_APP_KLEROS_LIQUID_EXTRA_VIEWS_SEPOLIA_ADDRESS),
      pinakion: setting(import.meta.env.REACT_APP_PINAKION_SEPOLIA_ADDRESS),
      policyRegistry: setting(import.meta.env.REACT_APP_POLICY_REGISTRY_SEPOLIA_ADDRESS),
    },
  },
};
