import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvidenceDisplayFrame } from "./index.ts";

const SRC = "https://files.invalid/ipfs/QmPage/index.html?a=1";

const frame = () => screen.getByTitle("Evidence display");

const NOT_CHECKED = "This case has a page with content from its creator. Kleros has not checked it.";
const NOT_CHECKED_BELOW = "The content below comes from the creator of the case. Kleros has not checked it.";

const show = () => fireEvent.click(screen.getByRole("button", { name: "Show the page" }));

const expectNothingLoaded = () => {
  expect(screen.getByRole("note").textContent).toContain(NOT_CHECKED);
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Show the page"]);
  expect(document.querySelector("iframe")).toBeNull();
  expect(document.documentElement.outerHTML).not.toContain("files.invalid");
};

const attributes = () =>
  frame()
    .getAttributeNames()
    .filter((name) => name !== "class")
    .map((name) => [name, frame().getAttribute(name)]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("EvidenceDisplayFrame", () => {
  for (const [kind, reviewed, sandbox] of [
    [
      "a reviewed page its own storage and links that open in a new tab",
      true,
      "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox",
    ],
    ["any other page scripts alone", false, "allow-scripts"],
  ] as const)
    it(`gives ${kind}, set before the address, and no page a referrer or the permission to set the tab's address`, () => {
      render(<EvidenceDisplayFrame src={SRC} reviewed={reviewed} />);
      if (!reviewed) show();
      expect(attributes()).toEqual([
        ["title", "Evidence display"],
        ["sandbox", sandbox],
        ["referrerpolicy", "no-referrer"],
        ["allow", "picture-in-picture 'none'"],
        ["src", SRC],
      ]);
    });

  it("loads another page in a new frame, so that no loaded page gets another one's permissions", () => {
    const { rerender } = render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    show();
    const first = frame();
    rerender(<EvidenceDisplayFrame src={`${SRC}2`} reviewed />);
    expect(frame()).not.toBe(first);
    expect(first.getAttribute("sandbox")).toBe("allow-scripts");
    const second = frame();
    rerender(<EvidenceDisplayFrame src={`${SRC}3`} reviewed />);
    expect(frame()).not.toBe(second);
  });

  it("loads a page that is not reviewed only at the juror's press, in one frame that a refresh keeps", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    expectNothingLoaded();
    await user.hover(screen.getByRole("button", { name: "Show the page" }));
    expectNothingLoaded();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show the page" }));
    expectNothingLoaded();
    rerender(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    expectNothingLoaded();
    show();
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(screen.queryByText(NOT_CHECKED)).toBeNull();
    const loaded = frame();
    rerender(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    expect(frame()).toBe(loaded);
  });

  it("loads nothing, not even for a moment, while a press is held or after it is given up", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const user = userEvent.setup();
    let framesAdded = 0;
    const observer = new MutationObserver((records) => {
      for (const node of records.flatMap(({ addedNodes }) => [...addedNodes]))
        if (node instanceof Element && (node.matches("iframe") || node.querySelector("iframe"))) framesAdded++;
    });
    observer.observe(document, { childList: true, subtree: true });

    render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    const button = screen.getByRole("button", { name: "Show the page" });
    await user.tab();
    await user.keyboard("[Space>]");
    expectNothingLoaded();
    await user.tab();
    await user.keyboard("[/Space]");
    expectNothingLoaded();
    await user.pointer({ target: button, keys: "[MouseLeft>]" });
    expectNothingLoaded();
    await user.pointer({ target: document.body, keys: "[/MouseLeft]" });
    expectNothingLoaded();
    expect(framesAdded).toBe(0);
    expect(fetch).not.toHaveBeenCalled();

    await user.click(button);
    expect(frame().getAttribute("src")).toBe(SRC);
    expect(framesAdded).toBe(1);
    observer.disconnect();
  });

  it("asks again for another address, and for the first one after it", () => {
    const { rerender } = render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    show();
    rerender(<EvidenceDisplayFrame src={`${SRC}2`} reviewed={false} />);
    expectNothingLoaded();
    rerender(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    expectNothingLoaded();
  });

  it("moves the focus from the pressed button to the line that says whose content the page shows", async () => {
    const user = userEvent.setup();
    render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("button", { hidden: true })).toBeNull();
    expect(document.querySelector("button")).toBeNull();
    // Found by its role, so a screen reader has it too.
    const line = within(screen.getByRole("note")).getByRole("paragraph");
    expect(line.textContent).toBe(NOT_CHECKED_BELOW);
    expect(line.querySelector("[aria-hidden]")).toBeNull();
    expect(document.activeElement).toBe(line);
    expect(line.tabIndex).toBe(-1);
  });

  it("does not take the focus back at a refresh after the press", () => {
    const { rerender } = render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    show();
    frame().focus();
    rerender(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    expect(document.activeElement).toBe(frame());
  });

  it("tells a screen reader on the button what the page is", () => {
    render(<EvidenceDisplayFrame src={SRC} reviewed={false} />);
    expect(screen.getByRole("button", { name: "Show the page", description: NOT_CHECKED })).toBeTruthy();
  });

  it("loads a reviewed page by itself, without a line or a button, and leaves the focus where it is", () => {
    render(<EvidenceDisplayFrame src={SRC} reviewed />);
    expect(frame().getAttribute("src")).toBe(SRC);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  for (const reviewed of [true, false])
    it(`gives ${reviewed ? "a reviewed page" : "a page after its press"} the same height, light ground and light colour scheme`, () => {
      render(<EvidenceDisplayFrame src={SRC} reviewed={reviewed} />);
      if (!reviewed) show();
      // The classes stand for the look: the tests draw nothing.
      expect([...frame().classList]).toEqual(
        expect.arrayContaining(["min-h-120", "bg-klerosUIComponentsLightPurple", "scheme-light"]),
      );
    });
});
