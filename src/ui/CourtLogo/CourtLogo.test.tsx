import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CourtLogo } from "./CourtLogo.tsx";

describe("CourtLogo", () => {
  it("fills both logo drawings with the brand purple, and with the near-white token in dark mode", () => {
    const { container } = render(<CourtLogo />);
    const drawings = [...container.querySelectorAll("svg")];
    expect(drawings).toHaveLength(2);
    for (const drawing of drawings) {
      const classes = drawing.getAttribute("class")?.split(/\s+/) ?? [];
      expect(classes).toContain("fill-klerosUIComponentsPrimaryPurple");
      expect(classes).toContain("dark:fill-klerosUIComponentsLightPurple");
    }
  });
});
