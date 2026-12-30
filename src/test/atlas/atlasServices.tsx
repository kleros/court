import { act } from "@testing-library/react";
import type { ReactNode } from "react";
import { onTestFinished } from "vitest";
import { createAtlasSession, type AtlasFetch, type CourtConfig, type VoteClock } from "../../core/index.ts";
import {
  data,
  scriptedAtlas,
  secondTab,
  token,
  type AtlasAnswer,
  type PlannedAnswer,
} from "../../core/testing/atlas-fixture.ts";
import { createQueryClient, createServices, QueryProvider, ServicesProvider, type Services } from "../../data/index.ts";
import { courtConfig } from "../../env.ts";
import type { CoreWallet } from "../../wallet/index.ts";
import { deferred } from "../deferred.ts";

// The document's services with core's Atlas session on a scripted Atlas and a stepped clock, for the notification
// settings and the confirmation screen. Everything else is createServices' own.

/** Lets the promise chains a step started settle. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Where core keeps the sign-in in storage. */
export const TOKEN_KEY = "atlas_auth_token";
export const ACCOUNT_KEY = "atlas_auth_account";
/** The stepped clock's start, and a sign-in expiry an hour after it. */
export const START = Date.UTC(2026, 0, 1);
export const LATER = START + 3_600_000;
export const NONCE = data({ nonce: "n1" });
/** Atlas's Login answer: a sign-in of `account` until LATER. */
export const login = (account: string) => data({ login: { accessToken: token({ sub: account, exp: LATER / 1000 }) } });

/** A request as Atlas got it: the operation named in its document, the bearer token (undefined: none sent). */
interface AtlasCall {
  readonly operation: string;
  readonly token: string | undefined;
  readonly variables: unknown;
}

/**
 * Core's scripted Atlas (the n-th request gets the n-th answer, an unplanned one fails as a network error), with
 * answers planned as the test goes and answers held until the test releases them, in any order. A held request is
 * recorded when it is sent; it stays open until released or aborted.
 */
function atlasTransport() {
  const planned: PlannedAnswer[] = [];
  const held = new Map<number, Promise<AtlasAnswer>>();
  const scripted = scriptedAtlas(planned);
  /** Requests sent past the plan got a network error; new answers start at the next request. */
  const skipAnswered = () => {
    while (planned.length < scripted.sent.length) planned.push("network error");
  };
  const fetch: AtlasFetch = (url, init) => {
    const hold = held.get(scripted.sent.length);
    const answer = scripted.fetch(url, init);
    if (hold === undefined) return answer;
    return Promise.race([answer, hold.then((released) => scriptedAtlas([released]).fetch(url, init))]);
  };
  return {
    fetch,
    sent: scripted.sent,
    /** Answers for the next requests, in order. */
    answer(...answers: PlannedAnswer[]): void {
      skipAnswered();
      planned.push(...answers);
    },
    /** The next request in order waits for `release`; one still waiting when the test ends fails then. */
    hold() {
      const answer = deferred<AtlasAnswer>();
      skipAnswered();
      held.set(planned.length, answer.promise);
      planned.push("hang");
      const release = async (value: AtlasAnswer) => {
        await act(async () => {
          answer.resolve(value);
          await flush();
          // TanStack Query tells its observers on a zero timer of its own, set while the answer settled.
          await flush();
        });
      };
      onTestFinished(() => release("network error"));
      return { release };
    },
    calls(): AtlasCall[] {
      return scripted.sent.map((request) => {
        const operation = /^(?:query|mutation) (\w+)/.exec(request.query)?.[1];
        if (operation === undefined) throw new Error("An Atlas request with no operation name.");
        return {
          operation,
          token: request.headers.Authorization?.replace(/^Bearer /, ""),
          variables: request.variables,
        };
      });
    },
  };
}

/**
 * Time that moves only when the test calls advance(ms): each sleep wakes at its own deadline, earliest first, and a
 * sleep that a woken one starts within the step wakes too if its deadline is inside it. An aborted sleep wakes at once.
 */
function steppedClock(): VoteClock & { advance: (ms: number) => Promise<void> } {
  let now = START;
  const sleepers = new Set<{ readonly at: number; readonly wake: () => void }>();
  return {
    now: () => now,
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted) return resolve();
        const sleeper = {
          at: now + ms,
          wake: () => {
            sleepers.delete(sleeper);
            signal?.removeEventListener("abort", sleeper.wake);
            resolve();
          },
        };
        sleepers.add(sleeper);
        signal?.addEventListener("abort", sleeper.wake);
      }),
    advance: async (ms) => {
      const target = now + ms;
      await act(async () => {
        for (;;) {
          const due = [...sleepers].filter((sleeper) => sleeper.at <= target).sort((a, b) => a.at - b.at)[0];
          if (due === undefined) break;
          now = Math.max(now, due.at);
          due.wake();
          await flush();
        }
        now = target;
        await flush();
      });
    },
  };
}

/** The storage entries of a sign-in for `account` as core writes them, its token expiring at `expiresAt` (ms). */
export function storedSignIn(account: string, expiresAt: number): Record<string, string> {
  return {
    [TOKEN_KEY]: token({ sub: account, exp: Math.floor(expiresAt / 1000) }),
    [ACCOUNT_KEY]: account.toLowerCase(),
  };
}

/**
 * `wallet.holdNext(method)`, answered when the test ends unless the test has answered it: a press still waiting would
 * keep running in the module's Atlas store through the file's later tests.
 */
export function holdNext(
  wallet: { holdNext(method: string): { release(): void; reject(error: unknown): void } },
  method: string,
) {
  const held = wallet.holdNext(method);
  onTestFinished(async () => {
    held.release();
    await act(flush);
  });
  return held;
}

/** Whether storage holds each half of a sign-in. */
export const stored = (t: { readonly items: Map<string, string> }) => ({
  token: t.items.has(TOKEN_KEY),
  account: t.items.has(ACCOUNT_KEY),
});

/** Atlas's answer to the settings read (GetUser), with no wait before the next change. */
export const settingsAnswer = (email: string | null, isEmailVerified = false): AtlasAnswer =>
  data({ user: { email, isEmailVerified, emailUpdateableAt: null } });

/** A storage event in this tab, as the browser fires one for another tab's write; `init` may carry anything. */
export function fireStorageEvent(init: StorageEventInit = {}): void {
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", init));
  });
}

/** Another tab writing to the storage whose items are `items`: a write that changes them fires the event, as browsers do. */
export function otherTab(items: Map<string, string>) {
  const tab = secondTab(items);
  return {
    setItem(key: string, value: string): void {
      const oldValue = items.get(key) ?? null;
      if (oldValue === value) return;
      tab.setItem(key, value);
      fireStorageEvent({ key, oldValue, newValue: value });
    },
    removeItem(key: string): void {
      const oldValue = items.get(key) ?? null;
      if (oldValue === null) return;
      tab.removeItem(key);
      fireStorageEvent({ key, oldValue, newValue: null });
    },
  };
}

interface AtlasServicesOptions {
  /** The adapter over a test wallet's config for page tests, or a double for data tests. */
  readonly wallet: CoreWallet;
  /** The same storage the render gets; undefined: the browser denies storage. */
  readonly storage: Storage | undefined;
  /** Default: the app's config, which names an Atlas API in tests. */
  readonly config?: CourtConfig;
}

/** Services for framedRoutes or for data tests (`Wrapper`), with the Atlas session on `transport` and `clock`. */
export function atlasServices({ wallet, storage, config = courtConfig }: AtlasServicesOptions) {
  const transport = atlasTransport();
  const clock = steppedClock();
  const services: Services = {
    ...createServices(config, storage, wallet),
    atlas: createAtlasSession({ storage, fetch: transport.fetch, clock }),
  };
  const client = createQueryClient();
  function Wrapper({ children }: { readonly children?: ReactNode }) {
    return (
      <QueryProvider client={client}>
        <ServicesProvider services={services}>{children}</ServicesProvider>
      </QueryProvider>
    );
  }
  return { services, transport, clock, client, Wrapper };
}
