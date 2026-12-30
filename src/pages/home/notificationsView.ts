import { useState } from "react";
import type { NotificationFilter } from "../../core/index.ts";
import type { ReadSubject } from "../../data/index.ts";

/** What the notifications card shows of the juror's list. */
export interface NotificationsView {
  readonly filter: NotificationFilter;
  /** All of the list, in pages; else its newest rows only. */
  readonly open: boolean;
  /** The page of an open list, from 1. */
  readonly page: number;
  /** The browser did not keep the last "Mark all as read". */
  readonly refused?: boolean;
}

const START: NotificationsView = { filter: "all", open: false, page: 1 };

/** The card's view and what changes it; another account or chain starts anew. */
export function useNotificationsView({ chainId, account }: ReadSubject) {
  const [held, setHeld] = useState({ chainId, account, view: START });
  const isHeld = held.chainId === chainId && held.account === account;
  const now = isHeld ? held : { chainId, account, view: START };
  // Forgotten at once, so a change back starts anew too.
  if (!isHeld) setHeld(now);
  const setView = (view: NotificationsView) => {
    setHeld({ chainId, account, view });
  };
  return [now.view, setView] as const;
}
