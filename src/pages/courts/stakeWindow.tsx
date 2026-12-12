import { useEffect, useRef, useState, type ReactNode } from "react";
import { nativeCoin, stakeTokenId, type StakeCheck, type StakingRead } from "../../core/index.ts";
import {
  BASE_CHANGED,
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
import {
  BusyLine,
  ClosableAlert,
  FailedFigure,
  InfoCard,
  StakeAmountField,
  StakeWindow,
  type StakeWindowFigures,
  type StakeWindowPrimary,
} from "../../ui/index.ts";
import { numberedCourt, useCourtLabel } from "./courtLabel.ts";
import { useCourtWindow, useSwitchAnswer, type CourtWindowProps } from "./courtWindow.tsx";
import { Receipt } from "./receipt.tsx";
import { availableOf, capWhilePaused, courtEntry, fieldBlock, prefillText, review, showsTip } from "./stakeForm.ts";
import { CheckBlock, QueueWarnings, RETRY_FIGURES, SendProgress } from "./stakeNotes.tsx";
import {
  CAP_WHILE_PAUSED,
  contractWallet,
  FIGURES_FAILED,
  FIGURES_STALE,
  overwritten,
  prediction,
  predictionAfterCap,
  pressLabel,
  QUEUE_UNKNOWN,
  REFUSED_TEXT,
  STAKE_IN_FLIGHT,
  switchLabel,
  TIP_TITLE,
  tipAdvice,
  tipRisk,
  title,
  titleBeforeName,
  UPDATING,
} from "./stakeWindowWords.ts";

/** The field's name in the form, so a press reads the input's own text. */
const FIELD_NAME = "amount";
/** How long Stake stays disabled after a refused press, so a double click's second press sends nothing. */
const REFUSAL_HOLD_MS = 1_000;

/** A refused press: the field's text was not the one shown, or the stake it was typed on moved. */
type Refusal = "text" | "base";
const REFUSAL_LINES: Record<Refusal, string> = { text: REFUSED_TEXT, base: BASE_CHANGED };

/** The court's view stake in a result's fresh state, when it read one. */
function freshBase(entry: SendEntry, result: SendResult): bigint | undefined {
  return result.state?.ok ? courtEntry(result.state.read, entry.court)?.view : undefined;
}

/**
 * The window's press was refused because the stake its change was typed on moved: the window shows the change on the
 * new stake with one line, or the block of that new amount, never a receipt. A block found on a moved stake is the
 * same case, because the window redraws the text on the new stake and shows what that amount gets.
 */
function baseRefused(entry: SendEntry, result: SendResult): boolean {
  if (result.code === "base-changed") return true;
  const base = freshBase(entry, result);
  return result.code === "blocked" && entry.base !== undefined && base !== undefined && base !== entry.base;
}

/** What the check says of an amount the window can send, outside the staking phase and about the queue. */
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
  const unscanned = check.warnings.some((warning) => warning.kind === "queue-unknown");
  const predicted = check.prediction ?? "unknown";
  const capped = capWhilePaused(read, subject.court, newStake);
  let queueNote: ReactNode = null;
  if (!capped && check.queued)
    queueNote =
      predicted === "applies" || predicted === "unknown" ? (
        <InfoCard>{prediction(predicted, unit)}</InfoCard>
      ) : (
        <InfoCard variant="warning">{prediction(predicted, unit)}</InfoCard>
      );
  return (
    <>
      {capped ? (
        <InfoCard variant="warning">
          <p>{CAP_WHILE_PAUSED}</p>
          <p className="mt-2 font-semibold">{predictionAfterCap(predicted, unit)}</p>
          {unscanned ? <p className="mt-2">{QUEUE_UNKNOWN}</p> : null}
        </InfoCard>
      ) : null}
      {queueNote}
      <QueueWarnings
        subject={subject}
        warnings={check.warnings}
        unit={unit}
        overwritten={(finalStake) => overwritten(finalStake, unit)}
        withoutUnknown={capped}
      />
    </>
  );
}

/**
 * The stake window's logic for one opening: reads the court's staking figures, keeps the field's text, judges it, and
 * sends what the window shows. The field is filled once, from the first figures read after the opening; a cached answer
 * shows with the field empty, a text typed before the fill stays, and a later read never moves it. A press sends only
 * when the input's own text is the text the window last showed, with no composition open: otherwise the window shows
 * that text and waits for a new press, its press held for a moment so a double click sends nothing.
 */
export function CourtStakeWindow({ bound, onClose, switching, switchTo }: CourtWindowProps) {
  const { chainId, account, court } = bound;
  const unit = stakeTokenId(chainId);
  const view = useStakingRead(bound, court, FIGURES_FAILED);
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
  // Each refusal holds the press for REFUSAL_HOLD_MS from its own time; a later one starts the time again.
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
  const refuse = (why: Refusal) => {
    setRefusal(why);
    setRefusals((count) => count + 1);
  };

  const latest = entries.at(-1);
  const progress = latest !== undefined && latest.result === undefined ? latest : undefined;
  const sending = progress !== undefined;
  // A result acts on the field once, when it arrives (a later result of the same press is another one): a press refused
  // for its moved stake shows the change on the new stake with its line; a stake set or queued clears the field.
  const arrived = latest?.result === undefined ? undefined : `${latest.id} ${latest.result.code}`;
  const [handled, setHandled] = useState<string>();
  if (latest?.result !== undefined && arrived !== handled) {
    setHandled(arrived);
    if (baseRefused(latest, latest.result)) refuse("base");
    else if (latest.result.code === "applied" || latest.result.code === "queued") {
      setText("");
      setRefusal(undefined);
    }
  }
  const wrongChain = latest?.result?.code === "wrong-chain" && !latest.result.dismissed ? latest : undefined;

  const reviewed = read !== undefined && !courtNotLoaded ? review(text ?? "", read, court, unit) : undefined;
  const sendable = reviewed?.kind === "stake" && reviewed.check.ok ? reviewed : undefined;
  const busy = lock.disabled || sending;
  // Why Stake is off for this chain and account: a request open in the wallet, else a stake change still processed.
  const lockNote = lock.notice ?? (lock.disabled ? STAKE_IN_FLIGHT : undefined);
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
    // The amount rule and the parser run again on the input's own text, which is the shown one.
    const now = review(live, read, court, unit);
    if (now.kind !== "stake" || !now.check.ok) return;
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
      totalStaked: read.view.stakedTokens,
      muted: view.stale,
    };
  else if (courtNotLoaded || showsFailure(view))
    figures = { state: "failed", title: FIGURES_FAILED, onRetry: view.onRetry };
  else figures = { state: "loading" };

  let figuresNote: ReactNode;
  if (read !== undefined && view.stale)
    figuresNote = (
      <FailedFigure
        sentence
        text={FIGURES_STALE}
        title={FIGURES_STALE}
        retryLabel={RETRY_FIGURES}
        onRetry={view.onRetry}
        className="text-sm"
      />
    );
  else if (read !== undefined && !view.fresh) figuresNote = <BusyLine text={UPDATING} />;

  const receipts = entries.filter(
    (entry): entry is SendEntry & { result: SendResult } =>
      entry.result !== undefined && !entry.result.dismissed && !baseRefused(entry, entry.result),
  );

  return (
    <StakeWindow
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
            {...(reviewed.kind === "stake" ? { readback: { from: reviewed.base, to: reviewed.newStake } } : {})}
            {...optional("error", fieldBlock(reviewed, read, court, unit))}
            {...optional(
              "refusal",
              refusal === undefined || sendable === undefined ? undefined : REFUSAL_LINES[refusal],
            )}
          />
          <CheckBlock
            blockedBy={reviewed.kind === "text" || reviewed.check.ok ? undefined : reviewed.check.blockedBy}
            chainId={chainId}
            onRetry={view.onRetry}
          />
          {sendable !== undefined && !tipClosed && showsTip(sendable.change, read, court) ? (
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
                {tipAdvice(unit).before} <b className="font-semibold">{tipAdvice(unit).bold}</b> {tipAdvice(unit).after}
              </p>
            </ClosableAlert>
          ) : null}
          {sendable === undefined ? null : (
            <QueueNotes subject={bound} read={read} check={sendable.check} newStake={sendable.newStake} unit={unit} />
          )}
          {contract ? <InfoCard>{contractWallet(nativeCoin(chainId))}</InfoCard> : null}
          {/* A send this window is waiting for has its progress note; the line is for another one. */}
          {lockNote === undefined || sending ? null : <InfoCard>{lockNote}</InfoCard>}
          {progress === undefined ? null : <SendProgress entry={progress} />}
        </>
      )}
    </StakeWindow>
  );
}

/** `{ [key]: value }`, or nothing when the value is undefined (the props are exact optional). */
function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

/**
 * The page's one stake window: `open(court)` opens it on that court for the page's chain and the connected account
 * (useCourtWindow: bound to them, focus back to its trigger on close). Each opening reads its figures at its open and
 * fills its field from them.
 */
export function useStakeWindow(): { readonly open: (court: bigint) => void; readonly window: ReactNode } {
  return useCourtWindow((props) => <CourtStakeWindow {...props} />);
}
