import { createContext, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useNavigationType,
  useOutletContext,
  useParams,
  useRoutes,
  type Location,
  type RouteObject,
  type To,
} from "react-router";
import { chainName, isCourtChainId, type CourtChainId } from "../core/index.ts";
import { networkSwitch, useWallet, type Wallet, type WalletState } from "../wallet/index.ts";
import { chainDecision, type RouteKind } from "./chainDecision.ts";
import { emailConfirmationEntry } from "./emailConfirmation.ts";
import { storedFallbackChain, writeBootFallbackChain } from "./fallbackChain.ts";
import { createNavigationTracker, entryNavigation, isWalletChange, type EntryNavigation } from "./navigation.ts";
import {
  courtChainOfSegment,
  hasLegacyChainParam,
  legacyChainParam,
  parseCaseId,
  withoutLegacyChainParam,
} from "./paths.ts";
import { matchPath, ROUTES, type AppRoute, type RouteId, type RouteMatch } from "./routes.ts";
import { ChainGate, InvalidCase, NotFound, UnsupportedNetwork } from "./screens.tsx";

/** What every page gets: the name of the chain it shows, which the page keeps visible. */
export interface PageProps {
  readonly chainLabel: string;
}

export interface CasePageProps extends PageProps {
  readonly caseId: bigint;
  /**
   * The chain the page showed this case number on before it followed the wallet to this chain, so the page can say that
   * this is another case; undefined otherwise.
   */
  readonly followedFromLabel: string | undefined;
}

export interface EmailConfirmationPageProps extends PageProps {
  /** The history entry that owns this document's confirmation, for startEmailConfirmation. */
  readonly entryId: string;
}

/** The pages, injected so routing never imports them. */
export interface AppPages {
  readonly Home: ComponentType<PageProps>;
  readonly EmailConfirmation: ComponentType<EmailConfirmationPageProps>;
  readonly Courts: ComponentType<PageProps>;
  readonly Cases: ComponentType<PageProps>;
  readonly Case: ComponentType<CasePageProps>;
  readonly Tokens: ComponentType<PageProps>;
  readonly ConvertPnk: ComponentType<PageProps>;
}

export interface AppRoutingProps {
  readonly wallet: Wallet;
  /** The browser's storage, undefined when the browser denies it. */
  readonly storage: Storage | undefined;
}

/** What a URL without a court chain shows in place, decided by AppRouting for the current location. */
const UnprefixedContext = createContext<ReactNode>(null);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/** The value a navigation state holds under `name`, when the state is a plain object. */
function stateValue(state: unknown, name: string): unknown {
  return isPlainObject(state) ? state[name] : undefined;
}

/** The connected wallet's court chain, or undefined. */
function walletCourtChain(wallet: WalletState): CourtChainId | undefined {
  return wallet.kind === "connected" && wallet.chainId !== undefined && isCourtChainId(wallet.chainId)
    ? wallet.chainId
    : undefined;
}

/**
 * The same page on `chainId`, where `match` is the location's own match: the chain segment swapped (prepended outside a
 * chain), every other segment and the hash kept as written, the legacy parameter dropped from the search. A case's
 * number segment is written from the parsed number, never copied, so no destination carries the segment's spelling.
 */
function onChain(location: Location, match: RouteMatch, chainId: CourtChainId): To {
  const segments = location.pathname.split("/");
  segments.splice(1, match.kind === "outside" ? 0 : 1, String(chainId));
  const destination = matchPath(segments.join("/"));
  // `:chain/cases/:id` puts the number after the chain and `cases`; react-router decodes a path segment by segment, so
  // its segments line up with these.
  if (destination.kind === "case" && destination.caseId !== undefined) segments[3] = destination.caseId.toString();
  return { pathname: segments.join("/"), search: withoutLegacyChainParam(location.search), hash: location.hash };
}

/** Kinds of page whose URL is a page of the app, so the app may rewrite it. */
const PAGE_KINDS: ReadonlySet<RouteKind> = new Set([
  "home",
  "email-confirmation",
  "courts",
  "cases",
  "case",
  "tokens",
  "convert",
]);

/** Whether Back or Forward loaded this document (Navigation Timing). */
function loadNavigation(): EntryNavigation {
  try {
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    return entry?.type === "back_forward" ? "history-move" : "arrival";
  } catch {
    return "arrival";
  }
}

/**
 * The navigation kind the document's first page keeps until a page is shown with a settled wallet: the load's, except
 * that a URL naming no chain (no chain segment, no court chain in the legacy parameter) is decided as Back or Forward,
 * because its chain was picked before the wallet answered: pages other than a case then follow the wallet's chain.
 */
function firstNavigation(pathname: string, search: string, load: EntryNavigation): EntryNavigation {
  return matchPath(pathname).kind === "outside" && legacyChainParam(search) === undefined ? "history-move" : load;
}

/**
 * The chain a URL without one is shown on: the legacy parameter's, else the connected wallet's, else the chain this
 * browser last used without a wallet, else Ethereum.
 */
function unprefixedChain(search: string, wallet: WalletState, storage: Storage | undefined): CourtChainId {
  return legacyChainParam(search) ?? walletCourtChain(wallet) ?? storedFallbackChain(storage) ?? 1;
}

/**
 * A URL without a court chain that names no page: the 404, or "Case not found" for a case number that does not parse,
 * in place. AppRouting replaces a URL that names a page before this renders.
 */
function Unprefixed() {
  return useContext(UnprefixedContext);
}

/** The `/:chain` layout: the one check of the chain segment. A segment that is no court chain is an unprefixed URL. */
function ChainLayout() {
  const { chain } = useParams();
  const chainId = courtChainOfSegment(chain);
  return chainId === undefined ? <Unprefixed /> : <Outlet context={chainId} />;
}

function routeElements(pages: AppPages): Record<RouteId, ReactNode> {
  function ChainPage({ page: PageComponent }: { readonly page: ComponentType<PageProps> }) {
    return <PageComponent chainLabel={chainName(useOutletContext<CourtChainId>())} />;
  }
  function HomeOrConfirmation() {
    const chainId = useOutletContext<CourtChainId>();
    const entryId = emailConfirmationEntry();
    const { state } = useLocation();
    if (entryId !== undefined && stateValue(state, "emailConfirmation") === entryId)
      return <pages.EmailConfirmation chainLabel={chainName(chainId)} entryId={entryId} />;
    return <pages.Home chainLabel={chainName(chainId)} />;
  }
  function CaseOrInvalid() {
    const chainId = useOutletContext<CourtChainId>();
    const { id = "" } = useParams();
    const { state } = useLocation();
    const caseId = parseCaseId(id);
    if (caseId === undefined) return <InvalidCase chainId={chainId} />;
    const followedFrom = stateValue(state, "followedFrom");
    const followedFromLabel =
      typeof followedFrom === "number" && isCourtChainId(followedFrom) && followedFrom !== chainId
        ? chainName(followedFrom)
        : undefined;
    return <pages.Case chainLabel={chainName(chainId)} caseId={caseId} followedFromLabel={followedFromLabel} />;
  }
  function ChainNotFound() {
    return <NotFound chainId={useOutletContext<CourtChainId>()} />;
  }
  return {
    root: <Unprefixed />,
    chain: <ChainLayout />,
    home: <HomeOrConfirmation />,
    courts: <ChainPage page={pages.Courts} />,
    cases: <ChainPage page={pages.Cases} />,
    case: <CaseOrInvalid />,
    tokens: <ChainPage page={pages.Tokens} />,
    convert: <ChainPage page={pages.ConvertPnk} />,
    "not-found": <ChainNotFound />,
    outside: <NotFound />,
  };
}

function withElements(routes: readonly AppRoute[], elements: Record<RouteId, ReactNode>): RouteObject[] {
  return routes.map(({ children, ...route }) => ({
    ...route,
    element: elements[route.id],
    ...(children === undefined ? {} : { children: withElements(children, elements) }),
  })) as RouteObject[];
}

/**
 * The app's routes with the chain rules applied above them: which chain each page shows, the switch dialog, the
 * unsupported-network screen, the unprefixed redirect and the legacy parameter. Every rewrite replaces the history
 * entry and keeps its navigation state; nothing reloads the page.
 */
export function createAppRoutes(pages: AppPages) {
  const routes = withElements(ROUTES, routeElements(pages));

  return function AppRouting({ wallet, storage }: AppRoutingProps) {
    const location = useLocation();
    const action = useNavigationType();
    const navigate = useNavigate();
    const walletState = useWallet();
    const [documentState] = useState(() => {
      const load = loadNavigation();
      return {
        bootKey: location.key,
        tracker: createNavigationTracker(location.key),
        load,
        first: firstNavigation(location.pathname, location.search, load),
        boot: { match: matchPath(location.pathname), search: location.search },
      };
    });
    const { tracker } = documentState;
    const remembered = tracker.get();
    // A page restored from the back/forward cache is decided again: the one re-render routing starts itself.
    const [, setRestores] = useState(0);
    // A ref, read only by the dialog after it is on screen: mounting the page re-renders nothing.
    const background = useRef<HTMLDivElement>(null);
    const match = matchPath(location.pathname);
    const pageChain = match.kind === "outside" ? undefined : match.pageChain;
    // A URL without a court chain stands for the same path on the chain it is shown on.
    const unprefixedOn = match.kind === "outside" ? unprefixedChain(location.search, walletState, storage) : undefined;
    const unprefixed =
      unprefixedOn === undefined ? undefined : matchPath(`/${String(unprefixedOn)}${location.pathname}`);
    const entryId = emailConfirmationEntry();
    const namesEntry = entryId !== undefined && stateValue(location.state, "emailConfirmation") === entryId;
    // The confirmation link's history entry gets the operation's id in its navigation state, by the first replace made
    // from it, so Back to it shows the confirmation again and no other entry does.
    const marksEntry =
      entryId !== undefined && !namesEntry && remembered.onBootEntry && location.key === documentState.bootKey;
    const route: RouteKind =
      match.kind === "home" && (namesEntry || marksEntry)
        ? "email-confirmation"
        : // A case link without a chain whose number does not parse stays as it is: no URL is built from it.
          unprefixed?.kind === "invalid-case"
          ? "invalid-case"
          : match.kind;
    const entry = entryNavigation(remembered, location, action, documentState.first);
    const navigation = isWalletChange(remembered.wallet, walletState) ? "wallet-change" : entry;
    const decision = chainDecision({ route, pageChain, wallet: walletState, navigation });

    const carry = (extra: Record<string, unknown> = {}) => ({
      ...(isPlainObject(location.state) ? location.state : {}),
      ...(marksEntry ? { emailConfirmation: entryId } : {}),
      ...extra,
    });
    // Leaving a case for the same number on another chain: the case page says it is another case.
    const followedFrom = match.kind === "case" ? { followedFrom: pageChain } : {};

    let replacement: { readonly to: To; readonly state: Record<string, unknown> } | undefined;
    if (decision.kind === "replace")
      replacement = { to: onChain(location, match, decision.chainId), state: carry(followedFrom) };
    else if (decision.kind === "unsupported") {
      // The URL stays as it is; only the confirmation link's entry is marked.
      if (marksEntry) {
        const { pathname, search, hash } = location;
        replacement = { to: { pathname, search, hash }, state: carry() };
      }
    } else if (unprefixedOn !== undefined && unprefixed !== undefined && PAGE_KINDS.has(unprefixed.kind)) {
      // The page on its chain in one replace: the chain the page would follow there, else the one it is shown on.
      if (walletState.kind !== "restoring") {
        const there = chainDecision({
          route: unprefixed.kind,
          pageChain: unprefixedOn,
          wallet: walletState,
          navigation: entry,
        });
        const chainId = there.kind === "replace" ? there.chainId : unprefixedOn;
        replacement = { to: onChain(location, match, chainId), state: carry() };
      }
    } else if (pageChain !== undefined && PAGE_KINDS.has(route) && (marksEntry || hasLegacyChainParam(location.search)))
      replacement = { to: onChain(location, match, pageChain), state: carry() };

    const settledWallet = walletState.kind === "connected" || (walletState.kind === "none" && walletState.settled);
    const shownPath =
      replacement === undefined && settledWallet && decision.kind !== "unsupported" ? location.pathname : undefined;

    // A URL without a court chain waits for a remembered wallet, since the wallet's chain may be the one it shows.
    const inPlace =
      walletState.kind === "restoring" ? null : route === "invalid-case" && unprefixedOn !== undefined ? (
        <InvalidCase chainId={unprefixedOn} />
      ) : (
        <NotFound />
      );
    // react-router renders nothing for a path it matches no route of (see matchPath): the 404 decided above.
    const tree =
      useRoutes(routes, location) ?? (match.kind === "outside" ? inPlace : <NotFound chainId={match.pageChain} />);

    useEffect(() => {
      tracker.commit({ key: location.key, navigation: entry, wallet: walletState, shownPath });
      if (settledWallet && tracker.firstSettledWallet() && walletState.kind === "none")
        writeBootFallbackChain(storage, { ...documentState.boot, historyLoad: documentState.load === "history-move" });
    });

    useEffect(() => {
      const onPageShow = (event: PageTransitionEvent) => {
        if (!event.persisted) return;
        tracker.restoredFromCache();
        setRestores((count) => count + 1);
      };
      window.addEventListener("pageshow", onPageShow);
      return () => window.removeEventListener("pageshow", onPageShow);
    }, [tracker]);

    const switcher = networkSwitch(wallet.config);
    let content: ReactNode;
    if (replacement !== undefined) content = <Navigate replace to={replacement.to} state={replacement.state} />;
    else if (decision.kind === "unsupported")
      content = (
        <UnsupportedNetwork
          walletChain={walletState.kind === "connected" ? walletState.chainId : undefined}
          networkSwitch={switcher}
        />
      );
    else {
      const walletChain = walletCourtChain(walletState);
      const gate =
        decision.kind === "gate" && pageChain !== undefined && walletChain !== undefined
          ? { pageChain, walletChain }
          : undefined;
      content = (
        <>
          {!(gate !== undefined && route === "case") && <div ref={background}>{tree}</div>}
          {gate !== undefined && (
            <ChainGate
              pageChain={gate.pageChain}
              walletChain={gate.walletChain}
              networkSwitch={switcher}
              onClose={() =>
                void navigate(onChain(location, match, gate.walletChain), { replace: true, state: carry(followedFrom) })
              }
              background={route === "case" ? null : background}
            />
          )}
        </>
      );
    }
    return <UnprefixedContext.Provider value={inPlace}>{content}</UnprefixedContext.Provider>;
  };
}
