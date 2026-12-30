import { queryOptions, skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import {
  answerOptions,
  disputeExists,
  holdsDispute,
  loadCaseFile,
  Period,
  periodDeadline,
  readClient,
  readCourtParams,
  readDispute,
  readDisputeRounds,
  readSubcourt,
  type AnswerOptions,
  type AnswerOptionsProblem,
  type CaseFileLoad,
  type CaseHeaderResult,
  type CourtChainId,
  type CourtConfig,
  type Dispute,
  type DisputeRounds,
  type Subcourt,
} from "../core/index.ts";
import type { ReadSubject } from "./courtReads.ts";
import { queryKey } from "./queryKeys.ts";
import { LIVE, readableAccount, STATIC, STRUCTURE, unlessCancelled } from "./readRules.ts";
import { sectionData, type SectionData } from "./sectionData.ts";
import type { Services } from "./services.ts";
import { useServices } from "./ServicesProvider.tsx";

/** A case as its contract held it at one block. The case page's other reads start from it. */
export interface CaseSnapshot {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  readonly blockNumber: bigint;
  readonly dispute: Dispute;
}

/** The contract held no case of this number at the block. */
interface MissingCase extends Omit<CaseSnapshot, "dispute"> {
  readonly dispute: undefined;
}

type CaseState = CaseSnapshot | MissingCase;

/** What the reads of a case number came to. */
interface CaseReading {
  /** The last state read; undefined while the case is known to exist and no state of it was read. */
  readonly state: CaseState | undefined;
  /** The block at which the case was found to exist when its state could not be read; undefined after a read of it. */
  readonly foundAt?: bigint;
}

const caseKey = (chainId: CourtChainId, disputeId: bigint) => queryKey("case", chainId, undefined, disputeId);

/** The chain's latest block; a block without its number or its time rejects, because a read cannot be placed in it. */
async function readLatestBlock(config: CourtConfig, chainId: CourtChainId) {
  const { number, timestamp } = await readClient(config, chainId).getBlock();
  if (number === null || timestamp === undefined) throw new Error(`Chain ${chainId} answered an incomplete block`);
  return { number, timestamp };
}

/**
 * The case at the chain's latest block, whose time sets the chain clock as soon as it arrives. A node behind the one
 * that answered before changes nothing: what `client` holds is returned when the block is older than its state's, or
 * lacks a case that was found at a later block. After a failed read, a block older than the state's fails again
 * with the same error, so the failure stays until the case is read.
 */
async function readCase(
  { config, clock }: Services,
  client: QueryClient,
  chainId: CourtChainId,
  disputeId: bigint,
): Promise<CaseReading> {
  const { data: known, error } = client.getQueryState<CaseReading>(caseKey(chainId, disputeId)) ?? {};
  const block = await readLatestBlock(config, chainId);
  clock.sample(chainId, block);
  if (known?.state !== undefined && block.number < known.state.blockNumber) {
    if (error) throw error;
    return known;
  }
  const at = { blockNumber: block.number };
  const missing =
    known?.foundAt !== undefined && block.number < known.foundAt
      ? known
      : { state: { chainId, disputeId, ...at, dispute: undefined } };
  let dispute: Dispute;
  try {
    dispute = await readDispute(config, chainId, disputeId, at);
  } catch (error) {
    // Only the chain's own answer makes it a missing case: any other failure of the check leaves a failed read.
    const exists = await disputeExists(config, chainId, disputeId, at).catch(() => undefined);
    if (exists === false) return missing;
    if (exists === undefined) throw error;
    return { state: known?.state?.dispute === undefined ? undefined : known.state, foundAt: block.number };
  }
  return holdsDispute(chainId, dispute) ? { state: { chainId, disputeId, ...at, dispute } } : missing;
}

/**
 * The read of a case, live. It is one read for every view of the case, and its answer is kept for the document, so that
 * a node that is behind does not make a later view call a case missing that was seen.
 */
const caseQuery = (services: Services, chainId: CourtChainId, disputeId: bigint) =>
  queryOptions({
    queryKey: caseKey(chainId, disputeId),
    queryFn: ({ signal, client }) => unlessCancelled(signal, readCase(services, client, chainId, disputeId)),
    ...LIVE,
    gcTime: Infinity,
  });

/** Reads the case again and gives its newest state; undefined when the contract holds no such case at that block. */
export async function readCaseAgain(
  client: QueryClient,
  { chainId, disputeId }: Pick<CaseSnapshot, "chainId" | "disputeId">,
): Promise<CaseSnapshot | undefined> {
  const key = caseKey(chainId, disputeId);
  await client.refetchQueries({ queryKey: key }, { cancelRefetch: false });
  const newest = client.getQueryData<CaseReading>(key)?.state;
  return newest?.dispute === undefined ? undefined : newest;
}

/**
 * The Retry of a read at the case's block: reads the case first, then runs `read` with its newest state. A failure of
 * `read` is in its query, which the view shows.
 */
export async function retryFromCase(
  client: QueryClient,
  snapshot: CaseSnapshot,
  read: (newest: CaseSnapshot) => Promise<unknown>,
): Promise<void> {
  const newest = await readCaseAgain(client, snapshot);
  if (newest !== undefined) await read(newest).catch(() => undefined);
}

export interface CaseRead extends SectionData<CaseState> {
  /** Whether this view's last read answered. Before that, `data` may be from an earlier view, however long ago. */
  readonly isCurrent: boolean;
}

/**
 * The case, or that the contract holds no such case (core holdsDispute, disputeExists). A case only found to exist is a
 * failed read, and so is one that waits because the browser reports no connection; with no state to show, it counts as
 * loading while it is read again.
 */
export function useCase({ chainId }: ReadSubject, disputeId: bigint, errorTitle: string): CaseRead {
  const query = useQuery(caseQuery(useServices(), chainId, disputeId));
  const data = query.data?.state;
  const failed = query.isError || query.isPaused || query.data?.foundAt !== undefined;
  const isError = failed && (data !== undefined || !query.isFetching);
  return {
    ...sectionData(query, errorTitle),
    isPending: data === undefined && !isError,
    isError,
    data,
    isCurrent: query.isFetchedAfterMount && !failed,
  };
}

/** The two chains whose cases the app can tell are missing (core disputeExists), each one's other. */
const OTHER_CHAIN: Partial<Record<CourtChainId, CourtChainId>> = { 1: 100, 100: 1 };

/**
 * For a case number missing on the page's chain: whether the other main chain has a case of that number. This is the
 * read of that case's own page, live as there, so a link to it opens on a recent state. undefined until a read of this
 * visit answers, after one that failed, and on a test network.
 */
export function useCaseElsewhere(
  { chainId }: ReadSubject,
  disputeId: bigint,
): { readonly chainId: CourtChainId; readonly exists: boolean } | undefined {
  const services = useServices();
  const other = OTHER_CHAIN[chainId];
  const { data, isError, isFetchedAfterMount } = useQuery({
    ...caseQuery(services, other ?? chainId, disputeId),
    enabled: other !== undefined,
  });
  if (other === undefined || data === undefined || !isFetchedAfterMount || isError) return undefined;
  return { chainId: other, exists: data.foundAt !== undefined || data.state?.dispute !== undefined };
}

/** A case's rounds with the state of the case they were read in: a later state may have a round more. */
export interface CaseRounds {
  readonly snapshot: CaseSnapshot;
  readonly rounds: DisputeRounds;
}

/** The rounds as the case page reads them. */
export interface CaseRoundsRead extends SectionData<CaseRounds> {
  /** A read of them has failed, also while they are read again, which TanStack calls pending. */
  readonly hasFailed: boolean;
}

/** The rounds at the block of `snapshot`; one read for all of the case's states with the same last period change. */
export const roundsQuery = (config: CourtConfig, snapshot: CaseSnapshot) => {
  const { chainId, disputeId, dispute, blockNumber } = snapshot;
  return queryOptions({
    queryKey: queryKey("case-rounds", chainId, undefined, disputeId, dispute.lastPeriodChange),
    queryFn: async ({ signal }): Promise<CaseRounds> => {
      const rounds = await unlessCancelled(signal, readDisputeRounds(config, chainId, disputeId, { blockNumber }));
      return { snapshot, rounds };
    },
    ...STATIC,
  });
};

/**
 * The case's rounds (core readDisputeRounds), at the block of `snapshot`, because an appeal mined between two reads of
 * the latest block would pair the old period with the new, still empty round. Read again when the case's last period
 * change moves, which every period change and every appeal does. onRetry reads the case first, then its rounds.
 * They wait until `snapshot` is current (CaseRead), because a node may no longer hold the state of an older block. One
 * that is behind may not hold it yet, so a failed read is made again each minute.
 */
export function useCaseRounds(snapshot: CaseSnapshot, isCurrent: boolean, errorTitle: string): CaseRoundsRead {
  const { config } = useServices();
  const client = useQueryClient();
  const query = useQuery({
    ...roundsQuery(config, snapshot),
    enabled: isCurrent,
    refetchInterval: ({ state }) => (state.status === "error" ? LIVE.refetchInterval : false),
  });
  return {
    ...sectionData(query, errorTitle),
    onRetry: () => void retryFromCase(client, snapshot, (newest) => client.query(roundsQuery(config, newest))),
    hasFailed: query.errorUpdateCount > 0,
  };
}

/** The longest wait setTimeout takes, about 24 days: it runs a longer one at once. */
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * A deadline of the chain (in ms; null for none) as a moment of this device's clock, for a countdown; 0 once it has
 * passed, so no later block gives time back. undefined while it is not known. When it passes, `readAgain` runs, once;
 * not for one already past when it became known, because it was read just then.
 */
export function useDeadline(chainId: CourtChainId, deadline: number | null, readAgain: () => void): number | undefined {
  const { clock } = useServices();
  const offset = clock.offset(chainId);
  const end = deadline === null || offset === undefined ? undefined : deadline - offset;
  const [passed, setPassed] = useState<number>();
  const over = deadline === passed;
  useEffect(() => {
    if (deadline === null || end === undefined || over) return undefined;
    const left = end - Date.now();
    // Such an end waits: it moves by a little with each block read, and this runs again.
    if (left > LONGEST_TIMEOUT_MS) return undefined;
    const timer = setTimeout(() => {
      setPassed(deadline);
      if (left > 0) readAgain();
    }, left);
    return () => {
      clearTimeout(timer);
    };
  }, [deadline, end, over, readAgain]);
  return over ? 0 : end;
}

/** The lengths of the periods in the case's court, in seconds, and when the current one ends. */
export interface CasePeriods extends SectionData<Subcourt["timesPerPeriod"]> {
  /**
   * The current period's end on this device's clock, in ms, for a countdown; 0 once it has passed. undefined while it
   * is not known, and in the last period, which has no end.
   */
  readonly endsAt: number | undefined;
}

/**
 * The period lengths of the case's court (core readSubcourt); live, because its governor can change them without
 * touching the case. The end is on the chain's clock. When it passes, the case and the lengths are read again, once:
 * the period may have changed, or its end moved. In the last period, which shows no times, they are not read, and an
 * earlier failure to read them is none.
 */
export function useCasePeriods({ chainId, disputeId, dispute }: CaseSnapshot, errorTitle: string): CasePeriods {
  const { config } = useServices();
  const client = useQueryClient();
  const closed = dispute.period === Period.execution;
  const query = useQuery({
    queryKey: queryKey("period-lengths", chainId, undefined, dispute.subcourtID),
    queryFn: async ({ signal }) => {
      const subcourt = await unlessCancelled(signal, readSubcourt(config, chainId, dispute.subcourtID));
      return subcourt.timesPerPeriod;
    },
    enabled: !closed,
    ...LIVE,
  });
  const deadline = query.data === undefined ? null : periodDeadline(dispute, query.data);
  const { refetch } = query;
  const readAgain = useCallback(() => {
    void client.refetchQueries({ queryKey: caseKey(chainId, disputeId) }, { cancelRefetch: false });
    void refetch({ cancelRefetch: false });
  }, [client, chainId, disputeId, refetch]);
  const endsAt = useDeadline(chainId, deadline, readAgain);
  return { ...sectionData(query, errorTitle), isError: query.isError && !closed, endsAt };
}

/** The courts from the General Court down to a court itself. */
export interface CourtPath extends SectionData<readonly bigint[]> {
  /** Whether the court itself has the Commit period; known once that court is read, also when one above it fails. */
  readonly hiddenVotes: boolean | undefined;
}

/**
 * The courts above a court, and whether it has hidden votes (core readCourtParams of each); read each minute until all
 * of them are known, then every 10 minutes. A failed read of a court above keeps the hidden votes, which the contract
 * sets only when it creates a court.
 */
export function useCourtPath({ chainId }: ReadSubject, courtId: bigint, errorTitle: string): CourtPath {
  const { config } = useServices();
  const hiddenVotesKey = queryKey("court-hidden-votes", chainId, undefined, courtId);
  const query = useQuery({
    queryKey: queryKey("court-path", chainId, undefined, courtId),
    queryFn: async ({ signal, client }) => {
      const { hiddenVotes, parent } = await unlessCancelled(signal, readCourtParams(config, chainId, courtId));
      client.setQueryData(hiddenVotesKey, hiddenVotes);
      const courts = [courtId];
      // The General Court is its own parent, so the walk ends there, as at any court that comes a second time.
      for (let next = parent; !courts.includes(next);) {
        courts.unshift(next);
        next = (await unlessCancelled(signal, readCourtParams(config, chainId, next))).parent;
      }
      return courts;
    },
    refetchInterval: ({ state }) => (state.data === undefined ? LIVE : STRUCTURE).refetchInterval,
  });
  const { data: hiddenVotes } = useQuery<boolean>({ queryKey: hiddenVotesKey, queryFn: skipToken });
  return { ...sectionData(query, errorTitle), hiddenVotes };
}

/** The account's seats in a case and what they lock, gain or lose. */
export type CaseHeader = Extract<CaseHeaderResult, { readonly status: "ok" }>;

/** The figure's read of one state of the case. */
interface FigureRead {
  /** The block of the first snapshot with this read's key. */
  readonly since: bigint;
  /** undefined: read before `since`, so it may be from before the last change to the case. */
  readonly header: CaseHeader | undefined;
}

/** Whether a later read of the same state of the case gives more: nothing to show yet, or a payout still to come. */
const isUnsettled = (read: FigureRead | undefined) =>
  read !== undefined && (read.header === undefined || read.header.figures.kind === "pending");

/**
 * The account's figure in the case (the dashboard session's readCaseHeader, which reads at a block of its own); no read
 * without an account. Read again when the case's period, seats or execution change, and every minute while the payout
 * is pending or the answer is older than the case it belongs to, which counts as loading.
 */
export function useCaseFigure(
  { chainId, disputeId, dispute, blockNumber }: CaseSnapshot,
  viewer: `0x${string}` | undefined,
  errorTitle: string,
): SectionData<CaseHeader> {
  const { dashboard } = useServices();
  const account = readableAccount(viewer);
  const { lastPeriodChange, drawsInRound, ruled } = dispute;
  const key = queryKey("case-header", chainId, account, disputeId, lastPeriodChange, drawsInRound, Number(ruled));
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal, client }): Promise<FigureRead> => {
      const since = client.getQueryData<FigureRead>(key)?.since ?? blockNumber;
      const result = await unlessCancelled(signal, dashboard.readCaseHeader(chainId, account, disputeId));
      if (result.status !== "ok") throw new Error(`The figure could not be read: ${result.status}`);
      return { since, header: result.blockNumber < since ? undefined : result };
    },
    enabled: account !== undefined,
    staleTime: ({ state }) => (isUnsettled(state.data) ? 0 : Infinity),
    refetchInterval: ({ state }) => (isUnsettled(state.data) ? LIVE.refetchInterval : false),
  });
  const header = query.data?.header;
  return { ...sectionData(query, errorTitle), isPending: header === undefined && !query.isError, data: header };
}

/**
 * What the page may show of a case file:
 * - `ok`: the file with its answers.
 * - `not-loaded`: no file arrived, or the one refused may not be this case's. `load.caseFile` is not to be shown. Retry
 *   may help.
 * - `flagged`: the case's file, or its script, is malformed or not what it was when the case was created.
 *   `load.caseFile` is not to be shown.
 * - `options-not-loaded`: the file without its answers, because its script or its question's lookup failed. Retry may
 *   help.
 * - `question-invalid`: the file without its answers: its question failed a check on the chain.
 * - `question-unresolvable`: the file; `caseFile.realityQuestion` says why its question cannot be answered.
 * - an answerOptions problem, or `no-options`: the file; its options offer no answer to choose.
 */
export type CaseFileOutcome =
  | "ok"
  | "not-loaded"
  | "flagged"
  | "options-not-loaded"
  | "question-invalid"
  | "question-unresolvable"
  | "no-options"
  | AnswerOptionsProblem;

/** The most reserved answers the page lists. Core allows a case file as many titles, and any number of these. */
const MOST_RESERVED = 255;

/** A field of an object read from outside. */
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;

/** The answers of a case file: core's, or none when it has more reserved ones than the page lists. */
export function caseAnswerOptions({ caseFile, reality }: CaseFileLoad): AnswerOptions {
  const answers = answerOptions(field(caseFile, "rulingOptions"), { reality: reality?.outcome === "derived" });
  if (answers.reserved.length <= MOST_RESERVED) return answers;
  return { ...answers, input: null, problem: "too-many-options", options: [], reserved: [] };
}

/** What a load came to. The options are judged last: core empties them after every failure before them. */
function caseFileOutcome(load: CaseFileLoad): CaseFileOutcome {
  const { status, fallback, script, reality, caseFile } = load;
  // Not checked on the chain, the refused file may be another one than the case's own.
  if (fallback !== undefined)
    return fallback === "retry-window" || status === "unverifiable" ? "not-loaded" : "flagged";
  if (script === "failed" || script === "not-run" || reality?.outcome === "unavailable") return "options-not-loaded";
  if (reality?.outcome === "invalid") return "question-invalid";
  if (field(field(caseFile, "realityQuestion"), "status") === "unresolvable") return "question-unresolvable";
  const { problem, input, options, reserved } = caseAnswerOptions(load);
  if (problem !== undefined) return problem;
  return input === "single-select" && options.length === 0 && reserved.length === 0 ? "no-options" : "ok";
}

/** Outcomes that another load may change: the next visit loads again. */
const PROVISIONAL: readonly CaseFileOutcome[] = ["not-loaded", "flagged", "options-not-loaded", "question-invalid"];
/** Those of them whose notice offers Retry. */
const RETRIED: readonly CaseFileOutcome[] = ["not-loaded", "options-not-loaded"];

export type CaseFileView =
  | {
      readonly status: "loading";
      /** The file without its answers, while Retry loads them; the page keeps showing it. */
      readonly load: CaseFileLoad | undefined;
    }
  | {
      readonly status: "loaded";
      readonly outcome: CaseFileOutcome;
      /** Core's result; undefined when the load itself failed. */
      readonly load: CaseFileLoad | undefined;
      /** Loads again, where that may help. */
      readonly onRetry: (() => void) | undefined;
    };

/**
 * The case's file as the case page shows it, its script run (core loadCaseFile). A good file is kept for the document,
 * also when the case is executed meanwhile. For the page component alone, which passes the result on: a second view
 * that mounts after a failure would load again, which runs the script and uses up core's limited log reads. The query
 * takes no signal, so a load outlives its page and a return joins it: core cannot stop one, and dropping it would run
 * the script twice.
 */
export function useCaseFile({ chainId, disputeId, dispute }: CaseSnapshot): CaseFileView {
  const { config, caseFile, runScript } = useServices();
  const query = useQuery({
    queryKey: queryKey("case-file", chainId, undefined, disputeId),
    queryFn: () => loadCaseFile(config, caseFile, { chainId, disputeId, dispute, context: "page", runScript }),
    ...STATIC,
    staleTime: ({ state: { data } }) =>
      data !== undefined && PROVISIONAL.includes(caseFileOutcome(data)) ? 0 : STATIC.staleTime,
  });
  const { data: load, refetch } = query;
  const outcome = load === undefined ? "not-loaded" : caseFileOutcome(load);
  if (query.fetchStatus !== "idle")
    return { status: "loading", load: outcome === "options-not-loaded" ? load : undefined };
  return {
    status: "loaded",
    outcome,
    load,
    onRetry: RETRIED.includes(outcome) ? () => void refetch({ cancelRefetch: false }) : undefined,
  };
}
