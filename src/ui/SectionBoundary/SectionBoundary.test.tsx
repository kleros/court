import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SectionBoundary } from "./SectionBoundary.tsx";

let failing = true;
function Part() {
  if (failing) throw new Error("SENTINEL-render-failure");
  return <p>Part shown</p>;
}

beforeEach(() => {
  failing = true;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a section boundary", () => {
  it("shows its fixed sentence and Retry for a child that throws, and reports once with React's error info", () => {
    const onError = vi.fn();
    render(
      <SectionBoundary failure="The header could not be shown." onError={onError}>
        <Part />
      </SectionBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("The header could not be shown.");
    expect(document.body.textContent).not.toContain("SENTINEL");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect(Object.keys(onError.mock.calls[0]?.[1] as object)).toContain("componentStack");
  });

  it("renders its children again on Retry once they stop throwing", () => {
    render(
      <SectionBoundary failure="The footer could not be shown." onError={() => undefined}>
        <Part />
      </SectionBoundary>,
    );
    failing = false;
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(screen.getByText("Part shown")).toBeTruthy();
  });
});
