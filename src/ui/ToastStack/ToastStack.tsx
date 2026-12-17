import { PushMessage } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { useEffect, useRef } from "react";
import { TransactionLine } from "../TransactionLine/index.ts";
import { isTxHash } from "../TxLink/index.ts";
import type { Toast } from "./toastStore.ts";

export interface ToastStackProps {
  toasts: readonly Toast[];
  /** Called with a toast's key when its close control is pressed (toasts with a message have one). */
  onClose?: (key: string) => void;
  /** Extra classes, merged last. */
  className?: string;
}

/** The close control's name: PushMessage's own close is an unnamed 8 px glyph. */
const CLOSE = "Close";

/**
 * A toast with a message: the library's PushMessage with its close control, which grows to a named 24 px target, a
 * height that follows the text, and the transaction's link under the message in the text column (PushMessage takes
 * text only). The wrapper is the one surface, in PushMessage's own fill colour, so the link line shares it.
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
 * The toasts at the foot of the screen (right-aligned from 640 px), each on the library's fill with the mark of its
 * kind. A toast without a message is the library's small PushMessage with the whole sentence as its title and no close
 * control; one with a message (a send's outcome) is MessageToast. Errors are in an alert region and the rest in a
 * status region, because PushMessage has no role of its own; the regions stay mounted, so a toast added to them is
 * announced. The stack is a React Aria top layer, as the library's dialogs know it: with a window open it stays out of
 * the window's aria-hidden, a press on it does not close the window, and focus may move to its close control.
 */
export function ToastStack({ toasts, onClose = () => undefined, className }: Readonly<ToastStackProps>) {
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
            className="animate-fade-in h-auto min-h-12 w-75 max-w-full motion-reduce:animate-none"
          />
        ) : (
          <MessageToast key={toast.key} toast={toast} onClose={onClose} />
        ),
      );
  return (
    <div
      data-react-aria-top-layer="true"
      className={cn(
        "pointer-events-none fixed inset-x-4 bottom-4 z-40 flex flex-col items-center gap-2 sm:items-end",
        className,
      )}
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
