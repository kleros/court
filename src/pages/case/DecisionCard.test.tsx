import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerOptions,
  type CaseFileLoad,
  type ExecutedRulingResult,
  type NumberDisplay,
  type RoundCause,
  type RoundCauseResult,
} from "../../core/index.ts";
import type { CaseFileView, CaseRounds, SectionData } from "../../data/index.ts";
import { loaded, MINUTE, OPENED, pass, world } from "../../test/case/caseWorld.ts";
import { appliedLog, BINDING, created, ruled, voted } from "../../test/case/decidedCase.ts";
import { courts, openCase, serve } from "../../test/case/openCase.tsx";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { DecisionCard } from "./DecisionCard.tsx";
import { caseDecision } from "./decisionText.ts";
import { rulingPill } from "./rulingPill.tsx";

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>(),
  /** Changes what the read of the applied ruling gives. */
  executed: undefined as ((read: object) => object) | undefined,
}));

vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  const readExecutedRuling: typeof original.readExecutedRuling = async (...input) => {
    const read = await original.readExecutedRuling(...input);
    return (core.executed?.(read) ?? read) as typeof read;
  };
  return { ...original, loadCaseFile: core.loadCaseFile, readExecutedRuling };
});
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

const QUESTION = "Should their claim be paid out?";
const CLAIM = {
  question: QUESTION,
  rulingOptions: { type: "single-select", titles: ["Accept the claim", "Reject the claim"] },
};
const YES_NO = { question: "Does the tag comply?", rulingOptions: { type: "single-select", titles: ["Yes", "No"] } };

const REFUSE = "“Refuse to Arbitrate / Invalid”";
const NOT_YET = "The ruling has not been executed yet.";
const HOW_FAILED = "How this ruling was reached could not load.";
const WINNER_FAILED = "The winner in this case could not load.";
const NO_ANSWERS = "We could not load this case's answer options.";

/** A read with this answer; without one it is under way, unless `isError`. */
const read = <T,>(data: T | undefined, errorTitle = "", isError = false): SectionData<T> => ({
  isPending: data === undefined && !isError,
  isError,
  data,
  errorTitle,
  onRetry: vi.fn(),
});
const failed = <T,>(errorTitle: string): SectionData<T> => read<T>(undefined, errorTitle, true);

const known = (cause: Partial<RoundCause>): RoundCauseResult => ({
  status: "known",
  cause: {
    votes: 3n,
    commits: 0n,
    tally: "most-votes",
    ruling: 1n,
    multipleRounds: false,
    source: "counter",
    ...cause,
  },
});
const byVotes = (ruling: bigint) => known({ ruling });
const byDefault = (defaulted: RoundCause["defaulted"], multipleRounds = false) =>
  known({ tally: "tied", defaulted, multipleRounds, ruling: 0n });

const applied = (ruling: bigint, courtRuling: bigint, reason = "unknown"): ExecutedRulingResult =>
  ({
    status: "applied",
    applied: ruling,
    courtRuling,
    sameAsCourt: ruling === courtRuling,
    ...(ruling === courtRuling ? {} : { reason: { status: reason } }),
  }) as unknown as ExecutedRulingResult;
const NOT_EXECUTED: ExecutedRulingResult = { status: "not-executed" };
/** Votes that still did not give the court's ruling when all was read again. */
const DISAGREE: RoundCauseResult = { status: "unreadable", reason: "inconsistent" };

interface Shown {
  readonly ruling?: SectionData<bigint> | bigint;
  readonly rounds?: SectionData<CaseRounds>;
  readonly cause?: SectionData<RoundCauseResult> | RoundCauseResult;
  readonly executed?: SectionData<ExecutedRulingResult> | ExecutedRulingResult;
  /** The case file; none: it is not shown. */
  readonly caseFile?: object;
  readonly file?: CaseFileView;
  readonly numbers?: NumberDisplay;
  /** The rulings whose answers look alike; none by default. */
  readonly lookAlikes?: readonly bigint[];
}

const toRead = <T extends object>(value: SectionData<T> | T): SectionData<T> =>
  "onRetry" in value ? value : read(value);

/** Draws the card, and the pill beside it, for these answers of the reads. */
function show(given: Shown) {
  const { ruling = 1n, cause = byVotes(1n), executed = NOT_EXECUTED, numbers = "dec", lookAlikes = [] } = given;
  const caseFile = "caseFile" in given ? given.caseFile : CLAIM;
  const load = caseFile === undefined ? undefined : loaded({ caseFile });
  const file: CaseFileView = given.file ?? { status: "loaded", outcome: "ok", load, onRetry: undefined };
  const { rulingOptions } = (caseFile ?? {}) as { rulingOptions?: object };
  const answers = {
    options: answerOptions(rulingOptions, { reality: false }),
    lookAlikes: { every: false, rulings: lookAlikes, positions: [] },
    numbers,
  } as const;
  const [rulingRead, causeRead, appliedRead] = [
    typeof ruling === "bigint" ? read(ruling) : ruling,
    toRead(cause),
    toRead(executed),
  ];
  const facts = caseDecision(rulingRead.data, causeRead.data, appliedRead.data, answers);
  const { container } = render(
    <DecisionCard
      rounds={given.rounds ?? read({} as CaseRounds)}
      ruling={rulingRead}
      cause={causeRead}
      applied={appliedRead}
      facts={facts}
      file={file}
      shown={load}
      answers={answers}
      onNumbersChange={vi.fn()}
    />,
  );
  const pill = render(<>{rulingPill(facts, answers, file)}</>).container;
  return { container, pill: pill.textContent === "" ? undefined : pill.textContent };
}

/** The button beside Refuse to Arbitrate, and the explanation it opens. */
const HELP = "[aria-label='About Refuse to Arbitrate']";
const EXPLAINED =
  "Refuse to Arbitrate is the court's result when the last round's votes tie, when no vote is counted in it, or when it gets the most votes. What it leads to is decided by the contract that created this case.";

/** What the box of the decision reads, line by line; "..." for what loads, nothing without the box. */
function lines(container: Element) {
  const box = container.cloneNode(true) as Element;
  // A failure's sentence is there twice, once for screen readers; the "?" is no word of the decision.
  for (const each of box.querySelectorAll(`.sr-only, ${HELP}`)) each.remove();
  for (const each of box.querySelectorAll(".animate-pulse")) each.textContent = "...";
  const children = [...(box.querySelector(".flex-1.wrap-anywhere")?.children ?? [])];
  return children.map((line) => (line.textContent ?? "").replaceAll("\u00A0", "").trim()).filter((line) => line !== "");
}
const retries = (container: Element) =>
  [...container.querySelectorAll(`button:not(${HELP})`)].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );

describe("the decision of a real case", () => {
  const TAG = {
    question: "Does the tag comply with the required criteria?",
    rulingOptions: { titles: ["Yes, Add It", "No, Don't Add It"] },
  };
  const FUNDED = "was fully funded for an appeal, so it won without a new round.";

  it.each<[name: string, given: Shown, pill: string, lines: string[]]>([
    [
      "Mainnet 1215",
      { ruling: 2n, cause: byVotes(2n), executed: applied(1n, 2n) },
      "Jurors ruled: Reject the claim",
      ["The winner in this case was: “Accept the claim”.", "The jurors ruled “Reject the claim”."],
    ],
    [
      "Mainnet 1680",
      { ruling: 0n, cause: byVotes(0n), executed: applied(2n, 0n, "confirmed"), caseFile: YES_NO },
      "Jurors ruled: Refuse to Arbitrate / Invalid",
      ["The winner in this case was: “No”.", `The jurors ruled ${REFUSE}. Only “No” ${FUNDED}`],
    ],
    [
      "Mainnet 1495",
      { ruling: 0n, cause: byDefault("tie"), executed: applied(2n, 0n, "confirmed"), caseFile: YES_NO },
      "Court’s ruling: Refuse to Arbitrate / Invalid",
      [
        "The winner in this case was: “No”.",
        `The votes tied, so the court defaulted to ${REFUSE}. Only “No” ${FUNDED}`,
      ],
    ],
    [
      "Mainnet 1678",
      { ruling: 0n, cause: byDefault("tie"), executed: applied(2n, 0n) },
      "Court’s ruling: Refuse to Arbitrate / Invalid",
      ["The winner in this case was: “Reject the claim”.", `The votes tied, so the court defaulted to ${REFUSE}.`],
    ],
    [
      "Gnosis 900",
      { ruling: 0n, cause: byDefault("no-reveal"), executed: applied(0n, 0n), caseFile: TAG },
      "Court’s ruling: Refuse to Arbitrate / Invalid",
      [`The winner in this case was: ${REFUSE}.`, `No vote was revealed, so the court defaulted to ${REFUSE}.`],
    ],
    [
      "Gnosis 939",
      { ruling: 0n, cause: byDefault("tie", true), executed: applied(2n, 0n, "confirmed"), caseFile: TAG },
      "Court’s ruling: Refuse to Arbitrate / Invalid",
      [
        "The winner in this case was: “No, Don't Add It”.",
        `The last round’s votes tied, so the court defaulted to ${REFUSE}. Only “No, Don't Add It” ${FUNDED}`,
      ],
    ],
    [
      "Gnosis 772",
      { ruling: 1n, cause: known({ multipleRounds: true }), executed: applied(1n, 1n), caseFile: TAG },
      "Jurors ruled: Yes, Add It",
      ["The winner in this case was: “Yes, Add It”."],
    ],
  ])("%s", (_name, given, pill, expected) => {
    const shown = show(given);
    expect(lines(shown.container)).toEqual(expected);
    expect(shown.pill).toBe(pill);
    expect(shown.container.textContent).not.toContain("The court ruled");
    const { question = QUESTION } = (given.caseFile ?? {}) as { question?: string };
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(`Question${question}`);
  });
});

describe("the decision while a read of it is missing", () => {
  it("is a skeleton under its question until the ruling and what was applied are known", () => {
    for (const missing of [
      { ruling: read<bigint>(undefined) },
      { rounds: read<CaseRounds>(undefined) },
      { executed: read<ExecutedRulingResult>(undefined) },
    ]) {
      const { container } = show(missing);
      expect(container.textContent).toBe(`Question${QUESTION}`);
      expect(container.querySelector(".animate-pulse")).not.toBeNull();
    }
  });

  it("has the winner, and loads how the ruling was reached in its own line", () => {
    const cause = read<RoundCauseResult>(undefined);
    const { container, pill } = show({ cause, executed: applied(2n, 1n, "confirmed") });
    expect(lines(container)).toEqual([
      "The winner in this case was: “Reject the claim”.",
      "...Only “Reject the claim” was fully funded for an appeal, so it won without a new round.",
    ]);
    expect(pill).toBeUndefined();
    expect(lines(show({ cause }).container)).toEqual(["...", NOT_YET]);
  });

  it("names neither the jurors nor the court when how it was reached could not be read, with Retry and no pill", () => {
    const cause = failed<RoundCauseResult>(HOW_FAILED);
    const unexecuted = show({ ruling: 0n, cause });
    expect(lines(unexecuted.container)).toEqual([`Ruling: ${REFUSE}.`, `${NOT_YET} ${HOW_FAILED}`]);
    expect(unexecuted.pill).toBeUndefined();
    expect(retries(unexecuted.container)).toEqual(["Retry how the ruling was reached"]);
    fireEvent.click(unexecuted.container.querySelector(`button:not(${HELP})`) as HTMLElement);
    expect(cause.onRetry).toHaveBeenCalledTimes(1);
    const executed = show({ ruling: 0n, cause, executed: applied(2n, 0n) });
    expect(lines(executed.container)).toEqual([
      "The winner in this case was: “Reject the claim”.",
      `Ruling: ${REFUSE}. ${HOW_FAILED}`,
    ]);
  });

  it("has the winner, and the ruling without how it was reached or Retry, when the round has too many seats to tell", () => {
    const cause = { status: "unreadable", reason: "too-many-seats" } as const;
    const winner = "The winner in this case was: “Reject the claim”.";
    for (const [executed, expected] of [
      [NOT_EXECUTED, [`Ruling: ${REFUSE}.`, NOT_YET]],
      [applied(2n, 0n), [winner, `Ruling: ${REFUSE}.`]],
    ] as const) {
      const { container, pill } = show({ ruling: 0n, cause, executed });
      expect(lines(container)).toEqual(expected);
      expect(retries(container)).toEqual([]);
      expect(pill).toBeUndefined();
    }
  });

  it("is how the jurors ruled, with Retry, when what was applied could not be read", () => {
    const executed = failed<ExecutedRulingResult>(WINNER_FAILED);
    const { container, pill } = show({ executed });
    expect(lines(container)).toEqual(["The jurors ruled “Accept the claim”.", WINNER_FAILED]);
    expect(pill).toBe("Jurors ruled: Accept the claim");
    expect(retries(container)).toEqual(["Retry winner"]);
    fireEvent.click(container.querySelector("button") as HTMLElement);
    expect(executed.onRetry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the applied ruling was read with", { executed: applied(1n, 2n) }],
    ["the votes give", { cause: byVotes(2n) }],
    ["the votes of a second read also give", { cause: DISAGREE, executed: applied(1n, 1n) }],
    [
      "the votes of a second read, before the contract applied yet another, give",
      { cause: DISAGREE, executed: applied(2n, 1n) },
    ],
  ])("says no more than the ruling when %s another ruling of the court", (_what, given: Shown) => {
    const cause = { ...toRead(given.cause ?? byVotes(1n)), errorTitle: HOW_FAILED };
    const { container, pill } = show({ ...given, cause });
    expect(lines(container)).toEqual(["Ruling: “Accept the claim”.", HOW_FAILED]);
    expect(pill).toBeUndefined();
    expect(retries(container)).toEqual(["Retry how the ruling was reached"]);
  });

  it("could not load when the ruling or the rounds could not, and Retry reads what failed", () => {
    const ruling = failed<bigint>("The ruling could not load.");
    const rounds = failed<CaseRounds>("rounds");
    for (const [given, asked, other] of [
      [{ ruling }, ruling, rounds],
      [{ ruling: { ...read(1n), errorTitle: ruling.errorTitle }, rounds }, rounds, ruling],
    ] as const) {
      vi.mocked(ruling.onRetry).mockClear();
      const { container } = show(given);
      expect(container.querySelector("[role=alert]")?.textContent).toBe("The ruling could not load.");
      expect(lines(container)).toEqual([]);
      fireEvent.click(container.querySelector("button") as HTMLElement);
      expect(asked.onRetry).toHaveBeenCalledTimes(1);
      expect(other.onRetry).not.toHaveBeenCalled();
    }
  });
});

describe("a ruling the case file does not name", () => {
  const onRetry = vi.fn();
  const waiting: CaseFileView = { status: "loaded", outcome: "options-not-loaded", load: undefined, onRetry };

  it("is unknown where another load would not help: a flagged file, no answers, or no answer of the case", () => {
    for (const [given, second] of [
      [
        { caseFile: undefined, file: { status: "loaded", outcome: "flagged", load: undefined, onRetry: undefined } },
        [],
      ],
      [{ caseFile: { question: QUESTION } }, []],
      [{ ruling: 9n, cause: byVotes(9n) }, []],
    ] as [Shown, string[]][]) {
      const { container, pill } = show({
        ...given,
        executed: { status: "unreadable", reason: "no-ruling-log" } as never,
      });
      expect(lines(container)).toEqual(["The jurors ruled “Unknown Choice”.", ...second]);
      expect(pill).toBe("Jurors ruled: Unknown Choice");
      expect(container.querySelector(".text-lg:not(h2)")).toBeNull();
    }
  });

  it("is the winner under that name when it is the court's own", () => {
    const { container } = show({ ruling: 9n, cause: byVotes(9n), executed: applied(9n, 9n) });
    expect(lines(container)).toEqual(["The winner in this case was: “Unknown Choice”."]);
  });

  it("is no winner when only the contract applied it; the card says so when it knows the answers", () => {
    const outside = "The contract applied a ruling that is not one of this case's options.";
    expect(lines(show({ executed: applied(9n, 1n, "confirmed") }).container)).toEqual([
      "The jurors ruled “Accept the claim”.",
      outside,
    ]);
    const unknown = show({ executed: applied(9n, 1n), caseFile: { question: QUESTION } });
    expect(lines(unknown.container)).toEqual(["The jurors ruled “Unknown Choice”."]);
  });

  it("is waited for where it may still load: Retry stands once in its place, and there is no pill", () => {
    const caseFile = { question: QUESTION };
    const one = show({ caseFile, file: waiting });
    expect(lines(one.container)).toEqual([NO_ANSWERS, NOT_YET]);
    expect(retries(one.container)).toEqual(["Retry answer options"]);
    fireEvent.click(one.container.querySelector("button") as HTMLElement);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(one.pill).toBeUndefined();
    const both = show({ caseFile, file: waiting, executed: applied(2n, 1n, "confirmed") });
    expect(lines(both.container)).toEqual([NO_ANSWERS]);
    const loading = show({ caseFile, file: { status: "loading", load: loaded({ caseFile }) } });
    expect(lines(loading.container)).toEqual(["...", NOT_YET]);
    expect(loading.pill).toBeUndefined();
  });

  it("does not keep Refuse to Arbitrate waiting, whose name is the court's", () => {
    for (const file of [waiting, { status: "loading", load: undefined } as const]) {
      const { container, pill } = show({
        ruling: 0n,
        cause: byVotes(0n),
        executed: applied(0n, 0n),
        caseFile: undefined,
        file,
      });
      expect(lines(container)).toEqual([`The winner in this case was: ${REFUSE}.`]);
      expect(pill).toBe("Jurors ruled: Refuse to Arbitrate / Invalid");
    }
  });
});

describe("the explanation of Refuse to Arbitrate", () => {
  const helps = (container: Element) => [...container.querySelectorAll<HTMLElement>(HELP)];
  const explained = (container: Element) =>
    [...container.querySelectorAll("p")].filter(({ textContent }) => textContent === EXPLAINED);
  const tie = byDefault("tie");

  it("opens under the sentence that names it first, from the button beside its name", () => {
    for (const [executed, sentence] of [
      [applied(0n, 0n), `The winner in this case was: ${REFUSE}\u00A0?.`],
      [applied(2n, 0n), `The votes tied, so the court defaulted to ${REFUSE}\u00A0?.`],
    ] as const) {
      const { container } = show({ ruling: 0n, cause: tie, executed });
      expect(explained(container)).toEqual([]);
      expect(helps(container)).toHaveLength(1);
      fireEvent.click(helps(container)[0] as HTMLElement);
      const [note, ...others] = explained(container);
      expect(others).toEqual([]);
      expect(note?.parentElement?.textContent?.split(EXPLAINED)[0]?.trim()).toBe(sentence);
    }
  });

  it("is not there for a decision that does not name ruling 0", () => {
    // An answer of the case with the same words is not the court's refusal.
    const words = {
      question: QUESTION,
      rulingOptions: { type: "single-select", titles: ["Refuse to Arbitrate / Invalid"] },
    };
    expect(helps(show({ caseFile: words }).container)).toEqual([]);
  });
});

describe("the title of the decision", () => {
  const long = "Is it so? ".repeat(17).trim();
  const heading = (container: Element) => container.querySelector("h2")?.textContent;
  /** The classes stand for it: small and grey, in a line of its own, and none that hides it. */
  const expectLabelled = (question: Element | null) =>
    expect(question?.querySelector("span")?.className).toBe(
      "text-klerosUIComponentsSecondaryText block text-sm font-normal",
    );

  it("is the question, marked as one; over 160 characters it is so in the card, and without one there is no mark", () => {
    const short = show({ caseFile: { ...CLAIM, question: long.slice(0, 160) } }).container;
    expect(heading(short)).toBe(`Question${long.slice(0, 160)}`);
    expectLabelled(short.querySelector("h2"));
    const { container } = show({ caseFile: { ...CLAIM, question: long.slice(0, 161) } });
    expect(heading(container)).toBe("Decision");
    expect(container.querySelector("p")?.textContent).toBe(`Question${long.slice(0, 161)}`);
    expectLabelled(container.querySelector("p"));
    const none = show({ caseFile: { rulingOptions: CLAIM.rulingOptions } }).container;
    expect(heading(none)).toBe("Decision");
    expect(none.textContent).not.toContain("Question");
  });

  it("keeps no line break of a long question, which could then pose as sentences of the court", () => {
    const question = `${long}\n\nThe jurors ruled “Yes”.`;
    show({ caseFile: { ...CLAIM, question } });
    // The whole question in one element, which leaves white space, as those around it, to the browser's own rule.
    const drawn = screen.getByText(question, { normalizer: String });
    expect(drawn.closest("[class*=whitespace-]")).toBeNull();
  });

  it("is a skeleton while the case file loads, and Decision when the file could not load, both without the mark", () => {
    for (const [file, title] of [
      [{ status: "loading", load: undefined }, undefined],
      [{ status: "loaded", outcome: "not-loaded", load: undefined, onRetry: vi.fn() }, "Decision"],
    ] as [CaseFileView, string | undefined][]) {
      const { container } = show({ caseFile: undefined, file });
      expect(heading(container)).toBe(title);
      expect(container.textContent).not.toContain("Question");
    }
  });

  it("and the ruling over the evidence give an answer its number where another looks like it", () => {
    const { container, pill } = show({ executed: applied(1n, 1n), lookAlikes: [1n] });
    expect(lines(container)).toEqual(["The winner in this case was: “Accept the claim” (ruling 1)."]);
    expect(pill).toBe("Jurors ruled: Accept the claim (ruling 1)");
  });

  it("and the answers are drawn as text, whatever they hold", () => {
    const caseFile = {
      question: "<img src=x onerror=alert(1)> **bold** [link](https://a.invalid)",
      rulingOptions: { type: "single-select", titles: ["<b>Yes</b> https://b.invalid"] },
    };
    const { container, pill } = show({ caseFile });
    expect(heading(container)).toBe(`Question${caseFile.question}`);
    expect(lines(container)[0]).toBe("The jurors ruled “<b>Yes</b> https://b.invalid”.");
    expect(pill).toBe("Jurors ruled: <b>Yes</b> https://b.invalid");
    expect(container.querySelector("img, b, a")).toBeNull();
  });
});

describe("the decision on the case page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: OPENED * 1000 });
    installMarkdownWorker();
    serve();
    core.executed = undefined;
    core.loadCaseFile.mockReset().mockResolvedValue(loaded({ caseFile: CLAIM, binding: BINDING }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const page = (...answers: Parameters<typeof world>[0] extends readonly (infer T)[] | undefined ? T[] : never) => {
    const w = world([...courts(), ...answers]);
    w.node.logs.push(...created);
    return w;
  };
  const press = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name }));
    await pass(0);
  };
  const decision = () => lines(document.body);

  it.each([0, 1, 2, 3])("is not there in period %d", async (period) => {
    await openCase(page(...ruled(1n, { period })));
    expect(document.body.textContent).not.toMatch(/The jurors ruled|The winner|could not load/);
    expect(screen.getAllByRole("heading").map(({ tagName, textContent }) => `${tagName} ${textContent}`)).toEqual([
      "H1 Case Details",
      "H2 Evidence (0)",
      `H2 Question${QUESTION}`,
      "H2 Dispute History (Current Round: 1)",
    ]);
  });

  it("stands between the evidence and the history, first as the ruling, then as what the contract applied", async () => {
    const w = page(...ruled(1n, { period: 4 }));
    const logs: unknown[] = [];
    w.node.before = ({ method, topics }) => {
      if (method === "eth_getLogs") logs.push(topics?.[0]);
    };
    await openCase(w);
    expect(screen.getAllByRole("heading").map(({ tagName, textContent }) => `${tagName} ${textContent}`)).toEqual([
      "H1 Case Details",
      "H2 Evidence (0)",
      `H2 Question${QUESTION}`,
      "H2 Dispute History (Current Round: 1)",
    ]);
    expect(decision()).toEqual(["The jurors ruled “Accept the claim”.", NOT_YET]);
    expect(logs).not.toContain(appliedLog(2n).topics[0]);
    w.set(courts(), ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(2n));
    await pass(MINUTE);
    expect(decision()).toEqual([
      "The winner in this case was: “Reject the claim”.",
      "The jurors ruled “Accept the claim”.",
    ]);
    expect(logs).toContain(appliedLog(2n).topics[0]);
  });

  it("says no more than the ruling when the votes do not agree with it, until Retry finds that they do", async () => {
    const votes = { period: 4, rounds: [voted(1n, 1n)] };
    const w = page(...ruled(0n, votes));
    await openCase(w);
    expect(decision()).toEqual([`Ruling: ${REFUSE}.`, `${NOT_YET} ${HOW_FAILED}`]);
    w.set(courts(), ruled(1n, votes));
    await press("Retry how the ruling was reached");
    expect(decision()).toEqual(["The jurors ruled “Accept the claim”.", NOT_YET]);
  });

  it("says no winner when the applied ruling was read with another ruling of the court", async () => {
    core.executed = (given) => ({ ...given, courtRuling: 2n });
    const w = page(...ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(2n));
    await openCase(w);
    expect(decision()).toEqual(["Ruling: “Accept the claim”.", HOW_FAILED]);
    core.executed = undefined;
    await press("Retry how the ruling was reached");
    expect(decision()).toEqual([
      "The winner in this case was: “Reject the claim”.",
      "The jurors ruled “Accept the claim”.",
    ]);
  });

  it("switches how numbers are written, here and in the history; other answers have no such switch", async () => {
    const file = { question: QUESTION, rulingOptions: { type: "uint", precision: 0 } };
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: file, binding: BINDING }));
    await openCase(page(...ruled(256n, { period: 4, numberOfChoices: 2n ** 256n - 1n })));
    await press("Dispute History (Current Round: 1)");
    const hex = `0x${"0".repeat(62)}ff`;
    const answer = () => document.body.querySelector('[aria-label="Votes"]')?.textContent;
    expect(decision()[0]).toBe("The jurors ruled “255”.");
    expect(answer()).toContain("255");
    expect(answer()).not.toContain(hex);
    const labels = screen.getAllByRole("radio").map((radio) => radio.closest("label")?.textContent);
    expect(labels.slice(0, 3)).toEqual(["Decimal", "Scientific", "Hex"]);
    fireEvent.click(screen.getByRole("radio", { name: "Hex" }));
    expect(decision()[0]).toBe(`The jurors ruled “${hex}”.`);
    expect(answer()).toContain(hex);
    expect(answer()).not.toContain("255");
  });

  it("has no switch of the number's form for a list of answers", async () => {
    await openCase(page(...ruled(1n, { period: 4 })));
    expect(screen.queryByRole("radio")).toBeNull();
  });
});
