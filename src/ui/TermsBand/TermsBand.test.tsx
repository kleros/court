import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TermsBand } from "./TermsBand.tsx";

const FACES = [
  { label: "Min Stake", value: "1" },
  { label: "Stake per vote", value: "2" },
  { label: "Votes", value: "Public" },
  { label: "Reward per coherent vote", value: "3" },
];

const terms = () =>
  [...document.querySelectorAll("dt")].map((term) => `${term.textContent} ${term.nextElementSibling?.textContent}`);

describe("the terms band", () => {
  it("lists each term as a label over its value, in order", () => {
    render(<TermsBand faces={FACES} />);
    expect(terms()).toEqual(["Min Stake 1", "Stake per vote 2", "Votes Public", "Reward per coherent vote 3"]);
  });

  it("adds Part of last, each name isolated, a slash between them, and a Skeleton for one still loading", () => {
    render(
      <TermsBand
        faces={FACES}
        partOf={[
          { id: "0", name: "General Court" },
          { id: "1", name: "\u202EBlockchain" },
          { id: "4", name: undefined },
        ]}
      />,
    );
    expect(terms().at(-1)).toBe("Part of General Court / \u202EBlockchain / ");
    expect([...document.querySelectorAll("bdi")].map((name) => name.textContent)).toEqual([
      "General Court",
      "\u202EBlockchain",
    ]);
    expect(screen.getByText("Part of").nextElementSibling?.querySelector(".animate-pulse")).not.toBeNull();
  });

  it("puts Part of before the reward below 1280 px, so it stands beside Votes, and stands in one row from there", () => {
    render(<TermsBand faces={FACES} partOf={[{ id: "0", name: "General Court" }]} />);
    const order = [...document.querySelectorAll("dl > div")].map((face) =>
      [...face.classList].find((name) => name.startsWith("max-xl:order-")),
    );
    expect(order).toEqual(["max-xl:order-1", "max-xl:order-2", "max-xl:order-3", "max-xl:order-5", "max-xl:order-4"]);
    expect(document.querySelector("dl")?.classList.contains("xl:grid-flow-col")).toBe(true);
    expect(document.querySelector("dl")?.className).not.toMatch(/(?:^|\s)lg:/);
  });

  it("stands the four terms of a court without Part of in one row from 900 px", () => {
    render(<TermsBand faces={FACES} />);
    expect(document.querySelector("dl")?.classList.contains("lg:grid-flow-col")).toBe(true);
    expect(document.querySelector("dl")?.className).not.toMatch(/(?:^|\s)xl:/);
  });

  it("puts every label on one shared row and every value on the next", () => {
    render(<TermsBand faces={FACES} partOf={[{ id: "0", name: "General Court" }]} />);
    const faces = document.querySelectorAll("dl > div");
    expect(faces).toHaveLength(5);
    for (const face of faces) {
      expect(face.classList).toContain("grid-rows-subgrid");
      expect(face.classList).toContain("row-span-2");
      expect(face.querySelector("dt")?.classList).toContain("self-end");
      expect(face.querySelector("dd")?.classList).toContain("self-start");
    }
  });
});
