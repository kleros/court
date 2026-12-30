import { render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMarkdownWorker, markdownWorkers } from "../../test/safe-content/markdownWorker.ts";
import { PolicySection } from "./PolicySection.tsx";

// Its own file: the document's one format queue is made once per test file, so no earlier test has started its worker.

const links = { onNavigate: vi.fn(), LeavingLink: () => null, onError: vi.fn() };

beforeEach(() => {
  installMarkdownWorker();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the policy section's formatter", () => {
  it("starts once when the section shows its loading rows, StrictMode's second mount included, and gets the texts after", () => {
    const loading = render(
      <StrictMode>
        <PolicySection icon="document" title="Court Policy" {...links}>
          <p>Loading rows</p>
        </PolicySection>
      </StrictMode>,
    );
    expect(markdownWorkers()).toHaveLength(1);
    expect(markdownWorkers()[0]?.texts).toEqual([]);
    loading.unmount();
    render(
      <PolicySection icon="document" title="Court Policy" texts={[{ id: "description", text: "Text." }]} {...links} />,
    );
    expect(markdownWorkers()).toHaveLength(1);
    expect(markdownWorkers()[0]?.terminated).toBe(false);
    expect(markdownWorkers()[0]?.texts).toEqual(["Text."]);
  });
});
