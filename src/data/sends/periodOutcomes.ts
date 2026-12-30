import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { CourtChainId } from "../../core/index.ts";

/** What a press of Pass Period or Execute Ruling ended with, as one code per text. */
export type PeriodResultCode =
  | "advanced"
  | "ruled"
  /** Mined, but the app could not confirm that it changed the case. */
  | "unknown"
  | "rejected"
  /** A check before the transaction request did not finish. */
  | "not-checked"
  /** The wallet did not answer a check before the transaction request. */
  | "timeout"
  /** The wallet left the transaction request unanswered: it can still be accepted there. */
  | "timeout-request"
  /** The wallet accepted the request after core stopped waiting. */
  | "late"
  /** The app cannot tell what came of a transaction it asked for. */
  | "not-told"
  | "reverted"
  /** Not seen on the chain by core's deadline. */
  | "pending"
  /** The case left the state it was pressed in. */
  | "state-changed"
  | "not-due"
  /** The contract would revert the transaction. */
  | "pass-refused"
  | "ruling-refused"
  | "wrong-account"
  | "wrong-chain"
  | "in-flight";

/** What a press waits for now. */
export type PeriodProgress = "checking" | "wallet" | "confirming";

/** The case, and the account that pressed. */
interface PeriodSubject {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}`;
  readonly disputeId: bigint;
}

interface PeriodResult {
  readonly code: PeriodResultCode;
  /** Chosen once, when the result arrived: the card while it shows the case for the account, else the shell's toast. */
  readonly delivery: "card" | "toast";
  /** The wallet showed another account when the result arrived, so its label names the press's account. */
  readonly otherAccount: boolean;
  /** Closed by the visitor; a later result of the same press shows again. */
  readonly dismissed: boolean;
}

/** One press of the button. */
export interface PeriodEntry extends PeriodSubject {
  /** The press id, also its toast's key. */
  readonly id: string;
  readonly progress: PeriodProgress;
  /** The transaction hash once the wallet answered with one. */
  readonly hash: `0x${string}` | undefined;
  /** The latest result; none while the press runs. */
  readonly result: PeriodResult | undefined;
}

export type PeriodResultEntry = PeriodEntry & { readonly result: PeriodResult };

let entries: readonly PeriodEntry[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const resultListeners = new Set<(entry: PeriodResultEntry) => void>();
/** The cards on screen, by the case and account each shows. */
const cards = new Set<PeriodSubject>();

/** Calls `listener` whenever a press starts, changes or goes; returns the unsubscribe. */
export function subscribePeriods(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function replace(next: readonly PeriodEntry[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

const sameSubject = (a: PeriodSubject, b: PeriodSubject) =>
  a.chainId === b.chainId && a.disputeId === b.disputeId && a.account.toLowerCase() === b.account.toLowerCase();

const hasResult = (entry: PeriodEntry): entry is PeriodResultEntry => entry.result !== undefined;

/** Results that a later one of the same press follows, once the wallet answers or the transaction is mined. */
const OPEN_RESULTS: readonly PeriodResultCode[] = ["timeout-request", "late", "pending"];

/** The subject's settled presses go, but for those whose result can still change. */
const withoutSettled = (subject: PeriodSubject) =>
  entries.filter(
    (entry) => !sameSubject(entry, subject) || !hasResult(entry) || OPEN_RESULTS.includes(entry.result.code),
  );

/** Whether a press of this account in this case has no result yet, also one pressed before its page was left. */
export const isPeriodRunning = (subject: PeriodSubject): boolean =>
  entries.some((entry) => sameSubject(entry, subject) && !hasResult(entry));

/** A new press's entry, in place of the subject's settled ones; returns its id. */
export function startPeriod(subject: PeriodSubject): string {
  nextId += 1;
  const id = `period-${String(nextId)}`;
  replace([...withoutSettled(subject), { ...subject, id, progress: "checking", hash: undefined, result: undefined }]);
  return id;
}

export function reportPeriod(id: string, now: Partial<Pick<PeriodEntry, "progress" | "hash">>): void {
  replace(entries.map((entry) => (entry.id === id ? { ...entry, ...now } : entry)));
}

/** A result of a press, in place of the one before it. `account`: the one the wallet shows now. */
export function deliverPeriod(id: string, code: PeriodResultCode, account: string): void {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return;
  const settled: PeriodResultEntry = {
    ...entry,
    result: {
      code,
      delivery: [...cards].some((card) => sameSubject(card, entry)) ? "card" : "toast",
      otherAccount: account.toLowerCase() !== entry.account.toLowerCase(),
      dismissed: false,
    },
  };
  replace(entries.map((candidate) => (candidate === entry ? settled : candidate)));
  for (const listener of resultListeners) listener(settled);
}

/** The visitor closed a result on the card. */
export function dismissPeriodResult(id: string): void {
  replace(
    entries.map((entry) =>
      entry.id === id && hasResult(entry) ? { ...entry, result: { ...entry.result, dismissed: true } } : entry,
    ),
  );
}

/**
 * The presses of one account in one case. The component that calls it is the card their results show on: while it is
 * mounted no result of theirs goes to a toast, and when it leaves the results that cannot change any more go with it.
 */
export function usePeriodOutcomes(
  chainId: CourtChainId,
  account: `0x${string}` | undefined,
  disputeId: bigint,
): { readonly running: PeriodEntry | undefined; readonly results: readonly PeriodResultEntry[] } {
  useEffect(() => {
    if (account === undefined) return;
    const card = { chainId, account, disputeId };
    cards.add(card);
    return () => {
      cards.delete(card);
      replace(withoutSettled(card));
    };
  }, [chainId, account, disputeId]);
  const all = useSyncExternalStore(subscribePeriods, () => entries);
  return useMemo(() => {
    const own = account === undefined ? [] : all.filter((entry) => sameSubject(entry, { chainId, account, disputeId }));
    return {
      running: own.find((entry) => !hasResult(entry)),
      results: own.filter(hasResult).filter(({ result }) => result.delivery === "card" && !result.dismissed),
    };
  }, [all, chainId, account, disputeId]);
}

/**
 * Hands `show` each result delivered to the toast from now on, and `dismiss` the id of each press whose result its card
 * shows, because the press's toast then says what came before it.
 */
export function usePeriodToasts(show: (entry: PeriodResultEntry) => void, dismiss: (id: string) => void): void {
  useEffect(() => {
    const onResult = (entry: PeriodResultEntry) => {
      if (entry.result.delivery === "toast") show(entry);
      else dismiss(entry.id);
    };
    resultListeners.add(onResult);
    return () => {
      resultListeners.delete(onResult);
    };
  }, [show, dismiss]);
}
