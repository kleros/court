import { queryOptions, skipToken, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import {
  EVIDENCE_PAGE_SIZE,
  holdsDispute,
  isRoundTallyFinal,
  loadEvidenceItem,
  loadEvidencePage,
  Period,
  readBoundEvidence,
  readCurrentRuling,
  readDispute,
  readDisputeRounds,
  readExecutedRuling,
  readLoserDeadline,
  readRoundCause,
  readRoundJustifications,
  readSeatTally,
  readSlotVotes,
  readVoteCounter,
  type CourtConfig,
  type EvidenceEntry,
  type EvidenceItem,
  type EvidenceList,
  type ExecutedRulingResult,
  type RoundCauseResult,
  type RoundJustification,
  type UnverifiableReason,
} from "../core/index.ts";
import {
  readCaseAgain,
  retryFromCase,
  roundsQuery,
  useDeadline,
  type CaseFileView,
  type CasePeriods,
  type CaseRounds,
  type CaseSnapshot,
} from "./caseReads.ts";
import { queryKey } from "./queryKeys.ts";
import { LIVE, STATIC, unlessCancelled } from "./readRules.ts";
import { sectionData, showsFailure, type SectionData } from "./sectionData.ts";
import type { Services } from "./services.ts";
import { useServices } from "./ServicesProvider.tsx";

/** An evidence list with what came of the last attempt to read it again. */
interface EvidenceReading {
  readonly list: EvidenceList;
  /** Why the last attempt gave no newer list: `failed`, where another may work, or why none can. */
  readonly refused?: UnverifiableReason;
}

/**
 * The evidence list. `again` reads a held list anew (core readBoundEvidence); without one, or without `again`, the logs
 * core keeps are used and only what is missing is read. A list that cannot be read again stays.
 */
const evidenceQuery = ({ config, caseFile }: Services, snapshot: CaseSnapshot, again: boolean) => {
  const { chainId, disputeId, dispute } = snapshot;
  const key = queryKey("case-evidence", chainId, undefined, disputeId);
  return queryOptions({
    queryKey: key,
    queryFn: async ({ signal, client }): Promise<EvidenceReading> => {
      const held = client.getQueryData<EvidenceReading>(key);
      const read = (options: { readonly again: boolean }) =>
        unlessCancelled(signal, readBoundEvidence(config, caseFile, chainId, disputeId, dispute, options));
      if (held === undefined || !again) return { ...held, list: await read({ again: false }) };
      try {
        return { list: await read({ again: true }) };
      } catch (error) {
        // A list that was never checked on the chain already says that it may lack evidence.
        if (held.list.status === "unverifiable") return held;
        return { list: held.list, refused: refusal(error) };
      }
    },
    gcTime: Infinity,
  });
};

/** Core names the reason in the error's cause where no other attempt can work; any other error may pass. */
function refusal(error: unknown): UnverifiableReason {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "string" && cause !== "throttled" ? (cause as UnverifiableReason) : "failed";
}

export interface CaseEvidence extends SectionData<EvidenceList> {
  /** Why the list may lack evidence; undefined for one checked on the chain. */
  readonly incomplete: UnverifiableReason | undefined;
  /** Reads the submissions' dates again; undefined unless they could not be read. */
  readonly onRetryDates: (() => void) | undefined;
}

/**
 * The case's evidence list, without the files. It is read again when the visitor comes back to the tab or to the case a
 * minute or more after the last attempt, unless the case is executed. `isError` with a list: that list could not be
 * read again.
 */
export function useCaseEvidence(snapshot: CaseSnapshot, errorTitle: string): CaseEvidence {
  const services = useServices();
  const client = useQueryClient();
  const { ruled } = snapshot.dispute;
  const query = useQuery({
    ...evidenceQuery(services, snapshot, true),
    staleTime: ruled ? Infinity : LIVE.refetchInterval,
    // staleTime counts from the last list read, this from a first read that failed.
    refetchOnWindowFocus: ({ state }) => !ruled && Date.now() - state.errorUpdatedAt >= LIVE.refetchInterval,
  });
  const { list, refused } = query.data ?? {};
  // Core marks a list checked on the chain that left out a submission it could not read; no later read can.
  const lack = list?.reason ?? (list?.possiblyIncomplete ? "invalid-log" : undefined);
  return {
    ...sectionData(query, errorTitle),
    isError: query.isError || refused === "failed",
    data: list,
    incomplete: refused === "failed" ? lack : (refused ?? lack),
    onRetryDates:
      list?.subgraphError === undefined
        ? undefined
        : () => void client.query({ ...evidenceQuery(services, snapshot, false), staleTime: 0 }).catch(() => undefined),
  };
}

/** What a submission's file came to (core EvidenceItem), without what the list says of the submission. */
export type EvidenceFile =
  | Pick<Extract<EvidenceItem, { readonly state: "loaded" }>, "state" | "evidenceJSON">
  | { readonly state: Exclude<EvidenceItem["state"], "loaded" | "failed"> };

export interface ShownEvidence {
  readonly entry: EvidenceEntry;
  /** Its file: pending while on its way, an error when it could not be loaded; onRetry loads it alone. */
  readonly file: SectionData<EvidenceFile>;
}

/** What names an entry's file: its address, or why it has none. */
const fileName = ({ uri, uriTooLong }: EvidenceEntry) => uri ?? Number(uriTooLong === true);

/**
 * One page of the evidence list (from 1), each entry with its file; for the open card alone, because it loads them. A
 * file is known by its page and address, so it stays when the list is read again and a new entry's is loaded alone.
 * Leaving the page or closing the card stops what still loads there, which a return loads again; so does a return to a
 * failed one.
 */
export function useEvidenceFiles(
  { chainId, disputeId }: CaseSnapshot,
  { entries }: EvidenceList,
  page: number,
  errorTitle: string,
): readonly ShownEvidence[] {
  const { config } = useServices();
  const shown = entries.slice((page - 1) * EVIDENCE_PAGE_SIZE, page * EVIDENCE_PAGE_SIZE);
  const files = [...new Map(shown.map((entry) => [fileName(entry), entry]))];
  const queries = useQueries({
    queries: files.map(([name, entry]) => ({
      queryKey: queryKey("evidence-file", chainId, undefined, disputeId, page, name),
      queryFn: async ({ signal }: { readonly signal: AbortSignal }): Promise<EvidenceFile> => {
        const item = await unlessCancelled(signal, loadEvidenceItem(config, entry));
        if (item.state === "failed") throw new Error(item.error);
        return item.state === "loaded" ? { state: item.state, evidenceJSON: item.evidenceJSON } : { state: item.state };
      },
      staleTime: Infinity,
    })),
  });
  // Core stops a page's files when another page's load starts: here one of no files.
  useEffect(() => () => void loadEvidencePage(config, { entries: [] }), [config, page]);
  const byName = new Map(files.map(([name], index) => [name, queries[index] as (typeof queries)[number]]));
  return shown.map((entry) => ({
    entry,
    file: sectionData(byName.get(fileName(entry)) as (typeof queries)[number], errorTitle),
  }));
}

/** The ruling at the block of `snapshot`; one read for all of the case's states with the same last period change. */
const rulingQuery = (config: CourtConfig, { chainId, disputeId, dispute, blockNumber }: CaseSnapshot) =>
  queryOptions({
    queryKey: queryKey("case-ruling", chainId, undefined, disputeId, dispute.lastPeriodChange),
    queryFn: ({ signal }) => unlessCancelled(signal, readCurrentRuling(config, chainId, disputeId, { blockNumber })),
    ...STATIC,
  });

/**
 * The court's ruling (core readCurrentRuling), from the appeal period on, when the votes are counted; pending before.
 * Read as the case's rounds are (useCaseRounds); a failed read is made again each minute in the appeal period, where
 * the losing side's time depends on it.
 */
export function useCaseRuling(snapshot: CaseSnapshot, isCurrent: boolean, errorTitle: string): SectionData<bigint> {
  const { config } = useServices();
  const client = useQueryClient();
  const { period } = snapshot.dispute;
  const query = useQuery({
    ...rulingQuery(config, snapshot),
    enabled: isCurrent && period >= Period.appeal,
    refetchInterval: ({ state }) =>
      state.status === "error" && period === Period.appeal ? LIVE.refetchInterval : false,
  });
  return {
    ...sectionData(query, errorTitle),
    onRetry: () => void retryFromCase(client, snapshot, (newest) => client.query(rulingQuery(config, newest))),
  };
}

/** The round still takes votes: its counts and its reasons are not due. */
interface OpenRound {
  readonly status: "open";
}

type RoundRead<T> = (config: CourtConfig, at: CaseSnapshot, rounds: CaseRounds, round: number) => Promise<T>;

/**
 * One read of a round (from 0) once its votes are counted (core isRoundTallyFinal), at the block of `snapshot`, the
 * newest: a node behind it would give fewer votes, and the answer is kept. onRetry reads the case first.
 */
function useRoundRead<T>(
  kind: "round-counts" | "round-reasons",
  read: RoundRead<T>,
  snapshot: CaseSnapshot,
  isCurrent: boolean,
  rounds: CaseRounds,
  round: number,
  errorTitle: string,
): SectionData<T | OpenRound> {
  const { config } = useServices();
  const client = useQueryClient();
  const { chainId, disputeId } = snapshot;
  const { votesLengths } = rounds.rounds;
  const isFinal = isRoundTallyFinal(BigInt(round), BigInt(votesLengths.length - 1), rounds.snapshot.dispute.period);
  const options = (at: CaseSnapshot) =>
    queryOptions({
      queryKey: queryKey(kind, chainId, undefined, disputeId, round),
      queryFn: ({ signal }): Promise<T> => unlessCancelled(signal, read(config, at, rounds, round)),
      ...STATIC,
    });
  const query = useQuery({ ...options(snapshot), enabled: isCurrent && isFinal });
  return {
    ...sectionData<T | OpenRound>(query, errorTitle),
    ...(isFinal ? {} : { isPending: false, isError: false, data: { status: "open" } }),
    onRetry: () => void retryFromCase(client, snapshot, (newest) => client.query(options(newest))),
  };
}

type RoundCounts =
  | OpenRound
  /** The votes of each choice; one without a vote may be missing. */
  | { readonly status: "counted"; readonly votes: ReadonlyMap<bigint, bigint> }
  /** The round has more seats than core counts, so another read would not give them either. */
  | { readonly status: "uncountable" };

/**
 * A final round's votes per choice: the contract's counter, or a count of the seats where core does not ask for it.
 * Rejects unless they add up to the round's votes.
 */
async function readRoundCounts(
  config: CourtConfig,
  { chainId, disputeId, blockNumber }: CaseSnapshot,
  { snapshot: { dispute }, rounds }: CaseRounds,
  round: number,
): Promise<RoundCounts> {
  const at = { blockNumber };
  const last = BigInt(rounds.votesLengths.length - 1);
  const counter = await readVoteCounter(config, chainId, disputeId, BigInt(round), dispute, last, at);
  let votes: ReadonlyMap<bigint, bigint>;
  if (counter === undefined) {
    const seats = rounds.votesLengths[round] as bigint;
    const read = await readSeatTally(config, chainId, disputeId, BigInt(round), seats, at);
    if (read.status === "unreadable") return { status: "uncountable" };
    if (read.status === "error") throw new Error(`The seats could not be counted: ${read.kind}`);
    votes = new Map(read.tally.counts);
  } else votes = new Map(counter.counts.map((count, choice) => [BigInt(choice), count]));
  const total = [...votes.values()].reduce((sum, count) => sum + count, 0n);
  if (total !== rounds.votesInEachRound[round]) throw new Error("The counts do not add up to the round's votes");
  return { status: "counted", votes };
}

/** The votes of one round per choice; kept once they are read. For the open history alone. */
export const useRoundCounts = (
  snapshot: CaseSnapshot,
  isCurrent: boolean,
  rounds: CaseRounds,
  round: number,
  errorTitle: string,
): SectionData<RoundCounts> =>
  useRoundRead("round-counts", readRoundCounts, snapshot, isCurrent, rounds, round, errorTitle);

/** A juror's reason with the choice its seat voted for. */
interface RoundReason extends RoundJustification {
  readonly choice: bigint;
}

export type RoundReasons = OpenRound | { readonly status: "read"; readonly reasons: readonly RoundReason[] };

/** A final round's reasons, each with the choice of its seat; one whose seat did not vote is left out. */
async function readRoundReasons(
  config: CourtConfig,
  { chainId, disputeId, blockNumber }: CaseSnapshot,
  { snapshot: { dispute }, rounds: { votesLengths } }: CaseRounds,
  round: number,
): Promise<RoundReasons> {
  const request = { chainId, disputeId, round: BigInt(round), votesLengths, period: dispute.period };
  const read = await readRoundJustifications(config, request);
  if (!read.ok) throw new Error(`The justifications could not be read: ${read.error}`);
  const seats = read.justifications.map(({ voteID }) => ({ appeal: BigInt(round), voteID }));
  const votes = await readSlotVotes(config, chainId, disputeId, seats, { blockNumber });
  return {
    status: "read",
    reasons: read.justifications.flatMap((justification, index) => {
      const vote = votes[index];
      return vote?.voted === true ? [{ ...justification, choice: vote.choice }] : [];
    }),
  };
}

/** The reasons the jurors of one round gave; kept once they are read. For the open history alone. */
export const useRoundReasons = (
  snapshot: CaseSnapshot,
  isCurrent: boolean,
  rounds: CaseRounds,
  round: number,
  errorTitle: string,
): SectionData<RoundReasons> =>
  useRoundRead("round-reasons", readRoundReasons, snapshot, isCurrent, rounds, round, errorTitle);

const causeKey = ({ chainId, disputeId }: CaseSnapshot, ruling: bigint | undefined) =>
  queryKey("round-cause", chainId, undefined, disputeId, ruling ?? "none");
const appliedKey = ({ chainId, disputeId }: CaseSnapshot, ...ids: readonly (string | number | bigint)[]) =>
  queryKey("applied-ruling", chainId, undefined, disputeId, ...ids);

/** What decided `courtRuling`, from the rounds and the state they were read in. */
async function readCause(config: CourtConfig, { snapshot, rounds }: CaseRounds, courtRuling: bigint) {
  const { chainId, disputeId, dispute, blockNumber } = snapshot;
  const read = await readRoundCause(config, chainId, { disputeId, dispute, rounds, courtRuling, blockNumber });
  if (read.status === "error") throw new Error(`The cause of the ruling could not be read: ${read.kind}`);
  return read;
}

/** Whether the votes contradict the court's ruling: then neither its cause nor a winner can be told. */
export const isInconsistent = (read: RoundCauseResult | undefined) =>
  read?.status === "unreadable" && read.reason === "inconsistent";

/**
 * How the last round decided the ruling (core readRoundCause), in the execution period; pending until `rounds` and
 * `ruling` are there. When they do not agree with the votes, the case, its rounds, its ruling, the cause and the
 * applied ruling are read again, once; Retry reads all but the applied ruling again, which has a Retry of its own. The
 * new ones replace the shown ones only when they agree; otherwise the answer is that they do not (isInconsistent),
 * until Retry or the next visit.
 */
export function useRoundCause(
  snapshot: CaseSnapshot,
  rounds: CaseRounds | undefined,
  ruling: bigint | undefined,
  errorTitle: string,
): SectionData<RoundCauseResult> {
  const { config } = useServices();
  const { chainId, disputeId, dispute } = snapshot;
  const key = causeKey(snapshot, ruling);
  const query = useQuery({
    queryKey: key,
    queryFn:
      rounds === undefined || ruling === undefined
        ? skipToken
        : async ({ client, signal }) => {
            const state = client.getQueryState(key);
            const isFirst = state?.dataUpdateCount === 0 && state.errorUpdateCount === 0;
            if (isFirst) {
              const read = await unlessCancelled(signal, readCause(config, rounds, ruling));
              if (!isInconsistent(read)) return read;
            }
            const newest = (await readCaseAgain(client, snapshot)) ?? snapshot;
            const at = { blockNumber: newest.blockNumber };
            const [newRounds, newRuling] = await Promise.all([
              readDisputeRounds(config, chainId, disputeId, at),
              readCurrentRuling(config, chainId, disputeId, at),
              isFirst ? client.refetchQueries({ queryKey: appliedKey(snapshot) }) : undefined,
            ]);
            const together = { snapshot: newest, rounds: newRounds };
            const read = await unlessCancelled(signal, readCause(config, together, newRuling));
            if (isInconsistent(read)) return read;
            client.setQueryData(causeKey(snapshot, newRuling), read);
            client.setQueryData(roundsQuery(config, newest).queryKey, together);
            client.setQueryData(rulingQuery(config, newest).queryKey, newRuling);
            if (newRuling !== ruling) throw new Error("The case has another ruling than this one");
            return read;
          },
    enabled: dispute.period === Period.execution,
    ...STATIC,
    staleTime: ({ state }) => (isInconsistent(state.data) ? 0 : Infinity),
  });
  return sectionData(query, errorTitle);
}

/**
 * The ruling the case's contract applied (core readExecutedRuling), in the execution period; pending until `rounds` and
 * `ruling` are there. An applied one is kept; one that could not be told, or whose reason could not be read, is read
 * again on the next visit.
 */
export function useAppliedRuling(
  snapshot: CaseSnapshot,
  rounds: CaseRounds | undefined,
  ruling: bigint | undefined,
  errorTitle: string,
): SectionData<ExecutedRulingResult> {
  const { config, appeal } = useServices();
  const { chainId, disputeId, dispute, blockNumber } = snapshot;
  const query = useQuery({
    queryKey: appliedKey(snapshot, ruling ?? "none", Number(dispute.ruled)),
    queryFn:
      rounds === undefined || ruling === undefined
        ? skipToken
        : async ({ signal }) => {
            const lastRound = BigInt(rounds.rounds.votesLengths.length - 1);
            const input = { disputeId, dispute, courtRuling: ruling, lastRound, blockNumber };
            const read = await unlessCancelled(signal, readExecutedRuling(config, appeal, chainId, input));
            if (read.status === "error") throw new Error(`The applied ruling could not be read: ${read.kind}`);
            return read;
          },
    enabled: dispute.period === Period.execution,
    ...STATIC,
    staleTime: ({ state: { data } }) => {
      const read = data?.status === "applied" && !data.sameAsCourt ? data.reason : data;
      return read?.status === "unreadable" || read?.status === "error" ? 0 : Infinity;
    },
  });
  return sectionData(query, errorTitle);
}

export type LosingSide =
  /** Nothing to say: every side has the same time, or none is left. */
  | { readonly status: "none" }
  /** Its time may be shorter; the app does not know the rules of the case's contract. */
  | { readonly status: "unknown" }
  /** `endsAt`: as CasePeriods gives the end of a period; 0 once it has passed. */
  | { readonly status: "known"; readonly endsAt: number | undefined };

/**
 * How long the losing side has to fund an appeal (core readLoserDeadline), in the appeal period; live, because the
 * court's governor and the case's contract can both change it. It is pending while `ruling` or `periods` is, and failed
 * when one of them is, with that one's onRetry. When the deadline passes, it is read again, once.
 */
export function useLosingSide(
  { chainId, disputeId, dispute }: CaseSnapshot,
  ruling: SectionData<bigint>,
  periods: CasePeriods,
  errorTitle: string,
): SectionData<LosingSide> {
  const { config, appeal } = useServices();
  const courtRuling = ruling.data;
  const length = periods.data?.[Period.appeal];
  const isDue = dispute.period === Period.appeal && periods.endsAt !== 0;
  const ids = [disputeId, dispute.lastPeriodChange, courtRuling ?? "none", length ?? "none"];
  const query = useQuery({
    queryKey: queryKey("losing-side", chainId, undefined, ...ids),
    queryFn:
      courtRuling === undefined || length === undefined
        ? skipToken
        : async ({ signal }) => {
            const input = { dispute, courtRuling, appealPeriodTime: length };
            const read = await unlessCancelled(signal, readLoserDeadline(config, appeal, chainId, input));
            if (read.status === "error") throw new Error(`The losing side's time could not be read: ${read.kind}`);
            return read;
          },
    enabled: isDue,
    ...LIVE,
  });
  const { data: read, refetch } = query;
  const readAgain = useCallback(() => void refetch({ cancelRefetch: false }), [refetch]);
  const deadline = isDue && read?.status === "known" && read.deadline !== null ? Number(read.deadline) * 1000 : null;
  const endsAt = useDeadline(chainId, deadline, readAgain);
  const section = sectionData(query, errorTitle);
  if (!isDue) return { ...section, isPending: false, isError: false, data: { status: "none" } };
  const missing = [ruling, periods].find(showsFailure);
  if (missing !== undefined)
    return { ...section, isPending: false, isError: true, data: undefined, onRetry: missing.onRetry };
  if (read === undefined) return { ...section, data: undefined };
  if (read.status !== "known") return { ...section, data: { status: "unknown" } };
  return { ...section, data: deadline === null ? { status: "none" } : { status: "known", endsAt } };
}

export type FirstCourt =
  | { readonly status: "loading" }
  | { readonly status: "known"; readonly courtId: bigint }
  | { readonly status: "failed"; readonly onRetry: () => void }
  /** The chain gave no log of the case's creation (`reason`, as CaseFileLoad has it): no Retry helps. */
  | { readonly status: "unbound"; readonly reason: UnverifiableReason | undefined };

/**
 * The court the case started in. Only an appeal moves a case, so with one round it is the court of now; else it is read
 * at the block of the case's creation, which `file` knows (core CaseFileLoad binding).
 */
export function useFirstCourt(
  { chainId, disputeId, dispute }: CaseSnapshot,
  rounds: SectionData<CaseRounds>,
  file: CaseFileView,
): FirstCourt {
  const { config } = useServices();
  const wasAppealed = (rounds.data?.rounds.votesLengths.length ?? 0) > 1;
  const blockNumber = file.load?.binding?.disputeLog.blockNumber;
  const {
    data: courtId,
    isError,
    refetch,
  } = useQuery({
    queryKey: queryKey("first-court", chainId, undefined, disputeId),
    queryFn:
      blockNumber === undefined
        ? skipToken
        : async ({ signal }) => {
            const created = await unlessCancelled(signal, readDispute(config, chainId, disputeId, { blockNumber }));
            if (!holdsDispute(chainId, created))
              throw new Error("The chain has no such case at the block of its creation");
            return created.subcourtID;
          },
    enabled: wasAppealed,
    ...STATIC,
  });
  if (showsFailure(rounds)) return { status: "failed", onRetry: rounds.onRetry };
  if (rounds.data === undefined) return { status: "loading" };
  if (!wasAppealed) return { status: "known", courtId: dispute.subcourtID };
  if (courtId !== undefined) return { status: "known", courtId };
  if (blockNumber === undefined)
    return file.status === "loaded" ? { status: "unbound", reason: file.load?.reason } : { status: "loading" };
  return isError ? { status: "failed", onRetry: () => void refetch({ cancelRefetch: false }) } : { status: "loading" };
}
