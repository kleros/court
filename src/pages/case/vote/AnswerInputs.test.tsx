import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOptions, encodeAnswer, type AnswerInput, type CaseFileLoad } from "../../../core/index.ts";
import { caseAnswerOptions } from "../../../data/index.ts";
import { namesOf } from "../../../test/ui/attributes.ts";
import type { Answers } from "../answers.ts";
import { AnswerInputs } from "./AnswerInputs.tsx";

const LARGE = 2n ** 256n - 1n;
const REFUSE = "Refuse to Arbitrate / Invalid, answer 0";
const NOT_ACCEPTED = "This case does not accept this answer.";
const NOT_A_NUMBER = "Enter a number, with a dot before the decimals.";
const NOT_A_HASH = "Enter a hash: 0x and up to 64 characters, 0-9 and a-f.";

interface Shown {
  readonly limit?: bigint;
  readonly isDisabled?: boolean;
  /** The options were made from a Reality.eth question. */
  readonly reality?: boolean;
}

/** Draws the inputs of these ruling options. `sent` = the rulings core makes of the answers that were given. */
function show(rulingOptions: object, { limit = LARGE, isDisabled = false, reality = false }: Shown = {}) {
  const user = userEvent.setup();
  const load = {
    caseFile: { rulingOptions },
    ...(reality ? { reality: { outcome: "derived" } } : {}),
  } as unknown as CaseFileLoad;
  const options = caseAnswerOptions(load);
  const answers: Answers = { options, lookAlikes: { every: false, rulings: [], positions: [] }, numbers: "dec" };
  const given: AnswerInput[] = [];
  const onNumbersChange = vi.fn();
  const inputs = (isOff: boolean) => (
    <AnswerInputs
      answers={answers}
      numberOfChoices={limit}
      isDisabled={isOff}
      onAnswer={(answer) => given.push(answer)}
      onNumbersChange={onNumbersChange}
      isFormatDisabled={false}
    />
  );
  const { container, rerender } = render(inputs(isDisabled));
  const sent = () =>
    given.map((answer) => {
      const result = encodeAnswer(answerOptions(rulingOptions, { reality }), answer, limit);
      return result.ok ? result.ruling : result.error;
    });
  return { user, container, given, sent, onNumbersChange, turn: (isOff: boolean) => rerender(inputs(isOff)) };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const submit = () => button("Submit");
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
const boxes = (container: HTMLElement) => [...container.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
/** The spoken names of the answers that can be pressed or ticked now, in reading order. */
const live = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>("button[aria-labelledby], input[type='checkbox']")]
    .filter(({ disabled }) => !disabled)
    .map((control) => document.getElementById(control.getAttribute("aria-labelledby") ?? "")?.textContent.trim());
const alerts = () => screen.queryAllByRole("alert").map((each) => each.textContent.replace(/\s+/g, " "));

/** Types into the field and presses Submit. */
async function send(user: UserEvent, text: string) {
  await user.clear(field());
  await user.type(field(), text);
  await user.click(submit());
}

describe("what the case accepts", () => {
  const ONE = { titles: ["Pay", "Wait", "Return"], reserved: { "0x05": "Later" } };
  const SEVERAL = { type: "multiple-select", titles: ["Pay", "Wait", "Return"], reserved: { 9: "Later" } };
  const [PAY, WAIT, RETURN] = ["Answer 1, Pay", "Answer 2, Wait", "Answer 3, Return"];
  const NONE = "None of the options";

  it.each<[file: string, limit: bigint, rulingOptions: object, live: string[], pressed: bigint[], off: number]>([
    ["one answer", 0n, ONE, [REFUSE], [0n], 4],
    ["one answer", 1n, ONE, [PAY, REFUSE], [1n, 0n], 3],
    ["one answer", 2n, ONE, [PAY, WAIT, REFUSE], [1n, 2n, 0n], 2],
    ["one answer", LARGE, ONE, [PAY, WAIT, RETURN, "Answer 5, Later", REFUSE], [1n, 2n, 3n, 5n, 0n], 0],
    ["several answers", 0n, SEVERAL, [REFUSE], [0n], 4],
    ["several answers", 1n, SEVERAL, [NONE, REFUSE], [1n, 0n], 4],
    ["several answers", 2n, SEVERAL, [PAY, NONE, REFUSE], [1n, 0n], 3],
    ["several answers", LARGE, SEVERAL, [PAY, WAIT, RETURN, NONE, "Answer 9, Later", REFUSE], [1n, 9n, 0n], 0],
  ])("of %s with the limit %d", async (_file, limit, rulingOptions, expected, pressed, off) => {
    const { user, container, sent } = show(rulingOptions, { limit });
    expect(live(container)).toEqual(expected);
    expect(screen.queryAllByText(NOT_ACCEPTED)).toHaveLength(off);
    // Nothing asks for a tick that no box takes.
    expect(screen.queryByText(/^Tick an answer/) !== null).toBe(boxes(container).some(({ disabled }) => !disabled));
    for (const each of screen.getAllByRole("button")) await user.click(each);
    expect(sent()).toEqual(pressed);
  });

  it.each<[type: string, rulingOptions: object, limit: bigint, good: [string, bigint], bad: [string, string]]>([
    [
      "number",
      { type: "uint", precision: 0 },
      1n,
      ["0", 1n],
      ["1", "This number is too large. The largest this case accepts is 0."],
    ],
    [
      "number",
      { type: "uint", precision: 0 },
      2n,
      ["1", 2n],
      ["2", "This number is too large. The largest this case accepts is 1."],
    ],
    ["hash", { type: "hash" }, 1n, ["0x0", 1n], ["0x1", NOT_ACCEPTED]],
    ["hash", { type: "hash" }, 2n, ["0x1", 2n], ["0x2", NOT_ACCEPTED]],
  ])("of a %s, the largest one and not the next", async (_type, rulingOptions, limit, [good, ruling], [bad, words]) => {
    const { user, sent } = show(rulingOptions, { limit });
    await send(user, bad);
    expect([sent(), alerts()]).toEqual([[], [words]]);
    await send(user, good);
    expect([sent(), alerts()]).toEqual([[ruling], []]);
  });

  it("of a day, the first one and not the next", async () => {
    const { user, sent } = show({ type: "datetime" }, { limit: 1n });
    await typeDay(user, "01021970");
    await user.click(submit());
    expect([sent(), alerts()]).toEqual([[], [NOT_ACCEPTED]]);
    await typeDay(user, "01011970");
    await user.click(submit());
    expect([sent(), alerts()]).toEqual([[1n], []]);
  });

  it.each([
    ["one answer", ONE, "button"],
    ["several answers", SEVERAL, "checkbox"],
  ] as const)("is said of each of %s that it does not", (_file, rulingOptions, role) => {
    show(rulingOptions, { limit: 2n });
    expect(screen.getByRole(role, { name: RETURN, description: NOT_ACCEPTED })).toBeDefined();
    expect(screen.getByRole("button", { name: /Later$/, description: NOT_ACCEPTED })).toBeDefined();
    expect(screen.getByRole(role, { name: PAY, description: "" })).toBeDefined();
  });

  it.each([0n, 1n])("is none of the answers to tick when the limit is %d: the list and Submit say so", (limit) => {
    show(SEVERAL, { limit });
    expect(screen.getByRole("group", { name: "Answers", description: NOT_ACCEPTED })).toBeDefined();
    expect(screen.getByRole("button", { name: "Submit", description: NOT_ACCEPTED })).toBe(submit());
    expect(submit().disabled).toBe(true);
  });

  it.each([
    ["number", { type: "uint" }],
    ["hash", { type: "hash" }],
    ["day", { type: "datetime" }],
  ])("is no %s when its limit is 0: the field and Submit are off, and say so", async (type, rulingOptions) => {
    const { user, sent, container } = show(rulingOptions, { limit: 0n });
    const parts = type === "day" ? screen.getAllByRole("spinbutton") : [field()];
    for (const part of parts)
      expect(part.getAttribute("aria-disabled") ?? String((part as HTMLInputElement).disabled)).toBe("true");
    expect(submit().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Submit", description: NOT_ACCEPTED })).toBeDefined();
    const role = type === "day" ? "group" : "textbox";
    expect(screen.getByRole(role, { name: /Your answer/, description: NOT_ACCEPTED })).toBeDefined();
    expect(container.textContent.split(NOT_ACCEPTED)).toHaveLength(2);
    expect(container.textContent).not.toMatch(/Enter a|Choose a|Up to/);
    await user.click(button(REFUSE));
    expect(sent()).toEqual([0n]);
  });
});

describe("several answers", () => {
  // The 7th and the 40th read the same.
  const titles = Array.from({ length: 100 }, (_, index) =>
    index === 6 || index === 39 ? "Same" : `Title ${String(index + 1)}`,
  );
  const file = { type: "multiple-select", titles };
  const COMBINATION = "This case does not accept this combination of answers.";
  const SUM = 2n ** 39n + 2n ** 6n + 1n;

  it("are sent by their place, not by their words", async () => {
    const { user, container, given, sent } = show(file, { limit: 2n ** 39n + 1n });
    await user.click(boxes(container)[39] as Element);
    await user.click(submit());
    expect(sent()).toEqual([2n ** 39n + 1n]);
    expect(given).toEqual([{ kind: "options", positions: [39] }]);
  });

  it("are off one by one above the limit", () => {
    const { container } = show(file, { limit: 2n ** 39n });
    const off = boxes(container).map(({ disabled }) => disabled);
    expect([off.indexOf(true), off.filter(Boolean).length]).toEqual([39, 61]);
    expect(screen.getAllByText(NOT_ACCEPTED)).toHaveLength(61);
  });

  it("are sent together up to the limit, and refused above it with a sentence", async () => {
    for (const [limit, rulings, words] of [
      [SUM, [SUM], []],
      [SUM - 1n, [], [COMBINATION]],
    ] as const) {
      const { user, container, sent } = show(file, { limit });
      await user.click(boxes(container)[39] as Element);
      await user.click(boxes(container)[6] as Element);
      await user.click(submit());
      expect([sent(), alerts()]).toEqual([rulings, words]);
      if (words.length > 0) {
        expect(document.activeElement).toBe(boxes(container)[6]);
        expect(screen.getByRole("group", { name: "Answers", description: COMBINATION })).toBeDefined();
      }
      // The next tick is another answer, so the sentence goes.
      await user.click(boxes(container)[6] as Element);
      expect(alerts()).toEqual([]);
      cleanup();
    }
  });

  it("show which box the keyboard is on, and Space ticks it", async () => {
    const { user, container, sent } = show(file);
    await user.tab();
    await user.tab();
    const [, second] = boxes(container);
    expect(document.activeElement).toBe(second);
    const box = second?.closest("label");
    expect(box?.hasAttribute("data-focus-visible")).toBe(true);
    expect(box?.classList.contains("data-focus-visible:outline-2")).toBe(true);
    await user.keyboard(" ");
    await user.click(submit());
    expect(sent()).toEqual([3n]);
  });

  it("each show their place and say it, once for the eye and once for the ear", () => {
    const { container } = show({ type: "multiple-select", titles: ["Yes / No", "No", ""] });
    expect([...container.querySelectorAll("fieldset [aria-hidden='true']")].map((each) => each.textContent)).toEqual([
      "1",
      "2",
      "3",
    ]);
    for (const name of ["Answer 1, Yes / No", "Answer 2, No", "Answer 3, no text"])
      expect(screen.getByRole("checkbox", { name })).toBeDefined();
    expect(boxes(container).map((box) => box.closest("label")?.textContent)).toEqual(["Yes / No", "No", ""]);
    expect(screen.getByRole("group", { name: "Answers" })).toBeDefined();
  });

  it("can all be left out: None of the options has no number, is one press and clears the ticks", async () => {
    const { user, container, sent } = show(file);
    await user.click(boxes(container)[0] as Element);
    await user.click(button("None of the options"));
    expect(sent()).toEqual([1n]);
    expect(boxes(container).filter(({ checked }) => checked)).toEqual([]);
    expect(button("None of the options").textContent.trim()).toBe("None of the options");
  });

  it("offer None of the options alone when the file lists no title", () => {
    const { container } = show({ type: "multiple-select", titles: [] });
    expect(live(container)).toEqual(["None of the options", REFUSE]);
    expect([container.querySelector("fieldset"), container.querySelector("hr"), screen.queryByText("Submit")]).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("the most answers a file can list", () => {
  it.each<[titles: number, reality: boolean, type: string, drawn: number]>([
    [255, false, "single-select", 255],
    [256, false, "single-select", 0],
    [128, true, "single-select", 128],
    [129, true, "single-select", 0],
    [255, false, "multiple-select", 255],
    [256, false, "multiple-select", 0],
    [128, true, "multiple-select", 128],
    [129, true, "multiple-select", 0],
    [1000, false, "single-select", 0],
  ])("%d titles, made from a question: %s, of type %s: %d are drawn", (count, reality, type, drawn) => {
    const { container } = show({ type, titles: Array.from({ length: count }, () => "Same") }, { reality });
    const several = boxes(container).length;
    expect(type === "multiple-select" ? several : container.querySelectorAll("bdi").length).toBe(drawn);
    const others = several === 0 ? [REFUSE] : ["None of the options", REFUSE];
    expect(live(container).slice(drawn)).toEqual(others);
  });
});

describe("a number", () => {
  const MOST = "115792089237316195423570985008687907853269984665640564039457584007913129639933";
  const tooLarge = (largest: string) => `This number is too large. The largest this case accepts is ${largest}.`;

  it.each<
    [precision: string, file: object, reality: boolean, hint: string | undefined, vectors: [string, bigint | string][]]
  >([
    [
      "0",
      { precision: 0 },
      false,
      undefined,
      [
        ["10", 11n],
        ["10.0", 11n],
        ["007", 8n],
        ["0.5", "Enter a whole number."],
        [MOST, 2n ** 256n - 2n],
        ["115792089237316195423570985008687907853269984665640564039457584007913129639934", tooLarge(MOST)],
        ["1".padEnd(79, "0"), tooLarge(MOST)],
      ],
    ],
    [
      "1",
      { precision: 1 },
      false,
      "Up to 1 decimal place.",
      [
        ["0.5", 6n],
        ["0.55", "Use at most 1 decimal place."],
      ],
    ],
    [
      "2",
      { precision: 2 },
      false,
      "Up to 2 decimal places.",
      [
        ["10", 1001n],
        ["0.5", 51n],
        ["1.2300", 124n],
        ["1.231", "Use at most 2 decimal places."],
      ],
    ],
    [
      "18",
      { precision: 18 },
      false,
      "Up to 18 decimal places.",
      [
        ["10", 10_000_000_000_000_000_001n],
        ["0.5", 500_000_000_000_000_001n],
        ["0.000000000000000001", 2n],
        ["0.0000000000000000001", "Use at most 18 decimal places."],
      ],
    ],
    ["missing", {}, false, "Up to 18 decimal places.", [["0.5", 500_000_000_000_000_001n]]],
    [
      "missing, made from a question",
      {},
      true,
      undefined,
      [
        ["10", 11n],
        ["0.5", "Enter a whole number."],
      ],
    ],
    [
      "77",
      { precision: 77 },
      false,
      "Up to 77 decimal places.",
      [
        ["1", 10n ** 77n + 1n],
        [`1.${MOST.slice(1)}`, 2n ** 256n - 2n],
        ["2", tooLarge(`1.${MOST.slice(1)}`)],
      ],
    ],
  ])("is exact at the precision %s, and every refusal is said", async (_precision, file, reality, hint, vectors) => {
    const { user, sent } = show({ type: "uint", ...file }, { reality });
    expect(screen.queryByText(/^Up to/)?.textContent).toBe(hint);
    for (const [text, expected] of vectors) {
      const before = sent().length;
      await send(user, text);
      expect([sent().slice(before), alerts()]).toEqual(
        typeof expected === "string" ? [[], [expected]] : [[expected], []],
      );
    }
  });

  it("has no field when its precision cannot be read", () => {
    const { container } = show({ type: "uint", precision: 78 });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(live(container)).toEqual([REFUSE]);
  });

  it("names the largest number of a case whose limit is below the court's own: it is sent, one more is not", async () => {
    const { user, sent } = show({ type: "uint", precision: 2 }, { limit: 1000n });
    await send(user, "10");
    expect([sent(), alerts()]).toEqual([[], [tooLarge("9.99")]]);
    await send(user, "9.99");
    expect([sent(), alerts()]).toEqual([[1000n], []]);
  });

  it("that cannot be read stays as typed, says why, and has the focus", async () => {
    const { user, sent } = show({ type: "uint", precision: 2 });
    for (const text of ["abc", "1,5", "-1", "+1", "1e3", ".5", "5.", "1 000", "0x10", "1.2.3", "٣"]) {
      await send(user, text);
      expect([field().value, document.activeElement]).toEqual([text, field()]);
      expect(alerts()).toEqual([NOT_A_NUMBER]);
      expect(field().getAttribute("aria-invalid")).toBe("true");
      await user.tab();
      expect([field().value, alerts()]).toEqual([text, [NOT_A_NUMBER]]);
    }
    expect(sent()).toEqual([]);
    // Another text is not refused yet.
    await user.type(field(), "1");
    expect([alerts(), field().getAttribute("aria-invalid"), screen.getByText("Up to 2 decimal places.")]).toEqual([
      [],
      null,
      expect.anything(),
    ]);
  });

  it("may have blanks around it, which stay in the field", async () => {
    const { user, sent } = show({ type: "uint", precision: 2 });
    await send(user, "  10  ");
    expect([sent(), field().value]).toEqual([[1001n], "  10  "]);
  });

  it("is given by Enter in the field, and only when there is one", async () => {
    const { user, sent } = show({ type: "uint", precision: 0 });
    await user.type(field(), "{Enter}");
    await user.type(field(), "  {Enter}");
    expect(sent()).toEqual([]);
    await user.type(field(), "7{Enter}");
    expect(sent()).toEqual([8n]);
    // The browser itself sends nothing: that would load the page again.
    expect(fireEvent.submit(field())).toBe(false);
  });

  it("is not typed on a keypad that can lack the dot", () => {
    show({ type: "uint" });
    expect(field().getAttribute("inputmode")).toBeNull();
  });

  it("has the choice of how the case's numbers are written, which changes no text in the field", async () => {
    const { user, onNumbersChange } = show({ type: "uint", precision: 0 });
    await user.type(field(), "1000");
    await user.click(screen.getByRole("radio", { name: "Hex" }));
    expect(onNumbersChange).toHaveBeenCalledWith("hex");
    expect(field().value).toBe("1000");
  });
});

/** Types a day's digits from the field's first part on, in the order the locale writes them. */
async function typeDay(user: UserEvent, digits: string) {
  act(() => {
    screen.getAllByRole("spinbutton")[0]?.focus();
  });
  await user.keyboard(digits);
}

describe("a day", () => {
  /** Midnight UTC of 19 November 2026, plus 1. */
  const RULING = 1_795_046_401n;
  const zone = process.env.TZ;

  /** The library hears of another language while a field is drawn. */
  const speak = (locale: string) => {
    vi.spyOn(navigator, "language", "get").mockReturnValue(locale);
    fireEvent(window, new Event("languagechange"));
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 3, 12) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    fireEvent(window, new Event("languagechange"));
    process.env.TZ = zone;
  });

  it.each([
    ["UTC", 0],
    ["Pacific/Auckland", -780],
    ["America/New_York", 300],
    ["Asia/Bangkok", -420],
  ])("is the same one in %s, typed and picked", async (timeZone, offset) => {
    process.env.TZ = timeZone;
    expect(new Date(2026, 10, 19).getTimezoneOffset()).toBe(offset);
    const { user, given, sent } = show({ type: "datetime" });
    await typeDay(user, "11192026");
    await user.click(submit());
    await typeDay(user, "11182026");
    await pick(user, "19");
    await user.click(submit());
    expect(sent()).toEqual([RULING, RULING]);
    expect(given).toEqual(Array(2).fill({ kind: "date", year: 2026, month: 11, day: 19 }));
  });

  it.each([
    ["en-GB", "19112026", "19"],
    ["th-TH", "19112569", "19"],
    ["fa-IR", "14050828", "28"],
    ["ar-SA", "19112026", "19"],
  ])("is the same one where people write %s, typed and picked", async (locale, digits, cell) => {
    const { user, sent } = show({ type: "datetime" });
    speak(locale);
    await typeDay(user, digits);
    await user.click(submit());
    expect(sent()).toEqual([RULING]);
    await typeDay(user, digits.replace("19", "18").replace("28", "27"));
    await pick(user, cell);
    await user.click(submit());
    expect(sent()).toEqual([RULING, RULING]);
  });

  it("is chosen by nobody but the juror, and Clear leaves none", async () => {
    const { user, sent } = show({ type: "datetime" });
    expect(screen.getAllByRole("spinbutton").map((part) => part.textContent)).toEqual(["mm", "dd", "yyyy"]);
    expect(screen.getByText("Choose a date.")).toBeDefined();
    expect(submit().disabled).toBe(true);
    await typeDay(user, "11192026");
    expect(screen.queryByText("Choose a date.")).toBeNull();
    await openCalendar(user);
    await user.click(button("Clear"));
    await user.keyboard("{Escape}");
    expect(screen.getByText("Choose a date.")).toBeDefined();
    expect(submit().disabled).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("is given by Enter in the field, and only when there is one", async () => {
    const { user, given, sent } = show({ type: "datetime" });
    await typeDay(user, "1119");
    await user.keyboard("{Enter}");
    expect(given).toEqual([]);
    await typeDay(user, "11191969{Enter}");
    expect([given, alerts()]).toEqual([[], ["Choose 1 January 1970 or a later day."]]);
    await typeDay(user, "11192026{Enter}");
    expect(sent()).toEqual([RULING]);
    // In the calendar Enter picks a day, and gives no answer.
    await openCalendar(user);
    await user.keyboard("{ArrowRight}{Enter}");
    expect([screen.queryByRole("dialog"), given]).toEqual([null, [expect.anything()]]);
    expect(screen.getAllByRole("spinbutton").map((part) => part.textContent)).toEqual(["11", "20", "2026"]);
  });

  it("stays while nothing can be sent: no key gives it and no calendar opens", async () => {
    const { user, given, sent, turn } = show({ type: "datetime" });
    await typeDay(user, "11192026");
    turn(true);
    await user.keyboard("{Enter}");
    await user.click(submit());
    await user.click(screen.getByRole("group", { name: /Your answer/ }));
    expect([given, screen.queryByRole("dialog")]).toEqual([[], null]);
    turn(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(submit());
    expect(sent()).toEqual([RULING]);
  });

  it("has a calendar that closes when nothing can be sent any more, and does not open by itself after", async () => {
    const { user, turn } = show({ type: "datetime" });
    await openCalendar(user);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    turn(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    turn(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    await openCalendar(user);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it.each([
    ["before 1970", "12311969"],
    // Down from the year 1 leads before our era, where the years count up again.
    ["before our era", "11190001{ArrowDown}2026"],
  ])("%s is refused with a sentence, and the field has the focus", async (_name, digits) => {
    const { user, sent } = show({ type: "datetime" });
    await typeDay(user, digits);
    await user.click(submit());
    expect([sent(), alerts()]).toEqual([[], ["Choose 1 January 1970 or a later day."]]);
    expect(document.activeElement).toBe(screen.getAllByRole("spinbutton")[0]);
    await typeDay(user, "11192026");
    expect(alerts()).toEqual([]);
  });

  async function openCalendar(user: UserEvent) {
    await user.click(within(screen.getByRole("group", { name: /Your answer/ })).getByRole("button"));
  }
  /** Picks a day of the shown month in the calendar, which then closes. */
  async function pick(user: UserEvent, cell: string) {
    await openCalendar(user);
    const [day, ...others] = within(screen.getByRole("dialog"))
      .getAllByRole("button")
      .filter((each) => each.textContent === cell && !each.hasAttribute("data-outside-month"));
    expect([day?.textContent, others]).toEqual([cell, []]);
    await user.click(day as Element);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
});

describe("a hash", () => {
  const digits = (count: number, last: string) => last.padStart(count, "0");

  it("is one value however it is written, with or without its 0x", async () => {
    const { user, sent } = show({ type: "hash" });
    const written: [string, bigint][] = [
      ["1f", 32n],
      ["0x1f", 32n],
      ["0X1F", 32n],
      ["  0x1f ", 32n],
      ["ABCDEF", 11_259_376n],
      ["abcdef", 11_259_376n],
      ["0xaBcDeF", 11_259_376n],
      ["7", 8n],
      [digits(64, "a"), 11n],
      [`0x${digits(64, "A")}`, 11n],
      [`0x${digits(64, "0")}`, 1n],
      [`0x8${digits(63, "0")}`, 2n ** 255n + 1n],
    ];
    for (const [text] of written) {
      await send(user, text);
      await user.tab();
      expect(field().value).toBe(text);
    }
    expect(sent()).toEqual(written.map(([, ruling]) => ruling));
  });

  it("that is none stays as typed and is refused with a sentence", async () => {
    const { user, sent } = show({ type: "hash" });
    for (const text of ["0x", "xyz", "0x1g", "1 f", digits(65, "a"), `0x${digits(65, "a")}`, "0x0x1f"]) {
      await send(user, text);
      expect([field().value, document.activeElement, alerts()]).toEqual([text, field(), [NOT_A_HASH]]);
    }
    await send(user, "f".repeat(64));
    expect(alerts()).toEqual([NOT_ACCEPTED]);
    expect(sent()).toEqual([]);
  });

  it("is not corrected or completed by the browser", () => {
    show({ type: "hash" });
    expect([field().getAttribute("spellcheck"), field().getAttribute("autocomplete")]).toEqual(["false", "off"]);
  });
});

describe("reserved answers and Refuse to Arbitrate", () => {
  const order = (container: HTMLElement) =>
    [...container.querySelectorAll("button[aria-labelledby]")].map((each) =>
      each.textContent.replace(/\s+/g, " ").trim(),
    );

  it("keep the keys that are a ruling, and none can be the court's own", async () => {
    const { user, sent, container } = show({
      titles: ["Refuse to Arbitrate / Invalid", "Yes"],
      reserved: { "": "Empty", 0: "Zero", "0x03": "Three", "-1": "Minus" },
    });
    expect(order(container)).toEqual([
      "1Answer 1, Refuse to Arbitrate / Invalid",
      "2Answer 2, Yes",
      "3Answer 3, Three",
      "0Refuse to Arbitrate / Invalid, answer 0Refuse to Arbitrate / Invalid",
    ]);
    await user.click(button("Answer 1, Refuse to Arbitrate / Invalid"));
    await user.click(button("Answer 3, Three"));
    await user.click(button(REFUSE));
    expect(sent()).toEqual([1n, 3n, 0n]);
    expect(button(REFUSE).querySelector("svg")).not.toBeNull();
    expect(button("Answer 1, Refuse to Arbitrate / Invalid").querySelector("svg")).toBeNull();
  });

  it("do not take the place of what was typed", async () => {
    const { user, given, sent } = show({ type: "uint", precision: 0, reserved: { 5: "Again" } });
    // The first has the reserved answer's ruling, the second is written as its key.
    await send(user, "4");
    await send(user, "5");
    await user.click(button("Answer 5, Again"));
    expect(given).toEqual([
      { kind: "number", text: "4" },
      { kind: "number", text: "5" },
      { kind: "reserved", ruling: 5n },
    ]);
    expect(sent()).toEqual([5n, 6n, 5n]);
  });

  it("show their number, also when an answer of the list has the same one", () => {
    const { container } = show({ titles: ["No", "Yes"], reserved: { 2: "Again", [String(LARGE)]: "Yes" } });
    expect(order(container).slice(0, 4)).toEqual([
      "1Answer 1, No",
      "2Answer 2, Yes",
      "2Answer 2, Again",
      "1157…9935 Yes",
    ]);
  });

  it.each([
    [255, "bool", 255],
    [256, "bool", 0],
    [80_000, "bool", 0],
    [255, "single-select", 255],
    [256, "single-select", 0],
    [80_000, "single-select", 0],
  ])("%d of a file of type %s: %d are drawn, and Refuse is live", async (count, type, drawn) => {
    const reserved = Object.fromEntries(Array.from({ length: count }, (_, index) => [String(index + 10), "Same"]));
    const { user, container, sent } = show({ type, titles: [], reserved });
    expect(container.querySelectorAll("bdi")).toHaveLength(drawn);
    // No line above the first answer.
    expect(container.querySelector("hr")).toBeNull();
    await user.click(container.querySelector("button[aria-labelledby]") as Element);
    expect(sent().at(-1)).toBe(drawn === 0 ? 0n : 10n);
  });

  it("keep a title's own controls and blanks inside it", () => {
    const { container } = show({ titles: ["\u202Eevil\u0007", "\u200B ", ""], reserved: { 9: " " } });
    expect([...container.querySelectorAll("bdi")].map((each) => each.textContent)).toEqual(["\u202Eevil\u0007"]);
    for (const name of ["Answer 2, no text", "Answer 3, no text", "Answer 9, no text"])
      expect(button(name)).toBeDefined();
  });

  it("have no number, word or place in an attribute that the error reporter keeps", async () => {
    const files = [
      { titles: ["Unique words"], reserved: { 4821: "Unique words" } },
      { type: "multiple-select", titles: ["Unique words"], reserved: { 4821: "Unique words" } },
      { type: "uint", reserved: { 4821: "Unique words" } },
      { type: "hash" },
    ];
    for (const file of files) {
      const { user, container } = show(file);
      if ("reserved" in file) expect(button("Answer 4821, Unique words")).toBeDefined();
      if (!("titles" in file)) await user.type(field(), "4821");
      const fixed = ["number-display", "Answer", "About Refuse to Arbitrate"];
      expect(namesOf(container).filter((name) => !fixed.includes(name))).toEqual([]);
      cleanup();
    }
  });
});

describe("Submit", () => {
  it.each([
    [
      "several answers",
      { type: "multiple-select", titles: ["Yes"] },
      "Tick an answer, or choose “None of the options”.",
    ],
    ["a number", { type: "uint" }, "Enter a number."],
    ["a day", { type: "datetime" }, "Choose a date."],
    ["a hash", { type: "hash" }, "Enter a hash."],
  ])("is off for %s until there is one, and says what is missing", async (_type, file, words) => {
    const { user, container } = show(file);
    expect([submit().disabled, screen.getByText(words).textContent]).toEqual([true, words]);
    expect(screen.getByRole("button", { name: "Submit", description: words })).toBeDefined();
    const [box] = boxes(container);
    if (box !== undefined) await user.click(box);
    else if (screen.queryByRole("textbox") !== null) await user.type(field(), "1");
    else await typeDay(user, "11192026");
    expect([submit().disabled, screen.queryByText(words)]).toEqual([false, null]);
  });
});

describe("while nothing can be sent", () => {
  it.each([
    ["one answer", { titles: ["Yes", "No"], reserved: { 7: "Later" } }],
    ["several answers", { type: "multiple-select", titles: ["Yes", "No"], reserved: { 7: "Later" } }],
    ["a number", { type: "uint" }],
    ["a day", { type: "datetime" }],
    ["a hash", { type: "hash" }],
  ])("every control of %s is off, and only the lock says why", async (_type, file) => {
    const { user, container, given } = show(file, { isDisabled: true });
    expect(live(container)).toEqual([]);
    for (const each of screen.getAllByRole("button")) await user.click(each);
    for (const each of screen.queryAllByRole("spinbutton")) expect(each.getAttribute("aria-disabled")).toBe("true");
    expect(given).toEqual([]);
    expect(container.textContent).not.toMatch(/Tick an answer|Enter a|Choose a/);
    expect(screen.getByText(/^Refuse to Arbitrate is the court's result/)).toBeDefined();
  });

  it("what was typed or ticked stays", async () => {
    const number = show({ type: "uint" });
    await number.user.type(field(), "12");
    number.turn(true);
    expect([field().value, field().disabled, submit().disabled]).toEqual(["12", true, true]);
    fireEvent.submit(field());
    expect(number.given).toEqual([]);
    number.turn(false);
    await number.user.click(submit());
    expect(number.sent()).toEqual([12_000_000_000_000_000_001n]);
    cleanup();
    const ticks = show({ type: "multiple-select", titles: ["Yes", "No"] });
    await ticks.user.click(boxes(ticks.container)[1] as Element);
    ticks.turn(true);
    expect(submit().disabled).toBe(true);
    ticks.turn(false);
    await ticks.user.click(submit());
    expect(ticks.sent()).toEqual([3n]);
  });
});
