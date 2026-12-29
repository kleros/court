import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { answerOptions, type AnswerInput } from "../../../core/index.ts";
import { AnswerInputs } from "./AnswerInputs.tsx";

// The library asks once per document whether it runs on an iPhone or iPad, so this device has a file of its own. There
// the parts of a day are text boxes, not number spinners.

beforeAll(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("iPad");
});
afterAll(() => {
  vi.restoreAllMocks();
});

it("a day is given by Enter in the field, which has the focus back when the day is refused", async () => {
  const user = userEvent.setup();
  const given: AnswerInput[] = [];
  render(
    <AnswerInputs
      answers={{
        options: answerOptions({ type: "datetime" }, { reality: false }),
        lookAlikes: { every: false, rulings: [], positions: [] },
        numbers: "dec",
      }}
      numberOfChoices={2n ** 256n - 1n}
      isDisabled={false}
      onAnswer={(answer) => given.push(answer)}
      onNumbersChange={vi.fn()}
      isFormatDisabled={false}
    />,
  );
  expect(screen.queryAllByRole("spinbutton")).toEqual([]);
  const [first, ...others] = screen.getAllByRole("textbox");
  expect(others).toHaveLength(2);
  await user.click(first as Element);
  await user.keyboard("11191969{Enter}");
  expect(given).toEqual([]);
  expect(screen.getByRole("alert").textContent).toBe("Choose 1 January 1970 or a later day.");
  expect(document.activeElement).toBe(first);
  await user.keyboard("11192026{Enter}");
  expect(given).toEqual([{ kind: "date", year: 2026, month: 11, day: 19 }]);
});
