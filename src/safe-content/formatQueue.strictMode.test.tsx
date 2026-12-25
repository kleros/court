import { render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMarkdownWorker, markdownWorkers } from "../test/safe-content/markdownWorker.ts";
import { SafeMarkdown } from "./SafeMarkdown.tsx";

// Its own file: the document's one format queue is made once per test file, so no earlier test has started its worker.

const props = { onNavigate: vi.fn(), LeavingLink: () => null, onError: vi.fn() };

beforeEach(() => {
  installMarkdownWorker();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the format queue under StrictMode", () => {
  it("posts each of 20 texts once per mount and starts one worker per mount when the views mount and unmount", async () => {
    const texts = Array.from({ length: 20 }, (_, index) => `text ${String(index)}`);
    const views = render(
      <StrictMode>
        {texts.map((text) => (
          <SafeMarkdown key={text} text={text} {...props} />
        ))}
      </StrictMode>,
    );
    views.unmount();
    await Promise.resolve();
    const posted = markdownWorkers().flatMap((worker) => worker.texts);
    expect(posted).toEqual([...texts, ...texts]);
    expect(markdownWorkers()).toHaveLength(2);
    expect(markdownWorkers().every((worker) => worker.terminated)).toBe(true);
  });
});
