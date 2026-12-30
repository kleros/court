import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmountText, formatAmountText, formatAmountUpTo } from "./AmountText.tsx";

const ETH = 10n ** 18n;
const RealNumberFormat = Intl.NumberFormat;

/** Formats as a browser set to `locale` would: Intl's own formatter in that locale, with the options the code asks. */
function browserLocale(locale: string) {
  return vi.spyOn(Intl, "NumberFormat").mockImplementation(function (_locales, options) {
    return new RealNumberFormat(locale, options);
  } as typeof Intl.NumberFormat);
}

beforeEach(() => {
  browserLocale("en-US");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("amount text", () => {
  it("round the native balance to its digits, half away from zero, with trailing zeros", () => {
    expect(formatAmountText(1_234_550_000_000_000_000n, 4)).toBe("1.2346");
    expect(formatAmountText(ETH / 2n, 4)).toBe("0.5000");
    expect(formatAmountText(6n * ETH, 2)).toBe("6.00");
    expect(formatAmountText(4_900_000_000_000_000n, 2)).toBe("0.00");
    expect(formatAmountText(5_000_000_000_000_000n, 2)).toBe("0.01");
  });

  it("show PNK whole, truncated, grouped in the browser's locale", () => {
    const amount = 287_936_990_000_000_000_000_000n;
    expect(formatAmountText(amount, 0)).toBe("287,936");
    const formatter = browserLocale("de-DE");
    expect(formatAmountText(amount, 0)).toBe("287.936");
    expect(formatter).toHaveBeenCalledWith([], expect.any(Object));
  });

  it("keep every digit of an amount past a floating-point number's precision", () => {
    expect(formatAmountText(123_456_789_012_345_678_901_234_567n, 0)).toBe("123,456,789");
    expect(formatAmountText(9_007_199_254_740_993n * ETH, 0)).toBe("9,007,199,254,740,993");
  });

  it("show a loss with its sign, and none on one that shows as zero", () => {
    expect(formatAmountText(-1_234_500_000_000_000_000n, 3)).toBe("-1.235");
    expect(formatAmountText(-2_000n * ETH, 0)).toBe("-2,000");
    expect(formatAmountText(1n - ETH, 0)).toBe("0");
    expect(formatAmountText(-499_999_999_999_999n, 3)).toBe("0.000");
  });

  it("show an amount up to its digits, truncated, with no trailing zeros", () => {
    expect(formatAmountUpTo(460_275n * ETH, 10)).toBe("460,275");
    expect(formatAmountUpTo(205_356_123_456_789_012_345_678n, 10)).toBe("205,356.123456789");
    expect(formatAmountUpTo(1_500_000_000_000_000_000n, 10)).toBe("1.5");
    // Truncated, never rounded up: the whole part stays the whole amount shown beside it.
    expect(formatAmountUpTo(460_275n * ETH - 1n, 10)).toBe("460,274.9999999999");
    expect(formatAmountUpTo(1n, 10)).toBe("0");
    browserLocale("de-DE");
    expect(formatAmountUpTo(205_356_123_456_789_012_345_678n, 10)).toBe("205.356,123456789");
  });

  it("show the sign of a change that is not shown as zero", () => {
    expect(formatAmountUpTo(7_300_000_000_000_000n, 4, true)).toBe("+0.0073");
    expect(formatAmountUpTo(-2_000n * ETH, 0, true)).toBe("-2,000");
    for (const nearZero of [1n, 0n, -1n]) expect(formatAmountUpTo(nearZero, 4, true)).toBe("0");
  });

  it("render the amount and its unit", () => {
    const { container } = render(<AmountText value={0n} symbol="PNK" fractionDigits={0} />);
    expect(container.textContent).toBe("0PNK");
  });
});
