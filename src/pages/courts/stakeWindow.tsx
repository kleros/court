import { useEffect, useRef, useState, type ReactNode } from "react";
import { baseTotal, nativeCoin, stakeTokenId, type StakeCheck, type StakingRead } from "../../core/index.ts";
import {
  BASE_CHANGED,
  REQUEST_IN_FLIGHT,
  showsFailure,
  useContractWallet,
  useSendLock,
  useSendOrigin,
  useStakeSend,
  useStakingRead,
  type SendEntry,
  type SendResult,
  type SendSubject,
} from "../../data/index.ts";
import { BusyLine, ClosableAlert, FailedLine, InfoCard } from "../../ui/index.ts";
import { numberedCourt, useCourtLabel } from "../../widgets/index.ts";
import { useCourtWindow, useSwitchAnswer, type CourtWindowProps } from "./courtWindow.tsx";
import { Receipt } from "./receipt.tsx";
import {
  availableOf,
  capWhilePaused,
  courtEntry,
  fieldBlock,
  prefillText,
  review,
  sendableOf,
  showsTip,
} from "./stakeForm.ts";
import { StakeAmountField } from "./StakeAmountField.tsx";
import { CheckBlock, QueueWarnings, RETRY_FIGURES, SendProgress } from "./stakeNotes.tsx";
import {
  balanceForecast,
  capForecast,
  CHECKING_FIGURES,
  contractWallet,
  FIGURES_STALE,
  overwritten,
  pressLabel,
  QUEUED_FORECAST,
  REFUSED_TEXT,
  STAKE_NOT_CHECKED,
  switchLabel,
  TIP_TITLE,
  tipAdvice,
  tipRisk,
  title,
  titleBeforeName,
} from "./stakeWindowWords.ts";
import { StakeWindowView, type StakeWindowFigures, type StakeWindowPrimary } from "./StakeWindowView.tsx";

/** The field's name in the form, so a press reads the input's own text. */
const FIELD_NAME = "amount";
/** How long Stake stays disabled after a refused press, so a double click's second press sends nothing. */
const REFUSAL_HOLD_MS = 1_000;

/** A refusal with the field's own line: the field's text was not the one shown, or the stake it was typed on moved
 * (baseRefused). */
type Refusal = "text" | "base";
const REFUSAL_LINES: Record<Refusal, string> = { text: REFUSED_TEXT, base: BASE_CHANGED };

/**
 * The window's press was refused because the stake its change was typed on moved (core baseMoved; the result's code
 * says so whether the fresh check passed or blocked): the window shows the change on the new stake with one line, or
 * the block of that new amount, never a receipt, because it redraws the text on the new stake and shows what that
 * amount gets.
 */
const baseRefused = (result: SendResult) => result.code === "base-changed";

/** The window's press was refused because the fresh check, on the stake as shown, blocks it or decides it otherwise:
 * its receipt says so, and the window shows what the check found. */
const checkRefused = (result: SendResult) => result.code === "blocked" || result.code === "changed";

/**
 * What the check says of an amount the window can send about the queue: while staking is paused, exactly one forecast
 * of what the queue does with this request (a balance too low first, then the 4-court cap, else that it waits), then
 * the check's warnings, each its own note.
 */
function QueueNotes({
  subject,
  read,
  check,
  newStake,
  unit,
}: {
  readonly subject: SendSubject;
  readonly read: StakingRead;
  readonly check: StakeCheck;
  readonly newStake: bigint;
  readonly unit: string;
}) {
  const predicted = check.prediction ?? "unknown";
  let forecast: ReactNode = null;
  if (check.queued) {
    if (predicted === "dropped-by-balance") forecast = <InfoCard variant="warning">{balanceForecast(unit)}</InfoCard>;
    else if (capWhilePaused(read, subject.court, newStake) || predicted === "dropped-by-cap")
      forecast = <InfoCard variant="warning">{capForecast(predicted === "applies")}</InfoCard>;
    else forecast = <InfoCard>{QUEUED_FORECAST}</InfoCard>;
  }
  return (
    <>
      {forecast}
      <QueueWarnings
        subject={subject}
        warnings={check.warnings}
        unit={unit}
        overwritten={(finalStake) => overwritten(finalStake, unit)}
      />
    </>
  );
}

/**
 * The field is filled once, from the first figures read after the opening; a cached answer shows with the field
 * empty, a text typed before the fill stays, and a later read never moves it. A press sends only when the input's own
 * text is the text the window last showed, with no composition open: otherwise the window shows that text and waits
 * for a new press, its press held for a moment so a double click sends nothing.
 */
export function CourtStakeWindow({ bound, onClose, switching, switchTo }: CourtWindowProps) {
  const { chainId, account, court } = bound;
  const unit = stakeTokenId(chainId);
  const view = useStakingRead(bound, court, STAKE_NOT_CHECKED);
  const { name } = useCourtLabel(bound, court);
  const { origin, entries } = useSendOrigin(bound);
  const { press } = useStakeSend();
  const lock = useSendLock(chainId, account);
  const contract = useContractWallet(chainId, account);
  const read = view.data;

  // Undefined until filled or typed. Filled once, from the first fresh figures: a cached answer may predate a stake
  // change, so its suggestion can be one the chain now refuses. After that only the juror and a stake set or queued
  // write it. Figures without this court, which the chain has, before any text are a failed first load: no field yet.
  const [text, setText] = useState<string>();
  const courtNotLoaded =
    text === undefined &&
    read !== undefined &&
    courtEntry(read, court) === undefined &&
    !read.missingCourts.includes(court);
  if (text === undefined && view.fresh && read !== undefined && !courtNotLoaded) setText(prefillText(read, court));

  const composing = useRef(false);
  const [refusal, setRefusal] = useState<Refusal>();
  const [tipClosed, setTipClosed] = useState(false);
  const switchAnswer = useSwitchAnswer(switchTo, chainId);
  // Every refused press holds Stake off for REFUSAL_HOLD_MS from its own time; a later one starts the time again.
  const [refusals, setRefusals] = useState(0);
  const [released, setReleased] = useState(0);
  const held = refusals !== released;
  useEffect(() => {
    if (!held) return undefined;
    const timer = setTimeout(() => {
      setReleased(refusals);
    }, REFUSAL_HOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [held, refusals]);
  const refuse = (why?: Refusal) => {
    setRefusal(why);
    setRefusals((count) => count + 1);
  };

  const latest = entries.at(-1);
  const progress = latest !== undefined && latest.result === undefined ? latest : undefined;
  const sending = progress !== undefined;
  // A result acts on the field once, when it arrives (a later result of the same press is another one): a press refused
  // for its moved stake shows the change on the new stake with its line; one the fresh check refused otherwise has its
  // receipt; both hold the press. A stake set or queued clears the field.
  const arrived = latest?.result === undefined ? undefined : `${latest.id} ${latest.result.code}`;
  const [handled, setHandled] = useState<string>();
  if (latest?.result !== undefined && arrived !== handled) {
    setHandled(arrived);
    if (baseRefused(latest.result)) refuse("base");
    else if (checkRefused(latest.result)) refuse();
    else if (latest.result.code === "applied" || latest.result.code === "queued") {
      setText("");
      setRefusal(undefined);
    }
  }
  const wrongChain = latest?.result?.code === "wrong-chain" && !latest.result.dismissed ? latest : undefined;

  const reviewed = read !== undefined && !courtNotLoaded ? review(text ?? "", read, court, unit) : undefined;
  const sendable = sendableOf(reviewed);
  const busy = lock.disabled || sending;
  // Why Stake is off for this chain and account: a request open in the wallet, else a stake change still processed.
  const lockNote = lock.notice ?? (lock.disabled ? REQUEST_IN_FLIGHT : undefined);
  const label = name ?? numberedCourt(court);

  const submit = (form: HTMLFormElement) => {
    if (wrongChain !== undefined || read === undefined || text === undefined || held || busy) return;
    const field = form.elements.namedItem(FIELD_NAME);
    if (!(field instanceof HTMLInputElement)) return;
    const live = field.value;
    if (composing.current || live !== text) {
      setText(live);
      refuse("text");
      return;
    }
    if (!view.fresh) return;
    const now = sendableOf(review(live, read, court, unit));
    if (now === undefined) return;
    const started = press({ origin, read, court, value: now.newStake, typedOnBase: true, label });
    if (started.ok) {
      setRefusal(undefined);
      switchAnswer.clear();
    }
  };

  // The button names the change only while a press can send it; disabled, it reads "Stake".
  const canPress = sendable !== undefined && !busy && !held && view.fresh;
  const primary: StakeWindowPrimary =
    wrongChain === undefined
      ? {
          kind: "submit",
          label: pressLabel(canPress ? sendable.change : undefined, unit),
          isDisabled: !canPress,
          isLoading: sending,
        }
      : {
          kind: "switch",
          label: switchLabel(chainId),
          onPress: () => {
            void switchAnswer.ask(wrongChain.id);
          },
          isLoading: switching,
        };

  let figures: StakeWindowFigures;
  const entry = read === undefined ? undefined : courtEntry(read, court);
  if (read !== undefined && !courtNotLoaded)
    figures = {
      state: "shown",
      available: availableOf(read),
      ...(entry === undefined ? {} : { minStake: entry.minStake }),
      totalStaked: baseTotal(read),
      muted: view.stale,
    };
  else if (courtNotLoaded || showsFailure(view))
    figures = { state: "failed", title: STAKE_NOT_CHECKED, onRetry: view.onRetry };
  else figures = { state: "loading" };

  let figuresNote: ReactNode;
  if (read !== undefined && view.stale) {
    // One failure line per read: failed figures already say this read failed, with their own Retry.
    if (figures.state !== "failed")
      figuresNote = <FailedLine text={FIGURES_STALE} retryLabel={RETRY_FIGURES} onRetry={view.onRetry} />;
  } else if (read !== undefined && !view.fresh) figuresNote = <BusyLine text={CHECKING_FIGURES} />;

  const advice =
    read !== undefined && sendable !== undefined && !tipClosed && showsTip(sendable.change, read, court)
      ? tipAdvice(unit)
      : undefined;

  const receipts = entries.filter(
    (entry): entry is SendEntry & { result: SendResult } =>
      entry.result !== undefined && !entry.result.dismissed && !baseRefused(entry.result),
  );

  return (
    <StakeWindowView
      title={name === undefined ? titleBeforeName(unit) : title(unit, name)}
      titlePending={name === undefined}
      unit={unit}
      onClose={onClose}
      results={
        receipts.length === 0
          ? undefined
          : receipts.map((entry) => (
              <Receipt
                key={entry.id}
                entry={entry}
                result={entry.result}
                unit={unit}
                switchLine={entry === wrongChain ? switchAnswer.line : undefined}
              />
            ))
      }
      figures={figures}
      figuresNote={figuresNote}
      primary={primary}
      onSubmit={submit}
    >
      {read === undefined || reviewed === undefined ? null : (
        <>
          <StakeAmountField
            unit={unit}
            name={FIELD_NAME}
            value={text ?? ""}
            onChange={(next) => {
              setText(next);
              setRefusal(undefined);
            }}
            onComposingChange={(open) => {
              composing.current = open;
            }}
            readback={reviewed.kind === "stake" ? { from: reviewed.base, to: reviewed.newStake } : undefined}
            error={fieldBlock(reviewed, read, court, unit)}
            refusal={refusal === undefined || sendable === undefined ? undefined : REFUSAL_LINES[refusal]}
          />
          {/* Figures that are not fresh have their own line about the same read: the stale line with Retry, or the busy
              line while they are read again. A check block would be a second line, so it shows only with fresh figures. */}
          {!view.fresh ? null : (
            <CheckBlock
              blockedBy={reviewed.kind === "text" || reviewed.check.ok ? undefined : reviewed.check.blockedBy}
              onRetry={view.onRetry}
              retrying={view.isFetching}
            />
          )}
          {advice === undefined ? null : (
            <ClosableAlert
              variant="info"
              role="note"
              title={TIP_TITLE}
              msg={tipRisk(unit)}
              onClose={() => {
                setTipClosed(true);
              }}
            >
              <p>
                {advice.before} <b className="font-semibold">{advice.bold}</b> {advice.after}
              </p>
            </ClosableAlert>
          )}
          {sendable === undefined ? null : (
            <QueueNotes subject={bound} read={read} check={sendable.check} newStake={sendable.newStake} unit={unit} />
          )}
          {contract ? <InfoCard>{contractWallet(nativeCoin(chainId))}</InfoCard> : null}
          {/* A send this window is waiting for has its progress note; the line is for another one. */}
          {lockNote === undefined || sending ? null : <InfoCard>{lockNote}</InfoCard>}
          {progress === undefined ? null : <SendProgress entry={progress} />}
        </>
      )}
    </StakeWindowView>
  );
}

/**
 * The page's one stake window: `open(court)` opens it on that court for the page's chain and the connected account.
 */
export function useStakeWindow(): { readonly open: (court: bigint) => void; readonly window: ReactNode } {
  return useCourtWindow((props) => <CourtStakeWindow {...props} />);
}
