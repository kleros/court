import { Button } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { useId, type ReactNode } from "react";
import { AnswerNumber } from "../AnswerNumber/index.ts";
import { BUTTON_LABEL } from "../classes.ts";

export interface AnswerButtonProps {
  /** The answer's number, which a long one shows shortened. */
  number?: bigint;
  /** The answer's words. */
  children: ReactNode;
  /** Outlined, for an answer that is not one of the case's own list. */
  outlined?: boolean;
  isDisabled?: boolean;
  /** The id of the text that says why it is off. */
  describedBy?: string;
  onPress: () => void;
}

/**
 * A full-width button that gives one answer of a case. Its text names it, not `text`, which the library makes the
 * button's `aria-label`: the error reporter's click trail keeps that attribute, and no answer belongs in it.
 */
export function AnswerButton({
  number,
  children,
  outlined = false,
  isDisabled = false,
  describedBy,
  onPress,
}: Readonly<AnswerButtonProps>) {
  const nameId = useId();
  const whole = number?.toString();
  // "1157…9935"; a number that would not get shorter stays whole.
  const shown = whole?.replace(/^(\d{4})\d{2,}(\d{4})$/, "$1…$2");
  const look = outlined ? "blue" : "on-blue";
  return (
    <Button
      variant={outlined ? "secondary" : "primary"}
      text="Answer"
      aria-labelledby={nameId}
      aria-describedby={describedBy}
      isDisabled={isDisabled}
      onPress={onPress}
      className="w-full justify-start px-4"
    >
      {/* Where very large text leaves no room beside the number, the words go under it. */}
      <span className="flex flex-wrap items-start gap-x-2">
        {shown !== undefined && <AnswerNumber look={isDisabled ? "off" : look}>{shown}</AnswerNumber>}
        <span id={nameId} className={cn(BUTTON_LABEL, "min-w-12 flex-1 basis-12 py-px text-left")}>
          {/* A shortened number is not said: it would be heard as another one. */}
          {whole !== undefined && whole === shown && <span className="sr-only">Answer {whole},</span>} {children}
        </span>
      </span>
    </Button>
  );
}
