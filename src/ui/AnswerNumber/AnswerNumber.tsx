import { cn } from "@kleros/ui-components-library/kit";

const LOOKS = {
  "on-blue": "bg-klerosUIComponentsWhiteBackground text-klerosUIComponentsPrimaryBlue",
  blue: "bg-klerosUIComponentsPrimaryBlue text-klerosUIComponentsWhiteBackground",
  court: "bg-klerosUIComponentsMediumPurple text-klerosUIComponentsPrimaryText",
  off: "border-klerosUIComponentsStroke bg-klerosUIComponentsWhiteBackground text-klerosUIComponentsSecondaryText border",
};

export interface AnswerNumberProps {
  /** The number, as it is shown. */
  children: string;
  /** For the ground it stands on, for the court's own answer, or for an answer that is off. */
  look: keyof typeof LOOKS;
  /** Beside words of the large size. A number too long for a mark stands whole there, in a block that wraps. */
  large?: boolean;
}

/** The most digits that a large mark takes. */
const LONGEST_MARK = 8;

/** The number of an answer, in a round mark that widens with it. Hidden from screen readers: the answer's spoken name has it. */
export function AnswerNumber({ children, look, large = false }: Readonly<AnswerNumberProps>) {
  const isBlock = large && children.length > LONGEST_MARK;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "text-sm font-semibold tabular-nums",
        isBlock
          ? "rounded-base px-3 py-2 wrap-anywhere"
          : "flex h-6 min-w-6 flex-none items-center justify-center rounded-full",
        !isBlock && large && "h-8 min-w-8 text-lg",
        !isBlock && children.length > 2 && "px-2",
        LOOKS[look],
      )}
    >
      {children}
    </span>
  );
}
