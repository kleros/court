/**
 * The chains Court V1 runs on, their names and block explorers.
 */

/** The previous app's supportedChainIds order (Object.keys of a numeric-keyed object: ascending). */
export const courtChainIds = [1, 100, 10200, 11155111] as const;

export type CourtChainId = (typeof courtChainIds)[number];

export function isCourtChainId(chainId: number): chainId is CourtChainId {
  return (courtChainIds as readonly number[]).includes(chainId);
}

const names: Record<CourtChainId, string> = {
  1: "Ethereum Mainnet",
  100: "Gnosis Chain",
  10200: "Gnosis Testnet Chiado",
  11155111: "Ethereum Testnet Sepolia",
};

const shortNames: Record<CourtChainId, string> = {
  1: "Mainnet",
  100: "Gnosis Chain",
  10200: "Chiado",
  11155111: "Sepolia",
};

export function chainName(chainId: CourtChainId): string {
  return names[chainId];
}

export function chainShortName(chainId: CourtChainId): string {
  return shortNames[chainId];
}

const explorers: Record<CourtChainId, string> = {
  1: "https://etherscan.io",
  100: "https://gnosis.blockscout.com",
  10200: "https://blockscout.chiadochain.net",
  11155111: "https://sepolia.etherscan.io",
};

/** Any other chain gets Etherscan. */
export function explorerBaseUrl(chainId: number): string {
  return isCourtChainId(chainId) ? explorers[chainId] : explorers[1];
}

export function explorerAddressUrl(chainId: number, address: string): string {
  return `${explorerBaseUrl(chainId)}/address/${address}`;
}

export function explorerTransactionUrl(chainId: number, txHash: string): string {
  return `${explorerBaseUrl(chainId)}/tx/${txHash}`;
}
