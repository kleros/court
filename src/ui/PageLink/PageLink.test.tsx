import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OUTLINED_LINK } from "../../safe-content/index.ts";
import { PageLink, type PageLinkComponentProps } from "./PageLink.tsx";

function Anchor({ to, ...props }: PageLinkComponentProps) {
  return <a href={to} {...props} />;
}

describe("the page link", () => {
  it("is the router link it is given, to its path, named by its words", () => {
    render(
      <PageLink to="/1/courts/join?court=4" linkAs={Anchor} variant="card">
        Court Details
      </PageLink>,
    );
    expect(screen.getByRole("link", { name: "Court Details" }).getAttribute("href")).toBe("/1/courts/join?court=4");
  });

  it("draws the way back with a decorative chevron and a 40 px target", () => {
    render(
      <PageLink to="/1/courts" linkAs={Anchor} variant="back">
        Back to Courts
      </PageLink>,
    );
    const back = screen.getByRole("link", { name: "Back to Courts" });
    expect(back.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(back.className).toContain("min-h-10");
  });

  it("draws an outlined link as the outlined links in creator text, its icon decorative", () => {
    render(
      <PageLink to="/1/courts/join?court=4" linkAs={Anchor} variant="outlined" icon="document">
        Policies
      </PageLink>,
    );
    const link = screen.getByRole("link", { name: "Policies" });
    expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(link.className.split(" ")).toEqual(expect.arrayContaining(OUTLINED_LINK.split(" ")));
  });
});
