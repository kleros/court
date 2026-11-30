import { isCourtChainId } from "../core/index.ts";
import type { WalletState } from "../wallet/index.ts";
import type { Navigation } from "./chainDecision.ts";

/**
 * A navigation kind a location keeps until it is shown: the chain decision's input other than a wallet change and a
 * Connect press, which belong to one decision only.
 */
export type EntryNavigation = Exclude<Navigation, "wallet-change" | "connect">;

/** How the router reached the current location (react-router's navigation type). */
type RouterAction = "POP" | "PUSH" | "REPLACE";

interface NavigationState {
  /**
   * Every path a page was shown under since the document loaded, the wallet last changed chain or disconnected, or a
   * connection a Connect press brought was decided.
   */
  readonly shown: ReadonlySet<string>;
  /** A page has been shown with a settled wallet in this document. */
  readonly settled: boolean;
  /** The last location decided, and the kind it keeps for the replaces made from it. */
  readonly current: { readonly key: string; readonly navigation: EntryNavigation } | undefined;
  /** The wallet at the last decision. */
  readonly wallet: WalletState | undefined;
  /** Every decision so far was on the router's first history entry, the one a confirmation link arrived on. */
  readonly onBootEntry: boolean;
}

interface Commit {
  readonly key: string;
  readonly navigation: EntryNavigation;
  readonly wallet: WalletState;
  /** The path a page was shown under with a settled wallet, or undefined when this decision showed none. */
  readonly shownPath: string | undefined;
  /** This decision was the first of a connection a Connect press brought. */
  readonly pressConnection: boolean;
}

/**
 * Written after each decision is on screen, read by the next one. It never re-renders by itself: the router's own
 * updates are transitions, and a re-render of its own would decide the old location again with the new state.
 */
interface NavigationTracker {
  get(): NavigationState;
  /** Records a decision once it is on screen. */
  commit(decided: Commit): void;
  /** The browser restored the page from its back/forward cache: decide it again as a move through history. */
  restoredFromCache(): void;
  /** True on the first call only: the first time the document's wallet state settled. */
  firstSettledWallet(): boolean;
}

/**
 * The navigation kind of a location, from what this document has shown. The first page of a document takes
 * `firstNavigation` (the load's kind, or Back or Forward's for a URL that names no chain) until a page is shown with a
 * settled wallet, so a page that waited for the wallet is still decided as the document was opened. After that a push
 * is an arrival, Back or Forward is a history move unless the path was shown already, and a replace keeps the kind of
 * the location it replaced.
 */
export function entryNavigation(
  state: NavigationState,
  location: { readonly key: string; readonly pathname: string },
  action: RouterAction,
  firstNavigation: EntryNavigation,
): EntryNavigation {
  if (state.current?.key === location.key) return state.current.navigation;
  if (!state.settled) return firstNavigation;
  if (action === "POP") return state.shown.has(location.pathname) ? "arrival" : "history-move";
  if (action === "REPLACE") return state.current?.navigation ?? "arrival";
  return "arrival";
}

/** The connected wallet moved from one known chain to another since the last decision. */
export function isWalletChange(before: WalletState | undefined, now: WalletState): boolean {
  return (
    before?.kind === "connected" &&
    now.kind === "connected" &&
    before.chainId !== undefined &&
    now.chainId !== undefined &&
    before.chainId !== now.chainId
  );
}

/**
 * Events after which every path counts as not shown: the wallet moving to a court chain (the page's own included), and a
 * disconnect.
 */
function forgetsShownPaths(before: WalletState | undefined, now: WalletState): boolean {
  if (before?.kind !== "connected") return false;
  if (now.kind === "none") return true;
  return isWalletChange(before, now) && now.kind === "connected" && isCourtChainId(now.chainId ?? 0);
}

/** One per router: what the chain decision needs to remember between locations. `bootKey` is the first location's key. */
export function createNavigationTracker(bootKey: string): NavigationTracker {
  let state: NavigationState = {
    shown: new Set(),
    settled: false,
    current: undefined,
    wallet: undefined,
    onBootEntry: true,
  };
  let walletSettled = false;
  return {
    get: () => state,
    commit({ key, navigation, wallet, shownPath, pressConnection }) {
      const shown =
        pressConnection || forgetsShownPaths(state.wallet, wallet) ? new Set<string>() : new Set(state.shown);
      if (shownPath !== undefined) shown.add(shownPath);
      state = {
        shown,
        settled: state.settled || shownPath !== undefined,
        // A shown page has used its kind: later decisions on it, and the replaces made from it, are arrivals.
        current: { key, navigation: shownPath === undefined ? navigation : "arrival" },
        wallet,
        onBootEntry: state.onBootEntry && key === bootKey,
      };
    },
    restoredFromCache() {
      const key = state.current?.key;
      state = {
        ...state,
        shown: new Set(),
        current: key === undefined ? undefined : { key, navigation: "history-move" },
      };
    },
    firstSettledWallet() {
      if (walletSettled) return false;
      walletSettled = true;
      return true;
    },
  };
}
