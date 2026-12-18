import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { nextFrame } from "../../test/shell/framedRoutes.tsx";
import { HeaderPopover } from "./HeaderPopover.tsx";

function Header() {
  return (
    <>
      <HeaderPopover
        trigger={{ variant: "plate", label: "Account", children: "0x0000…11cE" }}
        title="Account"
        placement="end"
        width="w-70"
      >
        <p>Account rows</p>
      </HeaderPopover>
      <p>Outside the popover</p>
    </>
  );
}

const trigger = () => screen.getByRole("button", { name: "Account", hidden: true });

describe("a header popover", () => {
  for (const [how, close] of [
    ["Escape", (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
    [
      "a press outside it",
      (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByText("Outside the popover")),
    ],
    ["a second press of its trigger", (user: ReturnType<typeof userEvent.setup>) => user.click(trigger())],
  ] as const) {
    it(`opens on a press, then closes on ${how} with focus back on its trigger`, async () => {
      render(<Header />);
      const user = userEvent.setup();
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
      await user.click(trigger());
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
      expect(trigger().classList.contains("aria-expanded:border-klerosUIComponentsPrimaryBlue")).toBe(true);
      expect(screen.getByRole("dialog", { name: "Account" }).textContent).toContain("Account rows");
      await close(user);
      expect(screen.queryByRole("dialog", { name: "Account" })).toBeNull();
      expect(trigger().getAttribute("aria-expanded")).toBe("false");
      await nextFrame();
      expect(document.activeElement).toBe(trigger());
    });
  }

  it("marks an open icon trigger by its fill, not by the plate's edge", async () => {
    render(
      <HeaderPopover
        trigger={{ variant: "icon", label: "Open menu", children: "x" }}
        label="Menu"
        placement="end"
        width="grid"
      >
        <p>Menu links</p>
      </HeaderPopover>,
    );
    const icon = screen.getByRole("button", { name: "Open menu" });
    await userEvent.setup().click(icon);
    expect(icon.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Menu" }).textContent).toContain("Menu links");
    expect(icon.classList.contains("aria-expanded:bg-klerosUIComponentsWhiteBackground/50")).toBe(true);
    expect(icon.classList.contains("aria-expanded:border-klerosUIComponentsPrimaryBlue")).toBe(false);
  });
});
