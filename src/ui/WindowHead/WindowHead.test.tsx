import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StrokeIcon } from "../StrokeIcon/index.ts";
import { WindowHead } from "./WindowHead.tsx";

/** The kit's Skeletons inside `parent`. */
const skeletons = (parent: Element) => parent.querySelectorAll('[aria-hidden="true"].animate-pulse');

describe("the window head's title", () => {
  it("follows the title with a Skeleton while a name in it still loads, and leaves the Skeleton out of the name", () => {
    render(<WindowHead icon={<StrokeIcon name="scales" />} title="Stake PNK in" titlePending />);
    const heading = screen.getByRole("heading", { level: 2, name: "Stake PNK in" });
    expect(skeletons(heading)).toHaveLength(1);
    expect(heading.firstChild?.textContent).toBe("Stake PNK in");
    expect(heading.lastElementChild).toBe(skeletons(heading)[0]);
  });

  it.each([false, undefined])(
    "shows the title alone, with no Skeleton, once the name is known (titlePending %s)",
    (titlePending) => {
      render(
        <WindowHead
          icon={<StrokeIcon name="scales" />}
          title="Stake PNK in Humanity Court"
          titlePending={titlePending}
        />,
      );
      const heading = screen.getByRole("heading", { level: 2, name: "Stake PNK in Humanity Court" });
      expect(heading.textContent).toBe("Stake PNK in Humanity Court");
      expect(skeletons(heading)).toHaveLength(0);
    },
  );
});
