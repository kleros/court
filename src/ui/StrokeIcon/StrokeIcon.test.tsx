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

  it.each([
    ["award", '<circle cx="12" cy="9" r="5.5"></circle><path d="M8.6 13.4L7 21l5-2.6 5 2.6-1.6-7.6"></path>'],
    ["bell", '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"></path>'],
    [
      "hourglass",
      '<path d="M7 3.5h10M7 20.5h10M8 3.5v3c0 2 4 3.7 4 5.5s-4 3.5-4 5.5v3M16 3.5v3c0 2-4 3.7-4 5.5s4 3.5 4 5.5v3"></path>',
    ],
  ] as const)("draw the %s on the 24 px grid, decorative", (name, drawing) => {
    const { container } = render(<StrokeIcon name={name} />);
    const icon = container.querySelector("svg");
    expect(icon?.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.innerHTML).toBe(drawing);
  });
});
