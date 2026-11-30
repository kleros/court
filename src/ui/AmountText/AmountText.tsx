import { cn } from "@kleros/ui-components-library/kit";

/**
 * An 18-decimal amount as text: with `fractionDigits` digits, rounded half away from zero, or whole and truncated when
 * `fractionDigits` is 0; grouped, in the browser's locale. Intl reads the amount as the exact decimal `<value>E-18`, so
 * no digit is lost to a floating-point number.
 */
export function formatAmountText(value: bigint, fractionDigits: number): string {
  return new Intl.NumberFormat([], {
    useGrouping: true,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    roundingMode: fractionDigits === 0 ? "trunc" : "halfExpand",
  }).format(`${value.toString()}E-18` as Intl.StringNumericLiteral);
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
