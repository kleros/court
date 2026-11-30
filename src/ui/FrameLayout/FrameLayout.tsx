import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { FacetGround } from "../FacetGround/index.ts";

export interface FrameLayoutProps {
  /** The header (or the minimal brand row of the crash screen). */
  header: ReactNode;
  /**
   * Notices under the header for the whole app, such as the contract-wallet warning; each shown notice gets the space
   * above it, so the region takes no room when it shows none.
   */
  banner?: ReactNode;
  /** The screen: its main element. */
  children: ReactNode;
  footer?: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The page frame: the ground under everything, then the header, the banner region, the screen and the footer, all on
 * the same 1152 px grid. The header stacks above the screen, so what drops from it paints over the cards.
 */
export function FrameLayout({ header, banner, children, footer, className }: Readonly<FrameLayoutProps>) {
  return (
    <div
      className={cn(
        "text-klerosUIComponentsPrimaryText relative flex min-h-screen flex-col overflow-hidden",
        className,
      )}
    >
      <FacetGround />
      <div className="relative z-20">{header}</div>
      {banner !== undefined && (
        <div className="relative z-10 mx-auto w-full max-w-6xl px-4 *:mt-2 lg:*:mt-6">{banner}</div>
      )}
      <div className="relative z-10 flex flex-1 flex-col">{children}</div>
      {footer !== undefined && <div className="relative z-10">{footer}</div>}
    </div>
  );
}
