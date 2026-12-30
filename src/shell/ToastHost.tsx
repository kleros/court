import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { stakeTokenId } from "../core/index.ts";
import {
  periodLabel,
  periodResultWords,
  stakeLabel,
  stakeResultWords,
  useAtlasToasts,
  usePeriodToasts,
  useSendToasts,
  useVoteToasts,
  voteLabel,
  voteResultWords,
  voteToastText,
  type AtlasPressLine,
  type PeriodResultEntry,
  type SendEntry,
  type StakeTone,
  type VoteEntry,
  type VoteOutcome,
} from "../data/index.ts";
import { formatExactAmount, SectionBoundary, shortenAddress } from "../ui/index.ts";
import { reportRenderError } from "./sentry.ts";
import { ToastStack } from "./ToastStack.tsx";
import { createToastStore, type Toast, type ToastStore } from "./toastStore.ts";

const ToastContext = createContext<ToastStore | null>(null);

/** An outcome toast closes by itself after 10 s of the page being visible; its close control closes it sooner. */
const OUTCOME_MS = 10_000;

/** PushMessage draws a success, error or sync mark only: an info or warning result takes the sync mark. */
const VARIANT: Record<StakeTone, Toast["variant"]> = {
  success: "success",
  info: "sync",
  warning: "sync",
  error: "error",
};

/** A stake amount as the page shows amounts: grouped in the browser's locale, every digit, with its token. */
const stakeAmount = (entry: SendEntry) => (value: bigint) => formatExactAmount(value, stakeTokenId(entry.chainId));

/**
 * The app's toasts: one store for the document's frame, shown at the foot of the screen. A send's result whose surface
 * was gone when it arrived comes here as an outcome toast, keyed by its press, so a later result of the same press
 * replaces it and two presses never do.
 */
export function ToastHost({ children }: { readonly children?: ReactNode }) {
  const [store] = useState(createToastStore);
  const toasts = useSyncExternalStore(store.subscribe, store.list);
  const show = useCallback(
    (
      { id, chainId, hash }: SendEntry | VoteEntry | PeriodResultEntry,
      tone: StakeTone,
      title: string,
      message: string,
      isLinked: boolean,
    ) => {
      store.push(
        {
          key: id,
          variant: VARIANT[tone],
          title,
          message,
          ...(isLinked && hash !== undefined ? { transaction: { chainId, hash } } : {}),
        },
        OUTCOME_MS,
        { visibleOnly: true },
      );
    },
    [store],
  );
  const showStake = useCallback(
    (entry: SendEntry) => {
      const { result } = entry;
      if (result === undefined) return;
      const format = { amount: stakeAmount(entry), account: (account: string) => shortenAddress(account) };
      const words = stakeResultWords(entry, result, "toast", format);
      show(entry, words.tone, stakeLabel(entry, result, format), words.text, words.transaction);
    },
    [show],
  );
  const showVote = useCallback(
    (outcome: VoteOutcome) => {
      const words = voteResultWords(outcome, outcome.result.code, shortenAddress);
      show(outcome, words.tone, voteLabel(outcome, shortenAddress), voteToastText(outcome, words), words.transaction);
    },
    [show],
  );
  const rewordVote = useCallback(
    (outcome: VoteOutcome) => {
      const words = voteResultWords(outcome, outcome.result.code, shortenAddress);
      store.reword(outcome.id, voteToastText(outcome, words));
    },
    [store],
  );
  const showPeriod = useCallback(
    (entry: PeriodResultEntry) => {
      const { tone, title, msg, transaction } = periodResultWords(entry, entry.result.code, shortenAddress);
      const text = msg === undefined ? title : `${title} ${msg}`;
      show(entry, tone, periodLabel(entry, shortenAddress), text, transaction);
    },
    [show],
  );
  useSendToasts(showStake);
  usePeriodToasts(showPeriod, store.dismiss);
  useVoteToasts(showVote, rewordVote, store.dismiss);
  return (
    <ToastContext.Provider value={store}>
      {children}
      <SectionBoundary failure="A message could not be shown." onError={reportRenderError}>
        <ToastStack toasts={toasts} onClose={store.dismiss} />
      </SectionBoundary>
    </ToastContext.Provider>
  );
}

/** The frame's toast store, for the shell's own toasts. */
export function useToasts(): ToastStore {
  const store = useContext(ToastContext);
  if (store === null) throw new Error("useToasts is used outside ToastHost.");
  return store;
}

/**
 * The email notification results that go to the toast, each as a small outcome toast keyed by its press; a toast of an
 * account other than `account`, the one the wallet shows, goes at once. The frame calls it with that account, because
 * ToastHost reads no wallet.
 */
export function useAtlasResultToasts(account: string | undefined): void {
  const store = useToasts();
  const show = useCallback(
    ({ id, line }: AtlasPressLine) => {
      store.push({ key: id, variant: VARIANT[line.tone], title: line.text }, OUTCOME_MS, { visibleOnly: true });
    },
    [store],
  );
  useAtlasToasts(account, show, store.dismiss);
}
