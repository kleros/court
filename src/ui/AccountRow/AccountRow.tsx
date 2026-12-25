import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";

export interface AccountRowProps {
  /** What the row states, in SecondaryText. */
  label: string;
  /** The row's value as it shows now: the value itself, its loading Skeleton, or why it is not shown. */
  children: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

export function AccountRow({ label, children, className }: Readonly<AccountRowProps>) {
  return (
    <dl className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-1", className)}>
      <dt className="text-klerosUIComponentsSecondaryText">{label}</dt>
      <dd className="inline-flex min-w-0 items-center gap-2 font-semibold">{children}</dd>
    </dl>
  );
}
