import { cn } from "@kleros/ui-components-library/kit";

/**
 * An 18-decimal amount as text, grouped, in the browser's locale. Intl reads the amount as the exact decimal
 * `<value>E-18`, so no digit is lost to a floating-point number.
 */
function formatDecimal(value: bigint, options: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat([], { useGrouping: true, ...options }).format(
    `${value.toString()}E-18` as Intl.StringNumericLiteral,
  );
}

/**
 * An 18-decimal amount as text: with `fractionDigits` digits, rounded half away from zero, or whole and truncated when
 * `fractionDigits` is 0; grouped, in the browser's locale. No sign on what shows as 0.
 */
export function formatAmountText(value: bigint, fractionDigits: number): string {
  return formatDecimal(value, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    roundingMode: fractionDigits === 0 ? "trunc" : "halfExpand",
    signDisplay: "negative",
  });
}

/**
 * An 18-decimal amount as text with at most `maxFractionDigits` digits, truncated, and no trailing zeros (460,275 or
 * 205,356.123456789); grouped, in the browser's locale. Truncated, so its whole part is the whole amount
 * formatAmountText(value, 0) shows. `signed`: a change, with a plus sign when it is a gain; none on what shows as 0.
 */
export function formatAmountUpTo(value: bigint, maxFractionDigits: number, signed = false): string {
  return formatDecimal(value, {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
    roundingMode: "trunc",
    signDisplay: signed ? "exceptZero" : "auto",
  });
}

/**
 * An amount's text and its unit ("1,500 PNK"), joined by a no-break space so a wrapping line never leaves the unit alone
 * at the start of the next line.
 */
export function withUnit(amount: string, unit: string): string {
  return `${amount}\u00A0${unit}`;
}

/**
 * An 18-decimal amount with every decimal it has, never rounded ("67,637.75"), grouped, in the browser's locale; with
 * `unit` after it when given ("67,637.75 PNK"), joined as withUnit joins them.
 */
export function formatExactAmount(value: bigint, unit?: string): string {
  const amount = formatAmountUpTo(value, 18);
  return unit === undefined ? amount : withUnit(amount, unit);
}

export interface AmountTextProps {
  /** The amount in the token's smallest unit (wei for ETH). */
  value: bigint;
  /** Its unit, shown after it: ETH, xDAI, PNK, stPNK. */
  symbol: string;
  /** Fraction digits shown; 0 shows the whole part, truncated. */
  fractionDigits: number;
  /** Extra classes, merged last. */
  className?: string;
}

/** An amount and its unit, in tabular figures. */
export function AmountText({ value, symbol, fractionDigits, className }: Readonly<AmountTextProps>) {
  return (
    <span className={cn("font-semibold tabular-nums font-stretch-112%", className)}>
      {formatAmountText(value, fractionDigits)}
      <span className="ml-1 text-xs tracking-widest font-stretch-125%">{symbol}</span>
    </span>
  );
}
