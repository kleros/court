import { TEXT_TOO_SHORT } from "../../../data/index.ts";
import { TextArea } from "../../../ui/index.ts";

export interface JustificationBoxProps {
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly isDisabled: boolean;
  /** The id of the text that says why the box is off. */
  readonly describedBy: string | undefined;
  /** The id for the line that asks for more text; no line without it. */
  readonly tooShortId: string | undefined;
}

/** Where a juror explains the vote. */
export const JustificationBox = ({
  text,
  onTextChange,
  isDisabled,
  describedBy,
  tooShortId,
}: JustificationBoxProps) => (
  <TextArea
    label="Justification"
    value={text}
    onChange={onTextChange}
    isDisabled={isDisabled}
    variant="info"
    description={tooShortId !== undefined && <span id={tooShortId}>{TEXT_TOO_SHORT}</span>}
    resizeY
    className="w-full"
    // By itself the library names its line as the box's only when the line is there from the start.
    inputProps={{ className: "w-full", "aria-describedby": tooShortId ?? describedBy }}
  />
);
