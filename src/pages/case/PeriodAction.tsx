import { useEffect, useId, useRef, useState } from "react";
import { Period, periodDeadline } from "../../core/index.ts";
import {
  dismissPeriodResult,
  periodProgressWords,
  periodResultWords,
  REQUEST_IN_FLIGHT,
  usePeriodOutcomes,
  usePeriodSend,
  useSendLock,
  type CasePeriods,
  type CaseRoundsRead,
  type CaseSnapshot,
  type PeriodResultEntry,
} from "../../data/index.ts";
import { useSubject } from "../../routing/index.ts";
import {
  BusyLine,
  Button,
  ClosableAlert,
  InfoCard,
  SectionBoundary,
  shortenAddress,
  TransactionLine,
  useCountdown,
  type SectionBoundaryProps,
} from "../../ui/index.ts";
import { useConnect } from "../../wallet/index.ts";
import { CaseHead, type CaseHeadProps } from "./CaseHead.tsx";
import { periodActionRow, waitsForDraws } from "./periodActionRow.ts";

/** Core lets a period be passed once more than an hour has gone by since its end, counted in whole seconds. */
const PASS_DELAY_MS = 3_601_000;

const PASS = { text: "Pass Period", title: "Advance this case to the next phase" };
const EXECUTE = { text: "Execute Ruling", title: "Enforce the ruling of this case" };

/** Calls `onOver` once the period that ended at `end` can be passed. It draws again each second, so it stands alone. */
function PassDelay({ end, onOver }: { readonly end: number; readonly onOver: (end: number) => void }) {
  const { isOver } = useCountdown(end + PASS_DELAY_MS);
  useEffect(() => {
    if (isOver) onOver(end);
  }, [isOver, onOver, end]);
  return null;
}

/** What a press came to, until it is closed. */
function Result({ entry }: { readonly entry: PeriodResultEntry }) {
  const { id, chainId, hash, result } = entry;
  const { tone, title, msg, transaction } = periodResultWords(entry, result.code, shortenAddress);
  return (
    <ClosableAlert
      variant={tone}
      title={title}
      msg={msg}
      role={tone === "success" || tone === "info" ? "status" : "alert"}
      onClose={() => {
        dismissPeriodResult(id);
      }}
    >
      {transaction && hash !== undefined ? (
        <p>
          <TransactionLine chainId={chainId} hash={hash} />
        </p>
      ) : undefined}
    </ClosableAlert>
  );
}

interface FoundCaseHeadProps extends Omit<CaseHeadProps, "resolved" | "actions" | "below"> {
  readonly snapshot: CaseSnapshot;
  readonly rounds: CaseRoundsRead;
  readonly lengths: CasePeriods;
  readonly onError: SectionBoundaryProps["onError"];
}

/**
 * The head of a case that was read, with Pass Period or Execute Ruling at its right while the case has one, and under
 * the title what the visitor's presses wait for and came to. Those stand whether or not the case still has the button.
 */
export function FoundCaseHead({ snapshot, rounds, lengths, onError, children, ...head }: FoundCaseHeadProps) {
  const { chainId, disputeId, dispute } = snapshot;
  const { account } = useSubject();
  const connect = useConnect();
  const lock = useSendLock(chainId, account);
  const { running, results } = usePeriodOutcomes(chainId, account, disputeId);
  const { press } = usePeriodSend();
  const lineId = useId();
  const lines = useRef<HTMLDivElement>(null);
  const isPressed = useRef(false);
  // A press turns its button off, so the focus goes to the lines: the next Tab goes on from there, not from the page's top.
  useEffect(() => {
    if (!isPressed.current) return;
    isPressed.current = false;
    lines.current?.focus();
  }, [running, results]);
  const [passableEnd, setPassableEnd] = useState<number>();
  const end = lengths.data === undefined ? null : periodDeadline(dispute, lengths.data);
  const row = waitsForDraws(dispute, rounds)
    ? "none"
    : periodActionRow({
        period: dispute.period,
        ruled: dispute.ruled,
        endsAt: lengths.endsAt,
        isHourOver: end !== null && end === passableEnd,
        hasAccount: account !== undefined,
        canConnect: !connect.disabled,
        isRunning: running !== undefined,
        hasOpenRequest: lock.notice !== undefined,
        isSending: lock.disabled,
      });
  const { text, title } = dispute.period === Period.execution ? EXECUTE : PASS;
  const failure = `${text} could not be shown.`;
  const notice = row === "open-request" ? lock.notice : row === "in-flight" ? REQUEST_IN_FLIGHT : undefined;
  const hasLine = running !== undefined || notice !== undefined;
  return (
    <CaseHead
      {...head}
      resolved={dispute.ruled}
      actions={
        row === "none" || row === "hour" ? undefined : (
          <SectionBoundary failure={failure} onError={onError}>
            <Button
              // Another button for another account, and for each period, known by its start: a press that begins on one
              // never ends on the next.
              key={`${account} ${dispute.lastPeriodChange}`}
              text={text}
              // Named by aria-label: the library hides a loading Button's text, and its name with it.
              aria-label={text}
              title={title}
              aria-describedby={hasLine ? lineId : undefined}
              isLoading={row === "running"}
              isDisabled={row !== "connect" && row !== "ready"}
              onPress={() => {
                if (account === undefined) {
                  connect.press(chainId);
                  return;
                }
                isPressed.current = true;
                press({ snapshot, lengths: lengths.data, account });
              }}
              className="max-sm:flex-1"
            />
          </SectionBoundary>
        )
      }
      below={
        !hasLine && results.length === 0 ? undefined : (
          <SectionBoundary failure="A message could not be shown." onError={onError}>
            <div ref={lines} tabIndex={-1} className="flex flex-col gap-4">
              {running !== undefined && (
                <div className="flex flex-col gap-1 text-sm">
                  <BusyLine id={lineId} text={periodProgressWords(running.progress)} />
                  {running.hash !== undefined && (
                    <p>
                      <TransactionLine chainId={running.chainId} hash={running.hash} />
                    </p>
                  )}
                </div>
              )}
              {results.map((entry) => (
                <Result key={entry.id} entry={entry} />
              ))}
              {notice !== undefined && (
                <div id={lineId} role="status">
                  <InfoCard>{notice}</InfoCard>
                </div>
              )}
            </div>
          </SectionBoundary>
        )
      }
    >
      {children}
      {row === "hour" && end !== null && (
        <SectionBoundary failure={failure} onError={onError}>
          <PassDelay end={end} onOver={setPassableEnd} />
        </SectionBoundary>
      )}
    </CaseHead>
  );
}
