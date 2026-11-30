import { KLEROSBOARD_URLS, MERKLE_REDEEM_ADDRESSES, type CourtConfig } from "./core/config.ts";
import { DEFAULT_IPFS_GATEWAY } from "./core/ipfs.ts";

/** A setting from .env, or undefined when it is missing or blank. */
function setting(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** A block number setting read as master reads it (Number of the text); undefined when missing or blank. */
function blockNumber(value: string | undefined): number | undefined {
  const text = setting(value);
  return text === undefined ? undefined : Number(text);
}

/** Build-time settings, under the same names as the current app. */
export const env = {
  walletConnectProjectId: setting(import.meta.env.REACT_APP_WALLETCONNECT_PROJECT_ID),
  rpcUrls: {
    1: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_HTTPS_URL),
    100: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL),
    11155111: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL),
    10200: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL),
    // Reality.eth chains of cross-chain registry proxies, read by the question lookup (core/reality-question.ts).
    130: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_UNICHAIN_HTTPS_URL),
    137: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL),
    8453: setting(import.meta.env.REACT_APP_WEB3_FALLBACK_BASE_HTTPS_URL),
  },
} as const;

/**
 * What the core reads with: the read RPCs above (the court chains', and the Reality.eth chains the question lookup
 * reads: a missing one makes that lookup unavailable, core/reality-question.ts) and the contract addresses master
 * binds per chain (src/bootstrap/drizzle.js, src/api/side-chain/create-side-chain-api.js). A missing setting is left
 * out here; the read that needs it fails then (core/config.ts), as master's getReadOnlyRpcUrl does for RPCs. Buy PNK's
 * Uniswap V2 router and factory are master's Ethereum ones (src/bootstrap/drizzle.js:56-73; Buy PNK runs on Ethereum
 * only, src/components/buy-pnk-card.js:11), read by core/buy-pnk.ts. The display subgraph URLs are master's
 * displaySubgraph (src/bootstrap/subgraph.js); a missing one fails its query (core/subgraph.ts). The IPFS gateway is
 * master's constant (src/utils/ipfs.js:1): no setting, as on master. The case file service is master's
 * REACT_APP_METAEVIDENCE_URL (src/bootstrap/dataloader.js:212); a missing one fails the case file load
 * (core/casefile.ts). The justification service is master's REACT_APP_JUSTIFICATIONS_URL (src/bootstrap/api.js:7); a
 * missing one makes justifications unavailable, and the vote goes on without them (core/justification.ts). The Atlas
 * API is REACT_APP_ATLAS_URI, used as is; a missing one makes the email notification settings and the email
 * confirmation answer `not-configured`, and the rest of the app runs (core/atlas.ts). The reward
 * claims' MerkleRedeem is master's constant per chain (src/components/claim-modal.js:103, :109): no setting, as on
 * master; Ethereum and Gnosis only. KlerosLiquid's deploy blocks are master's REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER
 * and its XDAI, CHIADO and SEPOLIA forms (src/bootstrap/use-notifications.js:11-40): the notification scan's earliest
 * block, from the first block when missing (core/notifications.ts). klerosboard's subgraphs are master's constants
 * (src/bootstrap/subgraph.js:8-11): no setting, as on master (core/apy.ts).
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
