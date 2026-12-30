import { useQuery, type QueryClient, type QueryKey, type UseQueryResult } from "@tanstack/react-query";
import {
  latestHeader,
  loadCaseFile,
  readApy,
  readClient,
  type ApyResult,
  type CaseFileRequest,
  type CaseResult,
  type CasesCard,
  type CourtChainId,
  type OngoingResult,
  type RewardsResult,
  type VotingPerformanceResult,
} from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { caseFileOutcome, field } from "./caseReads.ts";
import type { ReadSubject } from "./courtReads.ts";
import { queryKey, type QueryKind } from "./queryKeys.ts";
import { FOLLOW, followWithDeadline, readableAccount, STATIC, unlessCancelled } from "./readRules.ts";
import { sectionData, type SectionData } from "./sectionData.ts";
import type { Services } from "./services.ts";
import { useServices } from "./ServicesProvider.tsx";

/** What the home page and My Cases are given of one read. */
export interface DashboardRead<T> extends SectionData<T> {
  /** The read runs now, so the Retry of a failure shows busy. */
  readonly retrying: boolean;
}

/**
 * The view of `query`. One that has only failed so far stays a failure while it is read again: TanStack calls it
 * pending then, which would put a skeleton in place of the failure and its Retry each minute. A read that waits because
 * the browser reports no connection is a failed one too.
 */
export function dashboardRead<T>(query: UseQueryResult<T>, errorTitle: string): DashboardRead<T> {
  const failedFirst = query.data === undefined && query.errorUpdateCount > 0;
  const failed = query.isError || query.isPaused || failedFirst;
  return {
    ...sectionData(query, errorTitle),
    isPending: query.isPending && !failed,
    isError: failed,
    retrying: query.isFetching,
  };
}

type Answered<R> = Extract<R, { readonly status: "ok" }>;

/** `result` when it is an answer; any other status fails the read. */
function answered<R extends { readonly status: string }>(result: R): Answered<R> {
  if (result.status !== "ok") throw new Error(`A dashboard read ended as ${result.status}`);
  return result as Answered<R>;
}

/**
 * `answer`, unless it lists fewer seats than the one held under `key`: a draw is final, so it is older then and may lack
 * a vote still due, which fails the read.
 */
function unlessOlder<T extends { readonly listedSeats: number }>(client: QueryClient, key: QueryKey, answer: T): T {
  const held = client.getQueryData<T>(key);
  if (held !== undefined && answer.listedSeats < held.listedSeats) throw new Error("The cases lack a seat read before");
  return answer;
}

/**
 * `read`'s answer, unless the read was cancelled (unlessCancelled). It begins once the chain's clock is set, by which
 * the deadlines still ahead are found: from the chain's latest block, unless one came within the last minute. That
 * block is asked for once, because the lists wait for it; when it cannot be read, the clock stays as it is.
 */
async function onChainClock<T>(
  { config, clock }: Services,
  chainId: CourtChainId,
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  if (!clock.isRecent(chainId)) {
    const block = await latestHeader(readClient(config, chainId), { retryCount: 0 }).catch(() => undefined);
    if (block !== undefined) clock.sample(chainId, block);
    signal.throwIfAborted();
  }
  return unlessCancelled(signal, read());
}

/** The reads that say where an account's cases stand and which votes it has still to cast. */
const CASE_LIST_KINDS: readonly QueryKind[] = ["cases", "my-cases", "notifications"];

/**
 * The home page and My Cases, after a send changed one of the account's cases: their lists of its cases are read again.
 * A read under way is cancelled first, because it can be from before the change.
 */
export function readCaseListsAgain(client: QueryClient, chainId: CourtChainId, account: `0x${string}`): void {
  for (const kind of CASE_LIST_KINDS) {
    const reads = { queryKey: queryKey(kind, chainId, account) };
    void client.cancelQueries(reads).then(() => client.invalidateQueries(reads));
  }
}

/** The account's cases on the home page. */
export interface DashboardCases {
  readonly card: CasesCard;
  readonly listedSeats: number;
  readonly ongoing: Answered<OngoingResult>;
}

/**
 * The account's cases: their counts and the open ones to show. One query, because core answers two calls made together
 * from one chain read. No read without an account.
 */
export function useCases(subject: ReadSubject, errorTitle: string): DashboardRead<DashboardCases> {
  const services = useServices();
  const { clock, dashboard } = services;
  const account = readableAccount(subject.account);
  const key = queryKey("cases", subject.chainId, account);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal, client }): Promise<DashboardCases> => {
      const [cases, ongoing] = await onChainClock(services, subject.chainId, signal, () =>
        Promise.all([
          dashboard.readCasesCard(subject.chainId, account),
          dashboard.readOngoingCases(subject.chainId, account),
        ]),
      );
      const { card, listedSeats } = answered(cases);
      return unlessOlder<DashboardCases>(client, key, { card, listedSeats, ongoing: answered(ongoing) });
    },
    enabled: account !== undefined,
    ...followWithDeadline<DashboardCases>(({ card: { nextDeadlineMs } }) =>
      nextDeadlineMs === null ? null : clock.onDevice(subject.chainId, nextDeadlineMs),
    ),
  });
  return dashboardRead(query, errorTitle);
}

/** Every case the account was drawn in. */
export interface MyCases {
  readonly listedSeats: number;
  /** Ascending by number, each with the tab of My Cases it belongs to. */
  readonly cases: readonly CaseResult[];
  /** The soonest end of a case's period that was still ahead when they were read, in ms on the device's clock; Infinity
   * without one. */
  readonly nextDeadlineMs: number;
}

/** The account's cases with their figures and periods, read again when the next period ends; none without an account. */
export function useMyCases(subject: ReadSubject, errorTitle: string): DashboardRead<MyCases> {
  const services = useServices();
  const { clock, dashboard } = services;
  const account = readableAccount(subject.account);
  const key = queryKey("my-cases", subject.chainId, account);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal, client }): Promise<MyCases> => {
      const { cases, listedSeats } = answered(
        await onChainClock(services, subject.chainId, signal, () =>
          dashboard.readCaseResults(subject.chainId, account),
        ),
      );
      const now = Date.now();
      const ahead = cases
        .map(({ step }) => clock.onDevice(subject.chainId, step?.deadlineMs ?? 0))
        .filter((end) => end > now);
      return unlessOlder(client, key, { cases, listedSeats, nextDeadlineMs: Math.min(...ahead) });
    },
    enabled: account !== undefined,
    ...followWithDeadline<MyCases>(({ nextDeadlineMs }) => nextDeadlineMs),
  });
  return dashboardRead(query, errorTitle);
}

export type RewardsRead = DashboardRead<Answered<RewardsResult>>;

/** What the account gained and lost by its coherence; no read without an account. */
export function useRewards(subject: ReadSubject, errorTitle: string): RewardsRead {
  const { dashboard } = useServices();
  const account = readableAccount(subject.account);
  const query = useQuery({
    queryKey: queryKey("rewards", subject.chainId, account),
    queryFn: async ({ signal }) =>
      answered(await unlessCancelled(signal, dashboard.readRewards(subject.chainId, account))),
    enabled: account !== undefined,
    ...FOLLOW,
  });
  return dashboardRead(query, errorTitle);
}

/** How many of an account's rounds it voted coherently in, or that core cannot tell. */
type VotingPerformance = Extract<VotingPerformanceResult, { readonly status: "ok" | "unreadable" }>;
export type VotingPerformanceRead = DashboardRead<VotingPerformance>;

/** The account's voting performance; no read without an account. */
export function useVotingPerformance(subject: ReadSubject, errorTitle: string): VotingPerformanceRead {
  const { dashboard } = useServices();
  const account = readableAccount(subject.account);
  const query = useQuery({
    queryKey: queryKey("voting-performance", subject.chainId, account),
    queryFn: async ({ signal }): Promise<VotingPerformance> => {
      const result = await unlessCancelled(signal, dashboard.readVotingPerformance(subject.chainId, account));
      return result.status === "unreadable" ? result : answered(result);
    },
    enabled: account !== undefined,
    ...FOLLOW,
  });
  return dashboardRead(query, errorTitle);
}

/** The most characters of a text of a case file that reach the page: the file may be megabytes long. */
const SHOWN_LENGTH = 200;

/** A text of a case file, cut when it is long; "" when the file has none there. */
function shownText(caseFile: unknown, name: "title" | "category"): string {
  const value = field(caseFile, name);
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > SHOWN_LENGTH ? `${text.slice(0, SHOWN_LENGTH)}…` : text;
}

interface CaseTitle {
  /** The case file's title, cut when it is long; "" when the file has none or is `flagged`. */
  readonly title: string;
  /** Its category, cut alike; "" without a title too, because the page marks an `unchecked` file at the title. */
  readonly category: string;
  /** The case file or its script is malformed or not what it was when the case was created. */
  readonly flagged: boolean;
  /** The case file could not be checked on the chain, so it may be another case's. */
  readonly unchecked: boolean;
}

export type CaseTitleRead = DashboardRead<CaseTitle>;

/**
 * The title and category of a case in a list, from its case file, whose script is not run. Kept once the file is known
 * to be the case's own; else the next visit loads it again. The query takes no signal, so a load outlives its card and a
 * return joins it.
 */
export function useCaseTitle(
  { chainId, disputeId, dispute }: Pick<CaseFileRequest, "chainId" | "disputeId" | "dispute">,
  errorTitle: string,
): CaseTitleRead {
  const { config, caseFile } = useServices();
  const query = useQuery({
    queryKey: queryKey("case-title", chainId, undefined, disputeId, Number(dispute.ruled)),
    queryFn: async (): Promise<CaseTitle> => {
      const load = await loadCaseFile(config, caseFile, { chainId, disputeId, dispute, context: "card" });
      const outcome = caseFileOutcome(load);
      if (outcome === "not-loaded") throw new Error("The case file could not be loaded");
      const flagged = outcome === "flagged";
      const title = flagged ? "" : shownText(load.caseFile, "title");
      return {
        title,
        category: title === "" ? "" : shownText(load.caseFile, "category"),
        flagged,
        unchecked: load.status === "unverifiable",
      };
    },
    ...STATIC,
    staleTime: ({ state: { data } }) => (data?.flagged === true || data?.unchecked === true ? 0 : STATIC.staleTime),
  });
  return dashboardRead(query, errorTitle);
}

/** The rate a juror earns on staked PNK, or why there is none; read on each visit, since the month and the stakes change. */
export function useApy(chainId: CourtChainId, errorTitle: string): DashboardRead<ApyResult> {
  const query = useQuery({
    queryKey: queryKey("apy", chainId, undefined),
    queryFn: async ({ signal }) => {
      const result = await unlessCancelled(signal, readApy(courtConfig, chainId));
      if (result.status === "unavailable" && result.reason === "read-failed")
        throw new Error("The APY could not be read");
      return result;
    },
  });
  return dashboardRead(query, errorTitle);
}
