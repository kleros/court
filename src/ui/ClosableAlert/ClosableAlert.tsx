import { AlertMessage, Button } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface ClosableAlertProps {
  variant: "success" | "info" | "warning" | "error";
  /** The first sentence, in the variant's colour. */
  title: string;
  /** The rest of the text, if any. */
  msg?: string;
  /** A small line above the box naming what it is about ("Humanity Court on Ethereum Mainnet"). */
  label?: string;
  /** Lines under the box: AlertMessage takes text only, so a link or bold words go here. */
  children?: ReactNode;
  /** Pressed on the icon-only Close beside the text. */
  onClose: () => void;
  /** How assistive tech hears it when it appears: polite, at once, or only when read. */
  role: "status" | "alert" | "note";
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The library's AlertMessage with a Close of its own (a small icon-only Button named "Close" in its top right corner),
 * an optional label line above it and lines of its own under it. The box is the library's own look (its mark, border
 * and title in the variant's colour, its message in the text colour); the lines under it are in the text colour too,
 * unless a line sets its own.
 */
export function ClosableAlert({
  variant,
  title,
  msg = "",
  label,
  children,
  onClose,
  role,
  className,
}: Readonly<ClosableAlertProps>) {
  return (
    <div role={role} className={cn("flex flex-col gap-2", className)}>
      {label === undefined ? null : (
        <p className="text-klerosUIComponentsSecondaryText text-sm font-semibold">{label}</p>
      )}
      <div className="@container relative">
        <AlertMessage
          variant={variant}
          title={title}
          msg={msg}
          // With large text on a phone the words take the whole width, under the mark and the Close.
          className="pr-12 wrap-anywhere @max-3xs:grid-cols-1 @max-3xs:px-4"
        />
        <Button variant="secondary" small text="Close" onPress={onClose} className="absolute top-3 right-3 p-1">
          <StrokeIcon name="close" className="size-4" />
        </Button>
      </div>
      {children === undefined ? null : <div className="flex flex-col gap-1 text-sm">{children}</div>}
    </div>
  );
}
