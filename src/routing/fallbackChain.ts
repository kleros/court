import { isCourtChainId, type CourtChainId } from "../core/index.ts";
import { legacyChainParam } from "./paths.ts";
import type { RouteMatch } from "./routes.ts";

/** The chain a visit without a wallet last booted on; the key returning users already hold. */
const FALLBACK_CHAIN_KEY = "@@kleros/court/fallback-chain-id";

/** The stored chain when it is a court chain; storage that is missing or throws counts as nothing stored. */
export function storedFallbackChain(storage: Storage | undefined): CourtChainId | undefined {
  try {
    const chainId = Number.parseInt(storage?.getItem(FALLBACK_CHAIN_KEY) ?? "", 10);
    return isCourtChainId(chainId) ? chainId : undefined;
  } catch {
    return undefined;
  }
}

/** The pages that follow the wallet's chain on Back or Forward: every page but the case page. */
const FOLLOWING_KINDS: ReadonlySet<string> = new Set(["home", "courts", "cases", "tokens", "convert"]);

/** Where the document was opened, as the router matched it. */
interface BootLocation {
  readonly match: RouteMatch;
  readonly search: string;
  /** Back or Forward loaded the document. */
  readonly historyLoad: boolean;
}

/**
 * Writes the chain a visit without a wallet boots on: the URL's chain (its prefix, else the legacy parameter), else the
 * stored chain, else Ethereum; written unless storage already holds the URL's chain. A page loaded by Back or Forward
 * on a stored chain writes nothing when it follows the wallet's chain.
 * Called once per document, when the document's first settled wallet state is no wallet.
 */
export function writeBootFallbackChain(storage: Storage | undefined, boot: BootLocation): void {
  const stored = storedFallbackChain(storage);
  const following = boot.match.kind !== "outside" && FOLLOWING_KINDS.has(boot.match.kind);
  if (boot.historyLoad && stored !== undefined && following) return;
  const fromUrl = boot.match.kind === "outside" ? legacyChainParam(boot.search) : boot.match.pageChain;
  if (stored !== undefined && stored === fromUrl) return;
  try {
    storage?.setItem(FALLBACK_CHAIN_KEY, String(fromUrl ?? stored ?? 1));
  } catch {
    // A browser that refuses the write keeps the chain it had; the page itself does not depend on it.
  }
}

/**
 * Writes `chainId` as the chain a later visit without a wallet opens on: at Disconnect (the chain the header named) and
 * at a chain-menu press without a wallet (the chain pressed).
 * Never throws: a browser that refuses the write keeps the chain it had.
 */
export function writeFallbackChain(storage: Storage | undefined, chainId: CourtChainId): void {
  try {
    storage?.setItem(FALLBACK_CHAIN_KEY, String(chainId));
  } catch {
    // The page itself does not depend on the stored chain.
  }
}
