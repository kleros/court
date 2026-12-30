import { useEffect, useId, useMemo, useSyncExternalStore } from "react";
import type { AtlasLine, AtlasWords } from "./atlasWords.ts";

/** The control an Atlas press came from. */
export type AtlasAction = "sign-in" | "save" | "resend" | "unsubscribe";

/** One Atlas press, from its start until its line is shown and its view or toast is gone. */
interface AtlasEntry {
  /** Also its toast's key. */
  readonly id: string;
  /** The account it was pressed for (compared in any letter case). */
  readonly account: string;
  readonly label: AtlasAction;
  /** The mounted view that pressed (useAtlasOrigin). */
  readonly origin: string;
  /** "held": core has the result, but the wallet still holds the press's signature: the result waits for its answer. */
  readonly phase: "running" | "held" | "settled";
  /** Where its line shows, chosen once at delivery. */
  readonly result?: { readonly delivery: "origin" | "toast"; readonly line: AtlasLine };
}

/** A press's line with the press's id: a toast's key, and what a view keys the line's alert on. */
export interface AtlasPressLine {
  readonly id: string;
  readonly line: AtlasLine;
}

let entries: readonly AtlasEntry[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const toastListeners = new Set<(toast: AtlasPressLine) => void>();
/** The views mounted now, by origin, with the account each presents. */
const origins = new Map<string, string>();

/** Whether `a` is `b` in any letter case; never when `b` is undefined. */
export const sameAccount = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function set(next: readonly AtlasEntry[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

const shownOn = (origin: string) => (entry: AtlasEntry) =>
  entry.origin === origin && entry.result?.delivery === "origin";

/**
 * A new press's entry; undefined while a press of the account is still running, so one account has one Atlas
 * press at a time whichever view pressed. The line its view shows goes: a view shows one press's line at most. So does
 * a held result of the account, which would show after this press's start.
 */
export function startAtlasPress({
  account,
  label,
  origin,
}: Pick<AtlasEntry, "account" | "label" | "origin">): string | undefined {
  if (entries.some((entry) => entry.phase === "running" && sameAccount(entry.account, account))) return undefined;
  nextId += 1;
  const id = `atlas-${String(nextId)}`;
  const shown = shownOn(origin);
  const replaced = (entry: AtlasEntry) =>
    shown(entry) || (entry.phase === "held" && sameAccount(entry.account, account));
  // Field by field: the caller's object may carry more (the settings, an email), which the store never keeps.
  set([...entries.filter((entry) => !replaced(entry)), { id, account, label, origin, phase: "running" }]);
  return id;
}

/** The press stops running, and its result waits for deliverAtlas (phase "held"). */
export function holdAtlasResult(id: string): void {
  set(entries.map((entry) => (entry.id === id ? { ...entry, phase: "held" } : entry)));
}

/**
 * The press's result, shown once where it is decided now: nowhere when the wallet shows another account or none
 * (`shown`, read at delivery) or the words have no line; inline on the view that pressed while it is mounted; else as a
 * toast. A successful Unsubscribe signs the account out, so its view gives way to the signed-out one: its line always
 * goes to the toast.
 */
export function deliverAtlas(id: string, words: AtlasWords, shown: string | undefined): void {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return;
  if (typeof words === "string" || !sameAccount(entry.account, shown)) {
    set(entries.filter((candidate) => candidate !== entry));
    return;
  }
  const inline =
    !(entry.label === "unsubscribe" && words.tone === "success") &&
    sameAccount(entry.account, origins.get(entry.origin));
  const delivery = inline ? "origin" : "toast";
  set(
    entries.map((candidate) =>
      candidate === entry ? { ...entry, phase: "settled", result: { delivery, line: words } } : candidate,
    ),
  );
  if (delivery === "toast") for (const listener of toastListeners) listener({ id, line: words });
}

/**
 * A view that presses: its origin, for each press it makes, and the line of its press that showed here. The origin is
 * new at every mount, so a reopened or remounted view never shows an earlier press's line; the line goes when the
 * view unmounts or its account changes.
 */
export function useAtlasOrigin(account: string): { readonly origin: string; readonly line?: AtlasPressLine } {
  const origin = useId();
  useEffect(() => {
    origins.set(origin, account);
    return () => {
      origins.delete(origin);
      const shown = shownOn(origin);
      set(entries.filter((entry) => !shown(entry)));
    };
  }, [origin, account]);
  const all = useSyncExternalStore(subscribe, () => entries);
  return useMemo(() => {
    const shown = all.find(shownOn(origin));
    return shown?.result === undefined ? { origin } : { origin, line: { id: shown.id, line: shown.result.line } };
  }, [all, origin]);
}

/** The control of the account's running press, whichever view pressed it: a reopened view shows it busy. */
export function useAtlasPending(account: string): AtlasAction | undefined {
  return useSyncExternalStore(
    subscribe,
    () => entries.find((entry) => entry.phase === "running" && sameAccount(entry.account, account))?.label,
  );
}

/**
 * Hands `show` each line delivered to the toast from now on, and `dismiss` the id of each toast of an account other
 * than the one the wallet shows (`account`): a result for another account never stays on screen.
 */
export function useAtlasToasts(
  account: string | undefined,
  show: (toast: AtlasPressLine) => void,
  dismiss: (id: string) => void,
): void {
  useEffect(() => {
    toastListeners.add(show);
    return () => {
      toastListeners.delete(show);
    };
  }, [show]);
  useEffect(() => {
    const gone = entries.filter((entry) => entry.result?.delivery === "toast" && !sameAccount(entry.account, account));
    if (gone.length === 0) return;
    for (const entry of gone) dismiss(entry.id);
    set(entries.filter((entry) => !gone.includes(entry)));
  }, [account, dismiss]);
}
