import { Button } from "@kleros/ui-components-library";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { PageLinkComponentProps } from "../PageLink/index.ts";
import { CardRow, CardRowLink } from "./CardRow.tsx";

/** Stands in for the router's link: a link of the page that does not leave it. */
function Anchor({ to, ...props }: PageLinkComponentProps) {
  return <a href={`#${to}`} {...props} />;
}

const classes = (element: Element | null | undefined) => element?.getAttribute("class")?.split(" ");

describe("a card's row", () => {
  it("holds its content, and what stands at its end after it", () => {
    const { container } = render(<CardRow end={<b>7</b>}>Active</CardRow>);
    expect(container.textContent).toBe("Active7");
    expect(classes(container.firstElementChild)).toEqual(expect.arrayContaining(["justify-between", "flex-wrap"]));
  });

  it("is one real link's target when it holds one, and names it as asked", () => {
    render(
      <CardRow>
        <CardRowLink to="/1/cases/7" linkAs={Anchor} aria-label="Case #7, Is it so?">
          Case #7
        </CardRowLink>
        <p>Is it so?</p>
      </CardRow>,
    );
    const link = screen.getByRole("link", { name: "Case #7, Is it so?" });
    expect(link.getAttribute("href")).toBe("#/1/cases/7");
    expect(link.textContent).toBe("Case #7");
    // The link's after-box fills the nearest positioned box around it, which is the row, not the link. It has no layer
    // of its own, which would put it over the row's button; the other classes are the ring of the focused link.
    expect(classes(link)?.sort()).toEqual([
      "after:absolute",
      "after:inset-0",
      "focus-visible:outline-2",
      "focus-visible:outline-klerosUIComponentsPrimaryText",
      "focus-visible:outline-offset-2",
    ]);
    expect(classes(link.parentElement)).toContain("relative");
  });

  it("keeps a button of the row out of the link and above it: each press does its own", async () => {
    const user = userEvent.setup();
    const follow = vi.fn();
    const retry = vi.fn();
    render(
      <CardRow end={<Button text="Retry" onPress={retry} />}>
        <CardRowLink to="/1/cases/7" linkAs={Anchor} onClick={follow}>
          Case #7
        </CardRowLink>
      </CardRow>,
    );
    const button = screen.getByRole("button", { name: "Retry" });
    expect(button.closest("a")).toBeNull();
    // The library's Button is a positioned box after the link's, so it is on top.
    expect(classes(button)).toContain("relative");
    await user.click(button);
    expect([retry.mock.calls.length, follow.mock.calls.length]).toEqual([1, 0]);
    await user.click(screen.getByRole("link"));
    expect([retry.mock.calls.length, follow.mock.calls.length]).toEqual([1, 1]);
  });
});
