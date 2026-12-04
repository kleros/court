import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { createToastStore, SectionBoundary, ToastStack, type ToastStore } from "../ui/index.ts";
import { reportRenderError } from "./sentry.ts";

const ToastContext = createContext<ToastStore | null>(null);

/** The app's toasts: one store for the document's frame, shown at the foot of the screen. */
export function ToastHost({ children }: { readonly children?: ReactNode }) {
  const [store] = useState(createToastStore);
  const toasts = useSyncExternalStore(store.subscribe, store.list);
  return (
    <ToastContext.Provider value={store}>
      {children}
      <SectionBoundary failure="A message could not be shown." onError={reportRenderError}>
        <ToastStack toasts={toasts} />
      </SectionBoundary>
    </ToastContext.Provider>
  );
}

/** The toast store, for the code that shows an outcome as a toast. */
export function useToasts(): ToastStore {
  const store = useContext(ToastContext);
  if (store === null) throw new Error("useToasts is used outside ToastHost.");
  return store;
}
