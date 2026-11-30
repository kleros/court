import { PushMessage } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import type { Toast } from "./toastStore.ts";

export interface ToastStackProps {
  toasts: readonly Toast[];
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The toasts at the foot of the screen (right-aligned from 640 px), each the library's small PushMessage with the whole
 * sentence as its title and no close control. Errors are in an alert region and the rest in a status region, because
 * PushMessage has no role of its own; the regions stay mounted, so a toast added to them is announced.
 */
export function ToastStack({ toasts, className }: Readonly<ToastStackProps>) {
  const region = (variants: readonly Toast["variant"][]) =>
    toasts
      .filter((toast) => variants.includes(toast.variant))
      .map((toast) => (
        <PushMessage
          key={toast.key}
          small
          variant={toast.variant}
          title={toast.title}
          callback={() => undefined}
          className="animate-fade-in h-auto min-h-12 w-75 max-w-full motion-reduce:animate-none"
        />
      ));
  return (
    <div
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
