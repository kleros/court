import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RootErrorBoundary } from "./RootErrorBoundary.tsx";

const reports = vi.hoisted(() => ({ render: vi.fn() }));

vi.mock("./sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sentry.ts")>()),
  reportRenderError: reports.render,
}));

function Crashing(): never {
  throw new Error("SENTINEL-render-failure");
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  reports.render.mockReset();
});

describe("the root boundary", () => {
  it("shows the crash screen for an error nothing below caught, reports it once with React's error info, never its text", () => {
    render(
      <RootErrorBoundary>
        <Crashing />
      </RootErrorBoundary>,
    );
    expect(screen.getByRole("alert").textContent).toContain("Something went wrong");
    expect(screen.getByText("Kleros Court stopped working on this page. Reload it to try again.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Kleros Court" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("SENTINEL");
    expect(reports.render).toHaveBeenCalledTimes(1);
    expect(Object.keys(reports.render.mock.calls[0]?.[1] as object)).toContain("componentStack");
  });

  it("reloads the page only when Reload is pressed", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    render(
      <RootErrorBoundary>
        <Crashing />
      </RootErrorBoundary>,
    );
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("renders its children while they work", () => {
    render(
      <RootErrorBoundary>
        <p>App</p>
      </RootErrorBoundary>,
    );
    expect(screen.getByText("App")).toBeTruthy();
  });
});
