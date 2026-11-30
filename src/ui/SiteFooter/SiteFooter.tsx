import { cn } from "@kleros/ui-components-library/kit";

export interface SiteFooterProps {
  /** Extra classes, merged last. */
  className?: string;
}

/** The footer on the page grid: "Kleros Court" in the middle, in wide caps. */
export function SiteFooter({ className }: Readonly<SiteFooterProps>) {
  return (
    <footer className={cn("mt-auto flex min-h-16 items-center", className)}>
      <div className="mx-auto flex w-full max-w-6xl justify-center px-4">
        <p className="text-xs font-semibold tracking-widest uppercase font-stretch-125%">Kleros Court</p>
      </div>
    </footer>
  );
}
