import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StakeAmountField } from "./StakeAmountField.tsx";

const ERROR = "Your PNK balance is too low for this stake.";

/** The text of every element the input names as its description. */
function description(input: HTMLElement): string {
  return (input.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

describe("the stake amount field", () => {
  it("marks a refused amount invalid in the error look, its lines in the input's description, the browser's validity left alone", () => {
    render(
      <StakeAmountField
        unit="PNK"
        value="5"
        name="amount"
        onChange={() => undefined}
        readback={{ from: 0n, to: 5n * 10n ** 18n }}
        error={ERROR}
      />,
    );
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "PNK" });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.classList.contains("border-klerosUIComponentsError")).toBe(true);
    const text = description(input);
    expect(text).toContain("Your stake here");
    expect(text).toContain(ERROR);
    expect(text).toContain("Enter a negative value to unstake.");
    expect(input.validity.valid).toBe(true);
  });

  it("without an error, is neither invalid nor in the error look, and keeps the hint in its description", () => {
    render(<StakeAmountField unit="PNK" value="5" name="amount" onChange={() => undefined} />);
    const input = screen.getByRole("textbox", { name: "PNK" });
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(input.classList.contains("border-klerosUIComponentsError")).toBe(false);
    expect(description(input)).toContain("Enter a negative value to unstake.");
  });
});
