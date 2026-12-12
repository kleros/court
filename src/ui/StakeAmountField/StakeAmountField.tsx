import { TextField } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { formatAmountUpTo } from "../AmountText/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

const HINT = "Enter a negative value to unstake.";

export interface StakeAmountFieldProps {
  /** The stake token ("PNK", "stPNK"): the field's label and the unit of the stake line. */
  unit: string;
  /** The field's text, exactly as typed or pasted. */
  value: string;
  /** Called with the new text. */
  onChange: (text: string) => void;
  /** The input's name in its form, so a press can read the text the input holds when it is pressed. */
  name: string;
  /** The stake here as shown and the stake the text sets: the "Your stake here" line. None while the text sets none. */
  readback?: { readonly from: bigint; readonly to: bigint };
  /** Why the text cannot be sent (amountRule's message, or the stake rules'), in the field's error look. */
  error?: string;
  /** Why the last press sent nothing although the text could be sent: the last line, in Warning. */
  refusal?: string;
  /** Called when an input method opens or closes a text composition in the field. */
  onComposingChange?: (composing: boolean) => void;
  /** Extra classes, merged last. */
  className?: string;
}

/** A stake amount in the browser's locale with every decimal it has ("1,500.5"); never cut to whole tokens. */
const exactAmount = (value: bigint) => formatAmountUpTo(value, 18);

/**
 * The signed stake change: the library's TextField, which never rewrites the text, with the full keyboard (no
 * inputMode: a phone's decimal keypad has no "-"), the placeholder "0", and under it, in its described slot, the
 * stake line, the error, the hint and the refusal line, 4 px apart. The text is judged by amountRule.
 */
export function StakeAmountField({
  unit,
  value,
  onChange,
  name,
  readback,
  error,
  refusal,
  onComposingChange,
  className,
}: Readonly<StakeAmountFieldProps>) {
  return (
    <TextField
      label={unit}
      name={name}
      value={value}
      onChange={onChange}
      placeholder="0"
      variant={error === undefined ? undefined : "error"}
      isInvalid={error !== undefined}
      // The verdict is the app's, not the browser's: native validity would block the form's submit on its own.
      validationBehavior="aria"
      inputProps={{
        onCompositionStart: () => onComposingChange?.(true),
        onCompositionEnd: () => onComposingChange?.(false),
      }}
      // The error variant colours the whole slot, so every other line sets its own colour.
      description={
        <span className="flex flex-col gap-1">
          {readback === undefined ? null : (
            <span className="text-klerosUIComponentsPrimaryText">
              Your stake here: <b className="font-semibold">{exactAmount(readback.from)}</b>{" "}
              <span aria-hidden="true">&rarr;</span>
              <span className="sr-only">becomes</span>{" "}
              <b className="font-semibold">
                {exactAmount(readback.to)} {unit}
              </b>
            </span>
          )}
          {error === undefined ? null : (
            <span className="flex gap-2">
              <StrokeIcon name="alert" className="mt-0.5 size-4" />
              <span>{error}</span>
            </span>
          )}
          <span className="text-klerosUIComponentsSecondaryText flex gap-2">
            <StrokeIcon name="info" className="mt-0.5 size-4" />
            <span>{HINT}</span>
          </span>
          {refusal === undefined ? null : (
            <span role="alert" className="text-klerosUIComponentsWarning flex gap-2">
              <StrokeIcon name="alert" className="mt-0.5 size-4" />
              <span>{refusal}</span>
            </span>
          )}
        </span>
      }
      className={cn("w-full", className)}
    />
  );
}
