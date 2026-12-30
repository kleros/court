import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LEAVING_LINKS } from "../../test/creatorLinks.ts";
import { LeavingDialog } from "./LeavingDialog.tsx";

/** A site the court does not run, from the shared link fixtures. */
const SITE = new URL(String(LEAVING_LINKS[0]));
/** An address on it with a path and a query, to show the whole address. */
const ADDRESS = new URL("/a?b", SITE).href;

describe("the leaving warning", () => {
  it.each([
    ["site", "This link opens a site that Kleros does not run. Check the address before you continue."],
    ["mail", "This link opens your email app to write to this address."],
    ["phone", "This link opens your phone app to call this number."],
    [
      "file-page",
      "This file opens as a web page. Anyone can upload files to this address, so it may not come from Kleros.",
    ],
    [
      "file-unchecked",
      "We could not check what kind of file this is. Anyone can upload files to this address, so it may not come from Kleros.",
    ],
  ] as const)("says why a %s link warns, under its title, with the whole address", (warning, reason) => {
    render(
      <LeavingDialog href={ADDRESS} warning={warning} isOpen onCancel={() => undefined} onContinue={() => undefined} />,
    );
    const dialog = screen.getByRole("dialog", { name: "You are leaving Kleros Court" });
    expect(within(dialog).getByRole("heading", { level: 2, name: "You are leaving Kleros Court" })).toBeTruthy();
    expect(within(dialog).getByText(reason)).toBeTruthy();
    expect(dialog.textContent).toContain(ADDRESS);
    const address = within(dialog).getByText(SITE.host).parentElement;
    expect(address?.classList.contains("break-all")).toBe(true);
    expect(address?.classList.contains("truncate")).toBe(false);
  });

  it("reports Cancel and Continue, Cancel first in the focus order", () => {
    const onCancel = vi.fn();
    const onContinue = vi.fn();
    render(
      <LeavingDialog
        href={new URL("/", SITE).href}
        warning="site"
        isOpen
        onCancel={onCancel}
        onContinue={onContinue}
      />,
    );
    const [first, second] = within(screen.getByRole("dialog")).getAllByRole("button");
    expect([first?.textContent, second?.textContent]).toEqual(["Cancel", "Continue"]);
    // Where large text leaves no room for both on one line, they go one under the other, neither wider than the dialog.
    expect(first?.parentElement?.classList).toContain("flex-wrap");
    for (const button of [first, second]) expect(button?.classList).toContain("max-w-full");
    fireEvent.click(first as HTMLElement);
    fireEvent.click(second as HTMLElement);
    expect([onCancel.mock.calls.length, onContinue.mock.calls.length]).toEqual([1, 1]);
  });
});
