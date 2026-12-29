import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { attributesOf } from "../../test/ui/attributes.ts";
import { AnswerButton } from "./AnswerButton.tsx";

const button = () => screen.getByRole("button");

describe("the button of an answer", () => {
  it("is named by its number and its words, and no attribute holds either", () => {
    render(
      <AnswerButton number={4821n} onPress={vi.fn()}>
        Pay the requester
      </AnswerButton>,
    );
    expect(screen.getByRole("button", { name: "Answer 4821, Pay the requester" })).toBe(button());
    expect(attributesOf(button()).filter((value) => /4821|pay|requester/i.test(value))).toEqual([]);
  });

  it("is as wide as its place", () => {
    render(
      <AnswerButton number={1n} onPress={vi.fn()}>
        Yes
      </AnswerButton>,
    );
    expect(button().classList.contains("w-full")).toBe(true);
  });

  it("is named by its words alone when it has no number", () => {
    render(
      <AnswerButton outlined onPress={vi.fn()}>
        None of the options
      </AnswerButton>,
    );
    expect(screen.getByRole("button", { name: "None of the options" }).textContent.trim()).toBe("None of the options");
  });

  it("shows a long number short, and says only a number it shows whole", () => {
    const numbers: readonly (readonly [bigint, string])[] = [
      [1n, "1"],
      [255n, "255"],
      [123_456_789n, "123456789"],
      [1_234_567_890n, "1234…7890"],
      [2n ** 256n - 1n, "1157…9935"],
    ];
    for (const [number, shown] of numbers) {
      const { unmount } = render(
        <AnswerButton number={number} onPress={vi.fn()}>
          Yes
        </AnswerButton>,
      );
      expect(button().querySelector("[aria-hidden='true']")?.textContent).toBe(shown);
      const name = shown.includes("…") ? "Yes" : `Answer ${shown}, Yes`;
      expect(screen.getByRole("button", { name })).toBe(button());
      unmount();
    }
  });

  it("gives its answer by mouse and key, and nothing while it is off", async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const answer = (isDisabled: boolean) => (
      <AnswerButton number={1n} isDisabled={isDisabled} onPress={onPress}>
        Yes
      </AnswerButton>
    );
    const { rerender } = render(answer(false));
    await user.click(button());
    await user.keyboard("{Enter}");
    expect(onPress).toHaveBeenCalledTimes(2);
    rerender(answer(true));
    await user.click(button());
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(button()).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Answer 1, Yes" })).toBe(button());
  });
});
