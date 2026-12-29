import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  Period,
  readVoteReceipt,
  voteStatus,
  type CourtChainId,
  type UnsavedText,
  type VoteState,
  type VoteWarning,
} from "../../core/index.ts";
import type { Services } from "../services.ts";
import { voteWarningWords } from "./voteWords.ts";

/** What a vote's press ended with, as one code per text. */
export type VoteResultCode =
  | "sent"
  /** Every seat was voted before this press asked for a transaction: it sent no vote. */
  | "already-cast"
  /** The votes read again are all cast, by whichever press, tab or wallet: the chain does not say which. */
  | "cast"
  | "cast-other-value"
  | "rejected"
  /** The wallet failed before a transaction was asked for. */
  | "wallet-error"
  /** The app cannot tell what came of a transaction it asked for, or the votes it saw cast read open again. */
  | "not-told"
  | "not-prepared"
  /** The wallet left a request before the transaction's unanswered. */
  | "timeout"
  /** The wallet left the transaction request unanswered: it can still be accepted there. */
  | "timeout-request"
  /** The wallet accepted the request after core stopped waiting. */
  | "late"
  | "reverted"
  /** As `reverted`, and the votes read again can still be sent. */
  | "reverted-open"
  /** As `reverted`, for an earlier transaction whose receipt came when the votes could not be read. */
  | "reverted-earlier"
  /** Not seen on the chain by core's deadline. */
  | "pending"
  | "wrong-account"
  | "wrong-chain"
  | "read-failed"
  | "period-ended"
  | "votes-changed"
  | "text-too-short";

/** What a press waits for now. */
export type VoteProgress =
  | "checking"
  | "signing"
  | "signing-text"
  | "saving-text"
  /** The transaction request waits in the wallet, or is about to. */
  | "wallet"
  | "confirming";

/** The case and the account that votes in it. */
interface VoteSubject {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}`;
  readonly disputeId: bigint;
}

interface VoteResult {
  readonly code: VoteResultCode;
  /** Chosen once, when the result arrived: the card while it shows the case for the account, else the shell's toast. */
  readonly delivery: "card" | "toast";
  /** The wallet showed another account when the result arrived, so its label names the vote's account. */
  readonly otherAccount: boolean;
  /** Closed by the juror; a later result of the same press shows again. */
  readonly dismissed: boolean;
}

/** One press of a vote. It holds no answer and no text of the juror's. */
export interface VoteEntry extends VoteSubject {
  /** The press id, also its toast's key. */
  readonly id: string;
  readonly round: bigint;
  readonly progress: VoteProgress;
  /**
   * The justification was not saved, as far as known now; it goes when a later try or press saves one for the votes, or
   * the juror closed it.
   */
  readonly unsavedText: UnsavedText | undefined;
  /** The transaction hash once the wallet answered with one. */
  readonly hash: `0x${string}` | undefined;
  /** The latest result; none while the press runs. */
  readonly result: VoteResult | undefined;
}

export type VoteOutcome = VoteEntry & { readonly result: VoteResult };

/** The account's votes in one round of the case. */
type RoundVotes = VoteSubject & Pick<VoteEntry, "round">;

let entries: readonly VoteEntry[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const resultListeners = new Set<(outcome: VoteOutcome) => void>();
const savedListeners = new Set<(votes: RoundVotes) => void>();
const castListeners = new Set<(votes: RoundVotes) => void>();
/** The cards on screen, by the case and account each shows. */
const cards = new Set<VoteSubject>();

/** Calls `listener` whenever a press starts, changes or goes; returns the unsubscribe. */
export function subscribeVotes(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function replace(next: readonly VoteEntry[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

const sameSubject = (a: VoteSubject, b: VoteSubject) =>
  a.chainId === b.chainId && a.disputeId === b.disputeId && a.account.toLowerCase() === b.account.toLowerCase();

const hasResult = (entry: VoteEntry): entry is VoteOutcome => entry.result !== undefined;

/** Results after which the press's transaction may still go through, or be accepted in the wallet. */
const OPEN_RESULTS: readonly VoteResultCode[] = ["pending", "not-told", "late", "timeout-request"];
const mayStillLand = (entry: VoteEntry) => hasResult(entry) && OPEN_RESULTS.includes(entry.result.code);
/** As mayStillLand, but for a request that is still open in the wallet. */
const isOut = (entry: VoteEntry) => mayStillLand(entry) && entry.result?.code !== "timeout-request";

const CAST_RESULTS: readonly VoteResultCode[] = ["sent", "already-cast", "cast", "cast-other-value"];
const saysCast = (entry: VoteEntry) => hasResult(entry) && CAST_RESULTS.includes(entry.result.code);

/** Whether a vote of this account in this case is being sent, also one pressed before its page was left. */
export const isVoteRunning = (subject: VoteSubject): boolean =>
  entries.some((entry) => sameSubject(entry, subject) && !hasResult(entry));

/** Whether an earlier transaction of this account in this case may still go through. */
export const isEarlierOut = (subject: VoteSubject): boolean =>
  entries.some((entry) => sameSubject(entry, subject) && isOut(entry));

/** The subject's settled presses go, but for those whose transaction may still go through. */
const withoutSettled = (subject: VoteSubject) =>
  entries.filter((entry) => !sameSubject(entry, subject) || !hasResult(entry) || mayStillLand(entry));

/** A new press's entry, in place of the subject's settled ones; returns its id. */
export function startVote(fields: RoundVotes): string {
  nextId += 1;
  const id = `vote-${String(nextId)}`;
  const fresh = { progress: "checking", unsavedText: undefined, hash: undefined, result: undefined } as const;
  replace([...withoutSettled(fields), { ...fields, ...fresh, id }]);
  return id;
}

export function reportVote(id: string, now: Pick<VoteEntry, "progress" | "unsavedText" | "hash">): void {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined) return;
  if (entry.progress === now.progress && entry.unsavedText === now.unsavedText && entry.hash === now.hash) return;
  replace(entries.map((candidate) => (candidate === entry ? { ...entry, ...now } : candidate)));
}

/**
 * A result for a press that runs, or a later one for a press whose transaction may still go through; any other press
 * keeps the result it has. `now.account`: the one the wallet shows.
 */
export function deliverVote(
  id: string,
  code: VoteResultCode,
  now: { readonly account: string } & Partial<Pick<VoteEntry, "hash">>,
): void {
  const entry = entries.find((candidate) => candidate.id === id);
  if (entry === undefined || (hasResult(entry) && !mayStillLand(entry))) return;
  const { account, ...known } = now;
  const outcome: VoteOutcome = {
    ...entry,
    ...known,
    result: {
      code,
      delivery: [...cards].some((card) => sameSubject(card, entry)) ? "card" : "toast",
      otherAccount: account.toLowerCase() !== entry.account.toLowerCase(),
      dismissed: false,
    },
  };
  replace(entries.map((candidate) => (candidate === entry ? outcome : candidate)));
  for (const listener of resultListeners) listener(outcome);
}

/** What the votes read say for a press of `round`: all are cast, one can still be sent, or neither any more. */
export function votesAfter(votes: VoteState, round: bigint): "cast" | "open" | "over" {
  if (votes.round !== round) return "over";
  if (voteStatus(votes).allVoted) return "cast";
  return votes.period === Period.vote ? "open" : "over";
}

/**
 * What the votes say of the earlier presses, after each read of them, also of a case that was left. Votes that are all
 * cast end the ones whose transaction may still go through, with one line that credits none of them, and leave no
 * result that says anything else. A period that is over ends those without a line, and a failed transaction is not
 * spoken of any more. Until then each known transaction's receipt is asked once per read. A press that runs gives its
 * own result, so nothing is said beside it.
 *
 * `hasFailed`: the read did, and the votes are from before it, so they end no press of their round and do not show that
 * a vote can still be sent.
 */
export function settleVotes(
  { config, wallet }: Pick<Services, "config" | "wallet">,
  votes: VoteState,
  hasFailed: boolean,
): void {
  if (hasFailed && votesAfter(votes, votes.round) !== "open") return;
  const ofCase = () => entries.filter((entry) => sameSubject(entry, votes));
  // The newest first: the line names what came of its text.
  for (const entry of ofCase().filter(hasResult).reverse()) {
    const { id, round, hash, result } = entry;
    const now = votesAfter(votes, round);
    if (now === "open") {
      if (hash === undefined || !mayStillLand(entry)) continue;
      void readVoteReceipt(config, votes.chainId, hash).then((receipt) => {
        if (receipt === "reverted" && !isVoteRunning(votes))
          deliverVote(id, hasFailed ? "reverted-earlier" : "reverted-open", { account: wallet.account });
      });
    } else if (now === "cast" && mayStillLand(entry) && !isVoteRunning(votes) && !ofCase().some(saysCast))
      deliverVote(id, "cast", { account: wallet.account });
    // A press that ended with the period keeps its `reverted`.
    else if (
      mayStillLand(entry) ||
      result.code === "reverted-open" ||
      result.code === "reverted-earlier" ||
      (now === "cast" && !saysCast(entry))
    )
      replace(entries.filter((candidate) => candidate.id !== id));
  }
  if (votesAfter(votes, votes.round) === "cast") for (const listener of castListeners) listener(votes);
}

/** The juror closed a result on the card. */
export function dismissVote(id: string): void {
  replace(
    entries.map((entry) =>
      entry.id === id && hasResult(entry) ? { ...entry, result: { ...entry.result, dismissed: true } } : entry,
    ),
  );
}

/** The juror closed the line that says that a press's text was not saved. */
export function dismissUnsavedText(id: string): void {
  replace(entries.map((entry) => (entry.id === id ? { ...entry, unsavedText: undefined } : entry)));
}

const isFor = (entry: VoteEntry, votes: RoundVotes) => entry.round === votes.round && sameSubject(entry, votes);
const saysUnsaved = (entry: VoteEntry, votes: RoundVotes) => entry.unsavedText !== undefined && isFor(entry, votes);

/**
 * A press had its text saved for these votes. The service keeps the last text of each vote, so an earlier press for them
 * does not say any more that its own was not saved; its transaction is watched as before.
 */
export function forgetUnsavedTexts(votes: RoundVotes): void {
  for (const entry of entries) if (saysUnsaved(entry, votes)) dismissUnsavedText(entry.id);
  for (const listener of savedListeners) listener(votes);
}

/**
 * The presses of one account in one case. The component that calls it is the card their results show on: while it is
 * mounted no result of theirs goes to a toast, and when it leaves the results that cannot change any more go with it.
 */
export function useVoteOutcomes(
  chainId: CourtChainId,
  account: `0x${string}` | undefined,
  disputeId: bigint,
): {
  readonly running: VoteEntry | undefined;
  /** The results with something left to show: themselves, or that their text was not saved. */
  readonly results: readonly VoteOutcome[];
  /** An earlier transaction may still go through, also when its result was closed. */
  readonly isEarlierOut: boolean;
} {
  useEffect(() => {
    if (account === undefined) return;
    const card = { chainId, account, disputeId };
    cards.add(card);
    return () => {
      cards.delete(card);
      replace(withoutSettled(card));
    };
  }, [chainId, account, disputeId]);
  const all = useSyncExternalStore(subscribeVotes, () => entries);
  return useMemo(() => {
    const own = account === undefined ? [] : all.filter((entry) => sameSubject(entry, { chainId, account, disputeId }));
    return {
      running: own.find((entry) => !hasResult(entry)),
      results: own
        .filter(hasResult)
        .filter(
          ({ result, unsavedText }) => result.delivery === "card" && !(result.dismissed && unsavedText === undefined),
        ),
      isEarlierOut: own.some(isOut),
    };
  }, [all, chainId, account, disputeId]);
}

/**
 * Hands `show` each result delivered to the toast from now on, `reword` the same result without the note of an unsaved
 * text once a later press saved one for its votes, and `dismiss` the id of each press whose toast does not hold any
 * more: its card shows a later result, or its votes are all cast and the toast says anything else.
 */
export function useVoteToasts(
  show: (outcome: VoteOutcome) => void,
  reword: (outcome: VoteOutcome) => void,
  dismiss: (id: string) => void,
): void {
  useEffect(() => {
    /** The last result shown of each press: its toast can outlast its entry. */
    const shown = new Map<string, VoteOutcome>();
    const onResult = (outcome: VoteOutcome) => {
      if (outcome.result.delivery === "toast") {
        shown.set(outcome.id, outcome);
        show(outcome);
      } else dismiss(outcome.id);
    };
    const onSaved = (votes: RoundVotes) => {
      for (const [id, outcome] of shown) {
        if (!saysUnsaved(outcome, votes)) continue;
        const reworded = { ...outcome, unsavedText: undefined };
        shown.set(id, reworded);
        reword(reworded);
      }
    };
    const onCast = (votes: RoundVotes) => {
      for (const [id, outcome] of shown) if (isFor(outcome, votes) && !saysCast(outcome)) dismiss(id);
    };
    resultListeners.add(onResult);
    savedListeners.add(onSaved);
    castListeners.add(onCast);
    return () => {
      resultListeners.delete(onResult);
      savedListeners.delete(onSaved);
      castListeners.delete(onCast);
    };
  }, [show, reword, dismiss]);
}

interface VoterWarning {
  readonly chainId: number;
  readonly account: string;
  readonly text: string;
  readonly isClosed: boolean;
}

let warnings: readonly VoterWarning[] = [];

const sameWarning = (a: Omit<VoterWarning, "isClosed">, b: Omit<VoterWarning, "isClosed">) =>
  a.chainId === b.chainId && a.account.toLowerCase() === b.account.toLowerCase() && a.text === b.text;

/** Keeps what core warned of for this visit, each sentence once, also after the juror closed it. */
export function warnVoter(chainId: number, account: string, given: readonly VoteWarning[]): void {
  for (const warning of given) {
    const text = voteWarningWords(warning);
    if (text === undefined) continue;
    const next = { chainId, account, text, isClosed: false };
    if (!warnings.some((known) => sameWarning(known, next))) warnings = [...warnings, next];
  }
  for (const listener of listeners) listener();
}

/** The warnings of this visit for the account that are not closed, and the control that closes one. */
export function useVoteWarnings(
  chainId: number,
  account: string | undefined,
): { readonly texts: readonly string[]; readonly close: (text: string) => void } {
  const all = useSyncExternalStore(subscribeVotes, () => warnings);
  return useMemo(
    () => ({
      texts:
        account === undefined
          ? []
          : all
              .filter((known) => !known.isClosed && sameWarning(known, { ...known, chainId, account }))
              .map(({ text }) => text),
      close: (text) => {
        if (account === undefined) return;
        warnings = warnings.map((known) =>
          sameWarning(known, { chainId, account, text }) ? { ...known, isClosed: true } : known,
        );
        for (const listener of listeners) listener();
      },
    }),
    [all, chainId, account],
  );
}
