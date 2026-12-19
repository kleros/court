import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StrokeIcon } from "./StrokeIcon.tsx";

describe("the court's line icons", () => {
  it("draw the retry circular arrow on the 24 px grid in the same line weight as the alert mark, decorative", () => {
    const drawn = (name: "retry" | "alert") => {
      const { container } = render(<StrokeIcon name={name} className="size-4" />);
      return container.querySelector("svg") as SVGSVGElement;
    };
    const retry = drawn("retry");
    const alert = drawn("alert");
    expect(retry.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(retry.querySelector("path")?.getAttribute("d")).toBe("M19.5 12a7.5 7.5 0 1 1-2.2-5.3M18 2.5V7h-4.5");
    expect(retry.getAttribute("stroke-width")).toBe(alert.getAttribute("stroke-width"));
    expect(retry.getAttribute("aria-hidden")).toBe("true");
    expect(retry.getAttribute("class")).toContain("size-4");
  });
});
