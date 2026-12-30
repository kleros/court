import type { QueryState } from "@tanstack/react-query";

/**
 * How long a live read waits before it reads again while the page is visible (none in the background), so an open page
 * shows within about a minute what others changed on chain.
 */
const LIVE_REFRESH_MS = 60_000;

/** A read of chain state that others may change: read on each mount and every LIVE_REFRESH_MS while visible. */
export const LIVE = { refetchInterval: LIVE_REFRESH_MS } as const;

/** What a followed read's timing goes by. */
type ReadTimes<T> = Pick<QueryState<T>, "data" | "dataUpdatedAt" | "errorUpdatedAt">;

/**
 * FOLLOW for an answer that shows a deadline (ms on the device's clock): also due at that deadline, when it comes
 * before the LIVE_REFRESH_MS are over.
 */
export function followWithDeadline<T>(deadline: (data: T) => number | null) {
  const lastRead = ({ dataUpdatedAt, errorUpdatedAt }: ReadTimes<T>) => Math.max(dataUpdatedAt, errorUpdatedAt);
  const wait = (state: ReadTimes<T>) => {
    const toDeadline = (state.data === undefined ? 0 : (deadline(state.data) ?? 0)) - lastRead(state);
    return toDeadline > 0 ? Math.min(toDeadline, LIVE_REFRESH_MS) : LIVE_REFRESH_MS;
  };
  return {
    refetchInterval: ({ state }: { readonly state: ReadTimes<T> }) => wait(state),
    refetchOnWindowFocus: ({ state }: { readonly state: ReadTimes<T> }) => Date.now() >= lastRead(state) + wait(state),
  };
}

/**
 * A read that keeps an open page true: read on each mount, and due again LIVE_REFRESH_MS after the last read ended. In
 * a hidden tab a read that is due waits for the return to the tab, which LIVE does not notice. Counted from the last
 * read, not from now: each render asks for the wait again, and a changed wait would start the timer anew.
 */
export const FOLLOW = followWithDeadline<unknown>(() => null);

/**
 * How long the court structure (each court's subcourts and policy address) waits before it is read again while the page
 * is visible: a whole walk is about two chain reads per court, and governance adds courts or changes a policy address
 * rarely, so a change shows within 10 minutes without a reload.
 */
const STRUCTURE_REFRESH_MS = 10 * 60_000;

/** The court structure: read on each mount and every STRUCTURE_REFRESH_MS while visible. */
export const STRUCTURE = { refetchInterval: STRUCTURE_REFRESH_MS } as const;

/**
 * A read whose answer is fixed for its key (a policy file is named by its content): kept for the document, also while
 * no view shows it, because TanStack would otherwise drop it 5 minutes after the last view and read it again. A failed
 * one holds no data, so the next view that mounts reads it again, unless the view's page limits that (courtReads'
 * retryFailedBefore).
 */
export const STATIC = { staleTime: Infinity, gcTime: Infinity } as const;

/** The account a personal read may go to: one there is, and never the zero address, which no wallet signs for. */
export function readableAccount(account: `0x${string}` | undefined): `0x${string}` | undefined {
  return account === undefined || /^0x0{40}$/i.test(account) ? undefined : account;
}

/**
 * `read`'s answer, unless the read was cancelled first. Taking the query's signal is what makes TanStack cancel a read
 * that no view shows any more (its query cancellation): the answer of a read begun for an account or chain the user
 * left is dropped, and a return to that subject starts a new read instead of joining the old one. Core's reads take no
 * signal, so the request itself runs to its end.
 */
export async function unlessCancelled<T>(signal: AbortSignal, read: Promise<T>): Promise<T> {
  const answer = await read;
  signal.throwIfAborted();
  return answer;
}
