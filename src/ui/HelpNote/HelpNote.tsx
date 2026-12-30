import { cn } from "@kleros/ui-components-library/kit";
import { useId, useState, type ReactNode } from "react";
import { Button } from "react-aria-components";
import { ARIA_FOCUS_RING } from "../HeaderPopover/index.ts";

export interface HelpNoteProps {
  /** What the note explains; it names the button. */
  about: string;
  /** The explanation. */
  note: string;
  /** Draws the text or the row with the "?" button in it; the note opens on the line under that. */
  children: (button: ReactNode) => ReactNode;
}

/**
 * A "?" button that opens and closes an explanation, by mouse, tap, Enter and Space. In place of the kit's HelpTooltip
 * where people may tap: that opens by hover and focus only.
 */
export function HelpNote({ about, note, children }: Readonly<HelpNoteProps>) {
  const [isOpen, setIsOpen] = useState(false);
  const noteId = useId();
  return (
    <>
      {children(
        <Button
          aria-label={`About ${about}`}
          aria-expanded={isOpen}
          aria-controls={isOpen ? noteId : undefined}
          onPress={() => {
            setIsOpen(!isOpen);
          }}
          className={cn(
            "border-klerosUIComponentsSecondaryText text-klerosUIComponentsSecondaryText relative -top-0.5 inline-flex size-4 cursor-pointer items-center justify-center rounded-full border align-middle text-xs leading-none font-normal",
            // A finger needs more room than the mark takes.
            "after:absolute after:-inset-2",
            ARIA_FOCUS_RING,
          )}
        >
          ?
        </Button>,
      )}
      {isOpen && (
        <p id={noteId} className="text-klerosUIComponentsSecondaryText my-1 text-sm">
          {note}
        </p>
      )}
    </>
  );
}
