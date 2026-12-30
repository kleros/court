import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FailedLine } from "./FailedLine.tsx";

const TEXT = "The answers could not load.";

describe("a failure line", () => {
  it("is announced once as an alert, its shown words hidden from assistive tech", () => {
    render(<FailedLine text={TEXT} retryLabel="Retry the answers" onRetry={vi.fn()} />);
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([TEXT]);
    const shown = screen.getAllByText(TEXT).filter((element) => element.closest("[aria-hidden='true']") !== null);
    expect(shown).toHaveLength(1);
  });

  it("whose failure is announced elsewhere has no alert: its shown words are read instead, and Retry is the same", () => {
    const onRetry = vi.fn();
    const line = (quiet?: boolean) => (
      <FailedLine text={TEXT} retryLabel="Retry the answers" onRetry={onRetry} retrying quiet={quiet} />
    );
    const { rerender } = render(line());
    const retry = () => screen.getByRole("button", { name: "Retry the answers" });
    const announced = retry().outerHTML;
    rerender(line(true));
    expect(screen.queryByRole("alert")).toBeNull();
    const words = screen.getByText(TEXT);
    expect(words.closest("[aria-hidden]")).toBeNull();
    expect(words.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(retry().outerHTML).toBe(announced);
    fireEvent.click(retry());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
