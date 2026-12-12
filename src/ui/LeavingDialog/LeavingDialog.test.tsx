import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LeavingDialog } from "./LeavingDialog.tsx";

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
      <LeavingDialog
        href="https://site.invalid/a?b"
        warning={warning}
        isOpen
        onCancel={() => undefined}
        onContinue={() => undefined}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "You are leaving Kleros Court" });
    expect(within(dialog).getByRole("heading", { level: 2, name: "You are leaving Kleros Court" })).toBeTruthy();
    expect(within(dialog).getByText(reason)).toBeTruthy();
    expect(dialog.textContent).toContain("https://site.invalid/a?b");
  });

  it("reports Cancel and Continue, Cancel first in the focus order", () => {
    const onCancel = vi.fn();
    const onContinue = vi.fn();
    render(
      <LeavingDialog href="https://site.invalid/" warning="site" isOpen onCancel={onCancel} onContinue={onContinue} />,
    );
    const [first, second] = within(screen.getByRole("dialog")).getAllByRole("button");
    expect([first?.textContent, second?.textContent]).toEqual(["Cancel", "Continue"]);
    fireEvent.click(first as HTMLElement);
    fireEvent.click(second as HTMLElement);
    expect([onCancel.mock.calls.length, onContinue.mock.calls.length]).toEqual([1, 1]);
  });
});
