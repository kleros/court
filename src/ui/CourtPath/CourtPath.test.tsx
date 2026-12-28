import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CourtPath } from "./CourtPath.tsx";

const COURTS = [
  { id: "0", name: "General Court" },
  { id: "1", name: "Blockchain" },
];

describe("the court path", () => {
  it("reads the same, with a slash after each court but the last, whether the last one stands out or not", () => {
    const { container, rerender } = render(<CourtPath courts={COURTS} />);
    expect(container.textContent).toBe("General Court / Blockchain");
    expect(screen.getByText("Blockchain").parentElement?.classList.contains("font-semibold")).toBe(false);
    rerender(<CourtPath courts={COURTS} strongEnd />);
    expect(container.textContent).toBe("General Court / Blockchain");
    expect(screen.getByText("Blockchain").parentElement?.classList.contains("font-semibold")).toBe(true);
    expect(screen.getByText("General Court").parentElement?.classList.contains("font-semibold")).toBe(false);
  });
});
