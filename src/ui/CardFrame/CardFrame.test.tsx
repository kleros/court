import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardFrame } from "./CardFrame.tsx";

/** The classes of the head, of its tab and of the tab's face. */
function headClasses(props: { live?: boolean; children?: string }) {
  const { container } = render(<CardFrame icon={<svg />} head="Head" {...props} />);
  const head = container.firstElementChild?.firstElementChild;
  const tab = head?.querySelector("[aria-hidden='true']");
  return [head, tab, tab?.querySelector("svg")].map((element) => element?.getAttribute("class"));
}

const TAB = "relative flex flex-none items-center h-10 w-14 pl-3 sm:h-14 sm:w-20 sm:pl-6";
const PLACE = "-z-10 max-sm:float-left max-sm:mr-2";
const FACE = "absolute inset-0 h-full w-full";

describe("a card frame's head", () => {
  it("is violet with a purple tab and light text while the card is live, with a body or without", () => {
    const violet = [
      "bg-klerosUIComponentsVioletPurple text-klerosUIComponentsLightPurple",
      `text-klerosUIComponentsLightPurple ${TAB} ${PLACE}`,
      `fill-klerosUIComponentsPrimaryPurple ${FACE}`,
    ];
    expect(headClasses({ live: true })).toEqual(violet);
    expect(headClasses({ live: true, children: "Body" })).toEqual(violet);
  });

  it("is plain otherwise, with a line under it over a body", () => {
    const tab = [
      `text-klerosUIComponentsSecondaryPurple ${TAB} ${PLACE}`,
      `fill-klerosUIComponentsMediumPurple ${FACE}`,
    ];
    expect(headClasses({})).toEqual(["", ...tab]);
    expect(headClasses({ children: "Body" })).toEqual(["border-klerosUIComponentsStroke border-b", ...tab]);
  });
});
