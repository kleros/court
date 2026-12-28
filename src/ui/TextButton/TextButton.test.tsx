import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { expect, it, vi } from "vitest";
import { TextButton } from "./TextButton.tsx";

it("is a button of its words that the keyboard presses and its ref focuses", async () => {
  const user = userEvent.setup();
  const onPress = vi.fn();
  const button = createRef<HTMLButtonElement>();
  render(
    <TextButton ref={button} onPress={onPress}>
      Scroll to Top <svg aria-hidden="true" />
    </TextButton>,
  );
  button.current?.focus();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Scroll to Top" }));
  await user.keyboard("{Enter} ");
  await user.click(screen.getByRole("button"));
  expect(onPress).toHaveBeenCalledTimes(3);
});
