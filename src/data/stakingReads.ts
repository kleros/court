import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { readStaking, readTokens, type CourtConfig, type StakingRead, type TokenRead } from "../core/index.ts";
import type { ReadSubject } from "./courtReads.ts";
import { queryKey } from "./queryKeys.ts";
import { LIVE, readableAccount, unlessCancelled } from "./readRules.ts";
import { sectionData, type SectionData } from "./sectionData.ts";
import { isFresh, nextMark, useFloor, type Floor, type StakingAnswer } from "./sends/freshness.ts";
import { useServices } from "./ServicesProvider.tsx";

/** How many times a staking read is read again while its answer is older than the last result, and how far apart. */
const REFRESH_TRIES = 3;
const REFRESH_SPACING_MS = 4_000;

/** The stake window's and Unstake All confirm's read, with whether it may let a send go out. */
export interface StakingView extends SectionData<StakingRead> {
  /** Read after the view opened and newer than the last result of a send for this account: only then may it plan. */
  readonly fresh: boolean;
  /** Not fresh, and the reads again ran out or failed: the figures show as not refreshed, with onRetry. */
  readonly stale: boolean;
  /** A read for this view runs now: the first one, a refresh, or Retry's. */
  readonly isFetching: boolean;
}

/** A staking answer; a failure throws, so the query fails and keeps any data it had. */
async function readStakingAnswer(
  config: CourtConfig,
  chainId: number,
  account: `0x${string}`,
  court: bigint,
  signal: AbortSignal,
): Promise<StakingAnswer> {
  const started = nextMark();
  const result = await unlessCancelled(signal, readStaking(config, chainId, account, court));
  if (!result.ok) throw new Error(result.error);
  return { read: result.read, started };
}

/**
 * The account's staking state for one court (core readStaking: figures, rules and the base of a change); live, read
 * at every open, and never for the zero address. It reads through the services' config, the one the send reads with.
 * After a send's result it is fresh again only from an answer newer than that result: it reads again, REFRESH_TRIES
 * times REFRESH_SPACING_MS apart, then is `stale` until a newer answer comes (the live refresh or onRetry).
 */
export function useStakingRead(subject: ReadSubject, court: bigint, errorTitle: string): StakingView {
  const { config } = useServices();
  const account = readableAccount(subject.account);
  const [opened] = useState(nextMark);
  const query = useQuery({
    queryKey: queryKey("staking", subject.chainId, account, court),
    queryFn: ({ signal }) => readStakingAnswer(config, subject.chainId, account as `0x${string}`, court, signal),
    enabled: account !== undefined,
    refetchOnMount: "always",
    ...LIVE,
  });
  const floor = useFloor(subject.chainId, account);
  const answer = query.data;
  const fresh = answer !== undefined && isFresh(answer, opened, floor);
  // The tries count since the last result: a new result starts them again.
  const [tries, setTries] = useState<{ readonly floor: Floor | undefined; readonly count: number }>({
    floor,
    count: 0,
  });
  const count = tries.floor === floor ? tries.count : 0;
  const behind = answer !== undefined && !fresh && !query.isFetching;
  const again = behind && !query.isError && count < REFRESH_TRIES;
  const { refetch } = query;
  useEffect(() => {
    if (!again) return undefined;
    const timer = setTimeout(() => {
      setTries({ floor, count: count + 1 });
      void refetch();
    }, REFRESH_SPACING_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [again, floor, count, refetch]);
  return {
    ...sectionData(query, errorTitle),
    data: answer?.read,
    onRetry: () => {
      setTries({ floor, count: 0 });
      void refetch();
    },
    fresh,
    stale: behind && !again,
    isFetching: query.isFetching,
  };
}

/** The account's token balances (core readTokens), for the Stake press on Gnosis; live; never for the zero address. */
export function useTokens(subject: ReadSubject, errorTitle: string): SectionData<TokenRead> {
  const { config } = useServices();
  const account = readableAccount(subject.account);
  const query = useQuery({
    queryKey: queryKey("tokens", subject.chainId, account),
    queryFn: async ({ signal }) => {
      const result = await unlessCancelled(signal, readTokens(config, subject.chainId, account));
      if (!result.ok) throw new Error(result.error);
      return result.read;
    },
    enabled: account !== undefined,
    ...LIVE,
  });
  return sectionData(query, errorTitle);
}
