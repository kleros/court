import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FacetSeam } from "../FacetSeam/index.ts";
import { FacetTab } from "./FacetTab.tsx";

describe("the facet tab and seam", () => {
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
