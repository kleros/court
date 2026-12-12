import { render, screen, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { setViewportWidth } from "../../test/viewport.ts";
import { SiteHeader } from "./SiteHeader.tsx";

const control = (name: string) => (
  <a href="/x" aria-label={name}>
    {name}
  </a>
);

function focusOrder() {
  render(
    <SiteHeader
      logo={control("Kleros Court home")}
      nav={<nav aria-label="Main">{control("Courts")}</nav>}
      chain={control("Chain")}
      account={control("Account")}
      mail={control("Notification settings")}
      theme={control("Switch to dark mode")}
      menu={control("Open menu")}
    />,
  );
  return within(screen.getByRole("banner"))
    .getAllByRole("link")
    .map((link) => link.getAttribute("aria-label"));
}

describe("the header", () => {
  it("from 640 px keeps the tray's order: chain, account, the notification-settings place, theme, menu", () => {
    expect(focusOrder()).toEqual([
      "Kleros Court home",
      "Courts",
      "Chain",
      "Account",
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
    ]);
  });

  it("below 640 px puts the icons before the plates, as drawn: the icons share the logo's row", () => {
    setViewportWidth(375);
    expect(focusOrder()).toEqual([
      "Kleros Court home",
      "Courts",
      "Notification settings",
      "Switch to dark mode",
      "Open menu",
      "Chain",
      "Account",
    ]);
  });

  it("picks the order with Tailwind's sm query, 40rem, so it follows the CSS layout at any default font size", () => {
    const asked = vi.spyOn(window, "matchMedia");
    focusOrder();
    const queries = new Set(asked.mock.calls.map(([query]) => query));
    asked.mockRestore();
    expect(queries).toEqual(new Set(["(min-width: 40rem)"]));
  });

  it("has that order in its first paint, before any effect could change it", () => {
    setViewportWidth(375);
    const firstPaint: (string | null)[][] = [];
    // A layout effect runs after the first commit, before React runs any effect that could re-render the header.
    function Probe() {
      useLayoutEffect(() => {
        firstPaint.push([...document.querySelectorAll("header a")].map((link) => link.getAttribute("aria-label")));
      }, []);
      return control("Switch to dark mode");
    }
    render(
      <SiteHeader
        logo={control("Kleros Court home")}
        nav={null}
        chain={control("Chain")}
        account={control("Account")}
        theme={<Probe />}
        menu={control("Open menu")}
      />,
    );
    expect(firstPaint).toEqual([["Kleros Court home", "Switch to dark mode", "Open menu", "Chain", "Account"]]);
  });
});
