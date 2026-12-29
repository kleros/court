import { Button } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { useId } from "react";
import { REFUSE_LABEL } from "../../core/index.ts";
import { AnswerNumber } from "../AnswerNumber/index.ts";
import { BUTTON_LABEL } from "../classes.ts";
import { HelpNote } from "../HelpNote/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface RefuseRowProps {
  /** What refusing means; it opens under the row. */
  note: string;
  isDisabled?: boolean;
  onPress: () => void;
}

/**
 * The court's own answer, Refuse to Arbitrate: its button, and beside it the "?" that explains it, also while the
 * answer is off. The words, the 0, the scales and the purple edge are the court's, so no answer of a case can look like
 * it. The button is named by its text, as AnswerButton.
 */
export function RefuseRow({ note, isDisabled = false, onPress }: Readonly<RefuseRowProps>) {
  const nameId = useId();
  return (
    <div>
      <HelpNote about="Refuse to Arbitrate" note={note}>
        {(help) => (
          <div
            className={cn(
              "rounded-base flex items-center border-2 pr-4",
              isDisabled
                ? "border-klerosUIComponentsSecondaryPurple/40 bg-klerosUIComponentsLightGrey"
                : "border-klerosUIComponentsSecondaryPurple",
            )}
          >
            <Button
              variant="secondary"
              text="Answer"
              aria-labelledby={nameId}
              isDisabled={isDisabled}
              onPress={onPress}
              className="min-w-0 flex-1 justify-start border-0 px-4"
            >
              <span className="flex flex-wrap items-start gap-x-2">
                <AnswerNumber look={isDisabled ? "off" : "court"}>0</AnswerNumber>
                <StrokeIcon
                  name="scales"
                  className={cn(
                    "mt-0.5 size-5",
                    isDisabled ? "text-klerosUIComponentsSecondaryText" : "text-klerosUIComponentsSecondaryPurple",
                  )}
                />
                <span id={nameId} className="sr-only">
                  {REFUSE_LABEL}, answer 0
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    BUTTON_LABEL,
                    "min-w-0 flex-1 basis-24 py-px text-left",
                    !isDisabled && "text-klerosUIComponentsPrimaryText",
                  )}
                >
                  {REFUSE_LABEL}
                </span>
              </span>
            </Button>
            {help}
          </div>
        )}
      </HelpNote>
    </div>
  );
}
