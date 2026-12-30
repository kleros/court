import { Inline } from "@kleros/ui-components-library/kit";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { isBusy } from "../../test/ui/loadingButtons.ts";
import { FailedFigure, type FailedFigureProps } from "./FailedFigure.tsx";

function draw(onRetry = vi.fn(), title: FailedFigureProps["title"] = "PNK balance not loaded") {
  const { container } = render(
    <FailedFigure
      text="PNK not loaded"
      title={title}
      retryLabel="Retry PNK balance"
      onRetry={onRetry}
      className="text-base"
    />,
  );
  return { root: container.firstElementChild as HTMLElement, onRetry };
}

/** The classes the kit's Inline gives a row with the given gap and extra classes. */
function inlineClasses(gap: 1 | 2, className: string) {
  const { container, unmount } = render(<Inline gap={gap} className={className} />);
  const classes = (container.firstElementChild as HTMLElement).className;
  unmount();
  return classes;
}

/** `parent`'s own child nodes are exactly `expected`, in order: each element the same node, each text node its text. */
function expectChildren(parent: Element, expected: readonly (Element | string)[]) {
  const children = [...parent.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? node.textContent : node));
  expect(children).toHaveLength(expected.length);
  children.forEach((child, index) => {
    expect(child).toBe(expected[index]);
  });
}

describe("a failed figure", () => {
  it("announces the read's title in one alert and shows its words after the alert icon, hidden from assistive tech", () => {
    const { root } = draw();
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["PNK balance not loaded"]);
    expect(screen.getByRole("alert").classList).toContain("sr-only");
    const words = screen.getByText("PNK not loaded");
    expect(words.closest("[aria-hidden='true']")).not.toBeNull();
    const icon = words.querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("text-klerosUIComponentsError");
    expect(root.textContent).not.toMatch(/\b0\b/);
  });

  it("announces each read's title in its own alert, in order, before the words and Retry, when one figure stands for several reads", () => {
    const { root } = draw(vi.fn(), ["PNK balance not loaded", "ETH balance not loaded"]);
    expect(
      screen.getAllByRole("alert").map((alert) => [alert.textContent, alert.classList.contains("sr-only")]),
    ).toEqual([
      ["PNK balance not loaded", true],
      ["ETH balance not loaded", true],
    ]);
    expect(screen.getAllByText("PNK not loaded")).toHaveLength(1);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expectChildren(root, [
      ...screen.getAllByRole("alert"),
      screen.getByText("PNK not loaded"),
      screen.getByRole("button", { name: "Retry PNK balance" }),
    ]);
  });

  it("keeps its short words from assistive tech also when another figure announces the read's failure", () => {
    draw(vi.fn(), []);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("PNK not loaded").getAttribute("aria-hidden")).toBe("true");
  });

  it("lays out its parts with the kit's Inline, each its direct child: the words and Retry 2 apart, the alert icon and the words 1 apart", () => {
    const { root } = draw();
    expect(root.tagName).toBe("DIV");
    expect(root.className).toBe(inlineClasses(2, "text-base"));
    const words = screen.getByText("PNK not loaded");
    expect(words.tagName).toBe("DIV");
    expect(words.className).toBe(inlineClasses(1, "font-semibold whitespace-nowrap"));
    expect(words.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelectorAll(".inline-flex")).toHaveLength(0);
    expectChildren(root, [screen.getByRole("alert"), words, screen.getByRole("button", { name: "Retry PNK balance" })]);
    expectChildren(words, [words.querySelector("svg") as SVGSVGElement, "PNK not loaded"]);
  });

  it("takes the figure's own size from its classes", () => {
    const { root } = draw();
    expect(root.classList).toContain("text-base");
  });

  it("has one Retry, named by the read, with the native tooltip Retry and the circular arrow, that reads it again", () => {
    const { onRetry } = draw();
    const retry = screen.getByRole("button", { name: "Retry PNK balance" });
    expect(screen.getAllByRole("button")).toEqual([retry]);
    expect(retry.getAttribute("title")).toBe("Retry");
    expect(retry.querySelector("path")?.getAttribute("d")).toBe("M19.5 12a7.5 7.5 0 1 1-2.2-5.3M18 2.5V7h-4.5");
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("reads again from the keyboard: Tab reaches Retry and Enter presses it", async () => {
    const { onRetry } = draw();
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry PNK balance" }));
    await user.keyboard("{Enter}");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows Retry busy and still pressable while its read runs", async () => {
    const onRetry = vi.fn();
    render(
      <FailedFigure
        text="PNK not loaded"
        title="PNK balance not loaded"
        retryLabel="Retry PNK balance"
        onRetry={onRetry}
        retrying
      />,
    );
    const retry = screen.getByRole("button", { name: "Retry PNK balance" });
    expect(isBusy(retry)).toBe(true);
    expect(retry.hasAttribute("disabled")).toBe(false);
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(retry);
    await user.keyboard("{Enter}");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
