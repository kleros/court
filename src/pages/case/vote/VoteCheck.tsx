import { Fragment, useEffect, useId, useRef, type ReactNode } from "react";
import type { AnswerOptions, DecodedRuling, VoteCheck as Checked } from "../../../core/index.ts";
import type { SendLock } from "../../../data/index.ts";
import { AnswerNumber, Button, InfoCard, InfoLine, Modal, StrokeIcon, WindowHead } from "../../../ui/index.ts";
import { otherName, UNKNOWN_CHOICE } from "../answers.ts";
import { Words } from "./AnswerInputs.tsx";
import { EARLIER_OUT } from "./VoteOutcomes.tsx";

const TITLE = "Check your vote";
/** How long after the opening a press on Vote can still be the second one of a double click on the answer. */
const DOUBLE_PRESS_MS = 500;
const FIRST_JUSTIFICATION =
  "This is your first justification in this browser. Your wallet will ask you to sign 1 or 2 messages to save it.";
const REPLACES_TEXT =
  "The justification you send now may replace the one you sent with it, even if you reject this vote.";

interface LineProps {
  /** What stands before the words. */
  readonly mark?: ReactNode;
  readonly children: ReactNode;
}

/** Where the mark leaves no room for the words, they go under it. */
const Line = ({ mark, children }: LineProps) => (
  <div className="flex flex-wrap items-start gap-3">
    {mark}
    <p className="min-w-12 flex-1 basis-12 pt-0.5 text-xl font-semibold wrap-anywhere">{children}</p>
  </div>
);

const numbered = (number: string, label: string) => (
  <Line
    key={number}
    mark={
      <AnswerNumber look="blue" large>
        {number}
      </AnswerNumber>
    }
  >
    <span className="sr-only">Answer {number},</span> <Words>{label}</Words>
  </Line>
);

/** The answer that a ruling stands for, named and numbered as its control is, the number whole. */
function answerLines(decoded: DecodedRuling, options: AnswerOptions): ReactNode {
  switch (decoded.kind) {
    case "refuse":
      return (
        <Line
          mark={
            <>
              <AnswerNumber look="court" large>
                0
              </AnswerNumber>
              <StrokeIcon name="scales" className="text-klerosUIComponentsSecondaryPurple mt-1 size-6" />
            </>
          }
        >
          {decoded.label}
          <span className="sr-only">, answer 0</span>
        </Line>
      );
    case "answered-too-soon":
      return numbered(decoded.ruling.toString(), decoded.reservedLabel ?? decoded.label);
    case "option":
    case "reserved":
      return numbered(decoded.ruling.toString(), decoded.label);
    case "options":
      return [
        ...decoded.positions.map((position) => numbered(String(position + 1), options.options[position]?.label ?? "")),
        // Only a ruling that the case gave a name can hold these.
        ...decoded.notInList.map((position) => <Line key={position + 1}>option {position + 1}, not in list</Line>),
      ];
    case "none-of-the-options":
      return <Line>{decoded.label}</Line>;
    case "number":
      return <Line>{decoded.value}</Line>;
    case "date":
      return <Line>{decoded.label} (UTC)</Line>;
    case "hash":
      return <Line>{decoded.hash}</Line>;
    case "unknown":
      return <Line>{UNKNOWN_CHOICE}</Line>;
  }
}

export interface VoteCheckProps {
  /** What core prepared to send. */
  readonly check: Extract<Checked, { readonly ok: true }>;
  /** Whether one of the names it shows may read like the court's own Refuse to Arbitrate. */
  readonly isLikeRefuse: boolean;
  /** Why it cannot be sent now, as on the card. */
  readonly lock: SendLock;
  /** An earlier transaction of the account in this case may still go through. */
  readonly isEarlierOut: boolean;
  readonly onBack: () => void;
  readonly onConfirm: () => void;
}

/**
 * Shows an answer before it is sent, from the plan that is sent alone: never from what was typed or ticked. Back has
 * the focus first and describes itself with the answer, so that a screen reader says it at the opening.
 */
export function VoteCheck({ check, isLikeRefuse, lock, isEarlierOut, onBack, onConfirm }: VoteCheckProps) {
  const { plan, justification } = check;
  const answerId = useId();
  const noticeId = useId();
  const openedAt = useRef(Infinity);
  useEffect(() => {
    openedAt.current = performance.now();
  }, []);
  return (
    <Modal
      isOpen
      onOpenChange={onBack}
      isDismissable
      fluid
      ariaLabel={TITLE}
      className="flex w-120 flex-col overflow-hidden"
    >
      <WindowHead icon={<StrokeIcon name="ballot" />} title={TITLE} onClose={onBack} className="flex-none" />
      <div className="relative flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pt-6 pb-2 wrap-anywhere sm:px-8">
        <div id={answerId} className="flex flex-col gap-3">
          {plan.groups.map(({ ruling, decoded }) => {
            const second = otherName(decoded);
            return (
              <Fragment key={ruling.toString()}>
                {answerLines(decoded, plan.options)}
                {second !== undefined && (
                  <p className="text-base wrap-anywhere">
                    also named “<Words>{second}</Words>”
                    {/* The marks of several answers are places in the list, not the number that is sent. */}
                    {decoded.kind === "options" && ` (ruling ${ruling})`} in this case
                  </p>
                )}
              </Fragment>
            );
          })}
          {isLikeRefuse && (
            <InfoCard variant="warning" className="text-base font-semibold">
              Not the court’s Refuse to Arbitrate.
            </InfoCard>
          )}
          {isEarlierOut && (
            <InfoCard>
              {EARLIER_OUT}
              {justification.derivedKey !== "none" && ` ${REPLACES_TEXT}`}
            </InfoCard>
          )}
          {justification.derivedKey === "sign" && <InfoLine>{FIRST_JUSTIFICATION}</InfoLine>}
        </div>
        {lock.notice !== undefined && (
          <div id={noticeId} role="status">
            <InfoCard>{lock.notice}</InfoCard>
          </div>
        )}
      </div>
      <div className="flex flex-none flex-wrap justify-end gap-2 p-4 sm:px-8 sm:pt-6 sm:pb-6">
        <Button
          variant="secondary"
          text="Back"
          autoFocus
          aria-describedby={answerId}
          onPress={onBack}
          className="max-w-full max-sm:flex-1"
        />
        <Button
          text="Vote"
          isDisabled={lock.disabled}
          aria-describedby={lock.notice === undefined ? undefined : noticeId}
          onPress={() => {
            // Vote can open right under the pointer, and nobody has read the check by then.
            if (performance.now() - openedAt.current >= DOUBLE_PRESS_MS) onConfirm();
          }}
          className="max-w-full max-sm:flex-1"
        />
      </div>
    </Modal>
  );
}
