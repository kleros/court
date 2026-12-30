import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationFilter, NotificationRow, NotificationsResult } from "../core/index.ts";
import type { ReadSubject } from "./courtReads.ts";
import { dashboardRead, type DashboardRead } from "./dashboardReads.ts";
import { queryKey } from "./queryKeys.ts";
import { FOLLOW, readableAccount } from "./readRules.ts";
import { useServices } from "./ServicesProvider.tsx";

/** A load that ended: every row up to its pages. */
export type NotificationList = Extract<NotificationsResult, { readonly status: "ok" }>;

/** The rows a load found, also of one that failed before its end. */
export type NotificationAnswer = Extract<NotificationsResult, { readonly rows: readonly NotificationRow[] }>;

/**
 * The account's unread notifications of one kind, newest first, up to `pages` of core's; no read without an account.
 * While more pages load, `data` is what the same list held. A failed load is the answer, with the rows it found, until
 * one ends; after that a failure leaves the list as it was.
 */
export function useNotifications(
  subject: ReadSubject,
  filter: NotificationFilter,
  pages: number,
  errorTitle: string,
): DashboardRead<NotificationAnswer> {
  const { notifications } = useServices();
  const client = useQueryClient();
  const account = readableAccount(subject.account);
  const list = queryKey("notifications", subject.chainId, account, filter);
  const key = [...list, pages];
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }): Promise<NotificationAnswer> => {
      const result = await notifications.readNotifications(subject.chainId, account, { signal, filter, pages });
      const hasList = client.getQueryData<NotificationAnswer>(key)?.status === "ok";
      if (!("rows" in result) || (result.status === "error" && hasList))
        throw new Error(`The notifications ended as ${result.status}`);
      return result;
    },
    enabled: account !== undefined,
    placeholderData: (held, query) => (list.every((part, index) => query?.queryKey[index] === part) ? held : undefined),
    ...FOLLOW,
  });
  return dashboardRead(query, errorTitle);
}

/** What a row stands for in every load. A round's payout can get another `id` when a longer load finds an older part. */
const eventOf = (row: NotificationRow) =>
  [row.kind, row.disputeId, (row.kind === "appeal" ? undefined : row.round) ?? row.id].join(" ");

/**
 * Marks notifications as read; `markAllRead` says whether the browser kept the mark. What it kept leaves the lists at
 * once, then they are read again. The list still to vote on goes by the votes, not by the marks, so nothing leaves it
 * here.
 */
export function useNotificationMarks() {
  const { notifications } = useServices();
  const client = useQueryClient();
  const refresh = async (
    { chainId, account }: Pick<NotificationRow, "chainId" | "account">,
    update: (held: NotificationAnswer) => NotificationAnswer,
  ) => {
    const marked = { queryKey: queryKey("notifications", chainId, account) };
    // A load begun before the mark would bring the rows back.
    await client.cancelQueries(marked);
    client.setQueriesData<NotificationAnswer>(
      { ...marked, predicate: ({ queryKey }) => queryKey[4] !== "to-vote" },
      (held) => held && update(held),
    );
    await client.invalidateQueries(marked);
  };
  return {
    markRead(row: NotificationRow): void {
      if (notifications.markRead(row).status !== "ok") return;
      void refresh(row, (held) => {
        const rows = held.rows.filter((each) => eventOf(each) !== eventOf(row));
        return held.status === "ok"
          ? { ...held, rows, unread: held.unread - (held.rows.length - rows.length) }
          : { ...held, rows };
      });
    },
    markAllRead(list: NotificationList): boolean {
      if (notifications.markAllRead(list).status !== "ok") return false;
      void refresh(list, (held) => {
        const rows = held.rows.filter(
          (row) => (row.kind === "payout" ? row.lastBlockNumber : row.blockNumber) > list.headBlock,
        );
        return held.status === "ok" ? { ...held, rows, unread: rows.length, more: false } : { ...held, rows };
      });
      return true;
    },
  };
}
