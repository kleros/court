import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { CollapseCard } from "./CollapseCard.tsx";

const mounted = vi.fn();

function Body() {
  useEffect(() => {
    mounted();
  }, []);
  return <p>The list</p>;
}

function Owner({ onOpenChange }: { readonly onOpenChange?: (open: boolean) => void }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <CollapseCard
      icon={<svg />}
      title="Evidence (8)"
      isOpen={isOpen}
      onOpenChange={(open) => {
        onOpenChange?.(open);
        setOpen(open);
      }}
    >
      <Body />
    </CollapseCard>
  );
}

const control = () =>
  within(screen.getByRole("heading", { level: 2, name: "Evidence (8)" })).getByRole("button", { name: "Evidence (8)" });

describe("the collapse card", () => {
  it("is an h2 with a button; the closed body is not mounted, and leaves again when it closes", async () => {
    const user = userEvent.setup();
    render(<Owner />);
    expect(control().getAttribute("aria-expanded")).toBe("false");
    expect(control().hasAttribute("aria-controls")).toBe(false);
    expect(mounted).not.toHaveBeenCalled();

    await user.click(control());
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(control().getAttribute("aria-expanded")).toBe("true");
    const body = document.getElementById(control().getAttribute("aria-controls") ?? "");
    expect(body?.textContent).toBe("The list");

    await user.click(control());
    expect(screen.queryByText("The list")).toBeNull();
    expect(control().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens and closes with the keyboard, keeping the focus, and tells its owner each time", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Owner onOpenChange={onOpenChange} />);
    await user.tab();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
    expect(document.activeElement).toBe(control());
  });

  it("only its owner changes the state: a press the owner ignores opens nothing", async () => {
    const onOpenChange = vi.fn();
    render(
      <CollapseCard icon={<svg />} title="Evidence (8)" isOpen={false} onOpenChange={onOpenChange}>
        <p>The list</p>
      </CollapseCard>,
    );
    await userEvent.click(control());
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByText("The list")).toBeNull();
  });
});
