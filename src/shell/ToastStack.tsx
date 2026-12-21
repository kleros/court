import { useEffect, useRef } from "react";
import { cn, isTxHash, PushMessage, TransactionLine } from "../ui/index.ts";
import type { Toast } from "./toastStore.ts";

interface ToastStackProps {
  toasts: readonly Toast[];
  /** Called with a toast's key when its close control is pressed (toasts with a message have one). */
  onClose?: (key: string) => void;
}

/** The close control's name: PushMessage's own close is an unnamed 8 px glyph. */
const CLOSE = "Close";

/**
 * The transaction's link sits under PushMessage, which takes text only. The wrapper is the one surface, in PushMessage's
 * own fill colour, so the link line shares it.
 */
function MessageToast({ toast, onClose }: { readonly toast: Toast; readonly onClose: (key: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // The store takes any string as a hash; the line and its padding show only for a real one, so no empty line shows.
  const transaction =
    toast.transaction !== undefined && isTxHash(toast.transaction.hash) ? toast.transaction : undefined;
  // The library's close button takes no props of its own: it is named after each render.
  useEffect(() => {
    ref.current?.querySelector(":scope > div > button")?.setAttribute("aria-label", CLOSE);
  });
  return (
    <div
      ref={ref}
      className="animate-fade-in rounded-base bg-klerosUIComponentsPrimaryBlue pointer-events-auto max-w-full overflow-hidden motion-reduce:animate-none"
    >
      <PushMessage
        variant={toast.variant}
        title={toast.title}
        msg={toast.message}
        callback={() => {
          onClose(toast.key);
        }}
        // PushMessage's own close grows to a 24 px target, and the toast's height follows its text.
        className={cn(
          "h-auto max-w-full bg-transparent pr-12",
          "[&>button]:top-3 [&>button]:right-3 [&>button]:size-6 [&>button]:items-center [&>button]:justify-center",
          transaction !== undefined && "pb-1",
        )}
      />
      {transaction === undefined ? null : (
        <p className="text-klerosUIComponentsWhiteBackground flex gap-4 pr-12 pb-4 pl-6 text-sm">
          <span aria-hidden="true" className="w-8 shrink-0" />
          <span>
            <TransactionLine
              chainId={transaction.chainId}
              hash={transaction.hash}
              className="text-klerosUIComponentsWhiteBackground"
            />
          </span>
        </p>
      )}
    </div>
  );
}

/**
 * Errors are in an alert region and the rest in a status region, because PushMessage has no role of its own; the
 * regions stay mounted, so a toast added to them is announced. The stack is a React Aria top layer, as the library's
 * dialogs know it: with a window open it stays out of the window's aria-hidden, a press on it does not close the
 * window, and focus may move to its close control. It is drawn over every popover and window but the wallet's, above
 * the z-index 100000 react-aria gives a popover, so a toast that comes while one is open shows whole.
 */
export function ToastStack({ toasts, onClose = () => undefined }: Readonly<ToastStackProps>) {
  const region = (variants: readonly Toast["variant"][]) =>
    toasts
      .filter((toast) => variants.includes(toast.variant))
      .map((toast) =>
        toast.message === undefined ? (
          <PushMessage
            key={toast.key}
            small
            variant={toast.variant}
            title={toast.title}
            callback={() => undefined}
            // A title can be Atlas's own words, which may hold a run with no space: it breaks inside the toast.
            className="animate-fade-in h-auto min-h-12 w-75 max-w-full wrap-anywhere motion-reduce:animate-none"
          />
        ) : (
          <MessageToast key={toast.key} toast={toast} onClose={onClose} />
        ),
      );
  return (
    <div
      data-react-aria-top-layer="true"
      className="pointer-events-none fixed inset-x-4 bottom-4 z-100001 flex flex-col items-center gap-2 sm:items-end"
    >
      <div role="alert" className="flex max-w-full flex-col items-center gap-2 sm:items-end">
        {region(["error"])}
      </div>
      <div role="status" className="flex max-w-full flex-col items-center gap-2 sm:items-end">
        {region(["success", "sync"])}
      </div>
    </div>
  );
}
