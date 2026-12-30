import type { CourtChainId } from "../core/index.ts";

/** A toast: a short message shown for a few seconds. */
export interface Toast {
  /** A toast pushed with the key of one on screen replaces it. */
  readonly key: string;
  readonly variant: "success" | "error" | "sync";
  /** The whole sentence of a small toast; the label of a toast with a message. */
  readonly title: string;
  /** A toast with a message (a send's outcome) shows it under the title, with a close control. */
  readonly message?: string;
  /** The outcome's transaction, shown under the message as a link to its explorer. */
  readonly transaction?: { readonly chainId: CourtChainId; readonly hash: string };
}

export interface ToastStore {
  /** The toasts on screen, oldest first. */
  list(): readonly Toast[];
  subscribe(listener: () => void): () => void;
  /**
   * Shows `toast` for `durationMs` (default 3 s); a toast with its key on screen is replaced and its time restarts.
   * `visibleOnly`: the time counts only while the page is visible, so a toast that comes while the juror is in the
   * wallet app or another tab is still there when they return.
   */
  push(toast: Toast, durationMs?: number, options?: { readonly visibleOnly?: boolean }): void;
  /** Gives the toast with this key, while it is on screen, another message; its time goes on. */
  reword(key: string, message: string): void;
  dismiss(key: string): void;
}

/** How long a toast stays when the push names no time: 3 seconds. */
const DEFAULT_DURATION_MS = 3000;

interface Timer {
  /** Time left; counted down only while running. */
  remaining: number;
  readonly visibleOnly: boolean;
  running?: { readonly since: number; readonly handle: ReturnType<typeof setTimeout> };
}

/** The app's toasts, one store per document. */
export function createToastStore(): ToastStore {
  let toasts: readonly Toast[] = [];
  const timers = new Map<string, Timer>();
  const listeners = new Set<() => void>();
  const set = (next: readonly Toast[]) => {
    toasts = next;
    for (const listener of listeners) listener();
  };
  const stop = (key: string) => {
    const timer = timers.get(key);
    if (timer?.running !== undefined) clearTimeout(timer.running.handle);
    timers.delete(key);
    if (![...timers.values()].some((other) => other.visibleOnly))
      document.removeEventListener("visibilitychange", onVisibility);
  };
  const dismiss = (key: string) => {
    stop(key);
    if (toasts.some((toast) => toast.key === key)) set(toasts.filter((toast) => toast.key !== key));
  };
  const run = (key: string, timer: Timer) => {
    if (timer.running !== undefined || (timer.visibleOnly && document.hidden)) return;
    timer.running = {
      since: Date.now(),
      handle: setTimeout(() => {
        dismiss(key);
      }, timer.remaining),
    };
  };
  const pause = (timer: Timer) => {
    if (timer.running === undefined) return;
    clearTimeout(timer.running.handle);
    timer.remaining -= Date.now() - timer.running.since;
    timer.running = undefined;
  };
  function onVisibility() {
    for (const [key, timer] of timers) {
      if (!timer.visibleOnly) continue;
      if (document.hidden) pause(timer);
      else run(key, timer);
    }
  }
  return {
    list: () => toasts,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    push(toast, durationMs = DEFAULT_DURATION_MS, { visibleOnly = false } = {}) {
      stop(toast.key);
      set([...toasts.filter((shown) => shown.key !== toast.key), toast]);
      const timer: Timer = { remaining: durationMs, visibleOnly };
      timers.set(toast.key, timer);
      if (visibleOnly) document.addEventListener("visibilitychange", onVisibility);
      run(toast.key, timer);
    },
    reword(key, message) {
      set(toasts.map((toast) => (toast.key === key ? { ...toast, message } : toast)));
    },
    dismiss,
  };
}
