import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { nextFrame } from "../../test/shell/framedRoutes.tsx";
import { ChainMenu } from "./ChainMenu.tsx";

const ITEMS = [
  { chainId: 1, label: "Mainnet" },
  { chainId: 100, label: "Gnosis Chain" },
];

describe("the chain menu", () => {
  it("opens from the keyboard, moves with the arrows and picks with Enter", async () => {
    const onSelect = vi.fn();
    render(<ChainMenu label="Chiado" items={ITEMS} isPending={false} onSelect={onSelect} />);
    const user = userEvent.setup();
    const plate = screen.getByRole("button", { name: "Chiado" });
    expect(plate.textContent).toBe("Chiado");
    await user.tab();
    expect(document.activeElement).toBe(plate);
    await user.keyboard("{Enter}");
    expect(plate.getAttribute("aria-expanded")).toBe("true");
    expect(plate.classList.contains("group")).toBe(true);
    expect(plate.classList.contains("aria-expanded:border-klerosUIComponentsPrimaryBlue")).toBe(true);
    expect(plate.querySelector("svg")?.classList.contains("group-aria-expanded:rotate-180")).toBe(true);
    await nextFrame();
    expect(document.activeElement?.textContent).toBe("Mainnet");
    // react-aria's MenuTrigger names the menu by its trigger, so the menu carries the plate's chain name and no name
    // of its own.
    const menu = screen.getByRole("menu", { name: "Chiado" });
    expect(menu.getAttribute("aria-labelledby")).toBe(plate.id);
    expect(menu.hasAttribute("aria-label")).toBe(false);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Gnosis Chain");
    await user.keyboard("{Enter}");
    expect(onSelect.mock.calls).toEqual([[100]]);
    expect(screen.queryByRole("menu")).toBeNull();
    await nextFrame();
    expect(document.activeElement).toBe(plate);
  });

  it("is not pressable while a switch waits, which the plate shows", async () => {
    render(<ChainMenu label="Mainnet" items={ITEMS} isPending onSelect={() => undefined} />);
    const plate = screen.getByRole("button", { name: /^Mainnet/ });
    expect(plate.getAttribute("data-pending")).toBe("true");
    await userEvent.setup().click(plate);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("is not pressable while disabled with no switch waiting, with the plain cursor", async () => {
    render(<ChainMenu label="Mainnet" items={ITEMS} isPending={false} isDisabled onSelect={() => undefined} />);
    const plate = screen.getByRole("button", { name: "Mainnet" });
    expect(plate.hasAttribute("disabled")).toBe(true);
    expect(plate.hasAttribute("data-pending")).toBe(false);
    expect(plate.classList.contains("cursor-default")).toBe(true);
    expect(plate.classList.contains("cursor-pointer")).toBe(false);
    expect(plate.classList.contains("cursor-progress")).toBe(false);
    await userEvent.setup().click(plate);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("names the plate by the chain it shows, with no name of its own", () => {
    render(<ChainMenu label="Gnosis Chain" items={ITEMS} isPending={false} onSelect={() => undefined} />);
    const plate = screen.getByRole("button", { name: "Gnosis Chain" });
    expect(plate.hasAttribute("aria-label")).toBe(false);
    expect(plate.textContent).toBe("Gnosis Chain");
  });

  it("shows the progress cursor while a switch waits, disabled or not", () => {
    for (const isDisabled of [false, true]) {
      const { unmount } = render(
        <ChainMenu label="Mainnet" items={ITEMS} isPending isDisabled={isDisabled} onSelect={() => undefined} />,
      );
      const plate = screen.getByRole("button", { name: /^Mainnet/ });
      expect(plate.classList.contains("cursor-progress")).toBe(true);
      expect(plate.classList.contains("cursor-pointer")).toBe(false);
      expect(plate.classList.contains("cursor-default")).toBe(false);
      unmount();
    }
  });

  for (const [how, close] of [
    ["Escape", (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
    [
      "a press outside it",
      (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByText("Outside the menu")),
    ],
  ] as const) {
    it(`opens from the keyboard, then closes on ${how} with no chain picked and focus back on the plate`, async () => {
      const onSelect = vi.fn();
      render(
        <>
          <ChainMenu label="Chiado" items={ITEMS} isPending={false} onSelect={onSelect} />
          <p>Outside the menu</p>
        </>,
      );
      const user = userEvent.setup();
      const plate = screen.getByRole("button", { name: "Chiado" });
      plate.focus();
      await user.keyboard("{Enter}");
      expect(screen.getByRole("menu")).toBeTruthy();
      expect(plate.getAttribute("aria-expanded")).toBe("true");
      await close(user);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(plate.getAttribute("aria-expanded")).toBe("false");
      expect(onSelect).not.toHaveBeenCalled();
      await nextFrame();
      expect(document.activeElement).toBe(plate);
    });
  }
});
