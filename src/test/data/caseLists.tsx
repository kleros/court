import { renderHook } from "@testing-library/react";
import { vi } from "vitest";
import {
  QueryProvider,
  ServicesProvider,
  useCases,
  useMyCases,
  useNotifications,
  type ReadSubject,
  type Services,
} from "../../data/index.ts";
import type { PeriodServices } from "./periodServices.tsx";

/**
 * The reads of the home page and My Cases that say which votes an account has still to cast, over `t`: the cases by
 * number and in the list, and the notifications, one of each while `isDue`. The first `held` answers of each never
 * come.
 */
export function caseLists(
  t: Pick<PeriodServices, "services" | "client">,
  isDue: () => boolean,
  { chainId, account }: ReadSubject,
  held = 0,
) {
  const answering = (answer: () => object) => {
    const read = vi.fn(async () => answer());
    for (let n = 0; n < held; n += 1) read.mockReturnValueOnce(new Promise(() => undefined));
    return read;
  };
  const readCasesCard = answering(() => ({ status: "ok", card: { votePending: Number(isDue()) }, listedSeats: 2 }));
  const readCaseResults = answering(() => ({
    status: "ok",
    cases: [{ group: isDue() ? "vote-pending" : "active" }],
    listedSeats: 2,
  }));
  const readNotifications = answering(() => ({ status: "ok", rows: [], unread: Number(isDue()) }));
  const services = {
    ...t.services,
    dashboard: { readCasesCard, readCaseResults, readOngoingCases: async () => ({ status: "ok" }) },
    notifications: { readNotifications },
  } as unknown as Services;
  const { result } = renderHook(
    () => ({
      cases: useCases({ chainId, account }, "Cases").data,
      myCases: useMyCases({ chainId, account }, "My Cases").data,
      notifications: useNotifications({ chainId, account }, "all", 1, "Notifications").data,
    }),
    {
      wrapper: ({ children }) => (
        <QueryProvider client={t.client}>
          <ServicesProvider services={services}>{children}</ServicesProvider>
        </QueryProvider>
      ),
    },
  );
  return {
    reads: () => [readCasesCard, readCaseResults, readNotifications].map(({ mock }) => mock.calls.length),
    toVote: () => {
      const { cases, myCases, notifications } = result.current;
      return [
        cases?.card.votePending,
        myCases?.cases.filter(({ group }) => group === "vote-pending").length,
        notifications?.status === "ok" ? notifications.unread : undefined,
      ];
    },
  };
}
