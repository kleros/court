import { gnosis, gnosisChiado, mainnet, sepolia } from "@reown/appkit/networks";
import { getBlockchainApiRpcUrl } from "@reown/appkit-utils";
import { TEST_ENV } from "../env.ts";
import { TEST_ACCOUNT } from "./testWallet.ts";

/**
 * What a connection through `rdns` on chain 1 leaves in localStorage for the next visit, as a connect through AppKit's
 * wagmi config writes it (AppKit's caches left out).
 */
export function storeConnection(rdns: string): void {
  const connection = {
    accounts: [TEST_ACCOUNT],
    chainId: 1,
    connector: { id: rdns, name: "Test Wallet", type: "injected", uid: "stored" },
  };
  const items: Record<string, string> = {
    "wagmi.store": JSON.stringify({
      state: { connections: { __type: "Map", value: [["stored", connection]] }, chainId: 1, current: "stored" },
      version: 2,
    }),
    "wagmi.recentConnectorId": JSON.stringify(rdns),
    "@appkit/active_caip_network_id": "eip155:1",
    "@appkit/active_namespace": "eip155",
    "@appkit/connected_namespaces": "eip155",
    "@appkit/connection_status": "connected",
    "@appkit/eip155:connected_connector_id": rdns,
    "@appkit/connections": JSON.stringify({
      eip155: [{ accounts: [{ address: TEST_ACCOUNT }], caipNetwork: mainnet, connectorId: rdns }],
    }),
  };
  for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
}

const CONFIGURED_RPCS = new Set<string>([
  TEST_ENV.REACT_APP_WEB3_FALLBACK_HTTPS_URL,
  TEST_ENV.REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL,
  TEST_ENV.REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL,
  TEST_ENV.REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL,
]);

/** Each chain's own default RPC, as its definition gives it before AppKit adds its own. */
const CHAIN_DEFAULTS = new Map(
  [mainnet, gnosis, sepolia, gnosisChiado].map((chain) => [Number(chain.id), chain.rpcUrls.default.http[0]]),
);

/** Which kind of RPC a URL is on a chain, so a failing assertion names the kind and never the URL. */
export function rpcKind(chainId: number, url: string | undefined): string {
  if (url === undefined) return "none";
  if (url === "") return "empty";
  if (CONFIGURED_RPCS.has(url)) return "configured read RPC";
  if (url === CHAIN_DEFAULTS.get(chainId)) return "chain default";
  // The one AppKit builds for the chain and the project.
  if (url === getBlockchainApiRpcUrl(`eip155:${String(chainId)}`, TEST_ENV.REACT_APP_WALLETCONNECT_PROJECT_ID))
    return "Reown RPC";
  return "other";
}
