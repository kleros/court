import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { clearAtlasSignIn, readAtlasSignIn, recheckAtlasSignIn, type AtlasSignIn } from "../core/index.ts";
import { useServices } from "./ServicesProvider.tsx";

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every view reads the sign-in from storage again. Called after each change this tab makes or sees: storage fires
 * no event in the tab that wrote it. */
export function notifyAtlasSignIn(): void {
  for (const listener of listeners) listener();
}

/** The longest sleep: setTimeout runs a longer delay at once, so a far expiry would wake the loop below at once,
 * again and again. */
const MAX_SLEEP_MS = 2 ** 31 - 1;

/**
 * Whether this browser is signed in to Atlas for `account`, from storage at every render and every notify. While
 * signed in with an expiry it reads again just after it, on the session's clock.
 */
export function useAtlasSignInState(account: string): AtlasSignIn {
  const { atlas, config } = useServices();
  // A string snapshot: React compares snapshots by identity, and each read builds a new object.
  const snapshot = useSyncExternalStore(subscribe, () => JSON.stringify(readAtlasSignIn(atlas, config, account)));
  const state = useMemo(() => JSON.parse(snapshot) as AtlasSignIn, [snapshot]);
  const expiresAt = state.signedIn ? state.expiresAt : undefined;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const stop = new AbortController();
    void (async () => {
      // Core counts the token expired only once the clock has passed expiresAt.
      while (atlas.clock.now() <= expiresAt) {
        await atlas.clock.sleep(Math.min(expiresAt + 1 - atlas.clock.now(), MAX_SLEEP_MS), stop.signal);
        if (stop.signal.aborted) return;
      }
      notifyAtlasSignIn();
    })();
    return () => {
      stop.abort();
    };
  }, [atlas, expiresAt]);
  return state;
}

/**
 * The always-mounted owner's checks: core's re-check at the first connected account and each account change, on
 * window focus and on every storage event (whatever it carries), then every view reads again. Storage only, no
 * request; nothing without a connected account (a wallet still reconnecting after a reload has none yet).
 */
export function useAtlasSignInChecks(account: string | undefined): void {
  const { atlas, config } = useServices();
  useEffect(() => {
    if (account === undefined) return;
    const check = () => {
      recheckAtlasSignIn(atlas, config, account);
      notifyAtlasSignIn();
    };
    check();
    window.addEventListener("focus", check);
    window.addEventListener("storage", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("storage", check);
    };
  }, [atlas, config, account]);
}

/** How many times this tab signed each account out, by the account in lowercase. */
const signOuts = new Map<string, number>();

/** The account's sign-outs so far: a sign-in started at a smaller count was ended by a sign-out. */
export const atlasSignOuts = (account: string) => signOuts.get(account.toLowerCase()) ?? 0;

/** Calls `ended` at this tab's next sign-out of `account`; the function returned stops waiting for it. */
export function onAtlasSignOut(account: string, ended: () => void): () => void {
  const count = atlasSignOuts(account);
  const stop = subscribe(() => {
    if (atlasSignOuts(account) === count) return;
    stop();
    ended();
  });
  return stop;
}

/**
 * Signs `account` out in this browser (another account's sign-in stays), ends its sign-in still running
 * (useAtlasSignIn), and every view reads again.
 */
export function useAtlasSignOut(): (account: string) => void {
  const { atlas, config } = useServices();
  return useCallback(
    (account: string) => {
      clearAtlasSignIn(atlas, config, account);
      signOuts.set(account.toLowerCase(), atlasSignOuts(account) + 1);
      notifyAtlasSignIn();
    },
    [atlas, config],
  );
}
