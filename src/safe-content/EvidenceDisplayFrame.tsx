import { Button } from "@kleros/ui-components-library";
import { InfoCard, Stack } from "@kleros/ui-components-library/kit";
import { useId, useState, type ReactNode } from "react";

/**
 * An evidence display (core's evidenceDisplay) in its frame. A reviewed page keeps its origin, the file server's, and
 * opens links in a new tab; any other page loads at the juror's press and runs its scripts alone, under a line that says
 * whose content it is. No page gets the permission to set the address of the court's tab, and none gets a referrer.
 *
 * A page that names no colour scheme shows on the frame's ground, near white in both themes, so that its dark text stays
 * readable. The frame's light scheme makes the browser paint its own dark ground behind a page that names a dark one.
 */
export function EvidenceDisplayFrame({ src, reviewed }: { readonly src: string; readonly reviewed: boolean }) {
  const display = (
    <div className="border-klerosUIComponentsStroke rounded-base overflow-hidden border">
      <iframe
        // A new frame for each address: a page that is already loaded would keep its permissions.
        key={src}
        title="Evidence display"
        // Set before the address, because a frame takes its permissions when it starts to load.
        sandbox={
          reviewed ? "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" : "allow-scripts"
        }
        referrerPolicy="no-referrer"
        // Chromium gives every frame picture in picture unless it is refused: a window above all others, the court's too.
        allow="picture-in-picture 'none'"
        src={src}
        // One height for every page, which scrolls inside: the court cannot read how tall a page is.
        className="bg-klerosUIComponentsLightPurple min-h-120 w-full scheme-light"
      />
    </div>
  );
  // Keyed, because a press is for one page: another address asks again.
  return reviewed ? display : <NotReviewed key={src}>{display}</NotReviewed>;
}

/** A ref: the element takes the focus when it appears. One function, so that a refresh does not take it again. */
const takeFocus = (element: HTMLElement | null) => element?.focus();

function NotReviewed({ children }: { readonly children: ReactNode }) {
  const [pressed, setPressed] = useState(false);
  const lineId = useId();

  if (pressed)
    return (
      <Stack gap={2} className="@container">
        {/* Over the frame as that scrolls past; in a column too narrow for the text the line could fill the window. */}
        <InfoCard className="top-0 @3xs:sticky">
          {/* The pressed button is gone, so the focus moves here and a screen reader reads the line. */}
          <p ref={takeFocus} tabIndex={-1} className="rounded-base outline-offset-2">
            The content below comes from the creator of the case. Kleros has not checked it.
          </p>
        </InfoCard>
        {children}
      </Stack>
    );

  // The frame's limits do not cover all that a page can do to the tab, so the juror decides whether this one loads.
  return (
    <Stack gap={2}>
      <InfoCard>
        <span id={lineId}>This case has a page with content from its creator. Kleros has not checked it.</span>
      </InfoCard>
      <Button
        variant="secondary"
        small
        text="Show the page"
        aria-describedby={lineId}
        onPress={() => {
          setPressed(true);
        }}
        className="self-start"
      />
    </Stack>
  );
}
