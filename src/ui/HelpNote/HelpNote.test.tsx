import { render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, it } from "vitest";
import { HelpNote } from "./HelpNote.tsx";

const NOTE = "What it means.";
const mark = () => screen.getByRole("button", { name: "About the term" });

it.each<[string, (user: UserEvent) => Promise<void>]>([
  ["a click", (user) => user.click(mark())],
  ["a tap", (user) => user.pointer({ target: mark(), keys: "[TouchA]" })],
  ["Enter", (user) => user.keyboard("{Enter}")],
  ["Space", (user) => user.keyboard(" ")],
])("opens and closes the explanation under its text by %s", async (_name, press) => {
  const user = userEvent.setup();
  render(
    <HelpNote about="the term" note={NOTE}>
      {(button) => <p>The term {button} in a sentence.</p>}
    </HelpNote>,
  );
  expect(screen.queryByText(NOTE)).toBeNull();
  expect(mark().getAttribute("aria-expanded")).toBe("false");
  await user.tab();
  expect(document.activeElement).toBe(mark());
  await press(user);
  const note = screen.getByText(NOTE);
  expect(mark().closest("p")?.nextElementSibling).toBe(note);
  expect(mark().getAttribute("aria-expanded")).toBe("true");
  expect(mark().getAttribute("aria-controls")).toBe(note.id);
  await press(user);
  expect(screen.queryByText(NOTE)).toBeNull();
  expect(mark().getAttribute("aria-expanded")).toBe("false");
});
