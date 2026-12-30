import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { PolicySection } from "./PolicySection.tsx";

const links = { onNavigate: vi.fn(), LeavingLink: () => null, onError: vi.fn() };

beforeEach(() => {
  installMarkdownWorker();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the policy section", () => {
  it("is a region named by its bar, with its texts formatted in order", async () => {
    render(
      <PolicySection
        icon="document"
        title="Court Policy"
        texts={[
          { id: "description", text: "**First** text." },
          { id: "summary", text: "Second text." },
        ]}
        {...links}
      />,
    );
    const section = screen.getByRole("region", { name: "Court Policy" });
    expect(within(section).getByRole("heading", { level: 2, name: "Court Policy" })).toBeTruthy();
    await waitFor(() => expect(within(section).getByText("First").tagName).toBe("STRONG"));
    expect(section.textContent).toMatch(/First text\.Second text\./);
  });

  it("shows its children in place of the texts", () => {
    render(
      <PolicySection icon="skills" title="Required Skills" texts={[{ id: "skills", text: "Hidden." }]} {...links}>
        <p>Loading rows</p>
      </PolicySection>,
    );
    expect(screen.getByText("Loading rows")).toBeTruthy();
    expect(screen.queryByText("Hidden.")).toBeNull();
  });
});
