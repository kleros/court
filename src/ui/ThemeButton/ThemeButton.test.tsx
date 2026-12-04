import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ThemeButton } from "./ThemeButton.tsx";

describe("ThemeButton", () => {
  it("in light mode is named Switch to dark mode, in its title too, and shows the moon", () => {
    render(<ThemeButton theme="light" onToggle={() => undefined} />);
    const button = screen.getByRole("button", { name: "Switch to dark mode" });
    expect(button.getAttribute("title")).toBe("Switch to dark mode");
    const icon = button.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.querySelectorAll("path")).toHaveLength(1);
    expect(icon?.querySelector("circle")).toBeNull();
  });

  it("in dark mode is named Switch to light mode, in its title too, and shows the sun", () => {
    render(<ThemeButton theme="dark" onToggle={() => undefined} />);
    const button = screen.getByRole("button", { name: "Switch to light mode" });
    expect(button.getAttribute("title")).toBe("Switch to light mode");
    expect(button.querySelector("svg circle")).not.toBeNull();
  });

  it("takes the drawn icon look through className: 40 px, no fill and no padding, a half-white plate on hover and the library's press shrink that both ease, the ink focus ring", () => {
    render(<ThemeButton theme="light" onToggle={() => undefined} />);
    const classes = screen.getByRole("button", { name: "Switch to dark mode" }).className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining([
        "size-10",
        "bg-transparent",
        "p-0",
        "hover:bg-klerosUIComponentsWhiteBackground/50",
        // Tailwind's default transition list holds the colours and the scale, so the hover fill and the stock press
        // both ease, at the library Button's own duration and curve.
        "motion-safe:transition",
        "duration-(--klerosUIComponentsTransitionSpeed)",
        "ease-ease",
        // The library Button's stock press feedback, not overridden.
        "pressed:scale-95",
        "data-focus-visible:outline-klerosUIComponentsPrimaryText",
        "data-focus-visible:outline-2",
        "data-focus-visible:outline-offset-2",
      ]),
    );
    // The library Button's own fill, hover, size and padding are replaced, not stacked under them.
    for (const stock of [
      "bg-klerosUIComponentsPrimaryBlue",
      "hover:bg-klerosUIComponentsSecondaryBlue",
      "size-fit",
      "px-8",
    ])
      expect(classes).not.toContain(stock);
    expect(classes.filter((name) => name.includes("scale") && name !== "pressed:scale-95")).toEqual([]);
    // A colours-only list would leave the press shrink to snap.
    expect(classes).not.toContain("motion-safe:transition-colors");
  });

  it("marks keyboard focus with data-focus-visible, the attribute its focus ring keys on", async () => {
    render(<ThemeButton theme="light" onToggle={() => undefined} />);
    await userEvent.tab();
    const button = screen.getByRole("button", { name: "Switch to dark mode" });
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("data-focus-visible")).toBe(true);
  });

  it("calls onToggle once per press", async () => {
    const onToggle = vi.fn();
    render(<ThemeButton theme="light" onToggle={onToggle} />);
    await userEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
