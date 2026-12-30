import { createContext, useContext } from "react";
import { useLocation, type Location, type Path } from "react-router";
import { isCourtChainId, type CourtChainId } from "../core/index.ts";
import { useWallet, type WalletState } from "../wallet/index.ts";
import { storedFallbackChain } from "./fallbackChain.ts";
import { legacyChainParam, withoutCourtParam, withoutLegacyChainParam } from "./paths.ts";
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
export function onChain(location: Location, match: RouteMatch, chainId: CourtChainId): Path {
  const segments = location.pathname.split("/");
  segments.splice(1, match.kind === "outside" ? 0 : 1, String(chainId));
  const destination = matchPath(segments.join("/"));
  // `:chain/cases/:id` puts the number after the chain and `cases`; react-router decodes a path segment by segment, so
  // its segments line up with these.
  if (destination.kind === "case" && destination.caseId !== undefined) segments[3] = destination.caseId.toString();
  return { pathname: segments.join("/"), search: withoutLegacyChainParam(location.search), hash: location.hash };
}

/**
 * The same page on `chainId`, as every move to a chain makes it (the wallet followed, the chain menu, the switch
 * dialog's Close, a Connect press): onChain's destination, with the location's own navigation state carried, and on a
 * case the chain it came from, so the case page says the number names another case. Moving to another chain drops
 * Join a Court's `court`, because a court id names another court there: the page opens on that chain's General Court.
 * `shownOn` is the chain an address without one is shown on (unprefixedChain); without it, such an address counts as
 * a move. For a replace: `navigate(to, { replace: true, state })`.
 */
export function samePageOn(
  location: Location,
  chainId: CourtChainId,
  shownOn?: CourtChainId,
): { readonly to: Path; readonly state: Record<string, unknown> } {
  const match = matchPath(location.pathname);
  const to = onChain(location, match, chainId);
  const from = match.kind === "outside" ? shownOn : match.pageChain;
  return {
    to: from === chainId ? to : { ...to, search: withoutCourtParam(to.search) },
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

/** The connected wallet's account when the wallet is on a court chain: personal reads go only to such an account. */
function subjectAccount(wallet: WalletState): `0x${string}` | undefined {
  return walletCourtChain(wallet) !== undefined && wallet.kind === "connected" ? wallet.address : undefined;
}

/** Whose data a page shows: the page's chain (the route's, which decides every read) and the connected account. */
export interface Subject {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}` | undefined;
}

/** The chain the routed page is shown on, as AppRouting decides it (useFrameChains' page chain). */
export const PageChainContext = createContext<CourtChainId | undefined>(undefined);

/**
 * The routed page's subject: the chain it is shown on and the connected account (subjectAccount), so under the switch
 * dialog the page behind shows the account's data on the page's chain. Pages pass it to every data hook.
 */
export function useSubject(): Subject {
  const chainId = useContext(PageChainContext);
  const wallet = useWallet();
  if (chainId === undefined) throw new Error("useSubject is for the pages AppRouting renders.");
  return { chainId, account: subjectAccount(wallet) };
}

/** The chains of the current location and wallet, by the rules routing decides the page with. */
export function useFrameChains(storage: Storage | undefined): FrameChains {
  const { pathname, search } = useLocation();
  const wallet = useWallet();
  const match = matchPath(pathname);
  const pageChain = match.kind === "outside" ? unprefixedChain(search, wallet, storage) : match.pageChain;
  return { pageChain, headerChain: walletCourtChain(wallet) ?? pageChain };
}
