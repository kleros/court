import { useState, type ReactNode } from "react";
import { checkStake, stakeTokenId, unstakeChangesNothing, type StakingCourt } from "../../core/index.ts";
import {
  showsFailure,
  useSendLock,
  useSendOrigin,
  useStakeSend,
  useStakingRead,
  type SendEntry,
  type SendResult,
  type StakeResultCode,
} from "../../data/index.ts";
import { BusyLine, FailedLine, InfoCard, Skeleton, StatusBadge } from "../../ui/index.ts";
import { numberedCourt, useCourtLabel } from "../../widgets/index.ts";
import { useCourtWindow, useSwitchAnswer, type CourtWindowProps } from "./courtWindow.tsx";
import { Receipt } from "./receipt.tsx";
import { courtEntry } from "./stakeForm.ts";
import { CheckBlock, QueueWarnings, RETRY_FIGURES, SendProgress } from "./stakeNotes.tsx";
import { CHECKING_FIGURES, overwritten, QUEUED_FORECAST, STAKE_NOT_CHECKED, switchLabel } from "./stakeWindowWords.ts";
import { UnstakeWindowView, type UnstakeWindowActions } from "./UnstakeWindowView.tsx";
import {
  exitQueued,
  leaveBeforeQueued,
  NOT_REFRESHED,
  NOTHING_TO_UNSTAKE,
  stakeHere,
  stillQueued,
  UNSTAKE_TITLE_BEFORE_NAME,
  unstakeQuestion,
  unstakeTitle,
} from "./unstakeWindowWords.ts";

/**
 * The results after which the window asks again, each with nothing sent: the state changed or blocks (with the fresh
 * decision), the wallet is on another chain (with the switch in Yes' place), the wallet did not answer its chain read,
 * it was not on the send's account, or an earlier request was still being processed.
 * After any other result it shows only the result, its notes and Close; Yes never comes back. That includes a failed
 * check before sending and a failed transaction: their words say the juror can try again, which here means opening
 * Unstake All again.
 */
const ASKS_AGAIN: ReadonlySet<StakeResultCode> = new Set([
  "blocked",
  "changed",
  "wrong-chain",
  "timeout-read",
  "wrong-account",
  "in-flight",
]);

/** The court's stake as the question names it: only where what leaves now is what the court shows. */
const shownStake = (entry: StakingCourt | undefined) =>
  entry !== undefined && entry.applied === entry.view ? entry.view : undefined;

/** A request queued for this court, as Unstake All words it: the court's only stake, or a top-up after the exit. */
const queuedWords = (entry: StakingCourt | undefined, unit: string) => (finalStake: bigint) =>
  entry?.applied === 0n ? stillQueued(finalStake, unit) : leaveBeforeQueued(finalStake, unit);

/** The read's failure line, with its Retry; Retry shows busy while `retrying`. */
function NotChecked({ onRetry, retrying }: { readonly onRetry: () => void; readonly retrying?: boolean }) {
  return <FailedLine text={STAKE_NOT_CHECKED} retryLabel={RETRY_FIGURES} onRetry={onRetry} retrying={retrying} />;
}

/**
 * Unstake All's window for one opening: on Yes sends setStake(court, 0) planned from the read it showed. Yes waits
 * for a read made after the open or after the last result; a warning leaves it usable, but Yes stays off while
 * unstaking would change nothing (core unstakeChangesNothing). The window stays after Yes until the juror closes it or
 * the page's chain or account changes (a disconnect included): it shows the send's progress, then its result, or the
 * question again where the juror decides again. Closing a result closes the window too when nothing else would be
 * left in it.
 */
function CourtUnstakeWindow({ bound, onClose, switching, switchTo }: CourtWindowProps) {
  const { chainId, account, court } = bound;
  const unit = stakeTokenId(chainId);
  const view = useStakingRead(bound, court, STAKE_NOT_CHECKED);
  const { name } = useCourtLabel(bound, court);
  const { origin, entries } = useSendOrigin(bound);
  const { press } = useStakeSend();
  const lock = useSendLock(chainId, account);
  const switchAnswer = useSwitchAnswer(switchTo, chainId);
  // The note on a request queued for this court, as Yes was pressed: the result keeps it, because the card behind still
  // shows that queued stake. Under the applied result it says only what the queued request does later; the result says
  // what Yes did.
  const [keptNote, setKeptNote] = useState<string>();
  const read = view.data;
  const entry = read === undefined ? undefined : courtEntry(read, court);
  const check = read === undefined ? undefined : checkStake(read, court, 0n);
  const label = name ?? numberedCourt(court);

  const latest = entries.at(-1);
  const progress = latest !== undefined && latest.result === undefined ? latest : undefined;
  const sending = progress !== undefined;
  const answered = latest?.result !== undefined && !ASKS_AGAIN.has(latest.result.code);
  const wrongChain = latest?.result?.code === "wrong-chain" && !latest.result.dismissed ? latest : undefined;
  // Yes is off when unstaking changes nothing, the rule the card's Unstake All uses too. Only on a passing check, which
  // always has the court's entry (checkStake blocks a court the read does not have).
  const nothingToUnstake =
    check?.ok === true && entry !== undefined && unstakeChangesNothing(check.phase, entry.applied, entry.view);
  // A queued exit, as the card words it: the stake still applies until the queue runs. While staking is paused it is why
  // Yes is off; while staking is open Yes applies the exit now, and it is a note.
  const exitNote =
    entry !== undefined && entry.applied > 0n && entry.view === 0n ? exitQueued(entry.applied, unit) : undefined;
  const nothingWords = exitNote ?? NOTHING_TO_UNSTAKE;
  const over = check?.warnings.find((warning) => warning.kind === "overwritten-by-queued");
  const canSend = view.fresh && check?.ok === true && !nothingToUnstake && !lock.disabled && !sending;
  const note = latest?.result?.code === "applied" ? keptNote : undefined;

  const yes = () => {
    if (!canSend || read === undefined) return;
    const started = press({ origin, read, court, value: 0n, typedOnBase: false, label });
    if (!started.ok) return;
    switchAnswer.clear();
    // That warning comes only while staking is open, and then a press needs a stake in the court (canSend): the
    // queued request runs after the exit.
    setKeptNote(over === undefined ? undefined : overwritten(over.finalStake, unit));
  };

  let actions: UnstakeWindowActions;
  if (answered) actions = { kind: "close" };
  else if (wrongChain === undefined)
    // While its send runs Yes is busy, not disabled, so a keyboard press keeps its focus in the window.
    actions = {
      kind: "ask",
      yes: { isDisabled: !canSend && !sending, isLoading: sending, onPress: yes },
    };
  else
    actions = {
      kind: "switch",
      label: switchLabel(chainId),
      isLoading: switching,
      onPress: () => {
        void switchAnswer.ask(wrongChain.id);
      },
    };

  const receipts = entries.filter(
    (each): each is SendEntry & { result: SendResult } => each.result !== undefined && !each.result.dismissed,
  );
  // With no question, no other result, no kept note and no open-request notice, closing the result would leave only
  // the title and Close: its Close closes the window. The figures' refresh line alone is no reason to stay: the window
  // shows no figures after a result, and the page behind reads them again.
  const lastShown = answered && receipts.length === 1 && note === undefined && lock.notice === undefined;

  let body: ReactNode;
  if (answered) {
    let refresh: ReactNode = null;
    if (view.stale) refresh = <NotChecked onRetry={view.onRetry} />;
    else if (!view.fresh) refresh = <BusyLine text={CHECKING_FIGURES} />;
    body = (
      <>
        {refresh}
        {note === undefined ? null : <InfoCard variant="warning">{note}</InfoCard>}
        {/* The wallet still holds this press's request (it did not answer in time): the juror answers it there. */}
        {lock.notice === undefined ? null : <InfoCard>{lock.notice}</InfoCard>}
      </>
    );
  } else {
    // No stake line when there is nothing to unstake: where Yes is off for that, the reason line says why.
    const stake = nothingToUnstake ? undefined : shownStake(entry);
    let decision: ReactNode;
    if (read === undefined || check === undefined)
      decision = showsFailure(view) ? <NotChecked onRetry={view.onRetry} /> : <Skeleton className="h-6 w-full" />;
    // A stale answer: the failure line with Retry and no queue warnings, while a send runs too.
    else if (view.stale)
      decision = (
        <>
          {stake === undefined ? null : (
            <p className="text-klerosUIComponentsSecondaryText flex flex-wrap items-center gap-2">
              {stakeHere(stake, unit)}
              <StatusBadge tone="warning">{NOT_REFRESHED}</StatusBadge>
            </p>
          )}
          <NotChecked onRetry={view.onRetry} />
        </>
      );
    else if (!view.fresh) decision = <Skeleton className="h-6 w-full" />;
    // A failed live read keeps the earlier answer, still fresh, but a stake may have come since: the reason Yes is off
    // would be out of date, so the failure line takes its place. With no applied stake, a request queued for this court
    // is worded as that reason too, so it goes; the queue's other warnings stay. Yes stays off until a read works and
    // decides again. While a send runs Yes is busy, not off: the reason still goes, but this arm adds no failure line
    // or Retry beside the send's progress. A failed refetch keeps isError while Retry's read runs, so the line would
    // not change: Retry shows busy instead.
    else if (nothingToUnstake && view.isError)
      decision = (
        <>
          <QueueWarnings
            subject={bound}
            warnings={check.warnings.filter((warning) => warning.kind !== "overwritten-by-queued")}
            unit={unit}
            overwritten={queuedWords(entry, unit)}
          />
          {sending ? null : <NotChecked onRetry={view.onRetry} retrying={view.isFetching} />}
        </>
      );
    else
      decision = (
        <>
          {stake === undefined ? null : <p>{stakeHere(stake, unit)}</p>}
          <CheckBlock
            blockedBy={check.ok ? undefined : check.blockedBy}
            onRetry={view.onRetry}
            retrying={view.isFetching}
          />
          {/* What the queued request would do; not while unstaking changes nothing, which keeps Yes off. */}
          {check.ok && check.queued && !nothingToUnstake ? <InfoCard>{QUEUED_FORECAST}</InfoCard> : null}
          <QueueWarnings subject={bound} warnings={check.warnings} unit={unit} overwritten={queuedWords(entry, unit)} />
          {/* Why Yes is off, where the queued request's warning does not already say it; else a queued exit's note,
              which stays while the send runs, as the stake line it stands for. */}
          {nothingToUnstake ? (
            over === undefined && !sending ? (
              <InfoCard>{nothingWords}</InfoCard>
            ) : null
          ) : exitNote === undefined ? null : (
            <InfoCard>{exitNote}</InfoCard>
          )}
        </>
      );
    body = (
      <>
        <p>{unstakeQuestion(unit)}</p>
        {decision}
        {/* A request this window is waiting for has its progress note; the notice is for another one. */}
        {lock.notice === undefined || sending ? null : <InfoCard>{lock.notice}</InfoCard>}
        {progress === undefined ? null : <SendProgress entry={progress} />}
      </>
    );
  }

  return (
    <UnstakeWindowView
      title={name === undefined ? UNSTAKE_TITLE_BEFORE_NAME : unstakeTitle(name)}
      titlePending={name === undefined}
      onClose={onClose}
      results={
        receipts.length === 0
          ? undefined
          : receipts.map((each) => (
              <Receipt
                key={each.id}
                entry={each}
                result={each.result}
                unit={unit}
                switchLine={each === wrongChain ? switchAnswer.line : undefined}
                onClosed={lastShown ? onClose : undefined}
              />
            ))
      }
      actions={actions}
    >
      {body}
    </UnstakeWindowView>
  );
}

/**
 * The page's one Unstake All window: `open(court)` opens it on that court for the page's chain and the connected
 * account. It is the page's, not the card's, so it stays when its card leaves after the result.
 */
export function useUnstakeWindow(): { readonly open: (court: bigint) => void; readonly window: ReactNode } {
  return useCourtWindow((props) => <CourtUnstakeWindow {...props} />);
}
