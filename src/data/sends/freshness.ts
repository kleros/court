import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import type { StakingRead } from "../../core/index.ts";
import { queryKey, type QueryKind } from "../queryKeys.ts";

/** A "staking" query's data: the read and the mark taken when the read started. */
export interface StakingAnswer {
  readonly read: StakingRead;
  readonly started: number;
}

let marks = 0;

/** A number larger than every one given before: a read takes one as it starts, a send's result as it arrives. */
export const nextMark = () => ++marks;

/**
 * What a staking answer for an account needs after the results of sends for it: a block at or after the newest block
 * a result showed (`block`: its receipt's, and its fresh state's), and a read started after the last result that had
 * no receipt (`after`). A result only ever raises it: an older receipt that comes late never lets older figures back.
 */
export interface Floor {
  readonly block?: bigint;
  readonly after?: number;
}

interface Floors {
  readonly bySubject: Map<string, Floor>;
  readonly listeners: Set<() => void>;
}

/** Per QueryClient, as the answers they judge: a new client (a test's) starts with none. */
const perClient = new WeakMap<QueryClient, Floors>();

function floorsOf(client: QueryClient): Floors {
  let floors = perClient.get(client);
  if (floors === undefined) {
    floors = { bySubject: new Map(), listeners: new Set() };
    perClient.set(client, floors);
  }
  return floors;
}

const subjectKey = (chainId: number, account: string) => `${String(chainId)}/${account.toLowerCase()}`;

/** The later of two blocks, either of which may be missing. */
const later = (a: bigint | undefined, b: bigint | undefined) => (a === undefined || (b !== undefined && b > a) ? b : a);

/**
 * A send for this chain and account had a result: from now on its staking answers need to be newer than it, by the
 * blocks it showed (`receiptBlock`, `stateBlock`: its fresh state's read), and without a receipt by the time it came.
 */
export function markResult(
  client: QueryClient,
  chainId: number,
  account: string,
  seen: { readonly receiptBlock?: bigint; readonly stateBlock?: bigint },
): void {
  const floors = floorsOf(client);
  const key = subjectKey(chainId, account);
  const before = floors.bySubject.get(key);
  const block = later(before?.block, later(seen.receiptBlock, seen.stateBlock));
  const after = seen.receiptBlock === undefined ? nextMark() : before?.after;
  floors.bySubject.set(key, {
    ...(block === undefined ? {} : { block }),
    ...(after === undefined ? {} : { after }),
  });
  for (const listener of floors.listeners) listener();
}

/** The chain and account a send was pressed for. */
interface Subject {
  readonly chainId: number;
  readonly account: string;
}

/**
 * First after a send's result, for its chain and account: the reads of `kinds` begun before it are cancelled, so none
 * of their answers lands after it, and its blocks are marked (markResult). A sender whose result brought a fresh state
 * then puts it into its query, before readKindsAgain.
 */
export async function cancelOlderReads(
  client: QueryClient,
  { chainId, account }: Subject,
  kinds: readonly QueryKind[],
  seen: Parameters<typeof markResult>[3],
): Promise<void> {
  await Promise.all(kinds.map((kind) => client.cancelQueries({ queryKey: queryKey(kind, chainId, account) })));
  markResult(client, chainId, account, seen);
}

/** Last after a send's result: `kinds` are read again for its chain and account, at once where a view shows them. */
export function readKindsAgain(client: QueryClient, { chainId, account }: Subject, kinds: readonly QueryKind[]): void {
  for (const kind of kinds) void client.invalidateQueries({ queryKey: queryKey(kind, chainId, account) });
}

/** The floor of this chain and account, if a send for them had a result. */
export function useFloor(chainId: number, account: string | undefined): Floor | undefined {
  const floors = floorsOf(useQueryClient());
  const subscribe = useCallback(
    (listener: () => void) => {
      floors.listeners.add(listener);
      return () => {
        floors.listeners.delete(listener);
      };
    },
    [floors],
  );
  return useSyncExternalStore(subscribe, () =>
    account === undefined ? undefined : floors.bySubject.get(subjectKey(chainId, account)),
  );
}

/** Whether a read that started at `started` began after the view opened (`opened`) and after the last result that
 * had no receipt. */
export function startedAfter(started: number, opened: number, floor: Floor | undefined): boolean {
  return started > opened && (floor?.after === undefined || started > floor.after);
}

/** Whether `answer` may let a send go out: read after the view opened (`opened`) and newer than every result. */
export function isFresh(answer: StakingAnswer, opened: number, floor: Floor | undefined): boolean {
  return (
    startedAfter(answer.started, opened, floor) &&
    (floor?.block === undefined || answer.read.blockNumber >= floor.block)
  );
}
