import { isAddress, type Address, type Transport } from "viem";
import type { CourtChainId } from "./chains.ts";

/**
 * What the core needs to read a chain: its read RPC and the court's contract addresses. Core never reads
 * import.meta.env; the app builds this in src/env.ts from the same REACT_APP_* names as the previous app, and the
 * lab builds it from a session.
 *
 * Exports and the screens that use them:
 * - CourtConfig, CourtContracts, ContractName: every core read; its displaySubgraphUrls: the display subgraph queries
 *   (core/subgraph.ts); its ipfsGateway: IPFS URLs and gateway files (core/ipfs.ts, policy.ts, evidence.ts,
 *   casefile.ts, and the reward snapshot files of claims.ts and apy.ts; later scripts); its metaEvidenceUrl: the case
 *   file service GET (core/casefile.ts, 02.3.3); its justificationsUrl: the vote panel's justification POST and round
 *   history's justifications (core/justification.ts, 07.2-07.3, 06.10.5).
 * - readRpcUrl: core/client.ts readClient, core/binding.ts logClient and the configuration checks of core/casefile.ts
 *   and core/evidence.ts; later the dynamic-script runner's per-chain RPC (02.1, 02.3.4).
 * - contractAddress: every core read and wallet action (setStake 05.4, votes 07, deposit 05.9, Convert 08.9, Buy PNK
 *   08.2, reward claims 04.11).
 * - MERKLE_REDEEM_ADDRESSES: src/env.ts courtConfig (the reward claims' contract per chain, 04.1.6, 04.11).
 */

/** Contract slots, named after the previous app's env names (KLEROS_LIQUID*, KLEROS_LIQUID_EXTRA_VIEWS*, PINAKION*,
 * POLICY_REGISTRY*, RAW_PINAKION_XDAI, UNISWAP_V2_ROUTER_02, UNISWAP_V2_FACTORY). `pinakion` is PNK on Ethereum and
 * stPNK (WrappedPinakion) on Gnosis; `rawPinakion` is xPNK, Gnosis only; the Uniswap V2 router and factory are Buy
 * PNK's, Ethereum only; `merkleRedeem` is the reward claims' MerkleRedeem, Ethereum and Gnosis only (no env name for
 * it: MERKLE_REDEEM_ADDRESSES). */
export type ContractName =
  | "klerosLiquid"
  | "klerosLiquidExtraViews"
  | "pinakion"
  | "policyRegistry"
  | "rawPinakion"
  | "uniswapV2Router02"
  | "uniswapV2Factory"
  | "merkleRedeem";

/** MerkleRedeem per chain. Reward claims run on these two chains only. */
export const MERKLE_REDEEM_ADDRESSES = {
  1: "0xdbc3088Dfebc3cc6A84B0271DaDe2696DB00Af38",
  100: "0xf1A9589880DbF393F32A5b2d5a0054Fa10385074",
} as const satisfies Readonly<Record<1 | 100, Address>>;

export type CourtContracts = Readonly<Partial<Record<ContractName, string>>>;

/** klerosboard's subgraph per chain (no env name): the APY's total PNK staked (core/apy.ts). Ethereum and Gnosis
 * only. */
export const KLEROSBOARD_URLS = {
  1: "https://api.studio.thegraph.com/query/66145/klerosboard-mainnet/version/latest",
  100: "https://api.studio.thegraph.com/query/66145/klerosboard-gnosis/version/latest",
} as const satisfies Readonly<Record<1 | 100, string>>;

export interface CourtConfig {
  /** Read RPC per chain id, court chains or not. */
  readonly rpcUrls: Readonly<Partial<Record<number, string>>>;
  /** Contract addresses per Court V1 chain. */
  readonly contracts: Readonly<Partial<Record<CourtChainId, CourtContracts>>>;
  /** Display subgraph query URL per Court V1 chain. Optional: a config that only reads the chain leaves it out; a
   * query on a chain without one throws (core/subgraph.ts). */
  readonly displaySubgraphUrls?: Readonly<Partial<Record<CourtChainId, string>>>;
  /** IPFS gateway origin, no trailing slash: one gateway (the app sets DEFAULT_IPFS_GATEWAY in src/env.ts). Optional: a
   * config that never resolves an IPFS URI leaves it out; resolving one without it throws (core/ipfs.ts), never a
   * fallback to the production gateway. */
  readonly ipfsGateway?: string;
  /** The case file service (REACT_APP_METAEVIDENCE_URL), queried as `<url>?chainId=<id>&disputeId=<id>`. Optional: a
   * config that never loads a case file leaves it out; loading one without it throws (core/casefile.ts), never a
   * fallback. */
  readonly metaEvidenceUrl?: string;
  /** The justification service (REACT_APP_JUSTIFICATIONS_URL): `<url>/put-justification` (POST) and
   * `<url>/get-justifications` (GET). Optional: without it a justification is not sent and a round's justifications are
   * not read, each an `unavailable` value (core/justification.ts); the vote itself never depends on it. */
  readonly justificationsUrl?: string;
  /** The Atlas API (REACT_APP_ATLAS_URI), POSTed to as is by the email notification settings. Optional: without it each
   * of their functions answers `not-configured` (core/atlas.ts), and the rest of the app runs. */
  readonly atlasUrl?: string;
  /** KlerosLiquid's deploy block per Court V1 chain (REACT_APP_KLEROS_LIQUID_BLOCK_NUMBER and its XDAI, CHIADO and
   * SEPOLIA forms): the earliest block the notification scan reads (core/notifications.ts). Missing = 0, from the first
   * block. */
  readonly klerosLiquidBlockNumbers?: Readonly<Partial<Record<CourtChainId, number>>>;
  /** klerosboard's subgraph per chain (KLEROSBOARD_URLS in the app). Optional: without one the APY uses the snapshot
   * files' figure for that chain, as the previous app does when klerosboard fails (core/apy.ts). */
  readonly klerosboardUrls?: Readonly<Partial<Record<1 | 100, string>>>;
  /** Transport for a chain's read RPC; default viem `http(url)`. Unit tests pass a viem `custom` transport. */
  readonly transport?: (rpcUrl: string, chainId: number) => Transport;
}

/**
 * The read RPC for a chain. A missing or empty setting throws `Unsupported chain ID: <id>`, as the previous app does:
 * never a public fallback.
 */
export function readRpcUrl(config: CourtConfig, chainId: number): string {
  const url = config.rpcUrls[chainId];
  if (!url) throw new Error(`Unsupported chain ID: ${chainId}`);
  return url;
}

/** A contract's address on a chain; throws when it is not configured or not an address. */
export function contractAddress(config: CourtConfig, chainId: CourtChainId, name: ContractName): Address {
  const value = config.contracts[chainId]?.[name];
  if (!value) throw new Error(`No ${name} address configured for chain ${chainId}`);
  if (!isAddress(value, { strict: false }))
    throw new Error(`The ${name} address for chain ${chainId} is not an address`);
  return value;
}
