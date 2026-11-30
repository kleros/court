/** A toast: a short message shown for a few seconds. */
export interface Toast {
  /** A toast pushed with the key of one on screen replaces it. */
  readonly key: string;
  readonly variant: "success" | "error" | "sync";
  /** The whole sentence: a small toast shows its title only. */
  readonly title: string;
}

export interface ToastStore {
  /** The toasts on screen, oldest first. */
  list(): readonly Toast[];
  subscribe(listener: () => void): () => void;
  /** Shows `toast` for `durationMs` (default 3 s); a toast with its key on screen is replaced and its time restarts. */
  push(toast: Toast, durationMs?: number): void;
  dismiss(key: string): void;
}

/** How long a toast stays when the push names no time: 3 seconds. */
const DEFAULT_DURATION_MS = 3000;

/** The app's toasts, one store per document. */
export function createToastStore(): ToastStore {
  let toasts: readonly Toast[] = [];
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  const set = (next: readonly Toast[]) => {
    toasts = next;
    for (const listener of listeners) listener();
  };
  const dismiss = (key: string) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (toasts.some((toast) => toast.key === key)) set(toasts.filter((toast) => toast.key !== key));
  };
  return {
    list: () => toasts,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    push(toast, durationMs = DEFAULT_DURATION_MS) {
      clearTimeout(timers.get(toast.key));
      set([...toasts.filter((shown) => shown.key !== toast.key), toast]);
      timers.set(
        toast.key,
        setTimeout(() => {
          dismiss(toast.key);
        }, durationMs),
      );
    },
    dismiss,
  };
}
