import { useCallback, useEffect, useState } from "react";

/** Where focus goes when the window closed and its trigger cannot take it back: the page's heading. */
function focusHeading() {
  const heading = document.querySelector<HTMLElement>("h1");
  if (heading === null) return;
  // A heading takes focus only with a tabindex; -1 keeps it out of the Tab order.
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** The trigger can take focus back: still in the document and not disabled. */
const canRefocus = (trigger: Element | null) =>
  trigger !== null && trigger.isConnected && !trigger.hasAttribute("disabled");

/**
 * The component that opens a window calls the returned function when the window closes, with what had focus when it
 * opened (the trigger). Focus then goes back to the trigger (react-aria's restore) or, when the trigger is gone or
 * disabled, to the page's heading. The component stays mounted after the window.
 */
export function useFocusFallback(): (trigger: Element | null) => void {
  const [closedTrigger, setClosedTrigger] = useState<{ readonly trigger: Element | null }>();

  useEffect(() => {
    if (closedTrigger === undefined) return undefined;
    // react-aria restores focus to a trigger that can take it a frame after the window unmounts; a trigger that is
    // gone, or disabled meanwhile (a send now locks it), leaves focus on the body, and then the heading takes it.
    const frame = requestAnimationFrame(() => {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (lost && !canRefocus(closedTrigger.trigger)) focusHeading();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [closedTrigger]);

  return useCallback((trigger: Element | null) => {
    setClosedTrigger({ trigger });
  }, []);
}
