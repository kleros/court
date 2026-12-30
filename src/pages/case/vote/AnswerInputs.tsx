import { useId, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import {
  encodeAnswer,
  NONE_OF_THE_OPTIONS_LABEL,
  type AnswerInput,
  type AnswerOptions,
  type InputType,
  type NumberDisplay,
} from "../../../core/index.ts";
import { ANSWER_NOT_ACCEPTED } from "../../../data/index.ts";
import {
  ARIA_FOCUS_RING,
  AnswerButton,
  AnswerNumber,
  Button,
  Checkbox,
  Datepicker,
  NumberDisplayRadio,
  RefuseRow,
  TextField,
  cn,
} from "../../../ui/index.ts";
import { BLANK, type Answers } from "../answers.ts";
import { REFUSE_MEANS } from "../caseView.ts";
import { refusalWords } from "./refusalWords.ts";

/** What was typed, picked or ticked. A case takes one of the three. */
interface Entry {
  readonly text: string;
  readonly day: ComponentProps<typeof Datepicker>["value"];
  /** Places in the file's list. */
  readonly ticked: readonly number[];
  /** Why Submit did not take it. */
  readonly refusal?: string;
}
const NO_ENTRY: Entry = { text: "", day: null, ticked: [] };

/** The inputs with a Submit of their own, and what stands beside it until there is an answer. */
type EntryInput = Exclude<InputType, "single-select">;
const MISSING: Record<EntryInput, string> = {
  "multiple-select": "Tick an answer, or choose “None of the options”.",
  uint: "Enter a number.",
  datetime: "Choose a date.",
  hash: "Enter a hash.",
};

/** The entered answer as core takes it; undefined while there is none. */
function answerOf(input: EntryInput, { text, day, ticked }: Entry): AnswerInput | undefined {
  const typed = text.trim();
  switch (input) {
    case "multiple-select":
      return ticked.length === 0 ? undefined : { kind: "options", positions: ticked };
    case "uint":
      return typed === "" ? undefined : { kind: "number", text: typed };
    case "datetime":
      if (!day) return undefined;
      // Years before our era are counted from 1 too.
      return { kind: "date", year: day.era === "BC" ? 1 - day.year : day.year, month: day.month, day: day.day };
    case "hash":
      return typed === "" ? undefined : { kind: "hash", text: `0x${typed.replace(/^0x/i, "").toLowerCase()}` };
  }
}

const decimalsHint = ({ precision = 0 }: AnswerOptions) =>
  precision === 0 ? undefined : `Up to ${String(precision)} decimal place${precision === 1 ? "" : "s"}.`;

/** The words of an answer of the file, which can be blank. */
export const Words = ({ children }: { readonly children: string }) =>
  BLANK.test(children) ? <span className="sr-only">no text</span> : <bdi>{children}</bdi>;

interface OfferedProps {
  readonly isAccepted: boolean;
  /** The id of its reason, when more than the control is described by it. */
  readonly id?: string;
  /** Draws the control, which `reasonId` describes. */
  readonly children: (reasonId: string | undefined) => ReactNode;
}

/** An answer of the file; one above the case's limit is off and says so. */
function Offered({ isAccepted, id, children }: OfferedProps) {
  const ownId = useId();
  const reasonId = id ?? ownId;
  if (isAccepted) return <div>{children(undefined)}</div>;
  return (
    <div>
      {children(reasonId)}
      <p id={reasonId} className="text-klerosUIComponentsSecondaryText mt-1 text-sm">
        {ANSWER_NOT_ACCEPTED}
      </p>
    </div>
  );
}

interface TickProps {
  /** Its place in the list, from 1. */
  readonly place: string;
  readonly label: string;
  readonly isTicked: boolean;
  readonly isDisabled: boolean;
  readonly reasonId: string | undefined;
  readonly onChange: (isTicked: boolean) => void;
}

function Tick({ place, label, isTicked, isDisabled, reasonId, onChange }: TickProps) {
  const nameId = useId();
  const look = isTicked
    ? "border-klerosUIComponentsPrimaryBlue bg-klerosUIComponentsMediumBlue"
    : "border-klerosUIComponentsStroke";
  return (
    <div
      className={cn(
        "rounded-base flex flex-wrap items-start gap-x-3 border px-4 py-2",
        isDisabled ? "border-klerosUIComponentsStroke bg-klerosUIComponentsLightGrey" : look,
      )}
    >
      <span className="py-1">
        <AnswerNumber look={isDisabled ? "off" : "blue"}>{place}</AnswerNumber>
      </span>
      {/* The library's label is a plain text and cannot hold the number, so the spoken name stands beside it. */}
      <span id={nameId} hidden>
        Answer {place}, <Words>{label}</Words>
      </span>
      <Checkbox
        label={label}
        aria-labelledby={nameId}
        aria-describedby={reasonId}
        isSelected={isTicked}
        isDisabled={isDisabled}
        onChange={onChange}
        className={cn(
          "rounded-base min-w-0 flex-1 basis-24 py-1 text-base wrap-anywhere",
          ARIA_FOCUS_RING,
          isDisabled && "text-klerosUIComponentsSecondaryText cursor-default",
        )}
      />
    </div>
  );
}

interface EntryFormProps {
  readonly input: EntryInput;
  readonly options: AnswerOptions;
  readonly numberOfChoices: bigint;
  readonly isDisabled: boolean;
  readonly entry: Entry;
  readonly onEntryChange: (entry: Entry) => void;
  readonly onAnswer: (answer: AnswerInput) => void;
}

/** A part of a day that can be typed in; its role is not the same on every device. */
const DAY_PART = "[contenteditable='true']";

/** The field or the boxes, with their Submit. Core judges the answer at each Submit, and its reason stands at the field. */
function EntryForm(props: EntryFormProps) {
  const { input, options, numberOfChoices, isDisabled, entry, onEntryChange, onAnswer } = props;
  const messageId = useId();
  const missingId = useId();
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const answer = answerOf(input, entry);
  const isRefused = entry.refusal !== undefined;
  const isAccepted =
    input === "multiple-select"
      ? options.options.some(({ ruling }) => ruling <= numberOfChoices)
      : numberOfChoices >= 1n;
  const isOff = isDisabled || !isAccepted;
  const isMissing = !isOff && answer === undefined;
  // The library opens the calendar of a field that is off, and its Clear works there.
  if (isOff && isCalendarOpen) setIsCalendarOpen(false);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isOff || answer === undefined) return;
    const result = encodeAnswer(options, answer, numberOfChoices);
    if (result.ok) {
      onAnswer(answer);
      return;
    }
    onEntryChange({ ...entry, refusal: refusalWords(result.error, answer, options, numberOfChoices) });
    event.currentTarget.querySelector<HTMLElement>(`input[type='text'], ${DAY_PART}, input:checked`)?.focus();
  };

  let message: ReactNode;
  if (isRefused)
    message = (
      <span id={messageId} role="alert" className="wrap-anywhere max-sm:whitespace-pre-line">
        {entry.refusal}
      </span>
    );
  else if (!isAccepted && input !== "multiple-select") message = <span id={messageId}>{ANSWER_NOT_ACCEPTED}</span>;
  // Where the case accepts no answer of a list, each says so, and the first one's words are the list's too.
  const describedBy = message === undefined && isAccepted ? undefined : messageId;
  /** The library's boxes and day field have no message of their own. */
  const messageLine = message !== undefined && (
    <p className={cn("text-sm", isRefused ? "text-klerosUIComponentsError" : "text-klerosUIComponentsSecondaryText")}>
      {message}
    </p>
  );

  let field: ReactNode;
  if (input === "multiple-select")
    field = (
      <>
        <fieldset aria-describedby={describedBy} className="flex flex-col gap-2">
          <legend className="sr-only">Answers</legend>
          {options.options.map(({ position, label, ruling }) => (
            <Offered
              key={position}
              isAccepted={ruling <= numberOfChoices}
              id={isAccepted || position > 0 ? undefined : messageId}
            >
              {(reasonId) => (
                <Tick
                  place={String(position + 1)}
                  label={label}
                  isTicked={entry.ticked.includes(position)}
                  isDisabled={isDisabled || ruling > numberOfChoices}
                  reasonId={reasonId}
                  onChange={(isTicked) => {
                    const others = entry.ticked.filter((each) => each !== position);
                    onEntryChange({ ...NO_ENTRY, ticked: isTicked ? [...others, position] : others });
                  }}
                />
              )}
            </Offered>
          ))}
        </fieldset>
        {messageLine}
      </>
    );
  else if (input === "datetime")
    field = (
      <div>
        <Datepicker
          label="Your answer (date, UTC)"
          value={entry.day}
          defaultValue={null}
          onChange={(day) => {
            onEntryChange({ ...NO_ENTRY, day });
          }}
          shouldCloseOnSelect
          isOpen={isCalendarOpen}
          onOpenChange={setIsCalendarOpen}
          isDisabled={isOff}
          isInvalid={isRefused}
          aria-describedby={describedBy}
          className="[&_[role=group]]:w-full"
        />
        {messageLine}
      </div>
    );
  else
    field = (
      <TextField
        label="Your answer"
        value={entry.text}
        onChange={(text) => {
          onEntryChange({ ...NO_ENTRY, text });
        }}
        isDisabled={isOff}
        variant={isRefused ? "error" : "info"}
        isInvalid={isRefused}
        // As in StakeAmountField: native validation would add the browser's own invalid look.
        validationBehavior="aria"
        description={message ?? decimalsHint(options)}
        autoComplete="off"
        spellCheck="false"
        className="w-full"
      />
    );

  return (
    <form
      onSubmit={submit}
      // Unlike a text field, the parts of a day do not submit their form, and they stop the key's event.
      onKeyDownCapture={(event) => {
        if (event.key === "Enter" && (event.target as Element).matches(DAY_PART)) event.currentTarget.requestSubmit();
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      {field}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          type="submit"
          text="Submit"
          isDisabled={isOff || answer === undefined}
          aria-describedby={isMissing ? missingId : describedBy}
          className="max-sm:w-full"
        />
        {isMissing && (
          <p id={missingId} className="text-klerosUIComponentsSecondaryText text-sm">
            {MISSING[input]}
          </p>
        )}
      </div>
    </form>
  );
}

/** How the vote card writes numbers. On a phone the label stands on a line of its own above the three choices. */
export const NumberFormat = (
  props: Pick<ComponentProps<typeof NumberDisplayRadio>, "value" | "onChange" | "isDisabled">,
) => <NumberDisplayRadio {...props} className="max-sm:gap-y-2 max-sm:[&>span]:mr-0 max-sm:[&>span]:basis-full" />;

export interface AnswerInputsProps {
  /** The case's answers; without any, only Refuse to Arbitrate is left. */
  readonly answers: Answers;
  /** The highest ruling that the case accepts. */
  readonly numberOfChoices: bigint;
  /** Nothing can be sent now. What was typed, picked or ticked stays. */
  readonly isDisabled: boolean;
  readonly onAnswer: (answer: AnswerInput) => void;
  readonly onNumbersChange: (numbers: NumberDisplay) => void;
  readonly isFormatDisabled: boolean;
  /** Stands right above Refuse to Arbitrate, in the place of answers the case does not give. */
  readonly children?: ReactNode;
}

/**
 * What a juror answers with: the case's own answers by their type, then the file's reserved ones, then Refuse to
 * Arbitrate. Each gives a place, a ruling's number or a text, never the words of the file, and nothing above the
 * case's limit.
 */
export function AnswerInputs({
  answers: { options, numbers },
  numberOfChoices,
  isDisabled,
  onAnswer,
  onNumbersChange,
  isFormatDisabled,
  children,
}: AnswerInputsProps) {
  const [entry, setEntry] = useState(NO_ENTRY);
  const { input } = options;
  const isList = input === "single-select" || input === "multiple-select";
  const hasAnswers = isList ? options.options.length > 0 : input !== null;

  const fileButton = (ruling: bigint, label: string, answer: AnswerInput, outlined: boolean) => {
    const isAccepted = ruling <= numberOfChoices;
    return (
      <Offered key={`${answer.kind} ${String(ruling)}`} isAccepted={isAccepted}>
        {(reasonId) => (
          <AnswerButton
            number={ruling}
            outlined={outlined}
            isDisabled={isDisabled || !isAccepted}
            describedBy={reasonId}
            onPress={() => {
              onAnswer(answer);
            }}
          >
            <Words>{label}</Words>
          </AnswerButton>
        )}
      </Offered>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      {input === "single-select" &&
        options.options.map(({ position, label, ruling }) =>
          fileButton(ruling, label, { kind: "option", position }, false),
        )}
      {hasAnswers && input !== null && input !== "single-select" && (
        <div className="flex flex-col gap-4 pb-1">
          <EntryForm
            input={input}
            options={options}
            numberOfChoices={numberOfChoices}
            isDisabled={isDisabled}
            entry={entry}
            onEntryChange={setEntry}
            onAnswer={onAnswer}
          />
          {input === "uint" && (
            <NumberFormat value={numbers} onChange={onNumbersChange} isDisabled={isFormatDisabled} />
          )}
        </div>
      )}
      {hasAnswers && <hr className="border-klerosUIComponentsStroke my-1" />}
      {input === "multiple-select" && numberOfChoices >= 1n && (
        <AnswerButton
          outlined
          isDisabled={isDisabled}
          onPress={() => {
            setEntry(NO_ENTRY);
            onAnswer({ kind: "options", positions: [] });
          }}
        >
          {NONE_OF_THE_OPTIONS_LABEL}
        </AnswerButton>
      )}
      {options.reserved.map(({ label, ruling }) => fileButton(ruling, label, { kind: "reserved", ruling }, true))}
      {children}
      <RefuseRow
        note={REFUSE_MEANS}
        isDisabled={isDisabled}
        onPress={() => {
          onAnswer({ kind: "refuse" });
        }}
      />
    </div>
  );
}
