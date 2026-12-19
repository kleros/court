import { AlertMessage } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";

export interface LiveNoticeProps {
  variant: "info" | "success" | "warning" | "error";
  title: string;
  msg: string;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A notice that is announced when it appears: the library's AlertMessage inside a live region, an alert for an error
 * and a status otherwise, because AlertMessage has no role of its own.
 */
export function LiveNotice({ variant, title, msg, className }: Readonly<LiveNoticeProps>) {
  return (
    <div role={variant === "error" ? "alert" : "status"} className={cn("w-full", className)}>
      <AlertMessage variant={variant} title={title} msg={msg} className="w-full" />
    </div>
  );
}
