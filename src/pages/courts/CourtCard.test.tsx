import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CourtCard } from "./CourtCard.tsx";

const FIGURES = [
  { label: "Current Stake", value: "1 PNK" },
  { label: "Coherence Reward", value: "0.005 ETH" },
] as const;

describe("the court card", () => {
  it("names the court in a heading, with its details link and its two figures", () => {
    const { container } = render(
      <CourtCard name="Technical" details={<a href="/x">Court Details</a>} figures={FIGURES} />,
    );
    const heading = screen.getByRole("heading", { level: 2, name: "Technical" });
    expect(heading.children).toHaveLength(1);
    expect(heading.firstElementChild?.tagName).toBe("BDI");
    expect(heading.firstElementChild?.textContent).toBe("Technical");
    expect(screen.getByRole("link", { name: "Court Details" })).toBeTruthy();
    expect(
      [...document.querySelectorAll("dt")].map((term) => `${term.textContent} ${term.nextElementSibling?.textContent}`),
    ).toEqual(["Current Stake 1 PNK", "Coherence Reward 0.005 ETH"]);
    expect(container.querySelector("dl")?.querySelectorAll("dt")).toHaveLength(2);
    expect([...document.querySelectorAll("dt")].map((term) => term.nextElementSibling?.tagName)).toEqual(["DD", "DD"]);
  });

  it("shows a Skeleton for a name still loading, the note under the name, and no buttons' place without buttons", () => {
    const { container } = render(<CourtCard name={undefined} nameNote={<p>could not load</p>} figures={FIGURES} />);
    expect(screen.queryByRole("heading")).toBeNull();
    const bars = container.querySelectorAll(".animate-pulse");
    expect(bars).toHaveLength(1);
    expect([...(bars[0]?.classList ?? [])]).toEqual(expect.arrayContaining(["h-7", "w-48", "max-w-full"]));
    expect(screen.getByText("could not load")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
