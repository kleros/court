import { act, render, type RenderResult } from "@testing-library/react";
import { StrictMode, useEffect, type ComponentType, type ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate, useNavigationType, type NavigateFunction } from "react-router";
import { vi } from "vitest";
import { WagmiProvider, type Config } from "wagmi";
import type { AppRoutingProps } from "../../routing/index.ts";
import type { Wallet } from "../../wallet/index.ts";

/** A committed router location, as a test asserts it. */
interface SeenLocation {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly state: unknown;
  readonly key: string;
  /** How the router got there: POP (the first entry, Back, Forward), PUSH or REPLACE. */
  readonly action: string;
}

/** A Wallet over a test wagmi config: routing reads only `config`. */
export function walletOf(config: Config): Wallet {
  return {
    config,
    canConnect: true,
    connect: {
      open: () => Promise.resolve({ ok: false, reason: "failed" }),
      hasEmbeddedWallet: () => Promise.resolve(false),
    },
    setThemeMode: () => undefined,
  };
}

/** An initial history entry: a URL, or a URL with navigation state as a browser restores it. */
type Entry =
  string | { readonly pathname: string; readonly search?: string; readonly hash?: string; readonly state?: unknown };

interface RenderRoutingOptions {
  readonly config: Config;
  /** Default: no storage, as when the browser denies it. */
  readonly storage?: Storage;
  /** Default: the one entry "/". */
  readonly entries?: readonly Entry[];
  /** Default: false; the test connects or restores the wallet itself. */
  readonly reconnectOnMount?: boolean;
  readonly strict?: boolean;
  /** Parts of the wallet other than its config: default, Connect that opens no window. */
  readonly wallet?: Partial<Pick<Wallet, "connect" | "canConnect">>;
}

export interface RoutingRender extends RenderResult {
  /** Every location the router committed, in order (StrictMode's repeated commits of one location counted once). */
  readonly seen: readonly SeenLocation[];
  readonly current: () => SeenLocation;
  /** The router's navigate, for a push or for Back (-1) and Forward (1). */
  readonly navigate: () => NavigateFunction;
}

/**
 * Renders `Routing` (the app's routes or a test set) in a MemoryRouter under WagmiProvider, the way App.tsx renders the
 * app's, recording each location the router commits.
 */
export function renderRouting(Routing: ComponentType<AppRoutingProps>, options: RenderRoutingOptions): RoutingRender {
  const seen: SeenLocation[] = [];
  let navigateFn: NavigateFunction | undefined;
  function Probe() {
    const location = useLocation();
    const action = useNavigationType();
    const navigate = useNavigate();
    useEffect(() => {
      navigateFn = navigate;
    }, [navigate]);
    useEffect(() => {
      const last = seen.at(-1);
      if (last?.key === location.key && last.pathname === location.pathname) return;
      seen.push({
        pathname: location.pathname,
        search: location.search,
        hash: location.hash,
        state: location.state as unknown,
        key: location.key,
        action,
      });
    }, [location, action]);
    return null;
  }
  const entries = options.entries ?? ["/"];
  const tree: ReactNode = (
    <WagmiProvider config={options.config} reconnectOnMount={options.reconnectOnMount ?? false}>
      <MemoryRouter initialEntries={[...entries]} initialIndex={entries.length - 1}>
        <Routing wallet={{ ...walletOf(options.config), ...options.wallet }} storage={options.storage} />
        <Probe />
      </MemoryRouter>
    </WagmiProvider>
  );
  const result = render(options.strict === true ? <StrictMode>{tree}</StrictMode> : tree);
  return {
    ...result,
    seen,
    current: () => {
      const last = seen.at(-1);
      if (last === undefined) throw new Error("The router has committed no location.");
      return last;
    },
    navigate: () => {
      if (navigateFn === undefined) throw new Error("The router has not rendered.");
      return navigateFn;
    },
  };
}

/** A URL of a location, for compact assertions. */
export function urlOf(location: Pick<SeenLocation, "pathname" | "search" | "hash">): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

/** The document was loaded by Back or Forward, as Navigation Timing reports it. Undo with vi.restoreAllMocks(). */
export function loadedByBackForward(): void {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "back_forward" } as unknown as PerformanceEntry]);
}

/** The browser restores the page from its back/forward cache. */
export async function restoreFromBackForwardCache(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await Promise.resolve();
  });
}

/** Lets the router apply its replaces. */
export async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** localStorage-like storage in memory; `failing` throws on every use, as a browser that blocks site data. */
export function testStorage(
  initial: Record<string, string> = {},
  failing = false,
): Storage & { items: Map<string, string> } {
  const items = new Map(Object.entries(initial));
  const guard = () => {
    if (failing) throw new Error("The browser denies storage.");
  };
  return {
    items,
    get length() {
      guard();
      return items.size;
    },
    clear: () => {
      guard();
      items.clear();
    },
    getItem: (key) => {
      guard();
      return items.get(key) ?? null;
    },
    key: (index) => {
      guard();
      return [...items.keys()][index] ?? null;
    },
    removeItem: (key) => {
      guard();
      items.delete(key);
    },
    setItem: (key, value) => {
      guard();
      items.set(key, value);
    },
  };
}
