import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { dismissResult, type SendSubject } from "../../data/index.ts";
import { useSubject } from "../../routing/index.ts";
import { useNetworkSwitch, type SwitchResult } from "../../wallet/index.ts";
import { SWITCH_FAILED, SWITCH_REFUSED } from "./stakeWindowWords.ts";

/** What a court window gets for one opening. */
export interface CourtWindowProps {
  /** The chain, account and court the window was opened for; it never changes them. */
  readonly bound: SendSubject;
  /** Every way the juror closes it. */
  readonly onClose: () => void;
  /** A switch request of the document waits in the wallet. */
  readonly switching: boolean;
  /** Asks the wallet to change to a chain (the document's network switch). */
  readonly switchTo: (chainId: number) => Promise<SwitchResult>;
}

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

interface Opening {
  readonly key: number;
  readonly bound: SendSubject;
  /** What had focus when the window opened. */
  readonly trigger: Element | null;
}

/**
 * A page's window on one court: `open(court)` opens it on that court for the page's chain and the connected account,
 * and `window` is where the page renders it. It is bound to that chain, account and court: a change of the page's
 * chain or account closes it, and it never rebinds, because the same court number is another court on another chain.
 * Each opening is a window of its own. On close, focus goes back to the trigger (react-aria's
 * restore) or, when the trigger is gone or disabled, to the page's heading.
 */
export function useCourtWindow(render: (props: CourtWindowProps) => ReactNode): {
  readonly open: (court: bigint) => void;
  readonly window: ReactNode;
} {
  const subject = useSubject();
  const network = useNetworkSwitch();
  const [opening, setOpening] = useState<Opening>();
  const [closedTrigger, setClosedTrigger] = useState<{ readonly trigger: Element | null }>();
  const keys = useRef(0);

  const close = useCallback((from: Opening) => {
    setOpening(undefined);
    setClosedTrigger({ trigger: from.trigger });
  }, []);
  const sameSubject =
    opening !== undefined &&
    opening.bound.chainId === subject.chainId &&
    opening.bound.account.toLowerCase() === subject.account?.toLowerCase();
  // Adjusting state while rendering (React's pattern for state that follows a changed input): the subject moved, so
  // this render already shows no window.
  if (opening !== undefined && !sameSubject) close(opening);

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

  const { chainId, account } = subject;
  const open = useCallback(
    (court: bigint) => {
      if (account === undefined) return;
      keys.current += 1;
      setOpening({ key: keys.current, bound: { chainId, account, court }, trigger: document.activeElement });
    },
    [chainId, account],
  );

  const shown = sameSubject ? opening : undefined;
  return {
    open,
    window:
      shown === undefined ? null : (
        // A new key per opening: each opening mounts a window with state of its own.
        <Fragment key={shown.key}>
          {render({
            bound: shown.bound,
            onClose: () => {
              close(shown);
            },
            switching: network.switching !== null,
            switchTo: network.switchTo,
          })}
        </Fragment>
      ),
  };
}

/**
 * The Switch a window shows in place of its press after a wrong-chain result: `ask(id)` asks the wallet for the
 * window's chain and dismisses that result once the wallet is on it; a refused or failed switch leaves `line` under the
 * result, a switch still waiting in the wallet leaves none. `clear` drops the line when a new press starts.
 */
export function useSwitchAnswer(
  switchTo: CourtWindowProps["switchTo"],
  chainId: number,
): { readonly line: string | undefined; readonly clear: () => void; readonly ask: (id: string) => Promise<void> } {
  const [line, setLine] = useState<string>();
  const ask = async (id: string) => {
    setLine(undefined);
    const result = await switchTo(chainId);
    if (result.ok) dismissResult(id);
    else if (result.reason === "rejected") setLine(SWITCH_REFUSED);
    else if (result.reason !== "pending") setLine(SWITCH_FAILED);
  };
  return {
    line,
    clear: () => {
      setLine(undefined);
    },
    ask,
  };
}
