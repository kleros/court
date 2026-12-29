import { Radio } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import type { NumberDisplay } from "../../core/index.ts";

const DISPLAYS = [
  { label: "Decimal", value: "dec" },
  { label: "Scientific", value: "sci" },
  { label: "Hex", value: "hex" },
];

export interface NumberDisplayRadioProps {
  value: NumberDisplay;
  onChange: (value: NumberDisplay) => void;
  isDisabled?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

/** The choice of how a case's numbers are written. */
export function NumberDisplayRadio({
  value,
  onChange,
  isDisabled = false,
  className,
}: Readonly<NumberDisplayRadioProps>) {
  return (
    <Radio
      small
      orientation="horizontal"
      className={cn("flex-wrap", className)}
      name="number-display"
      groupLabel="Number display"
      options={DISPLAYS}
      value={value}
      isDisabled={isDisabled}
      onChange={(display) => {
        onChange(display as NumberDisplay);
      }}
    />
  );
}
