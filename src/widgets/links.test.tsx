import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StrokeIcon } from "../ui/index.ts";
import { PolicyLink } from "./index.ts";

describe("a link in creator text", () => {
  it("shows the icon the text asks for before its words, and none by itself", () => {
    const { container } = render(
      <>
        <PolicyLink href="https://site.invalid/a.png" className="flex" icon="image">
          Image from site.invalid
        </PolicyLink>
        <PolicyLink href="https://site.invalid/rules" className="flex">
          the rules
        </PolicyLink>
      </>,
    );
    const wanted = render(<StrokeIcon name="image" />).container.querySelector("svg");
    const picture = screen.getByRole("link", { name: "Image from site.invalid" });
    expect(picture.firstElementChild?.innerHTML).toBe(wanted?.innerHTML);
    expect(picture.lastChild?.textContent).toBe("Image from site.invalid");
    expect(screen.getByRole("link", { name: "the rules" }).querySelector("svg")).toBeNull();
    expect(container.querySelectorAll("svg")).toHaveLength(1);
  });
});
