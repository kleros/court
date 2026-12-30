import { render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { attributesOf, namesOf } from "../../test/ui/attributes.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";
import { RefuseRow } from "./RefuseRow.tsx";

const NOTE = "What refusing means.";
const refuse = () => screen.getByRole("button", { name: "Refuse to Arbitrate / Invalid, answer 0" });
const mark = () => screen.getByRole("button", { name: "About Refuse to Arbitrate" });

describe("the court's own answer", () => {
  it("is named by its words and its number 0, which no attribute holds, and has its mark", async () => {
    const onPress = vi.fn();
    render(<RefuseRow note={NOTE} onPress={onPress} />);
    expect(attributesOf(refuse()).filter((value) => /refuse|invalid|arbitrate|answer 0/i.test(value))).toEqual([]);
    expect(namesOf(refuse())).toEqual(["Answer"]);
    const [number, scales, words] = refuse().querySelectorAll("[aria-hidden='true']");
    expect([number?.textContent, scales?.tagName, words?.textContent]).toEqual([
      "0",
      "svg",
      "Refuse to Arbitrate / Invalid",
    ]);
    await userEvent.click(refuse());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("has the scales and a purple edge", () => {
    render(<RefuseRow note={NOTE} onPress={vi.fn()} />);
    const { container } = render(<StrokeIcon name="scales" />);
    expect(refuse().querySelector("svg")?.innerHTML).toBe(container.querySelector("svg")?.innerHTML);
    const { classList } = refuse().parentElement as HTMLElement;
    expect(["border-2", "border-klerosUIComponentsSecondaryPurple"].every((name) => classList.contains(name))).toBe(
      true,
    );
  });

  it.each<[string, (user: UserEvent) => Promise<void>]>([
    ["a click", (user) => user.click(mark())],
    ["a tap", (user) => user.pointer({ target: mark(), keys: "[TouchA]" })],
    ["Enter", (user) => user.keyboard("{Enter}")],
    ["Space", (user) => user.keyboard(" ")],
  ])("is explained under its row by %s while it is off", async (_name, press) => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const { container } = render(<RefuseRow note={NOTE} isDisabled onPress={onPress} />);
    await user.click(refuse());
    expect(onPress).not.toHaveBeenCalled();
    expect(screen.queryByText(NOTE)).toBeNull();
    // The keyboard reaches the mark, past the answer that is off.
    await user.tab();
    expect(document.activeElement).toBe(mark());
    await press(user);
    const row = refuse().parentElement;
    expect(row?.contains(mark())).toBe(true);
    expect(row?.nextElementSibling).toBe(screen.getByText(NOTE));
    expect(container.textContent).toContain(NOTE);
    expect(onPress).not.toHaveBeenCalled();
  });
});
