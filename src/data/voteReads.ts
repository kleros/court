import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Period, readVoteState, voteStatus, type VoteState } from "../core/index.ts";
import { readCaseAgain, type CaseRounds, type CaseSnapshot } from "./caseReads.ts";
import { readCaseListsAgain } from "./dashboardReads.ts";
import { queryKey } from "./queryKeys.ts";
import { LIVE, readableAccount, unlessCancelled } from "./readRules.ts";
import { sectionData, type SectionData } from "./sectionData.ts";
import { settleVotes } from "./sends/voteOutcomes.ts";
import type { Services } from "./services.ts";
import { useServices } from "./ServicesProvider.tsx";

/**
 * The account's votes at the chain's latest block (core readVoteState). A seat never goes back within a period, so a
 * node behind the one that answered before changes nothing: what `client` holds under `key` is returned when the block
 * is older. After a failed read such a block fails again with the same error, so the failure stays until a current
 * answer.
 *
 * `isCast`: the account's votes were just seen cast, so an answer in which one can still be sent comes from a node that
 * is behind. The votes are read once more, and that answer stands, because a chain can drop a block.
 */
async function readVotes(
  services: Services,
  client: QueryClient,
  key: readonly unknown[],
  { chainId, disputeId }: CaseSnapshot,
  account: `0x${string}` | undefined,
  isCast = false,
): Promise<VoteState> {
  const { config, vote } = services;
  const { data: held, error } = client.getQueryState<VoteState>(key) ?? {};
  let read = await readVoteState(config, chainId, disputeId, account);
  if (isCast && read.ok && voteStatus(read.state).sendList.length > 0) {
    await vote.clock.sleep(vote.timing.pollIntervalMs);
    read = await readVoteState(config, chainId, disputeId, account);
  }
  if (!read.ok) throw new Error(`The votes could not be read: ${read.error}`);
  if (held === undefined || read.state.blockNumber >= held.blockNumber) return read.state;
  if (error) throw error;
  return held;
}

/** What the key of every read of an account's votes in a case starts with. */
export const votesPrefix = ({ chainId, account, disputeId }: Pick<VoteState, "chainId" | "account" | "disputeId">) =>
  queryKey("votes", chainId, account, disputeId);

const votesKey = ({ chainId, disputeId, dispute }: CaseSnapshot, account: `0x${string}` | undefined) =>
  queryKey("votes", chainId, account, disputeId, dispute.lastPeriodChange);

/** The account's newest votes after a read of them: when it failed, the ones held from before, if any. */
export interface VotesRead {
  readonly votes: VoteState | undefined;
  readonly hasFailed: boolean;
}

/**
 * Reads the account's votes after a press: the ones a view shows, which can be those of a later period than the press's,
 * else the press's own. Reads under way are dropped, since they began before the press ended. The read takes no signal,
 * so it runs to its end when the case is left; its votes then settle the earlier presses, as useVoteState's do.
 *
 * The case can move to its next period during the read, and a view read the votes there: the ones of the latest block
 * are returned.
 *
 * Once the votes are cast, the lists of the account's cases, which say which votes are still to cast, are read again.
 */
export async function readVotesAgain(
  services: Services,
  client: QueryClient,
  snapshot: CaseSnapshot,
  account: `0x${string}`,
  isCast: boolean,
): Promise<VotesRead> {
  const { chainId, disputeId } = snapshot;
  const ofCase = votesPrefix({ chainId, account, disputeId });
  const shown = () => client.getQueryCache().findAll({ queryKey: ofCase, type: "active" })[0];
  const key = shown()?.queryKey ?? votesKey(snapshot, account);
  // Not awaited, so that no view sees the votes from before as the ones just read.
  void client.cancelQueries({ queryKey: key }, { silent: true });
  const hasFailed = await client
    .query({ queryKey: key, queryFn: () => readVotes(services, client, key, snapshot, account, isCast) })
    .then(
      () => false,
      () => true,
    );
  const [votes] = client
    .getQueriesData<VoteState>({ queryKey: ofCase })
    .flatMap(([, held]) => held ?? [])
    .sort((a, b) => Number(b.blockNumber - a.blockNumber));
  if (votes !== undefined && !hasFailed && shown() === undefined) settleVotes(services, votes, false);
  if (isCast || (votes !== undefined && voteStatus(votes).allVoted)) readCaseListsAgain(client, chainId, account);
  return { votes, hasFailed };
}

/**
 * Holds the votes that a send read itself, on every view that shows them, unless the ones held are from a later block:
 * then the send's came from a node that is behind. Whether they are held now.
 */
export function holdVotes(client: QueryClient, snapshot: CaseSnapshot, votes: VoteState): boolean {
  const key = votesKey(snapshot, votes.account);
  const held = client.getQueryData<VoteState>(key);
  if (held !== undefined && votes.blockNumber < held.blockNumber) return false;
  client.setQueryData(key, votes);
  return true;
}

/** Whether the votes can change before the case's next period: a seat still to be drawn, or a vote still to send. */
const canChange = (votes: VoteState) =>
  votes.period === Period.evidence ? !votes.drawingComplete : voteStatus(votes).sendList.length > 0;

/**
 * Which side is behind when the votes and the page's own reads of the case name another period or round: the one read at
 * the older block. undefined when they agree.
 */
function sideBehind(
  { blockNumber, period, round }: VoteState,
  snapshot: CaseSnapshot,
  rounds: CaseRounds | undefined,
): "votes" | "page" | undefined {
  const differing: bigint[] = [];
  if (period !== snapshot.dispute.period) differing.push(snapshot.blockNumber);
  if (rounds !== undefined && round !== BigInt(rounds.rounds.votesLengths.length - 1))
    differing.push(rounds.snapshot.blockNumber);
  if (differing.length === 0) return undefined;
  return differing.some((block) => block > blockNumber) ? "votes" : "page";
}

/**
 * The account's votes in the case's current round, with the period, the round and the answer limit they stand in, all
 * at one block; no read without an account or for the zero address. Read again when the case's last period change moves,
 * and every minute while they can change or could not be read. A read costs one request per ten seats of the round and
 * four more, so nothing else repeats it.
 *
 * Votes older than the page's reads of the case, in another period or round, are not given: they count as a failed
 * read. When the page's reads are the older ones, the votes are given and the case is read again.
 *
 * After each read the votes that are given settle the earlier presses in the case.
 */
export function useVoteState(
  snapshot: CaseSnapshot,
  rounds: CaseRounds | undefined,
  viewer: `0x${string}` | undefined,
  errorTitle: string,
): SectionData<VoteState> {
  const services = useServices();
  const client = useQueryClient();
  const account = readableAccount(viewer);
  const { chainId, disputeId } = snapshot;
  const key = votesKey(snapshot, account);
  const isLive = (votes: VoteState) => canChange(votes) || sideBehind(votes, snapshot, rounds) === "votes";
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => unlessCancelled(signal, readVotes(services, client, key, snapshot, account)),
    enabled: account !== undefined,
    staleTime: ({ state: { data } }) => (data === undefined || isLive(data) ? 0 : Infinity),
    gcTime: Infinity,
    refetchInterval: ({ state: { data, status } }) =>
      status === "error" || (data !== undefined && isLive(data)) ? LIVE.refetchInterval : false,
  });
  const behind = query.data === undefined ? undefined : sideBehind(query.data, snapshot, rounds);
  const newerThanCase = behind === "page" ? query.data?.blockNumber : undefined;
  useEffect(() => {
    if (newerThanCase !== undefined) void readCaseAgain(client, { chainId, disputeId });
  }, [client, chainId, disputeId, newerThanCase]);
  const data = behind === "votes" ? undefined : query.data;
  const isError = query.isError || (behind === "votes" && !query.isFetching);
  const { isFetching, dataUpdatedAt, errorUpdatedAt } = query;
  // The two times stand for each read, one that failed or changed nothing included. Nothing is settled while one is
  // under way, because the votes can then be from an earlier visit.
  useEffect(() => {
    if (data !== undefined && !isFetching) settleVotes(services, data, isError);
  }, [services, data, isError, isFetching, dataUpdatedAt, errorUpdatedAt]);
  return { ...sectionData(query, errorTitle), isPending: data === undefined && !isError, isError, data };
}
