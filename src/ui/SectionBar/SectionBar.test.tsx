import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StrokeIcon } from "../StrokeIcon/index.ts";
import { SectionBar } from "./SectionBar.tsx";

describe("the section bar", () => {
  it("is the section's h2, its tab only decoration", () => {
    render(<SectionBar icon={<StrokeIcon name="document" />} title="Court Policy" />);
    expect(screen.getByRole("heading", { level: 2, name: "Court Policy" })).toBeTruthy();
    expect(document.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
  });
});
