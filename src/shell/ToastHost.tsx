import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { stakeTokenId } from "../core/index.ts";
import { stakeLabel, stakeResultWords, useSendToasts, type SendEntry, type StakeTone } from "../data/index.ts";
import { formatExactAmount, SectionBoundary, shortenAddress } from "../ui/index.ts";
import { reportRenderError } from "./sentry.ts";
import { ToastStack } from "./ToastStack.tsx";
import { createToastStore, type Toast, type ToastStore } from "./toastStore.ts";

const ToastContext = createContext<ToastStore | null>(null);

/** An outcome toast closes by itself after 10 s of the page being visible; its close control closes it sooner. */
const OUTCOME_MS = 10_000;

/** PushMessage draws a success, error or sync mark only: an info or warning result takes the sync mark. */
const VARIANT: Record<StakeTone, Toast["variant"]> = {
  success: "success",
  info: "sync",
  warning: "sync",
  error: "error",
};

/** A stake amount as the page shows amounts: grouped in the browser's locale, every digit, with its token. */
const stakeAmount = (entry: SendEntry) => (value: bigint) => formatExactAmount(value, stakeTokenId(entry.chainId));

/**
 * The app's toasts: one store for the document's frame, shown at the foot of the screen. A send's result whose surface
 * was gone when it arrived comes here as an outcome toast, keyed by its press, so a later result of the same press
 * replaces it and two presses never do.
 */
export function ToastHost({ children }: { readonly children?: ReactNode }) {
  const [store] = useState(createToastStore);
  const toasts = useSyncExternalStore(store.subscribe, store.list);
  const showOutcome = useCallback(
    (entry: SendEntry) => {
      const { result } = entry;
      if (result === undefined) return;
      const format = { amount: stakeAmount(entry), account: (account: string) => shortenAddress(account) };
      const words = stakeResultWords(entry, result, "toast", format);
      store.push(
        {
          key: entry.id,
          variant: VARIANT[words.tone],
          title: stakeLabel(entry, result, format),
          message: words.text,
          ...(words.transaction && entry.hash !== undefined
            ? { transaction: { chainId: entry.chainId, hash: entry.hash } }
            : {}),
        },
        OUTCOME_MS,
        { visibleOnly: true },
      );
    },
    [store],
  );
  useSendToasts(showOutcome);
  return (
    <ToastContext.Provider value={store}>
      {children}
      <SectionBoundary failure="A message could not be shown." onError={reportRenderError}>
        <ToastStack toasts={toasts} onClose={store.dismiss} />
      </SectionBoundary>
    </ToastContext.Provider>
  );
}

/** The frame's toast store, for the shell's own toasts. */
export function useToasts(): ToastStore {
  const store = useContext(ToastContext);
  if (store === null) throw new Error("useToasts is used outside ToastHost.");
  return store;
}
