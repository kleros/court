import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad } from "../../core/index.ts";
import { calldata, type Answer } from "../../core/testing/rpc-fixture.ts";
import { calls, loaded, MINUTE, OPENED, pass, world } from "../../test/case/caseWorld.ts";
import { BINDING, ruled, voted } from "../../test/case/decidedCase.ts";
import { courts, openCase, serve } from "../../test/case/openCase.tsx";
import { deferred } from "../../test/deferred.ts";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

const COUNTER = "getVoteCounter(uint256,uint256)";
const SEAT = "getVote(uint256,uint256,uint256)";
const WAITING = "Votes and justifications appear here when the voting period ends.";
const NONE = "No Justifications for this selection";
const REFUSE = "Refuse to Arbitrate / Invalid";
const NUMBER = 2n ** 256n - 1n;

const reason = (voteID: number, justification: string) => ({ voteID, justification });
const single = (...titles: string[]) => ({ type: "single-select", titles });

let web: ReturnType<typeof serve>;

/** Serves a case file with these answers. */
const withAnswers = (rulingOptions: object, load: Partial<CaseFileLoad> = {}) =>
  core.loadCaseFile.mockResolvedValue(
    loaded({ caseFile: { title: "Case", rulingOptions }, binding: BINDING, ...load }),
  );

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
  web = serve();
  core.loadCaseFile.mockReset();
  withAnswers(single("Yes", "No"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0);
};
const head = () => screen.getByRole("button", { name: /^Dispute History/ });
/** The open history's card. */
const card = () => document.getElementById(head().getAttribute("aria-controls") ?? "");
const text = () => (card()?.textContent ?? "").replaceAll("\u00A0", " ");
const rows = () =>
  [...(card()?.querySelectorAll('[role="radiogroup"] label') ?? [])].map(
    (row) => `${row.querySelector("input")?.checked === true ? "> " : ""}${row.textContent?.replace("\u00A0", " ")}`,
  );
const choose = async (row: string) => {
  fireEvent.click(screen.getByRole("radio", { name: row.replace(" (", "\u00A0(") }));
  await pass(0);
};
/** The arrows of the pager; the library gives them no names. */
const arrows = () =>
  [...(card()?.querySelectorAll("small ~ button") ?? [])] as [HTMLButtonElement, HTMLButtonElement] | [];

/** Opens the case and its history. */
async function openHistory(answers: readonly Answer[]) {
  const w = world([...courts(), ...answers]);
  await openCase(w);
  fireEvent.click(head());
  await pass(0);
  return w;
}

describe("the history card", () => {
  it("is a closed card at first, which reads nothing, and opens and closes by press, Enter and Space", async () => {
    const w = world([...courts(), ...ruled(1n, { period: 4 })]);
    await openCase(w);
    await pass(MINUTE);
    const read = () => w.sent(COUNTER).length + w.sent(SEAT).length + web.asked();
    expect(head().textContent).toBe("Dispute History (Current Round: 1)");
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(card()).toBeNull();
    expect(read()).toBe(0);
    const key = async (key: string) => {
      fireEvent.keyDown(head(), { key });
      fireEvent.keyUp(head(), { key });
      await pass(0);
    };
    for (const change of [() => press(/^Dispute History/), () => key("Enter"), () => key(" ")]) {
      await change();
      expect(head().getAttribute("aria-expanded")).toBe("true");
      expect(card()?.textContent).toContain("Round 1");
      expect(read()).toBeGreaterThan(0);
      await change();
      expect(head().getAttribute("aria-expanded")).toBe("false");
      expect(card()).toBeNull();
    }
    expect(screen.getAllByRole("heading").map(({ tagName }) => tagName)).toEqual(["H1", "H2", "H2", "H2", "H2"]);
  });

  it("stays open from the case's loading on, and has its headings in order", async () => {
    const w = world([...courts(), ...ruled(1n)]);
    const held = deferred<undefined>();
    w.node.before = () => held.promise;
    await openCase(w);
    await press("Dispute History");
    expect(card()?.textContent).toBe("");
    expect(card()?.querySelector(".animate-pulse")).not.toBeNull();
    held.resolve(undefined);
    await pass(0);
    expect(head().textContent).toBe("Dispute History (Current Round: 1)");
    expect(screen.getAllByRole("heading").map(({ tagName, textContent }) => `${tagName} ${textContent}`)).toEqual([
      "H1 Case Details",
      "H2 Case",
      "H2 Evidence",
      "H2 What is your decision?",
      "H2 Dispute History (Current Round: 1)",
      "H3 Round",
      "H3 Votes",
      "H3 Justification",
    ]);
  });

  it("is a skeleton, then could not load, without the rounds, until Retry", async () => {
    const w = world([...courts(), ...ruled(1n)]);
    const held = deferred<undefined>();
    w.node.before = (request) => (calls("getDispute(uint256)", request) ? held.promise : undefined);
    await openCase(w);
    await press("Dispute History");
    expect(text()).toBe("");
    expect(card()?.querySelector(".animate-pulse")).not.toBeNull();
    held.reject(new Error("down"));
    await pass(0);
    expect(card()?.querySelector("[role=alert]")?.textContent).toBe("The dispute history could not load.");
    expect(text()).not.toMatch(/round|votes|\d/i);
    w.node.before = undefined;
    await press("Retry dispute history");
    expect(text()).toContain("2 of 3 votes cast");
  });
});

describe("the rounds of the history", () => {
  const three = { period: 4, rounds: [voted(1n), voted(2n, 2n), voted(1n, 1n, 1n)] };

  it("start with the current one and the court's ruling; another round keeps the chosen answer", async () => {
    web = serve({ reasons: [[reason(0, "First round.")], [], [reason(0, "A."), reason(1, "B.")]] });
    await openHistory(ruled(1n, three));
    const tags = () =>
      [1, 2, 3].map((round) => screen.getByRole("button", { name: `Round ${round}` }).getAttribute("aria-pressed"));
    expect(tags()).toEqual(["false", "false", "true"]);
    expect(text()).toContain("3 of 3 votes cast");
    expect(rows()).toEqual([`${REFUSE} (0)`, "> Yes (3)", "No (0)"]);
    expect(text()).toContain("1 / 2");
    fireEvent.click(arrows()[1] as HTMLElement);
    expect(text()).toContain("2 / 2B.");
    await press("Round 1");
    expect(tags()).toEqual(["true", "false", "false"]);
    expect(text()).toContain("1 of 3 votes cast");
    expect(rows()).toEqual([`${REFUSE} (0)`, "> Yes (1)", "No (0)"]);
    expect(text()).toContain("1 / 1First round.");
    await press("Round 2");
    expect(rows()).toEqual([`${REFUSE} (0)`, "> Yes (0)", "No (2)"]);
    expect(text()).toContain(NONE);
    await choose("No (2)");
    await press("Round 1");
    expect(rows()).toEqual([`${REFUSE} (0)`, "Yes (1)", "> No (0)"]);
  });

  it("have nothing to show for a round that takes votes, and all of an earlier one", async () => {
    const w = await openHistory(ruled(0n, { period: 2, rounds: [voted(1n), voted(2n, 1n)] }));
    expect(text()).toBe(`RoundRound 1Round 2${WAITING}`);
    expect(w.sent(COUNTER)).toEqual([]);
    expect(web.asked()).toBe(0);
    await press("Round 1");
    expect(text()).toContain("1 of 3 votes cast");
    expect(rows()).toEqual([`${REFUSE} (0)`, "Yes (1)", "No (0)"]);
    expect(text()).toContain(NONE);
  });

  it("say when votes appear before the first round is counted", async () => {
    await openHistory(ruled(0n, { period: 2, rounds: [voted()] }));
    expect(text()).toBe(`RoundRound 1${WAITING}`);
  });
});

describe("the answers of a round", () => {
  const TOO_SOON = 2n ** 256n - 1n;

  const UNDETERMINED = "The answer options of this question could not be determined.";

  const unresolvable = {
    caseFile: { title: "Case", realityQuestion: { status: "unresolvable" } },
    reality: { outcome: "derived" },
  } as const;

  it("are all of a list's, Refuse first and the reserved one last, by the case's own words", async () => {
    withAnswers({
      ...single("Yes", "No"),
      reserved: { [`0x${TOO_SOON.toString(16)}`]: "Respondido demasiado pronto" },
    });
    await openHistory(ruled(TOO_SOON, { period: 4, numberOfChoices: NUMBER }));
    expect(rows()).toEqual([`${REFUSE} (0)`, "Yes (0)", "No (0)", "> Respondido demasiado pronto (2)"]);
  });

  it.each<[type: string, options: object, votes: bigint[], ruling: bigint, rows: string[]]>([
    [
      "several answers at once",
      { type: "multiple-select", titles: ["Red", "Blue", "1234", "Yellow"] },
      [12n, 1n, 12n],
      12n,
      [`${REFUSE} (0)`, "> Red / Blue / Yellow (2)", "None of the options (1)"],
    ],
    [
      "a number, most votes first",
      { type: "uint", precision: 0 },
      [41n, 7n, 41n, 7n, 7n, 3n, 0n],
      7n,
      [`${REFUSE} (1)`, "> 6 (3)", "40 (2)", "2 (1)"],
    ],
    ["a day", { type: "datetime" }, [1_700_006_401n], 1_700_006_401n, [`${REFUSE} (0)`, "> 2023-11-15 (1)"]],
    ["a hash", { type: "hash" }, [17n], 17n, [`${REFUSE} (0)`, `> 0x${"0".repeat(62)}10 (1)`]],
  ])("are Refuse and what got a vote for %s", async (_type, options, votes, ruling, expected) => {
    withAnswers(options);
    await openHistory(ruled(ruling, { period: 4, numberOfChoices: NUMBER, rounds: [voted(...votes)] }));
    expect(rows()).toEqual(expected);
  });

  it("have their number where they look alike, and only those", async () => {
    // The third one starts with a Greek letter.
    withAnswers(single("Pay", "Do not pay", "\u03A1ay"));
    await openHistory(ruled(1n, { period: 4, numberOfChoices: 3n }));
    expect(rows()).toEqual([`${REFUSE} (0)`, "> Pay (ruling 1) (2)", "Do not pay (0)", "\u03A1ay (ruling 3) (0)"]);
  });

  it("are drawn as text, whatever they hold", async () => {
    withAnswers(single("<img src=x> **Yes**", "[No](https://a.invalid)"));
    web = serve({ reasons: [[reason(0, "<b>One</b>\n\n# two https://b.invalid")]] });
    await openHistory(ruled(1n, { period: 4 }));
    expect(rows()[1]).toBe("> <img src=x> **Yes** (2)");
    const shown = card()?.querySelector(".whitespace-pre-wrap");
    expect(shown?.textContent).toBe("<b>One</b>\n\n# two https://b.invalid");
    expect(card()?.querySelector("img, b, a, h1")).toBeNull();
  });

  it.each<[why: string, load: Partial<CaseFileLoad>, options: object | undefined, line: string, retry: boolean]>([
    ["its script failed", { script: "failed" }, undefined, "We could not load this case's answer options.", true],
    ["it has none", {}, { type: "single-select", titles: [] }, "This case has no answer options.", false],
    ["it was tampered with", { fallback: "schema" }, single("Yes"), "Invalid or tampered case data.", false],
    [
      "it has too many",
      {},
      single(...Array<string>(256).fill("Yes")),
      "This case has more answers than the court can offer.",
      false,
    ],
    ["their type is not supported", {}, { type: "int" }, "The court does not support this ruling type.", false],
    [
      "their number format cannot be read",
      {},
      { type: "uint", precision: "x" },
      "The number format of this case cannot be read.",
      false,
    ],
    [
      "their question failed its check",
      { reality: { outcome: "invalid", reason: "undecodable-log" } },
      single("Yes"),
      UNDETERMINED,
      false,
    ],
    ["their question has no answer the court can give", unresolvable, single("Yes"), UNDETERMINED, false],
  ])(
    "are not made up when %s: the turnout stays, with why, and Retry where it helps",
    async (_why, load, options, line, retry) => {
      withAnswers(options as object, load);
      await openHistory(ruled(1n, { period: 4 }));
      expect(text()).toContain("2 of 3 votes cast");
      expect(text()).toContain(line);
      expect(card()?.querySelector('[role="radiogroup"]')).toBeNull();
      expect(text()).not.toContain("Justification");
      expect([...(card()?.querySelectorAll("button[aria-label], button[title]") ?? [])]).toHaveLength(retry ? 1 : 0);
      if (!retry) return;
      withAnswers(single("Yes", "No"));
      fireEvent.click(card()?.querySelector("button[title]") as HTMLElement);
      await pass(0);
      expect(rows()).toEqual([`${REFUSE} (0)`, "> Yes (2)", "No (0)"]);
    },
  );
});

describe("the vote counts of the history", () => {
  it("have no number, never 0, while they load and when they failed, until Retry", async () => {
    const w = world([...courts(), ...ruled(1n)]);
    const held = deferred<undefined>();
    w.node.before = (request) => (calls(COUNTER, request) ? held.promise : undefined);
    await openCase(w);
    await press(/^Dispute History/);
    expect(rows()).toEqual([REFUSE, "Yes", "No"]);
    held.reject(new Error("down"));
    await pass(0);
    expect(rows()).toEqual([REFUSE, "Yes", "No"]);
    expect(text()).toContain("The vote counts could not load.");
    w.node.before = undefined;
    await press("Retry vote counts");
    expect(rows()).toEqual([`${REFUSE} (0)`, "Yes (2)", "No (0)"]);
  });

  it("of more seats than can be counted have no number, and that is no failure", async () => {
    await openHistory(ruled(1n, { period: 4, numberOfChoices: 600n, rounds: [{ ...voted(1n), length: 2_049n }] }));
    expect(rows()).toEqual([REFUSE, "> Yes", "No"]);
    expect(text()).not.toContain("could not");
  });
});

describe("the reasons of the history", () => {
  it("are the ones of the chosen answer, one at a time; the pager stops at both ends", async () => {
    web = serve({ reasons: [[reason(0, "One.\nWith a second line."), reason(1, "Two."), reason(2, "Other.")]] });
    await openHistory(ruled(1n, { period: 4, rounds: [voted(1n, 1n, 2n)] }));
    const [back, next] = arrows() as [HTMLButtonElement, HTMLButtonElement];
    expect(text()).toContain("1 / 2One.\nWith a second line.");
    expect(screen.getByRole("navigation", { name: "Justification pages" }).textContent).toBe("1 / 2");
    fireEvent.click(back);
    expect(text()).toContain("1 / 2One.");
    fireEvent.click(next);
    expect(text()).toContain("2 / 2Two.");
    fireEvent.click(next);
    expect(text()).toContain("2 / 2Two.");
    fireEvent.click(back);
    expect(text()).toContain("1 / 2One.");
    fireEvent.click(next);
    await choose("No (1)");
    expect(text()).toContain("1 / 1Other.");
    await choose("Yes (2)");
    expect(text()).toContain("1 / 2One.");
  });

  it("are a skeleton while they load, could not load when the service is down, until Retry", async () => {
    web = serve({ reasons: [[reason(0, "Because.")]] });
    const w = world([...courts(), ...ruled(1n, { period: 4 })]);
    const held = deferred<undefined>();
    // The seats are read in a bundle, which holds the data of each read.
    const seat = calldata(SEAT).slice(2);
    w.node.before = ({ data }) => (data?.includes(seat) === true ? held.promise : undefined);
    await openCase(w);
    await press(/^Dispute History/);
    expect(text()).not.toContain(NONE);
    expect(card()?.querySelector(".animate-pulse")).not.toBeNull();
    web.reasons(false);
    held.reject(new Error("down"));
    await pass(0);
    expect(text()).toContain("The justifications could not load.");
    expect(text()).not.toContain(NONE);
    w.node.before = undefined;
    web.reasons(true);
    await press("Retry justifications");
    expect(text()).toContain("1 / 1Because.");
  });

  it("stand under their answer also when the case does not list it, or its votes could not be counted", async () => {
    web = serve({ reasons: [[reason(0, "Because.")]] });
    const w = world([...courts(), ...ruled(3n, { period: 4, numberOfChoices: 3n })]);
    await openCase(w);
    await press(/^Dispute History/);
    expect(rows()).toEqual([`${REFUSE} (0)`, "Yes (0)", "No (0)", "> Unknown Choice (2)"]);
    expect(text()).toContain("1 / 1Because.");
    cleanup();

    withAnswers({ type: "uint", precision: 0 });
    const numbers = world([...courts(), ...ruled(17n, { period: 4, numberOfChoices: 20n })]);
    numbers.node.before = (request) => {
      if (calls(COUNTER, request)) throw new Error("down");
    };
    await openCase(numbers);
    await press(/^Dispute History/);
    expect(text()).toContain("The vote counts could not load.");
    expect(rows()).toEqual([REFUSE, "> 16"]);
    expect(text()).toContain("1 / 1Because.");
  });

  it("are none for an answer nobody justified, and without a choice", async () => {
    await openHistory(ruled(1n, { period: 4 }));
    expect(text()).toContain(NONE);
    expect(arrows()).toEqual([]);
  });
});
