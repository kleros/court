import { useEffect, useId, useMemo, useSyncExternalStore } from "react";
import type { CourtChainId, StakeCheck, StakingReadResult } from "../../core/index.ts";

/** What a stake send ended with, as one code per text: core's outcomes and errors, and the late stages. */
export type StakeResultCode =
  | "applied"
  | "queued"
  /** Confirmed, outcome not readable. */
  | "unknown"
  | "reverted"
  /** No receipt by core's deadline; the hash is still watched. */
  | "pending-hash"
  /** The wallet answered with something that is not a transaction hash. */
  | "pending-nohash"
  /** The wallet left the chain read unanswered: nothing was asked for. */
  | "timeout-read"
  /** The wallet left the transaction request unanswered. */
  | "timeout-request"
  /** The wallet answered the request after core stopped waiting; its receipt is watched. */
  | "late-waiting"
  | "rejected"
  /** wallet-error, failed and invalid-plan: no reason the app can name. */
  | "failed"
  | "wrong-account"
  | "wrong-chain"
  | "read-failed"
  | "blocked"
  /** The fresh check differs from the plan's. */
  | "changed"
  /** The stake the change was typed on moved. */
  | "base-changed"
  | "in-flight";

/** Where a send stands until its result. */
export type SendPhase = "checking" | "wallet" | "confirming" | "settled";

/** The chain, account and court a send is for, and a surface shows. */
export interface SendSubject {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}`;
  readonly court: bigint;
}

export interface SendResult {
  readonly code: StakeResultCode;
  /** blocked, changed, base-changed: the fresh check. */
  readonly check?: StakeCheck;
  /** The fresh state the send ended with, when it read one. */
  readonly state?: StakingReadResult;
  /** Chosen once, when the result arrived: the surface that pressed, or the shell's toast. */
  readonly delivery: "origin" | "toast";
  /** The wallet showed another account when the result arrived, so its label names the send's account. */
  readonly otherAccount: boolean;
  /** Closed by the juror on its surface; a later result of the same send shows again. */
  readonly dismissed: boolean;
}

/** One press's send: one entry per press, kept for the document. */
export interface SendEntry extends SendSubject {
  /** The press id, also its toast's key. */
  readonly id: string;
  readonly family: "stake";
  /** The surface that pressed (useSendOrigin). */
  readonly origin: string;
  /** The court's name as the surface showed it. */
  readonly label: string;
  /** The absolute stake asked for. */
  readonly value: bigint;
  /** The stake the change was typed on; absent for a send that does not carry it (Unstake All). */
  readonly base?: bigint;
  readonly phase: SendPhase;
  /** The transaction hash once the wallet answered with one. */
  readonly hash?: `0x${string}`;
  /** The latest result; a late outcome replaces an earlier one. */
  readonly result?: SendResult;
}

let entries: readonly SendEntry[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const toastListeners = new Set<(entry: SendEntry) => void>();
/** The surfaces mounted now, by origin, with the subject each presents. */
const origins = new Map<string, SendSubject>();

/** Calls `listener` whenever an entry starts or changes; returns the unsubscribe. */
export function subscribeSends(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const sameSubject = (a: SendSubject, b: SendSubject) =>
  a.chainId === b.chainId && a.account.toLowerCase() === b.account.toLowerCase() && a.court === b.court;

function change(id: string, next: (entry: SendEntry) => SendEntry): SendEntry | undefined {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return undefined;
  const changed = next(entry);
  entries = entries.map((candidate) => (candidate === entry ? changed : candidate));
  for (const listener of listeners) listener();
  return changed;
}

/** A new press's entry, in the checking phase; returns its id. */
export function startSend(fields: Omit<SendEntry, "id" | "phase" | "hash" | "result">): string {
  nextId += 1;
  const id = `send-${String(nextId)}`;
  entries = [...entries, { ...fields, id, phase: "checking" }];
  for (const listener of listeners) listener();
  return id;
}

/** The send moved on before its result (the wallet prompt, then its hash). */
export function sendProgress(id: string, phase: SendPhase, hash?: `0x${string}`): void {
  change(id, (entry) => ({ ...entry, phase, ...(hash === undefined ? {} : { hash }) }));
}

/**
 * A result for the send: shown where it is decided now, once: on the surface that pressed when it is still
 * mounted and presents the send's chain, account and court, else as a toast. A surface that leaves after it showed a
 * result takes it along; no toast follows.
 */
export function deliver(
  id: string,
  result: Pick<SendResult, "code" | "check" | "state">,
  current: { readonly account: string; readonly hash?: `0x${string}` },
): void {
  const delivered = change(id, (entry) => {
    const surface = origins.get(entry.origin);
    return {
      ...entry,
      phase: "settled",
      ...(current.hash === undefined ? {} : { hash: current.hash }),
      result: {
        ...result,
        delivery: surface !== undefined && sameSubject(surface, entry) ? "origin" : "toast",
        otherAccount: current.account.toLowerCase() !== entry.account.toLowerCase(),
        dismissed: false,
      },
    };
  });
  if (delivered?.result?.delivery === "toast") for (const listener of toastListeners) listener(delivered);
}

/** The juror closed the result on the surface that shows it. */
export function dismissResult(id: string): void {
  change(id, (entry) =>
    entry.result === undefined ? entry : { ...entry, result: { ...entry.result, dismissed: true } },
  );
}

/**
 * A surface that sends: its origin, for each press it makes, and the entries of its own presses for the subject it
 * presents now, but for one whose latest result went to a toast (shown once: a surface that comes back to the subject
 * does not show it again). While mounted with a subject it is where those presses' results show.
 */
export function useSendOrigin(subject: SendSubject | undefined): {
  readonly origin: string;
  readonly entries: readonly SendEntry[];
} {
  const origin = useId();
  const chainId = subject?.chainId;
  const account = subject?.account;
  const court = subject?.court;
  useEffect(() => {
    if (chainId === undefined || account === undefined || court === undefined) return undefined;
    origins.set(origin, { chainId, account, court });
    return () => {
      origins.delete(origin);
    };
  }, [origin, chainId, account, court]);
  const all = useSyncExternalStore(subscribeSends, () => entries);
  const own = useMemo(
    () =>
      chainId === undefined || account === undefined || court === undefined
        ? []
        : all.filter(
            (entry) =>
              entry.origin === origin &&
              entry.result?.delivery !== "toast" &&
              sameSubject(entry, { chainId, account, court }),
          ),
    [all, origin, chainId, account, court],
  );
  return { origin, entries: own };
}

/** The courts of the sends `which` picks for this chain and account that have no result yet. */
function useOpenSendCourts(
  chainId: number,
  account: string | undefined,
  which: (entry: SendEntry) => boolean,
): readonly bigint[] {
  // One string as the snapshot (the courts, space-separated), so an unrelated entry's change renders nothing again.
  const sending = useSyncExternalStore(subscribeSends, () =>
    account === undefined
      ? ""
      : entries
          .filter(
            (entry) =>
              entry.result === undefined &&
              entry.chainId === chainId &&
              entry.account.toLowerCase() === account.toLowerCase() &&
              which(entry),
          )
          .map((entry) => entry.court.toString())
          .join(" "),
  );
  return useMemo(() => (sending === "" ? [] : sending.split(" ").map(BigInt)), [sending]);
}

/** The courts with a stake send of this chain and account that has no result yet, whichever surface pressed it. */
export function useSendingCourts(chainId: number, account: string | undefined): readonly bigint[] {
  return useOpenSendCourts(chainId, account, () => true);
}

/**
 * The courts with an Unstake All of this chain and account that has no result yet: a court card shows its own Unstake
 * All as busy after the window that pressed it closed. Unstake All is the one send without a base: a stake window's
 * plan always carries one, or there is no send.
 */
export function useUnstakingCourts(chainId: number, account: string | undefined): readonly bigint[] {
  return useOpenSendCourts(chainId, account, (entry) => entry.base === undefined);
}

/** Calls `onToast` with each result delivered to the toast from now on (the shell's ToastHost). */
export function useSendToasts(onToast: (entry: SendEntry) => void): void {
  useEffect(() => {
    toastListeners.add(onToast);
    return () => {
      toastListeners.delete(onToast);
    };
  }, [onToast]);
}
