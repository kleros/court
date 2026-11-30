import { useLocation, type Location, type To } from "react-router";
import { isCourtChainId, type CourtChainId } from "../core/index.ts";
import { useWallet, type WalletState } from "../wallet/index.ts";
import { storedFallbackChain } from "./fallbackChain.ts";
import { legacyChainParam, withoutLegacyChainParam } from "./paths.ts";
import { matchPath, type RouteMatch } from "./routes.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/** A navigation state's own values when it is a plain object, which every rewrite carries; nothing otherwise. */
export function plainState(state: unknown): Record<string, unknown> {
  return isPlainObject(state) ? state : {};
}

/** The value a navigation state holds under `name`, when the state is a plain object. */
export function stateValue(state: unknown, name: string): unknown {
  return plainState(state)[name];
}

/** The connected wallet's court chain, or undefined. */
export function walletCourtChain(wallet: WalletState): CourtChainId | undefined {
  return wallet.kind === "connected" && wallet.chainId !== undefined && isCourtChainId(wallet.chainId)
    ? wallet.chainId
    : undefined;
}

/**
 * The chain a URL without one is shown on: the legacy parameter's, else the connected wallet's, else the chain this
 * browser last used without a wallet, else Ethereum.
 */
export function unprefixedChain(search: string, wallet: WalletState, storage: Storage | undefined): CourtChainId {
  return legacyChainParam(search) ?? walletCourtChain(wallet) ?? storedFallbackChain(storage) ?? 1;
}

/**
 * The same page on `chainId`, where `match` is the location's own match: the chain segment swapped (prepended outside a
 * chain), every other segment and the hash kept as written, the legacy parameter dropped from the search. A case's
 * number segment is written from the parsed number, never copied, so no destination carries the segment's spelling.
 */
export function onChain(location: Location, match: RouteMatch, chainId: CourtChainId): To {
  const segments = location.pathname.split("/");
  segments.splice(1, match.kind === "outside" ? 0 : 1, String(chainId));
  const destination = matchPath(segments.join("/"));
  // `:chain/cases/:id` puts the number after the chain and `cases`; react-router decodes a path segment by segment, so
  // its segments line up with these.
  if (destination.kind === "case" && destination.caseId !== undefined) segments[3] = destination.caseId.toString();
  return { pathname: segments.join("/"), search: withoutLegacyChainParam(location.search), hash: location.hash };
}

/**
 * The same page on `chainId`, as every rewrite of the app makes it: onChain's destination, with the location's own
 * navigation state carried, and on a case the chain it came from, so the case page says the number names another case.
 * For a replace: `navigate(to, { replace: true, state })`.
 */
export function samePageOn(
  location: Location,
  chainId: CourtChainId,
): { readonly to: To; readonly state: Record<string, unknown> } {
  const match = matchPath(location.pathname);
  return {
    to: onChain(location, match, chainId),
    state: { ...plainState(location.state), ...(match.kind === "case" ? { followedFrom: match.pageChain } : {}) },
  };
}

/** The two chains the frame names. */
export interface FrameChains {
  /** The page's chain: the URL's court chain, else the chain a URL without one is shown on. */
  readonly pageChain: CourtChainId;
  /** The header's chain: the connected wallet's when it is a court chain, else the page's. */
  readonly headerChain: CourtChainId;
}

/** The chains of the current location and wallet, by the rules routing decides the page with. */
export function useFrameChains(storage: Storage | undefined): FrameChains {
  const { pathname, search } = useLocation();
  const wallet = useWallet();
  const match = matchPath(pathname);
  const pageChain = match.kind === "outside" ? unprefixedChain(search, wallet, storage) : match.pageChain;
  return { pageChain, headerChain: walletCourtChain(wallet) ?? pageChain };
}
