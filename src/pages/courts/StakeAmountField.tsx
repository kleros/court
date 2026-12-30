import { formatExactAmount, StrokeIcon, TextField } from "../../ui/index.ts";

const HINT = "Enter a negative value to unstake.";

interface StakeAmountFieldProps {
  /** The stake token ("PNK", "stPNK"): the field's label and the unit of the stake line. */
  unit: string;
  /** The field's text, exactly as typed or pasted. */
  value: string;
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
}

/** The library's TextField never rewrites the text. No inputMode: a phone's decimal keypad has no "-". */
export function StakeAmountField({
  unit,
  value,
  onChange,
  name,
  readback,
  error,
  refusal,
  onComposingChange,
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
      // ARIA validation keeps the app's error look: native validation would set the input's custom validity, so the
      // browser's own invalid state would style the input as well.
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
              Your stake here: <b className="font-semibold">{formatExactAmount(readback.from)}</b>{" "}
              <span aria-hidden="true">&rarr;</span>
              <span className="sr-only">becomes</span>{" "}
              <b className="font-semibold">{formatExactAmount(readback.to, unit)}</b>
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
      className="w-full"
    />
  );
}
