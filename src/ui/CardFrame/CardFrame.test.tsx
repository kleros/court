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

describe("a card frame's body", () => {
  /** The classes of the box that holds the body's two parts, and of what stands beside it. */
  function bodyClasses(props: { rows?: boolean }) {
    const { getByText } = render(
      <CardFrame icon={<svg />} head="Head" bodyId="body" {...props}>
        <p>First</p>
        <p>Second</p>
      </CardFrame>,
    );
    const box = getByText("First").parentElement;
    expect(getByText("Second").parentElement).toBe(box);
    expect(box?.closest("#body")).not.toBeNull();
    return [box?.previousElementSibling, box].map((element) => element?.getAttribute("class"));
  }

  it("is padded and in line with the head, its parts apart", () => {
    expect(bodyClasses({})).toEqual([
      "hidden w-16 flex-none xl:block",
      "flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6",
    ]);
  });

  it("reaches the card's edges with a line between its rows, and no padding of its own", () => {
    expect(bodyClasses({ rows: true })).toEqual([
      "border-klerosUIComponentsStroke border-b",
      "divide-klerosUIComponentsStroke divide-y",
    ]);
  });

  it("is left out when there are no rows", () => {
    const { container } = render(<CardFrame rows icon={<svg />} head="Head" />);
    expect(container.firstElementChild?.children).toHaveLength(1);
  });
});
