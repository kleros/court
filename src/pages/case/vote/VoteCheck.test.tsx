import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerOptions,
  decodeRuling,
  LOOK_ALIKE_LIMITS,
  type CaseFileLoad,
  type LookAlikeResult,
  type LookAlikeSettings,
  type VoteCheck,
  type VoteCheckRequest,
} from "../../../core/index.ts";
import { castVoteData, rejection } from "../../../core/testing/vote-fixture.ts";
import { A, B, MINUTE, OPENED, pass } from "../../../test/case/caseWorld.ts";
import { serve } from "../../../test/case/openCase.tsx";
import {
  answers,
  box,
  check,
  confirm,
  draftKey,
  explains,
  heading,
  NO,
  OPEN_REQUEST,
  openVote,
  posts,
  press,
  pressIn,
  REFUSE,
  TEXT,
  textOf,
  withFile,
  write,
  YES,
  YES_NO,
} from "../../../test/case/voteCard.tsx";
import { deferred } from "../../../test/deferred.ts";
import { attributesOf, namesOf } from "../../../test/ui/attributes.ts";
import { heldAnswer } from "../../../test/wallet/coreWalletDouble.ts";
import { StrokeIcon } from "../../../ui/index.ts";

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>(),
  /** Runs before each answer is prepared: a promise holds it, and what it gives stands for core's own result. */
  before: vi.fn<(request: VoteCheckRequest) => Promise<VoteCheck | undefined> | undefined>(),
  /** How core gets the table of look-alikes. */
  lookAlike: {} as LookAlikeSettings,
}));

vi.mock("../../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../core/index.ts")>();
  return {
    ...original,
    loadCaseFile: core.loadCaseFile,
    prepareVote: async (...[session, config, request]: Parameters<typeof original.prepareVote>) =>
      (await core.before(request)) ?? original.prepareVote(session, config, request, { lookAlike: core.lookAlike }),
  };
});
vi.mock("../../../env.ts", async (importOriginal) =>
  (await import("../../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../../env.ts")>()),
);

const TOO_SOON = 2n ** 256n - 1n;
const CHANGED = "Something changed since you opened this, so nothing was sent.";
/** How the court names its own answer. */
const OWN = "Refuse to Arbitrate / Invalid";
const NOT_THE_COURTS = "Not the court’s Refuse to Arbitrate.";

/** What core prepares for a ruling of these options, with what it found of their look-alikes. */
const prepared = (rulingOptions: object, ruling: bigint, lookAlike: LookAlikeResult): VoteCheck => {
  const options = answerOptions(rulingOptions, { reality: false });
  return {
    ok: true,
    plan: { options, groups: [{ voteIDs: [0n], ruling, decoded: decodeRuling(options, ruling) }] },
    lookAlike,
    justification: { derivedKey: "stored" },
  } as unknown as VoteCheck;
};

const files = (load: () => Promise<CaseFileLoad>) => core.loadCaseFile.mockImplementation(load);

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  serve();
  core.loadCaseFile.mockReset();
  core.before.mockReset();
  core.lookAlike = {};
  files(() => withFile(YES_NO));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const inCheck = (name: string) => within(screen.getByRole("dialog")).getByRole<HTMLButtonElement>("button", { name });
/** What the window says of the answer: what a screen reader hears with its first button. */
const answer = () => (check() === null ? undefined : explains(inCheck("Back")).join());
const alerts = () => screen.queryAllByRole("alert").map(textOf);
const answerElement = () => document.getElementById(inCheck("Back").getAttribute("aria-describedby") ?? "") as Element;
/** What is drawn of the answer: its text without the words that only a screen reader gets. */
const drawn = () => {
  const words: string[] = [];
  const walker = document.createTreeWalker(answerElement(), NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null)
    if (walker.currentNode.parentElement?.closest(".sr-only, .hidden, .invisible, [hidden]") === null)
      words.push(walker.currentNode.nodeValue ?? "");
  return words.join("").trim();
};

/** Presses a key on what has the focus. */
const key = (name: string) => {
  const target = document.activeElement as Element;
  fireEvent.keyDown(target, { key: name });
  fireEvent.keyUp(target, { key: name });
};
/** A press of the mouse, as a browser reports it. */
const tapOn = (target: Element) => {
  const at = { button: 0, pointerType: "mouse", pointerId: 1 };
  fireEvent.pointerDown(target, at);
  fireEvent.mouseDown(target, at);
  if (target instanceof HTMLElement) act(() => target.focus());
  fireEvent.pointerUp(target, at);
  fireEvent.mouseUp(target, at);
  fireEvent.click(target, at);
};

/** Presses an answer and lets it be prepared. */
const ask = async (name: string) => {
  press(name);
  await pass(0);
};
const submit = (text: string) => async () => {
  fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: text } });
  await ask("Submit");
};
const tick =
  (...names: readonly string[]) =>
  async () => {
    for (const name of names) fireEvent.click(screen.getByRole("checkbox", { name }));
    await ask("Submit");
  };
const button = (name: string) => () => ask(name);
/** Sets the day field to 19 November 2026 and submits it. */
const pickDay = async (submitDay: () => void = () => press("Submit")) => {
  for (const [part, value] of [
    ["month, Your answer (date, UTC)", 11],
    ["day, Your answer (date, UTC)", 19],
    ["year, Your answer (date, UTC)", 2026],
  ] as const) {
    const field = screen.getByRole("spinbutton", { name: part });
    act(() => {
      field.focus();
    });
    for (const digit of String(value))
      fireEvent(
        field,
        new InputEvent("beforeinput", { data: digit, inputType: "insertText", bubbles: true, cancelable: true }),
      );
  }
  submitDay();
  await pass(0);
};

describe("the check of a vote", () => {
  const hundred = Array.from({ length: 100 }, (_, index) => `Title ${index + 1}`);
  const LARGEST = String(2n ** 256n - 3n);
  /** Two of its names are the same, and all of them stand for places the list does not have. */
  const BEYOND = { type: "multiple-select", titles: ["Red", "Blue"], reserved: { 6: "Later", 10: "Later", 5: "" } };

  // Named by their rows, because no answer belongs in the name of a test.
  it.each<[what: string, rulingOptions: object, give: () => Promise<void>, shown: string, ruling: bigint]>([
    ["one answer of a list", YES_NO, button(NO), "2Answer 2, No", 2n],
    [
      "the second of two that look the same",
      { ...YES_NO, titles: ["Yes", "Yes"] },
      button("Answer 2, Yes"),
      "2Answer 2, Yes",
      2n,
    ],
    [
      "an answer without words",
      { ...YES_NO, titles: [" ", "No"] },
      button("Answer 1, no text"),
      "1Answer 1, no text",
      1n,
    ],
    [
      "several answers",
      { type: "multiple-select", titles: ["Red / Blue", "Blue", "Green"] },
      tick("Answer 3, Green", "Answer 1, Red / Blue"),
      "1Answer 1, Red / Blue3Answer 3, Green",
      6n,
    ],
    [
      "the 40th answer of a hundred",
      { type: "multiple-select", titles: hundred },
      tick("Answer 40, Title 40"),
      "40Answer 40, Title 40",
      549_755_813_889n,
    ],
    [
      "none of several",
      { type: "multiple-select", titles: ["Red", "Blue"] },
      button("None of the options"),
      "None of the options",
      1n,
    ],
    ["a number with decimals", { type: "uint", precision: 18 }, submit("1.50"), "1.5", 1_500_000_000_000_000_001n],
    ["the largest number", { type: "uint", precision: 0 }, submit(LARGEST), LARGEST, 2n ** 256n - 2n],
    ["a day", { type: "datetime" }, () => pickDay(), "2026-11-19 (UTC)", 1_795_046_401n],
    ["a hash", { type: "hash" }, submit("0x1F"), `0x${"1f".padStart(64, "0")}`, 32n],
    ["Refuse to Arbitrate", YES_NO, button(REFUSE), "0Refuse to Arbitrate / Invalid, answer 0", 0n],
    [
      "an answer with a second name",
      { ...YES_NO, reserved: { 2: "Again" } },
      button("Answer 2, Again"),
      "2Answer 2, Noalso named “Again” in this case",
      2n,
    ],
    [
      "one of several with a second name",
      { type: "multiple-select", titles: ["Red", "Blue"], reserved: { 2: "Again" } },
      button("Answer 2, Again"),
      "1Answer 1, Redalso named “Again” (ruling 2) in this case",
      2n,
    ],
    [
      "a name for a place outside the list",
      BEYOND,
      button("Answer 6, Later"),
      "1Answer 1, Redoption 3, not in listalso named “Later” (ruling 6) in this case",
      6n,
    ],
    [
      "the same name for another place outside the list",
      BEYOND,
      button("Answer 10, Later"),
      "1Answer 1, Redoption 4, not in listalso named “Later” (ruling 10) in this case",
      10n,
    ],
    [
      "a place outside the list without a name",
      BEYOND,
      button("Answer 5, no text"),
      "option 3, not in listalso named “no text” (ruling 5) in this case",
      5n,
    ],
    [
      "a number with a name in the case",
      { type: "uint", precision: 0, reserved: { 5: "Four" } },
      submit("4"),
      "4also named “Four” in this case",
      5n,
    ],
    [
      "a reserved answer of a type that is not known",
      { type: "address", reserved: { 2: "Later" } },
      button("Answer 2, Later"),
      "2Answer 2, Later",
      2n,
    ],
    [
      "an answer given too soon, by the case's own words",
      { ...YES_NO, reserved: { [String(TOO_SOON)]: "Too early" } },
      button("Too early"),
      `${TOO_SOON}Answer ${TOO_SOON}, Too early`,
      TOO_SOON,
    ],
  ])("shows the answer of row %$ as the transaction carries it", async (what, rulingOptions, give, shown, ruling) => {
    files(() => withFile(rulingOptions));
    const { transactions, disputeId } = await openVote({ changes: { numberOfChoices: TOO_SOON } });
    await give();
    expect(answer(), what).toBe(shown);
    expect(textOf(check())).not.toContain(NOT_THE_COURTS);
    expect(transactions).toEqual([]);
    await confirm();
    expect(check()).toBeNull();
    expect(transactions).toEqual([castVoteData(disputeId, [0n], ruling, 0n)]);
  });

  it.each<[what: string, rulingOptions: object, give: () => Promise<void>, shown: string]>([
    ["an answer of a list", YES_NO, button(NO), "2 No"],
    [
      "several answers",
      { type: "multiple-select", titles: ["Red", "Blue", "Green"] },
      tick("Answer 1, Red", "Answer 3, Green"),
      "1 Red3 Green",
    ],
    [
      "an answer given too soon",
      { ...YES_NO, reserved: { [String(TOO_SOON)]: "Too early" } },
      button("Too early"),
      `${TOO_SOON} Too early`,
    ],
    ["Refuse to Arbitrate", YES_NO, button(REFUSE), `0${OWN}`],
  ])("draws the number of row %$ beside its words", async (what, rulingOptions, give, shown) => {
    files(() => withFile(rulingOptions));
    await openVote({ changes: { numberOfChoices: TOO_SOON } });
    await give();
    expect(drawn(), what).toBe(shown);
  });

  it("draws the court's scales beside its own answer, and beside no other", async () => {
    const scales = render(<StrokeIcon name="scales" />).container.querySelector("svg")?.innerHTML;
    await openVote();
    for (const [name, icons] of [
      [REFUSE, [scales]],
      [NO, []],
    ] as const) {
      await ask(name);
      expect([...answerElement().querySelectorAll("svg")].map((icon) => icon.innerHTML)).toEqual(icons);
      pressIn("Back");
      await pass(0);
    }
  });

  it("names what was prepared to be sent, not what the form shows", async () => {
    files(() => withFile({ type: "multiple-select", titles: ["Red", "Blue"] }));
    await openVote();
    core.before.mockResolvedValueOnce(
      prepared({ type: "multiple-select", titles: ["Green", "Blue"] }, 2n, {
        every: false,
        rulings: [],
        positions: [],
      }),
    );
    await tick("Answer 1, Red")();
    expect(answer()).toBe("1Answer 1, Green");
  });

  it("keeps each of the case's words to itself, whatever its characters do", async () => {
    files(() => withFile({ ...YES_NO, reserved: { 2: "Again" } }));
    await openVote();
    await ask(NO);
    expect([...(check()?.querySelectorAll("bdi") ?? [])].map(textOf)).toEqual(["No", "Again"]);
  });

  const LIKE_OWN = OWN.replace("to", "t\u043E");
  /** Browsers paint both of these as the court's own words. */
  const TURNED = OWN.replace("to", "\u202Eot\u202C");
  const REORDERED = "\u200FInvalid\u200F / \u200FRefuse to Arbitrate";
  /** Nothing of it is drawn, and a name that holds it is too long for core to compare. */
  const UNSEEN = "\u200B".repeat(LOOK_ALIKE_LIMITS.textLength);
  const MANY = { type: "multiple-select", titles: Array.from({ length: 255 }, (_, place) => `Title ${place + 1}`) };

  it.each<[what: string, rulingOptions: object, give: () => Promise<void>, isWarned: boolean]>([
    ["an answer named like it", { type: "single-select", titles: ["Yes", OWN] }, button(`Answer 2, ${OWN}`), true],
    [
      "an answer that looks like it",
      { type: "single-select", titles: [LIKE_OWN] },
      button(`Answer 1, ${LIKE_OWN}`),
      true,
    ],
    ["one of several named like it", { type: "multiple-select", titles: ["Yes", OWN] }, tick(`Answer 2, ${OWN}`), true],
    [
      "one of several that looks like it",
      { type: "multiple-select", titles: ["Yes", LIKE_OWN] },
      tick(`Answer 2, ${LIKE_OWN}`),
      true,
    ],
    [
      "one named like it, ticked with another",
      { type: "multiple-select", titles: ["Yes", OWN] },
      tick(YES, `Answer 2, ${OWN}`),
      true,
    ],
    ["a second name like it", { ...YES_NO, reserved: { 2: OWN } }, button(`Answer 2, ${OWN}`), true],
    [
      "a second name like it for one of several",
      { type: "multiple-select", titles: ["Red / Blue", "Green"], reserved: { 2: LIKE_OWN } },
      button(`Answer 2, ${LIKE_OWN}`),
      true,
    ],
    [
      "one of two that look the same, beside one named like it",
      { type: "single-select", titles: [OWN, "Yes", "Yes"] },
      button("Answer 2, Yes"),
      false,
    ],
    ["another answer beside one named like it", { type: "single-select", titles: ["Yes", OWN] }, button(YES), false],
    [
      "another one of several beside one named like it",
      { type: "multiple-select", titles: ["Yes", OWN] },
      tick(YES),
      false,
    ],
    ["itself beside one named like it", { type: "single-select", titles: [OWN] }, button(REFUSE), false],
    [
      "one with a word turned round to look like it",
      { type: "single-select", titles: [TURNED] },
      button(`Answer 1, ${TURNED}`),
      true,
    ],
    [
      "one that unseen marks alone reorder to look like it",
      { type: "single-select", titles: [REORDERED] },
      button(`Answer 1, ${REORDERED}`),
      true,
    ],
    [
      "an answer in Hebrew letters",
      { type: "single-select", titles: ["\u05DB\u05DF"] },
      button("Answer 1, \u05DB\u05DF"),
      false,
    ],
    [
      "one that looks like it and is too long to compare",
      { type: "single-select", titles: [`${LIKE_OWN}${UNSEEN}`] },
      button(`Answer 1, ${LIKE_OWN}${UNSEEN}`),
      true,
    ],
    [
      "one that looks like it, with a second name too long to compare",
      { type: "single-select", titles: [LIKE_OWN], reserved: { 1: `Later${UNSEEN}` } },
      button(`Answer 1, ${LIKE_OWN}`),
      true,
    ],
    [
      "a second name like it for as many as a list can have",
      { ...MANY, reserved: { [String(2n ** 255n)]: LIKE_OWN } },
      button(LIKE_OWN),
      true,
    ],
    [
      "another second name for as many as a list can have",
      { ...MANY, reserved: { [String(2n ** 255n)]: "Later" } },
      button("Later"),
      false,
    ],
  ])("tells the court's Refuse to Arbitrate from %s", async (_what, rulingOptions, give, isWarned) => {
    files(() => withFile(rulingOptions));
    await openVote({ changes: { numberOfChoices: TOO_SOON } });
    await give();
    expect(check()).not.toBeNull();
    expect(textOf(check()).includes(NOT_THE_COURTS)).toBe(isWarned);
  });

  it.each([
    ["the same words", OWN, true],
    ["words that look the same", LIKE_OWN, false],
  ])("tells it from %s too when no look-alikes could be found", async (_what, title, isWarned) => {
    await openVote();
    core.before.mockResolvedValueOnce(prepared({ titles: [title] }, 1n, { every: true, reason: "data-unavailable" }));
    await ask(YES);
    expect(textOf(check()).includes(NOT_THE_COURTS)).toBe(isWarned);
  });

  it("tells it from every name that may be painted in another order than the stored one, also without look-alikes", async () => {
    const turning = ["\u061C", "\u200F", "\u202A", "\u202B", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068"];
    await openVote();
    const warned: string[] = [];
    for (const character of [...turning, "\u200E", "\u202C", "\u2069"]) {
      core.before.mockResolvedValueOnce(
        prepared({ titles: [`Yes${character}`] }, 1n, { every: true, reason: "data-unavailable" }),
      );
      await ask(YES);
      if (textOf(check()).includes(NOT_THE_COURTS)) warned.push(character);
      pressIn("Back");
      await pass(0);
    }
    expect(warned).toEqual(turning);
  });

  it("takes a number as whole when its question comes from Reality.eth and gives no decimals", async () => {
    files(() => withFile({ type: "uint" }, { reality: { outcome: "derived" } }));
    const { transactions, disputeId } = await openVote({ changes: { numberOfChoices: TOO_SOON } });
    await submit("4")();
    expect(answer()).toBe("4");
    await confirm();
    expect(transactions).toEqual([castVoteData(disputeId, [0n], 5n, 0n)]);
  });

  it("has the words of the answer in no attribute, which a click is reported with", async () => {
    files(() => withFile({ ...YES_NO, titles: ["Pay the claim", "Reject the claim"], reserved: { 2: "Claim again" } }));
    await openVote();
    for (const name of ["Answer 2, Reject the claim", REFUSE]) {
      await ask(name);
      expect(namesOf(check() as Element)).toEqual(["Check your vote", "Close"]);
      expect(attributesOf(check() as Element).filter((value) => /claim|arbitrate/i.test(value))).toEqual([]);
      pressIn("Back");
      await pass(0);
    }
  });

  it("does not change with the number format", async () => {
    files(() => withFile({ type: "uint", precision: 18 }));
    await openVote({ changes: { numberOfChoices: TOO_SOON } });
    for (const format of ["Hex", "Scientific"]) {
      fireEvent.click(screen.getByRole("radio", { name: format }));
      await submit("1500")();
      expect(answer()).toBe("1500");
      pressIn("Back");
      await pass(0);
    }
  });

  it("says at its opening when a first justification asks for signatures, and nothing when the browser has the key", async () => {
    const SIGN =
      "This is your first justification in this browser. Your wallet will ask you to sign 1 or 2 messages to save it.";
    for (const items of [{}, undefined]) {
      const { view } = await openVote(items === undefined ? {} : { items });
      await ask(NO);
      expect([explains(inCheck("Back")).join().split(SIGN).length, textOf(check()).split(SIGN).length]).toEqual(
        items === undefined ? [1, 1] : [2, 2],
      );
      view.unmount();
    }
  });
});

describe("before the juror confirms", () => {
  it("nothing is asked of the wallet, posted or stored but the draft, for an answer that is refused too", async () => {
    files(() => withFile({ type: "hash" }));
    const { w, storage, transactions, disputeId } = await openVote({
      items: {},
      changes: { numberOfChoices: TOO_SOON },
    });
    write(`${TEXT} It fits.`);
    await submit("xyz")();
    expect([check(), alerts().length]).toEqual([null, 1]);
    await submit("1f")();
    expect(check()).not.toBeNull();
    await pass(MINUTE);
    expect([w.walletRequests, transactions, posts()]).toEqual([[], [], []]);
    expect(storage.writes).toEqual([{ key: draftKey(A, Number(disputeId)), value: `${TEXT} It fits.` }]);
  });

  it.each<[how: string, close: () => void]>([
    ["Back", () => tapOn(inCheck("Back"))],
    ["its X", () => tapOn(inCheck("Close"))],
    ["Escape", () => key("Escape")],
    ["a press outside", () => tapOn(check()?.parentElement?.parentElement as Element)],
  ])("%s closes the check with nothing sent, and the pressed answer has the focus again", async (_how, close) => {
    const { w, transactions } = await openVote();
    tapOn(screen.getByRole("button", { name: NO }));
    await pass(0);
    expect(check()).not.toBeNull();
    close();
    await pass(0);
    expect(check()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: NO }));
    expect([w.walletRequests, transactions, posts(), alerts()]).toEqual([[], [], [], []]);
    expect(box()?.value).toBe(TEXT);
  });

  it("gives the focus to the card's heading when the press gave the answer none", async () => {
    await openVote();
    // As a screen reader presses it: a click without a pointer or a key.
    await ask(NO);
    pressIn("Back");
    await pass(0);
    expect(document.activeElement).toBe(heading());
  });

  it("Enter in a field opens the check, whose Back has the focus: Enter again sends nothing", async () => {
    files(() => withFile({ type: "hash" }));
    const { w } = await openVote({ changes: { numberOfChoices: TOO_SOON } });
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "1f" } });
    // What a browser does with Enter in a field of a form.
    act(() => field.form?.requestSubmit());
    await pass(0);
    expect(document.activeElement).toBe(inCheck("Back"));
    key("Enter");
    await pass(0);
    expect([check(), w.walletRequests]).toEqual([null, []]);
  });
});

describe("a check that is open", () => {
  const opened = async (rulingOptions?: object) => {
    if (rulingOptions !== undefined) files(() => withFile(rulingOptions));
    const vote = await openVote();
    if (rulingOptions === undefined) tapOn(screen.getByRole("button", { name: NO }));
    else await tick("Answer 1, Red")();
    await pass(0);
    expect(check()).not.toBeNull();
    return vote;
  };
  const colours = { type: "multiple-select", titles: ["Red", "Blue"] };

  it("stays, with the ticks and the text, when the votes are read the same at a later block", async () => {
    const { w } = await opened(colours);
    const [before] = [w.counts().heads];
    await pass(MINUTE);
    expect(w.counts().heads).toBeGreaterThan(before);
    expect(answer()).toBe("1Answer 1, Red");
    pressIn("Back");
    await pass(0);
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Answer 1, Red" }).checked).toBe(true);
    expect(box()?.value).toBe(TEXT);
  });

  it("from before the case file came closes with its sentence when it comes, and opens again", async () => {
    const later = deferred<CaseFileLoad>();
    files(() => later.promise);
    const { w } = await openVote();
    tapOn(screen.getByRole("button", { name: REFUSE }));
    await pass(0);
    expect(answer()).toBe(`0${REFUSE}`);
    await act(async () => later.resolve(await withFile(YES_NO)));
    await pass(0);
    expect([check(), alerts()]).toEqual([null, [CHANGED]]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: REFUSE }));
    await ask(REFUSE);
    expect([answer(), alerts(), w.walletRequests]).toEqual([`0${REFUSE}`, [], []]);
  });

  it.each<[what: string, change: (vote: Awaited<ReturnType<typeof opened>>) => void, focus: () => Element | null]>([
    ["another seat was drawn", ({ w, at }) => w.set(at(2, "oo")), () => screen.getByRole("button", { name: NO })],
    // The answer that was pressed is gone.
    ["a seat was voted from elsewhere", ({ w, at }) => w.set(at(2, "v")), heading],
    ["the period ended", ({ w, at }) => w.set(at(3, "o", { lastPeriodChange: BigInt(OPENED) })), heading],
    [
      "the case has another file",
      ({ w }) => {
        files(() => withFile({ ...YES_NO, titles: ["Yes", "Never"] }));
        void w.client.refetchQueries();
      },
      heading,
    ],
  ])("closes with its sentence when %s, and nothing is sent", async (_what, change, focus) => {
    const vote = await opened();
    change(vote);
    await pass(MINUTE);
    expect([check(), alerts()]).toEqual([null, [CHANGED]]);
    expect([vote.w.walletRequests, posts()]).toEqual([[], []]);
    expect(document.activeElement).toBe(focus());
    press("Close");
    expect(alerts()).toEqual([]);
  });

  it("goes without a sentence with its account, and with its round", async () => {
    const { wallet, view } = await opened();
    act(() => wallet.changeAccount([B]));
    await pass(0);
    expect([check(), alerts()]).toEqual([null, []]);
    view.unmount();
    const { w, at } = await opened();
    w.set(
      at(0, "o", {
        rounds: [{ seats: [{ account: A }] }, { seats: [{ account: A }] }],
        lastPeriodChange: BigInt(OPENED),
      }),
    );
    await pass(MINUTE);
    expect([check(), alerts()]).toEqual([null, []]);
  });

  it("cannot send while another request is open in the wallet, says why, and can again after", async () => {
    const answered = heldAnswer();
    const { w, transactions } = await openVote({ answers: { sign: () => answered.promise } });
    await ask(NO);
    const vote = () => inCheck("Vote");
    expect(vote().disabled).toBe(false);
    act(() => void w.services.wallet.signMessage({ account: A, message: "sign in" }).catch(() => undefined));
    expect(vote().disabled).toBe(true);
    expect(explains(vote())).toEqual([expect.stringContaining(OPEN_REQUEST)]);
    await act(async () => answered.reject(rejection()));
    expect([vote().disabled, explains(vote())]).toEqual([false, []]);
    expect(transactions).toEqual([]);
  });
});

describe("the press that confirms", () => {
  it("is not the second one of a double press on the answer, which leaves the check open", async () => {
    const { w, transactions } = await openVote();
    await ask(NO);
    tapOn(inCheck("Vote"));
    await pass(350);
    tapOn(inCheck("Vote"));
    await pass(0);
    expect([answer(), w.walletRequests, posts()]).toEqual([`2${NO}`, [], []]);
    await confirm();
    expect([check(), transactions.length]).toEqual([null, 1]);
  });

  it("sends once, however often and with whatever it is pressed", async () => {
    const answered = heldAnswer();
    const { w, transactions } = await openVote({ answers: { send: () => answered.promise } });
    await ask(NO);
    await pass(500);
    const voteButton = inCheck("Vote");
    fireEvent.click(voteButton);
    fireEvent.click(voteButton);
    act(() => voteButton.focus());
    key("Enter");
    await pass(0);
    expect([transactions.length, posts().length]).toEqual([1, 1]);
    expect(w.walletRequests.filter((method) => method === "sendTransaction")).toHaveLength(1);
    expect([check(), answers(true)]).toEqual([null, []]);
    await act(async () => answered.reject(rejection()));
    await pass(0);
    expect(answers(true)).toEqual([YES, NO, REFUSE]);
  });

  it("gives the focus to the vote's line, also from a part of a date, where it stays when the result comes", async () => {
    files(() => withFile({ type: "datetime" }));
    const answered = heldAnswer();
    await openVote({ changes: { numberOfChoices: TOO_SOON }, answers: { send: () => answered.promise } });
    // What a browser does with Enter in a field of a form.
    await pickDay(() => act(() => document.activeElement?.closest("form")?.requestSubmit()));
    expect(answer()).toBe("2026-11-19 (UTC)");
    await pass(500);
    tapOn(inCheck("Vote"));
    await pass(0);
    const focused = document.activeElement as Element;
    expect(textOf(focused)).toContain("Waiting for your wallet…");
    await act(async () => answered.reject(rejection()));
    await pass(0);
    expect(document.activeElement).toBe(focused);
    expect(textOf(focused)).toContain("You rejected the request in your wallet.");
  });

  it("sends the text of the box as it is then", async () => {
    await openVote();
    const field = box() as HTMLTextAreaElement;
    await ask(NO);
    fireEvent.change(field, { target: { value: "Written while the check was open." } });
    await confirm();
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toContain("Written while the check was open.");
    expect(posts()[0]).not.toContain(TEXT);
  });
});

describe("an answer that is being prepared", () => {
  const isWorking = () => screen.queryAllByRole("status").map(textOf).includes("Checking your votes…");
  const hold = () => {
    const held = deferred<undefined>();
    core.before.mockReturnValueOnce(held.promise);
    return () => act(async () => held.resolve(undefined));
  };

  it("has a line until its check opens", async () => {
    const release = hold();
    await openVote();
    await ask(NO);
    expect([check(), isWorking()]).toEqual([null, true]);
    await release();
    expect([answer(), isWorking()]).toEqual(["2Answer 2, No", false]);
  });

  it("waits for the table of look-alikes, but for Refuse to Arbitrate, which can be sent meanwhile", async () => {
    core.lookAlike = { load: () => new Promise(() => undefined) };
    const { transactions, disputeId } = await openVote();
    await ask(NO);
    expect([check(), isWorking()]).toEqual([null, true]);
    await ask(REFUSE);
    expect(answer()).toBe(`0${REFUSE}`);
    await confirm();
    expect(transactions).toEqual([castVoteData(disputeId, [0n], 0n, 0n)]);
  });

  it("gives way to a later press", async () => {
    for (const isFirstLast of [true, false]) {
      const [first, second] = [hold(), hold()];
      const { view } = await openVote();
      await ask(NO);
      await ask(YES);
      await (isFirstLast ? second : first)();
      expect(check() === null).toBe(!isFirstLast);
      await (isFirstLast ? first : second)();
      expect(answer()).toBe("1Answer 1, Yes");
      view.unmount();
    }
  });

  it("opens no check when the votes changed meanwhile, and says so, or when the account did", async () => {
    const release = hold();
    const { w, at, view } = await openVote();
    await ask(NO);
    w.set(at(2, "oo"));
    await pass(MINUTE);
    expect(alerts()).toEqual([CHANGED]);
    await release();
    expect([check(), alerts()]).toEqual([null, [CHANGED]]);
    view.unmount();
    const releaseOther = hold();
    const { wallet } = await openVote();
    await ask(NO);
    act(() => wallet.changeAccount([B]));
    await releaseOther();
    await pass(0);
    expect([check(), alerts()]).toEqual([null, []]);
  });
});

describe("an answer that core refuses", () => {
  it.each([
    ["not-voting-period", "This period has ended, so nothing was sent."],
    ["nothing-to-send", "Your votes are already cast."],
    ["justification-required", "Write at least 20 characters to explain your vote."],
    ["above-number-of-choices", "This case does not accept this answer."],
    ["invalid-request", "This answer could not be prepared, so nothing was sent."],
  ] as const)(
    "because of %s is told on the card, until it is closed or another one is pressed",
    async (error, says) => {
      await openVote();
      for (const end of [() => press("Close"), () => ask(YES)]) {
        core.before.mockResolvedValueOnce({ ok: false, error });
        await ask(NO);
        expect([check(), alerts()]).toEqual([null, [says]]);
        await end();
        expect(alerts()).toEqual([]);
      }
      expect(answer()).toBe("1Answer 1, Yes");
    },
  );
});
