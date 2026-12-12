import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CourtCard } from "./CourtCard.tsx";

const FIGURES = [
  { label: "Current Stake", value: "1 PNK" },
  { label: "Coherence Reward", value: "0.005 ETH" },
] as const;

describe("the court card", () => {
  it("names the court in a heading, with its details link and its two figures", () => {
    render(<CourtCard name="Technical" details={<a href="/x">Court Details</a>} figures={FIGURES} />);
    expect(screen.getByRole("heading", { level: 2, name: "Technical" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Court Details" })).toBeTruthy();
    expect(
      [...document.querySelectorAll("dt")].map((term) => `${term.textContent} ${term.nextElementSibling?.textContent}`),
    ).toEqual(["Current Stake 1 PNK", "Coherence Reward 0.005 ETH"]);
  });

  it("shows a Skeleton for a name still loading, the note under the name, and no buttons' place without buttons", () => {
    const { container } = render(<CourtCard name={undefined} nameNote={<p>could not load</p>} figures={FIGURES} />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
    expect(screen.getByText("could not load")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
