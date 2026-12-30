import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageHead } from "./PageHead.tsx";

describe("the page head", () => {
  it("draws the title, the chain, the description, the actions, the row under the title and the lower part", () => {
    render(
      <PageHead
        title="Join a Court"
        chain="Gnosis Chain"
        actions={<span>Act</span>}
        below={<p>Field</p>}
        lower={<p>Lower</p>}
      >
        <p>Description</p>
      </PageHead>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Join a Court" })).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text.indexOf("Gnosis Chain")).toBeLessThan(text.indexOf("Description"));
    expect(text.indexOf("Act")).toBeLessThan(text.indexOf("Field"));
    expect(text.indexOf("Field")).toBeLessThan(text.indexOf("Lower"));
  });

  it("moves the actions under the title on a tablet when both do not fit on one line", () => {
    render(<PageHead title="My Dashboard" actions={<span>Act</span>} />);
    expect(screen.getByText("Act").parentElement?.parentElement?.classList).toContain("sm:max-lg:flex-wrap");
  });

  it("draws only the title and the chain when given nothing else", () => {
    render(<PageHead title="Courts" chain="Ethereum Mainnet" />);
    expect(document.body.textContent).toBe("CourtsEthereum Mainnet");
  });

  it("on a phone, when compact, hides the description and puts the actions on the chain's line", () => {
    render(
      <PageHead
        title="Join a Court"
        chain="Gnosis Chain"
        actions={<span>Back</span>}
        below={<p>Field</p>}
        compactOnPhone
      >
        <p>Description</p>
      </PageHead>,
    );
    const description = screen.getByText("Description").parentElement;
    expect(description?.className.split(" ")).toEqual(["contents", "max-sm:hidden"]);
    const title = screen.getByRole("heading", { level: 1 });
    expect(title.classList).toContain("max-sm:basis-full");
    expect(title.parentElement?.classList).toContain("max-sm:contents");
    expect(title.parentElement?.parentElement?.classList).toContain("max-sm:flex-wrap");
  });

  it("keeps the description and the stacked phone head otherwise", () => {
    render(
      <PageHead title="Courts" chain="Ethereum Mainnet" actions={<span>Act</span>}>
        <p>Description</p>
      </PageHead>,
    );
    expect(screen.getByText("Description").parentElement?.className).toBe("contents");
    expect(screen.getByRole("heading", { level: 1 }).parentElement?.parentElement?.classList).toContain("flex-col");
  });
});
