import { useState, type ReactNode } from "react";
import { checkStake, stakeTokenId, type StakingCourt } from "../../core/index.ts";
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
import {
  BusyLine,
  FailedFigure,
  InfoCard,
  Skeleton,
  StatusBadge,
  UnstakeWindow,
  type UnstakeWindowActions,
} from "../../ui/index.ts";
import { numberedCourt, useCourtLabel } from "./courtLabel.ts";
import { useCourtWindow, useSwitchAnswer, type CourtWindowProps } from "./courtWindow.tsx";
import { Receipt } from "./receipt.tsx";
import { courtEntry } from "./stakeForm.ts";
import { CheckBlock, QueueWarnings, RETRY_FIGURES, SendProgress } from "./stakeNotes.tsx";
import { prediction, switchLabel } from "./stakeWindowWords.ts";
import {
  leaveBeforeQueued,
  NOT_REFRESHED,
  STAKE_NOT_CHECKED,
  stakeHere,
  stillQueued,
  UNSTAKE_TITLE_BEFORE_NAME,
  unstakeQuestion,
  unstakeTitle,
  UPDATING_COURTS,
} from "./unstakeWindowWords.ts";

/**
 * The results after which the window asks again: nothing was sent because the state changed or blocks (with the fresh
 * decision), the wallet is on another chain (with the switch in Yes' place), or the result's words ask for Yes again
 * (the wallet did not answer the chain read, is on another account, or a stake change was still being processed).
 * After any other result it shows only the result, its notes and Close; Yes never comes back.
 */
const ASKS_AGAIN: ReadonlySet<StakeResultCode> = new Set([
  "blocked",
  "changed",
  "base-changed",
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

/** The read's failure line, with its Retry. */
function NotChecked({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <FailedFigure
      sentence
      text={STAKE_NOT_CHECKED}
      title={STAKE_NOT_CHECKED}
      retryLabel={RETRY_FIGURES}
      onRetry={onRetry}
      className="text-sm"
    />
  );
}

/**
 * Unstake All's window for one opening: reads the court's staking figures, asks the question with what it would do,
 * and on Yes sends setStake(court, 0) planned from the read it showed. Yes waits for a read made after the open or
 * after the last result; a warning leaves it usable. The window stays after Yes until the juror closes it: it shows the
 * send's progress, then its result, or the question again where the juror decides again. Closing a result closes the
 * window too when nothing else would be left in it.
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
  // shows that queued stake.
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
  const canSend = view.fresh && check?.ok === true && !lock.disabled && !sending;
  const note = keptNote !== undefined && latest?.result?.code === "applied" ? keptNote : undefined;

  const yes = () => {
    if (!canSend || read === undefined || check === undefined) return;
    const over = check.warnings.find((warning) => warning.kind === "overwritten-by-queued");
    const started = press({ origin, read, court, value: 0n, typedOnBase: false, label });
    if (!started.ok) return;
    switchAnswer.clear();
    setKeptNote(over === undefined ? undefined : queuedWords(entry, unit)(over.finalStake));
  };

  let actions: UnstakeWindowActions;
  if (answered) actions = { kind: "close" };
  else if (wrongChain === undefined)
    // While its send runs Yes is busy, not disabled, so a keyboard press keeps its focus in the window.
    actions = {
      kind: "ask",
      yes: { isDisabled: !canSend && !sending, isLoading: sending, onPress: yes },
      noDisabled: sending,
    };
  else
    actions = {
      kind: "switch",
      label: switchLabel(chainId),
      isLoading: switching,
      onPress: () => {
        void switchAnswer.ask(wrongChain.id);
      },
      noDisabled: sending,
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
    else if (!view.fresh) refresh = <BusyLine text={UPDATING_COURTS} />;
    body = (
      <>
        {refresh}
        {note === undefined ? null : <InfoCard variant="warning">{note}</InfoCard>}
        {/* The wallet still holds this press's request (it did not answer in time): the juror answers it there. */}
        {lock.notice === undefined ? null : <InfoCard>{lock.notice}</InfoCard>}
      </>
    );
  } else {
    const stake = shownStake(entry);
    let decision: ReactNode;
    if (read === undefined || check === undefined)
      decision = showsFailure(view) ? <NotChecked onRetry={view.onRetry} /> : <Skeleton className="h-6 w-full" />;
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
    else
      decision = (
        <>
          {stake === undefined ? null : <p>{stakeHere(stake, unit)}</p>}
          <CheckBlock blockedBy={check.ok ? undefined : check.blockedBy} chainId={chainId} onRetry={view.onRetry} />
          {check.ok && check.queued ? <InfoCard>{prediction("applies", unit)}</InfoCard> : null}
          <QueueWarnings subject={bound} warnings={check.warnings} unit={unit} overwritten={queuedWords(entry, unit)} />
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
    <UnstakeWindow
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
                {...(lastShown ? { onClosed: onClose } : {})}
              />
            ))
      }
      actions={actions}
    >
      {body}
    </UnstakeWindow>
  );
}

/**
 * The page's one Unstake All window: `open(court)` opens it on that court for the page's chain and the connected
 * account (useCourtWindow: bound to them, focus back to its trigger on close). It is the page's, not the card's, so it
 * stays when its card leaves after the result.
 */
export function useUnstakeWindow(): { readonly open: (court: bigint) => void; readonly window: ReactNode } {
  return useCourtWindow((props) => <CourtUnstakeWindow {...props} />);
}
