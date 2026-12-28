import { cn } from "@kleros/ui-components-library/kit";
import { useId, type ReactNode } from "react";
import { Button } from "react-aria-components";
import { CardFrame } from "../CardFrame/index.ts";
import { ARIA_FOCUS_RING } from "../HeaderPopover/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface CollapseCardProps {
  /** The card's 24 px stroke icon, in the tab. */
  icon: ReactNode;
  /** The card's title, with its count when it has one. */
  title: string;
  /** Whether the card shows its body. */
  isOpen: boolean;
  /** Told the state a press asks for; the card opens or closes when `isOpen` follows. */
  onOpenChange: (isOpen: boolean) => void;
  /** The body, mounted only while the card is open. */
  children: ReactNode;
}

/** A full-width card that folds down to its title: the whole head is the button that opens and closes it. */
export function CollapseCard({ icon, title, isOpen, onOpenChange, children }: Readonly<CollapseCardProps>) {
  const bodyId = useId();
  return (
    <CardFrame
      icon={icon}
      bodyId={bodyId}
      head={
        <>
          <span className="block min-w-0 flex-1 py-3 pr-12 pl-4 text-lg font-semibold sm:self-center sm:pl-0">
            {title}
          </span>
          <StrokeIcon
            name="chevronDown"
            className={cn("absolute top-1/2 right-4 size-4 -translate-y-1/2 sm:right-6", isOpen && "rotate-180")}
          />
        </>
      }
      headRow={(row) => (
        <h2>
          {/* The focus ring is drawn inside the button, because the card cuts what is outside. */}
          <Button
            {...row}
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            onPress={() => {
              onOpenChange(!isOpen);
            }}
            className={cn(
              row.className,
              "block w-full cursor-pointer text-left",
              ARIA_FOCUS_RING,
              "data-focus-visible:-outline-offset-2",
            )}
          />
        </h2>
      )}
    >
      {isOpen && <div>{children}</div>}
    </CardFrame>
  );
}
