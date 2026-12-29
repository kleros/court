import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FacetSeam } from "../FacetSeam/index.ts";
import { FacetTab } from "./FacetTab.tsx";

describe("the facet tab and seam", () => {
  it.each(["head", "court"] as const)(
    "draw a %s tab light, with a purple icon, when nothing says its card is live",
    (variant) => {
      const { container } = render(<FacetTab variant={variant} icon={<svg />} />);
      const tab = container.firstElementChild;
      expect(tab?.classList).toContain("text-klerosUIComponentsSecondaryPurple");
      expect(tab?.querySelector("svg")?.classList).toContain("fill-klerosUIComponentsMediumPurple");
    },
  );

  it("are decoration only, in the given token fill", () => {
    const { container } = render(
      <div>
        <FacetTab variant="court" icon={<svg />} />
        <FacetSeam fillClassName="fill-klerosUIComponentsVioletPurple" edge />
      </div>,
    );
    const [tab, seam] = [...(container.firstElementChild?.children ?? [])];
    expect(tab?.getAttribute("aria-hidden")).toBe("true");
    expect(seam?.getAttribute("aria-hidden")).toBe("true");
    expect(seam?.getAttribute("class")).toContain("fill-klerosUIComponentsVioletPurple");
    expect(seam?.querySelector("line")).not.toBeNull();
  });
});
