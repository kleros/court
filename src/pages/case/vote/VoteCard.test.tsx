import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad } from "../../../core/index.ts";
import { memoryStorage, rejection } from "../../../core/testing/vote-fixture.ts";
import { A, B, world as caseWorld, HOUR, loaded, MINUTE, OPENED, pass } from "../../../test/case/caseWorld.ts";
import { openCase, serve } from "../../../test/case/openCase.tsx";
import {
  answers,
  box,
  chain,
  check,
  draftKey,
  explains,
  group,
  heading,
  isViolet,
  NO,
  NOT_READ,
  open,
  OPEN_REQUEST,
  openVote,
  press,
  QUESTION,
  REFUSE,
  Routes,
  said,
  skeletons,
  TEXT,
  textOf,
  vote,
  votedFor,
  withFile,
  world,
  write,
  YES,
  YES_NO,
} from "../../../test/case/voteCard.tsx";
import { deferred } from "../../../test/deferred.ts";
import { attributesOf } from "../../../test/ui/attributes.ts";
import { heldAnswer } from "../../../test/wallet/coreWalletDouble.ts";
import { createConnectedTestWallet, createTestWallet } from "../../../test/wallet/testWallet.ts";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../../env.ts", async (importOriginal) =>
  (await import("../../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../../env.ts")>()),
);

const TOO_SOON = 2n ** 256n - 1n;
const EVERY = [YES, NO, REFUSE];

const CONNECT = "Connect your wallet to see whether you were drawn in this case.";
const READING = "Reading your votes…";
const NOT_DRAWN = "You were not drawn in the current round.";
const NOT_YET = "This version cannot commit or reveal votes yet.";
const NOT_COMMITTED = "You did not commit a vote in the previous period. You cannot vote anymore.";
const WAITING = "Waiting for the vote result.";
const ONLY_REFUSE = "You can only refuse to arbitrate.";
const AFTER_REFRESH = "If this stays the same after you refresh the page, refuse to arbitrate.";
const NOT_LOADED = "We could not load this case's answer options.";

/** The case file of the next cases. */
const files = (load: () => Promise<CaseFileLoad>) => core.loadCaseFile.mockImplementation(load);
const never = () => new Promise<never>(() => undefined);
const down = () => Promise.reject(new Error("down"));

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  serve();
  core.loadCaseFile.mockReset();
  files(() => withFile(YES_NO));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Answers = "live" | "off" | "none";
const expectAnswers = (expected: Answers) => {
  expect([answers(true), answers(false)]).toEqual([expected === "live" ? EVERY : [], expected === "off" ? EVERY : []]);
};

describe("the vote card", () => {
  const FOR_NO = "You voted for: “No”.";
  const share = (of: string) => `You voted for: “No” with ${of} votes.`;
  /** Votes left behind by a period that ended. */
  const lost = (of: string) => `${of} votes was not committed and cannot be cast anymore.`;

  it.each<[who: string, period: number, seats: string | undefined, says: string[], answers: Answers]>([
    ["nobody, in the Voting period,", 2, undefined, [CONNECT], "off"],
    ["nobody, in the Appeal period,", 3, undefined, [CONNECT], "none"],
    ["a juror, in the Evidence period,", 0, "o", ["Waiting for evidence."], "off"],
    ["an account without a seat, in the Evidence period,", 0, "", [NOT_DRAWN], "off"],
    ["an account without a seat, in the Voting period,", 2, "", [NOT_DRAWN], "off"],
    ["an account without a seat, in the Appeal period,", 3, "", [NOT_DRAWN], "none"],
    ["a juror with a vote to cast", 2, "o", [], "live"],
    ["a juror with one of two votes to cast", 2, "vo", [share("1 of your 2")], "live"],
    ["a juror who voted", 2, "v", [FOR_NO, WAITING], "none"],
    ["a juror who voted, in the Appeal period,", 3, "vv", [FOR_NO, WAITING], "none"],
    ["a juror who did not vote", 3, "oo", ["You did not cast a vote."], "none"],
    [
      "a juror who missed one of two votes",
      3,
      "vo",
      [share("1 of your 2"), WAITING, "1 of your 2 votes was not cast."],
      "none",
    ],
    [
      "a juror who missed two of three votes",
      3,
      "ovo",
      [share("1 of your 3"), WAITING, "2 of your 3 votes were not cast."],
      "none",
    ],
  ])("tells %s in a court with open votes what stands", async (_who, period, seats, says, expected) => {
    await open(world(chain(period, seats ?? "o")), seats !== undefined);
    expect(textOf(heading())).toBe(`Question${QUESTION}`);
    expect(said()).toBe(says.join(""));
    expectAnswers(expected);
    expect(isViolet()).toBe(expected === "live");
    expect(screen.queryAllByRole("alert")).toEqual([]);
  });

  it.each<[who: string, period: number, seats: string | undefined, says: string[], answers: Answers, violet: boolean]>([
    ["nobody, in the Commit period,", 1, undefined, [CONNECT], "off", false],
    ["an account without a seat, in the Commit period,", 1, "", [NOT_DRAWN], "off", false],
    ["a juror with a vote to commit", 1, "o", [NOT_YET], "off", true],
    ["a juror with one of two votes to commit", 1, "co", [NOT_YET], "off", true],
    ["a juror who committed", 1, "c", [NOT_YET], "off", false],
    ["a juror with a vote to reveal", 2, "c", [NOT_YET], "off", true],
    ["a juror with one of three votes to reveal", 2, "ocr", [NOT_YET], "off", true],
    ["a juror who revealed", 2, "rr", [FOR_NO, WAITING], "none", false],
    [
      "a juror who committed and revealed one of two votes",
      2,
      "ro",
      [share("1 of your 2"), WAITING, lost("1 of your 2")],
      "none",
      false,
    ],
    ["a juror who committed nothing", 2, "o", [NOT_COMMITTED], "off", false],
    ["a juror who committed nothing, in the Appeal period,", 3, "o", [NOT_COMMITTED], "none", false],
    ["a juror who did not reveal", 3, "c", [NOT_YET], "none", false],
    ["a juror who revealed, in the Appeal period,", 3, "r", [FOR_NO, WAITING], "none", false],
    [
      "a juror who revealed one of two votes",
      3,
      "rc",
      [share("1 of your 2"), WAITING, "1 of your 2 votes was not revealed."],
      "none",
      false,
    ],
    [
      "a juror who revealed one vote, not another, and committed no third",
      3,
      "roc",
      [share("1 of your 3"), WAITING, lost("1 of your 3"), "1 of your 3 votes was not revealed."],
      "none",
      false,
    ],
    [
      "a juror who committed one of three votes",
      3,
      "roo",
      [share("1 of your 3"), WAITING, "2 of your 3 votes were not committed and cannot be cast anymore."],
      "none",
      false,
    ],
  ])("tells %s in a court with hidden votes what stands", async (_who, period, seats, says, expected, violet) => {
    await open(world(chain(period, seats ?? "o", true)), seats !== undefined);
    expect(said()).toBe(says.join(""));
    expectAnswers(expected);
    expect(isViolet()).toBe(violet);
    expect(screen.queryAllByRole("alert")).toEqual([]);
  });

  it("does not call a juror not drawn while seats are still to be drawn", async () => {
    const w = world(chain(0, "", false, { drawsInRound: 0n }));
    await open(w);
    expect(said()).toBe("Jurors are still being drawn for this round.");
    expectAnswers("off");
    w.set(chain(0, "o"));
    await pass(MINUTE);
    expect(said()).toBe("Waiting for evidence.");
  });

  it.each([
    ["Voting", 2],
    ["Appeal", 3],
  ])(
    "names every answer the juror voted for once in the %s period, Refuse to Arbitrate included, with its votes",
    async (_name, period) => {
      await open(world(chain(period, votedFor(0n, 2n, 0n))));
      expect(said()).toBe(
        "You voted for: “Refuse to Arbitrate / Invalid” with 2 of your 3 votes." +
          `You voted for: “No” with 1 of your 3 votes.${WAITING}`,
      );
      expect([...document.querySelectorAll("bdi")].map(textOf)).toEqual(["Refuse to Arbitrate / Invalid", "No"]);
    },
  );

  it("offers nothing above the limit read with the votes", async () => {
    await open(world(chain(2, "o", false, { numberOfChoices: 1n })));
    expect([answers(true), answers(false)]).toEqual([[YES, REFUSE], [NO]]);
    expect(textOf(group())).toContain("This case does not accept this answer.");
  });

  it("follows the votes when they are newer than the page's case", async () => {
    const w = world(chain(2, "ov"));
    await open(w);
    expectAnswers("live");
    // The page's own read of the case does not end.
    w.node.before = ({ method }) => (method === "eth_getBlockByNumber" ? never() : undefined);
    w.set(chain(3, "ov"));
    await pass(MINUTE);
    expect(said()).toBe(`${share("1 of your 2")}${WAITING}1 of your 2 votes was not cast.`);
    expectAnswers("none");
  });

  it("does not wait for a result once the case is closed", async () => {
    const w = world(chain(2, "ov"));
    await open(w);
    w.node.before = ({ method }) => (method === "eth_getBlockByNumber" ? never() : undefined);
    w.set(chain(4, "ov"));
    await pass(MINUTE);
    expect(said()).toBe(`${share("1 of your 2")}1 of your 2 votes was not cast.`);
  });

  it("says a hidden vote is not possible yet without advice, whatever the case file gives", async () => {
    files(() => withFile({ type: "single-select", titles: [] }));
    for (const [period, seats] of [
      [1, "o"],
      [1, "c"],
      [2, "c"],
    ] as const) {
      const view = await open(world(chain(period, seats, true)));
      expect(said()).toBe(NOT_YET);
      expect([answers(true), answers(false)]).toEqual([[], [REFUSE]]);
      expect(document.body.textContent).not.toMatch(/refuse to arbitrate\./);
      view.unmount();
    }
  });

  it("keeps the words of the case out of the attributes a click is reported with", async () => {
    files(() => withFile({ type: "single-select", titles: ["Pay the claim", "Reject the claim"] }));
    for (const seats of ["o", "v"]) {
      const view = await open(world(chain(2, seats)));
      expect(said() + textOf(group())).toContain("the claim");
      expect(attributesOf(view.container).filter((value) => /the claim|“|ruling/.test(value))).toEqual([]);
      view.unmount();
    }
  });
});

describe("the votes of the account", () => {
  it("are being read: the answers stand there, off", async () => {
    const w = world(chain(2, "o"));
    const held = deferred<undefined>();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise : undefined);
    await open(w);
    expect(textOf(screen.getByRole("status"))).toBe(READING);
    expect(screen.getByRole("group", { name: "Vote", description: READING })).toBeDefined();
    expect(said()).toBe(READING);
    expectAnswers("off");
    held.resolve(undefined);
    await pass(0);
    expect(said()).toBe("");
    expectAnswers("live");
  });

  it("are not asked of a visitor while a wallet from before is still being restored", async () => {
    const wallet = createTestWallet();
    act(() => wallet.config.setState((state) => ({ ...state, status: "reconnecting" })));
    await openCase(world(chain(2, "o")), { Routes, wallet });
    expect(said()).toBe(READING);
    act(() => wallet.config.setState((state) => ({ ...state, status: "disconnected" })));
    await pass(0);
    expect(said()).toBe(CONNECT);
  });

  it("could not be read: that is said once, never that there are none, until Retry or the next minute", async () => {
    for (const again of [() => press("Retry reading your votes"), undefined]) {
      const w = world(chain(2, "o"));
      w.node.before = ({ method }) => {
        if (method === "eth_blockNumber") throw new Error("down");
      };
      const view = await open(w);
      expect(screen.getAllByRole("alert").map(textOf)).toEqual([NOT_READ]);
      expect(said()).not.toMatch(/not drawn|Reading/);
      expectAnswers("off");
      expect(isViolet()).toBe(false);
      w.node.before = undefined;
      again?.();
      await pass(again === undefined ? MINUTE : 0);
      expect(screen.queryAllByRole("alert")).toEqual([]);
      expectAnswers("live");
      view.unmount();
    }
  });

  it("could not be read when the chain gives votes that a case cannot have", async () => {
    await open(world(chain(2, "v", true)));
    expect(screen.getAllByRole("alert").map(textOf)).toEqual([NOT_READ]);
    expectAnswers("off");
  });
});

describe("a request in the wallet", () => {
  const request = { account: A, message: "sign in" } as const;

  it("of anything else on the site turns every answer off and says why, until it is answered", async () => {
    const answer = heldAnswer();
    const w = world(chain(2, "o"), { sign: () => answer.promise });
    await open(w);
    act(() => void w.services.wallet.signMessage(request).catch(() => undefined));
    expect(textOf(screen.getByRole("status"))).toContain(OPEN_REQUEST);
    expectAnswers("off");
    expect(isViolet()).toBe(true);
    expect(group()?.getAttribute("aria-describedby")).toBe(screen.getByRole("status").id);
    await act(async () => answer.reject(rejection()));
    expect(said()).toBe("");
    expectAnswers("live");
  });

  it("leaves what was typed in the field of the answer", async () => {
    files(() => withFile({ type: "hash" }));
    const answer = heldAnswer();
    const w = world(chain(2, "o"), { sign: () => answer.promise });
    await open(w);
    const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
    fireEvent.change(field(), { target: { value: "1f" } });
    act(() => void w.services.wallet.signMessage(request).catch(() => undefined));
    expect([field().value, field().disabled]).toEqual(["1f", true]);
    await act(async () => answer.reject(rejection()));
    expect([field().value, field().disabled]).toEqual(["1f", false]);
  });

  it("is not the reason for a juror who has nothing to vote with", async () => {
    const w = world(chain(0, "o"), { sign: never });
    await open(w);
    act(() => void w.services.wallet.signMessage(request).catch(() => undefined));
    expect(said()).toBe("Waiting for evidence.");
  });

  it("of the vote itself is not called another one: the answers are off while the vote runs, also on a return", async () => {
    const answer = heldAnswer();
    const { w, view, disputeId } = await openVote({ answers: { sign: () => answer.promise }, items: {} });
    await vote(NO);
    expect(w.walletRequests).toContain("signMessage");
    for (const card of [view, undefined]) {
      if (card === undefined)
        await openCase(w, { Routes, path: `/1/cases/${disputeId}`, wallet: await createConnectedTestWallet() });
      expect(said()).not.toContain(OPEN_REQUEST);
      expectAnswers("off");
      card?.unmount();
    }
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expectAnswers("live");
  });
});

describe("the answers that are off", () => {
  const description = () => {
    const id = group()?.getAttribute("aria-describedby");
    return id === null || id === undefined ? undefined : textOf(document.getElementById(id));
  };

  it.each([
    ["the line of the card", 2, "", NOT_DRAWN],
    ["the one for hidden votes", 1, "o", NOT_YET],
    ["nothing when they are live", 2, "o", undefined],
  ] as const)("point to %s", async (_what, period, seats, reason) => {
    await open(world(chain(period, seats, period === 1)));
    expect(description()).toBe(reason);
  });
});

describe("the name of the answer voted for", () => {
  const echo = () => said().replace(WAITING, "");

  it.each<[what: string, file: () => Promise<CaseFileLoad>, refused: string, other: string, bars: number]>([
    ["while the file loads", never, "You voted for: “Refuse to Arbitrate / Invalid”.", "", 1],
    [
      "of a file that did not load",
      down,
      "You voted for: “Refuse to Arbitrate / Invalid”.",
      "You voted for answer number 2. Its name could not be loaded.",
      0,
    ],
    [
      "of a file that is not shown",
      () => withFile(undefined, { fallback: "schema" }),
      "You voted for: “Refuse to Arbitrate / Invalid”.",
      "You voted for answer number 2. Its name could not be loaded.",
      0,
    ],
    [
      "of a file whose list does not have it",
      () => withFile({ type: "single-select", titles: ["Yes"] }),
      "You voted for: “Refuse to Arbitrate / Invalid”.",
      "You voted for: “Unknown Choice”.",
      0,
    ],
  ])("%s is still known for Refuse to Arbitrate alone", async (_what, file, refused, other, bars) => {
    files(file);
    const refusal = await open(world(chain(2, votedFor(0n))));
    expect(echo()).toBe(refused);
    expect(document.querySelectorAll("[role='status'] .animate-pulse")).toHaveLength(0);
    refusal.unmount();
    await open(world(chain(2, "v")));
    expect(echo()).toBe(other);
    expect(document.querySelectorAll("[role='status'] .animate-pulse")).toHaveLength(bars);
  });

  it("that did not load still goes with the votes it got", async () => {
    files(down);
    await open(world(chain(2, "vo")));
    expect(said()).toBe("You voted for answer number 2 with 1 of your 2 votes. Its name could not be loaded.");
  });

  it.each<[what: string, rulingOptions: object, choice: bigint, echo: string]>([
    [
      "with its number when another looks the same",
      { type: "single-select", titles: ["Yes", "Yes"] },
      2n,
      "“Yes” (ruling 2).",
    ],
    [
      "with its other name in the case",
      { ...YES_NO, reserved: { 2: "Again" } },
      2n,
      "“No” (also named “Again” in this case).",
    ],
    [
      "by the case's own words alone",
      { ...YES_NO, reserved: { [String(TOO_SOON)]: "Too early" } },
      TOO_SOON,
      "“Too early”.",
    ],
    ["for several answers", { type: "multiple-select", titles: ["Red", "Blue", "Green"] }, 6n, "“Red / Green”."],
    ["for none of several", { type: "multiple-select", titles: ["Red", "Blue"] }, 1n, "“None of the options”."],
    [
      "with its number when a slash in a name can make two answers read the same",
      { type: "multiple-select", titles: ["Red / Blue", "Green"] },
      2n,
      "“Red / Blue” (ruling 2).",
    ],
    ["as a day in UTC", { type: "datetime" }, 1_795_046_401n, "“2026-11-19”."],
    ["as a whole hash", { type: "hash" }, 0x1fn, `“0x${"1e".padStart(64, "0")}”.`],
  ])("is given %s", async (_how, rulingOptions, choice, expected) => {
    files(() => withFile(rulingOptions));
    await open(world(chain(2, votedFor(choice), false, { numberOfChoices: TOO_SOON })));
    expect(echo()).toBe(`You voted for: ${expected}`);
  });

  it("keeps each of two names to itself, whatever its characters do", async () => {
    files(() => withFile({ ...YES_NO, reserved: { 2: "Again" } }));
    await open(world(chain(2, "v")));
    expect([...document.querySelectorAll("bdi")].map(textOf)).toEqual(["No", "Again"]);
  });

  it("follows the number format, which stands once on the card and never changes the field", async () => {
    files(() => withFile({ type: "uint", precision: 18 }));
    const many = { numberOfChoices: TOO_SOON };
    const hex = `0x${"5dc".padStart(64, "0")}`;
    const formats = () => screen.getAllByRole("radiogroup").map((each) => within(each).getAllByRole("radio").length);
    const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
    const look = () => screen.getByRole("radiogroup").className;
    const view = await open(world(chain(2, votedFor(1501n), false, many)));
    expect([formats(), echo()]).toEqual([
      [3],
      "You voted for: “0.0000000000000015”.Number displayDecimalScientificHex",
    ]);
    const lookAfterVote = look();
    choose("Hex");
    expect(echo()).toContain(`You voted for: “${hex}”.`);
    choose("Scientific");
    expect(echo()).toContain("You voted for: “1.5e-15”.");
    view.unmount();
    await open(world(chain(2, [...votedFor(1501n), { account: A }], false, many)));
    expect(look()).toBe(lookAfterVote);
    const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
    fireEvent.change(field(), { target: { value: "1500" } });
    choose("Hex");
    expect([formats(), field().value]).toEqual([[3], "1500"]);
    expect(said()).toBe(`You voted for: “${hex}” with 1 of your 2 votes.`);
  });
});

describe("the number format", () => {
  const formats = () => screen.getAllByRole<HTMLInputElement>("radio");
  const chosen = () => formats().map(({ checked, disabled }) => [checked, disabled]);
  const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
  /** Hex is chosen, and whether the three can be. */
  const hex = (isOff: boolean) => [false, false, true].map((isChosen) => [isChosen, isOff]);

  beforeEach(() => files(() => withFile({ type: "uint" })));

  it("is off while the vote runs, and has its choice again after", async () => {
    const answer = heldAnswer();
    await openVote({ answers: { send: () => answer.promise } });
    choose("Hex");
    expect(chosen()).toEqual(hex(false));
    await vote(REFUSE);
    expect(chosen()).toEqual(hex(true));
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect(chosen()).toEqual(hex(false));
  });

  it.each([
    ["to commit", 1, "o"],
    ["committed", 1, "c"],
    ["to reveal", 2, "c"],
    ["never revealed", 3, "c"],
  ] as const)("is off with a hidden vote %s", async (_what, period, seats) => {
    await open(world(chain(period, seats, true)));
    expect(formats().map(({ disabled }) => disabled)).toEqual([true, true, true]);
  });

  it.each([
    ["for a visitor", 2, undefined],
    ["while the text is too short", 2, "o"],
    ["for a juror who voted", 2, "v"],
  ] as const)("stays %s", async (_who, period, seats) => {
    await open(world(chain(period, seats ?? "o"), {}, memoryStorage()), seats !== undefined);
    expect(formats().map(({ disabled }) => disabled)).toEqual([false, false, false]);
  });
});

describe("the place of the answers", () => {
  const titles = (count: number) => Array.from({ length: count }, (_, index) => `Answer of the file ${index}`);
  const reserved = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [index + 1, `Name ${index}`]));
  const unsupported = { type: "address" };
  const unavailable = { reality: { outcome: "unavailable" } } as unknown as Partial<CaseFileLoad>;
  const invalid = { reality: { outcome: "invalid" } } as unknown as Partial<CaseFileLoad>;

  it.each<[what: string, file: () => Promise<CaseFileLoad>, says: string, live: string[]]>([
    ["is loading", never, "", []],
    ["did not load", down, NOT_LOADED, []],
    ["came without its answers", () => withFile(YES_NO, { script: "failed" }), NOT_LOADED, []],
    ["has a question that could not be read", () => withFile(YES_NO, unavailable), NOT_LOADED, []],
    ["is flagged", () => withFile(YES_NO, { fallback: "schema" }), AFTER_REFRESH, []],
    ["has a question that is not valid", () => withFile(YES_NO, invalid), AFTER_REFRESH, []],
    [
      "has a question without answers",
      () =>
        Promise.resolve(loaded({ caseFile: { rulingOptions: YES_NO, realityQuestion: { status: "unresolvable" } } })),
      ONLY_REFUSE,
      [],
    ],
    ["has no answers", () => withFile({ type: "single-select", titles: [] }), ONLY_REFUSE, []],
    ["has too many answers", () => withFile({ type: "single-select", titles: titles(256) }), ONLY_REFUSE, []],
    ["has too many reserved answers", () => withFile({ ...YES_NO, reserved: reserved(256) }), ONLY_REFUSE, []],
    [
      "has too many reserved answers of an unknown type",
      () => withFile({ ...unsupported, reserved: reserved(256) }),
      ONLY_REFUSE,
      [],
    ],
    ["has numbers it cannot read", () => withFile({ type: "uint", precision: 78 }), ONLY_REFUSE, []],
    ["has an unknown type", () => withFile(unsupported), ONLY_REFUSE, []],
    [
      "has an unknown type and an answer above the limit",
      () => withFile({ ...unsupported, reserved: { 3: "Later" } }),
      `3Answer 3, LaterThis case does not accept this answer.${ONLY_REFUSE}`,
      [],
    ],
    [
      "has an unknown type and an answer of its own",
      () => withFile({ ...unsupported, reserved: { 2: "Later" } }),
      "2Answer 2, Later",
      ["Answer 2, Later"],
    ],
    ["could not be checked on the chain", () => withFile(unsupported, { status: "unverifiable" }), "", []],
  ])("of a file that %s says so right above Refuse to Arbitrate, which stays live", async (_what, file, says, live) => {
    files(file);
    await open(world(chain(2, "o")));
    const refuse = textOf(screen.getByRole("button", { name: REFUSE }));
    const all = textOf(group());
    expect(all.slice(0, all.lastIndexOf(refuse))).toBe(says);
    expect(answers(true)).toEqual([...live, REFUSE]);
    expect(said()).toBe("");
    // The page announces a file that did not load; the card adds no second alert.
    expect(screen.queryAllByRole("alert")).toEqual([]);
    press(REFUSE);
    await pass(0);
    expect(textOf(check())).toContain(REFUSE);
  });

  it.each<[what: string, file: () => Promise<CaseFileLoad>, live: string[]]>([
    ["has nothing wrong", () => withFile(YES_NO), EVERY],
    ["still waits for its file", never, [REFUSE]],
  ])("gives no advice, and keeps its answers, for as long as a case that %s is open", async (_what, file, live) => {
    files(file);
    await open(world(chain(2, "o")));
    await pass(4 * MINUTE);
    // By this device's clock the period should be over, but nobody ended it.
    vi.setSystemTime(Date.now() + 4 * HOUR);
    await pass(MINUTE);
    expect(document.body.textContent).not.toMatch(/refuse to arbitrate\./i);
    expect(answers(true)).toEqual(live);
  });

  it("gives no advice to who cannot vote", async () => {
    files(() => withFile(unsupported));
    for (const [period, seats, isConnected] of [
      [2, "o", false],
      [2, "", true],
      [0, "o", true],
    ] as const) {
      const view = await open(world(chain(period, seats)), isConnected);
      expect(answers(false)).toEqual([REFUSE]);
      expect(document.body.textContent).not.toContain(ONLY_REFUSE);
      view.unmount();
    }
  });

  it("gets the answers by Retry", async () => {
    files(() => withFile({ type: "hash" }, { script: "failed" }));
    await open(world(chain(2, "o")));
    expect(screen.queryByRole("textbox", { name: "Your answer" })).toBeNull();
    const again = deferred<CaseFileLoad>();
    files(() => again.promise);
    press("Retry answer options");
    await pass(0);
    expect(group()?.querySelectorAll(".animate-pulse")).toHaveLength(2);
    again.resolve(await withFile({ type: "hash" }));
    await pass(0);
    expect(screen.getByRole("textbox", { name: "Your answer" })).toBeDefined();
  });

  it("keeps what was typed while the votes are read anew", async () => {
    files(() => withFile({ type: "hash" }));
    const w = world(chain(2, "o"));
    await open(w);
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "1f" } });
    const held = deferred<undefined>();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise : undefined);
    w.set(chain(2, "o", false, { lastPeriodChange: BigInt(OPENED) }));
    await pass(MINUTE);
    expect(said()).toBe(READING);
    held.resolve(undefined);
    await pass(0);
    expect(said()).toBe("");
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" }).value).toBe("1f");
  });
});

describe("the title of the vote card", () => {
  const FALLBACK = "What is your decision?";
  const asks = (question: string | undefined) => () =>
    Promise.resolve(loaded({ caseFile: { question, rulingOptions: YES_NO } }));
  const long = (length: number) => "Is it so? ".repeat(30).slice(0, length - 1) + "?";

  it.each<[what: string, file: () => Promise<CaseFileLoad>, title: string, body: string]>([
    ["is the question", asks(QUESTION), `Question${QUESTION}`, ""],
    ["is a question of 160 characters", asks(long(160)), `Question${long(160)}`, ""],
    ["gives a longer question room under it", asks(long(161)), FALLBACK, `Question${long(161)}`],
    ["asks for the decision when the file has no question", asks(undefined), FALLBACK, ""],
    ["asks for the decision when the question is blank", asks("  "), FALLBACK, ""],
    ["asks for the decision when the file did not load", down, FALLBACK, ""],
    ["asks for the decision when the file is not shown", () => withFile(YES_NO, { fallback: "schema" }), FALLBACK, ""],
    ["asks for the decision, for a screen reader only, while the file loads", never, FALLBACK, ""],
  ])("%s", async (_what, file, title, body) => {
    files(file);
    await open(world(chain(2, "")));
    expect(heading()?.textContent).toBe(title);
    expect(heading()?.classList.contains("sr-only")).toBe(file === never);
    // The answers have grey bars of their own.
    if (file === never) expect(skeletons()).toBe((group()?.querySelectorAll(".animate-pulse").length ?? 0) + 1);
    else expect(said()).toBe(`${body}${NOT_DRAWN}`);
  });
});

describe("the word over the question", () => {
  it.each<[where: string, question: string, period: number, tone: string]>([
    ["light on the violet head", QUESTION, 2, "LightPurple"],
    ["muted on a plain head", QUESTION, 0, "SecondaryText"],
    ["muted under a violet head", "Is it so? ".repeat(20), 2, "SecondaryText"],
  ])("is %s", async (_where, question, period, tone) => {
    files(() => Promise.resolve(loaded({ caseFile: { question, rulingOptions: YES_NO } })));
    await open(world(chain(period, "o")));
    expect(isViolet()).toBe(period === 2);
    const tones = [...screen.getByText("Question").classList].filter((name) => name.startsWith("text-kleros"));
    expect(tones).toEqual([`text-klerosUIComponents${tone}`]);
  });
});

describe("the justification box", () => {
  const TOO_SHORT = "Write at least 20 characters to explain your vote.";
  const drafts = (items: Record<string, string> = {}) => memoryStorage(items);

  it.each<[who: string, period: number, seats: string | undefined, isHidden: boolean, box: "on" | "off" | "none"]>([
    ["nobody", 2, undefined, false, "none"],
    ["a juror in the Evidence period", 0, "o", false, "none"],
    ["an account without a seat", 2, "", false, "none"],
    ["a juror with a vote to cast", 2, "o", false, "on"],
    ["a juror with one of two votes to cast", 2, "vo", false, "on"],
    ["a juror who voted", 2, "v", false, "none"],
    ["a juror in the Appeal period", 3, "o", false, "none"],
    ["an account without a seat in the Commit period", 1, "", true, "none"],
    ["a juror with a vote to commit", 1, "o", true, "off"],
    ["a juror who committed", 1, "c", true, "off"],
    ["a juror with a vote to reveal", 2, "c", true, "off"],
    ["a juror who committed nothing", 2, "o", true, "none"],
    ["a juror who did not reveal", 3, "c", true, "none"],
  ])("is there for %s only when the text goes with a vote", async (_who, period, seats, isHidden, expected) => {
    await open(world(chain(period, seats ?? "o", isHidden)), seats !== undefined);
    if (expected === "none") expect(box()).toBeNull();
    else expect([box()?.value, box()?.disabled]).toEqual([TEXT, expected === "off"]);
    expect(explains(box())).toEqual(expected === "off" ? [NOT_YET] : []);
    expect(screen.queryByText(TOO_SHORT)).toBeNull();
  });

  it("stands between the juror's lines and the answers", async () => {
    await open(world(chain(2, "vo")));
    const [line, answer] = [screen.getByText(/^You voted for/), screen.getByRole("button", { name: YES })];
    expect(line.compareDocumentPosition(box() as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(box()?.compareDocumentPosition(answer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it.each<[what: string, text: string, isEnough: boolean]>([
    ["no text", "", false],
    ["19 characters", "a".repeat(19), false],
    ["20 characters", "a".repeat(20), true],
    ["19 characters and invisible ones", `${"a".repeat(19)}${"\u200B".repeat(20)}`, false],
    ["19 families, each one character", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}".repeat(19), false],
    ["20 families", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}".repeat(20), true],
    ["20 characters on two lines", `${"a".repeat(10)}\n${"b".repeat(9)}`, true],
  ])("with %s lets the juror answer or says what is missing", async (_what, text, isEnough) => {
    await open(world(chain(2, "o")));
    write(text);
    expect(box()?.value).toBe(text);
    expectAnswers(isEnough ? "live" : "off");
    expect(explains(box())).toEqual(isEnough ? [] : [TOO_SHORT]);
    expect(explains(group())).toEqual(isEnough ? [] : [TOO_SHORT]);
    expect(screen.queryAllByText(TOO_SHORT)).toHaveLength(isEnough ? 0 : 1);
    // The line is not announced at every key, and the juror can still vote: the head stays violet.
    expect([...screen.queryAllByRole("alert"), ...screen.queryAllByRole("status")]).toEqual([]);
    expect(document.querySelector(".overflow-clip [aria-live]")).toBeNull();
    expect(isViolet()).toBe(true);
  });

  it("takes a text of any length, over the card's whole width, and can be made taller", async () => {
    await open(world(chain(2, "o")));
    expect(box()?.hasAttribute("maxlength")).toBe(false);
    const looks = [box(), box()?.parentElement].map((element) => [...(element?.classList ?? [])]);
    for (const look of looks) expect([look.includes("w-full"), look.includes("w-100")]).toEqual([true, false]);
    expect(looks[0]).toContain("resize-y");
  });

  it("does not empty the field of the answer", async () => {
    files(() => withFile({ type: "hash" }));
    await open(world(chain(2, "o")));
    const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Your answer" });
    fireEvent.change(field(), { target: { value: "1f" } });
    write("short");
    expect([field().value, field().disabled]).toEqual(["1f", true]);
    write(TEXT);
    expect([field().value, field().disabled]).toEqual(["1f", false]);
  });

  it("can be written in while another request is open in the wallet, which is then the one reason given", async () => {
    const w = world(chain(2, "o"), { sign: never }, drafts());
    await open(w);
    act(() => void w.services.wallet.signMessage({ account: A, message: "sign in" }).catch(() => undefined));
    expectAnswers("off");
    expect(explains(group())).toEqual([expect.stringContaining(OPEN_REQUEST)]);
    expect(screen.queryByText(TOO_SHORT)).toBeNull();
    write("Ready");
    expect([box()?.value, box()?.disabled]).toEqual(["Ready", false]);
  });

  it("is off while the vote runs, and has its text again when the vote was not sent", async () => {
    const answer = heldAnswer();
    const { storage, disputeId } = await openVote({ answers: { send: () => answer.promise } });
    await vote(NO);
    expect([box()?.value, box()?.disabled]).toEqual([TEXT, true]);
    await act(async () => answer.reject(rejection()));
    await pass(0);
    expect([box()?.value, box()?.disabled]).toEqual([TEXT, false]);
    expect(storage.items.get(draftKey(A, Number(disputeId)))).toBe(TEXT);
  });

  it("keeps the text through a new read of the votes", async () => {
    const w = world(chain(2, "o"));
    await open(w);
    write(`${TEXT} It fits.`);
    const held = deferred<undefined>();
    w.node.before = ({ method }) => (method === "eth_blockNumber" ? held.promise : undefined);
    w.set(chain(2, "o", false, { lastPeriodChange: BigInt(OPENED) }));
    await pass(MINUTE);
    expect([said(), box()]).toEqual([READING, null]);
    held.resolve(undefined);
    await pass(0);
    expect(box()?.value).toBe(`${TEXT} It fits.`);
  });

  it("has its text in no attribute and no query", async () => {
    const w = world(chain(2, "o"));
    const { container } = await open(w);
    write("A secret reason of the juror");
    expect(attributesOf(container).filter((value) => /secret/.test(value))).toEqual([]);
    const queries = w.client.getQueryCache().getAll();
    const seen = JSON.stringify(
      queries.map(({ queryKey, state }) => [queryKey, state.data]),
      (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value),
    );
    expect(seen).not.toMatch(/secret/);
  });
});

describe("the draft of a justification", () => {
  const key = draftKey(A);

  it("is written at each change, as typed, and goes when the box is emptied", async () => {
    const storage = memoryStorage();
    await open(world(chain(2, "o"), {}, storage));
    expect([box()?.value, storage.items.size]).toEqual(["", 0]);
    for (const text of ["It", "It was", " It was \n delivered "]) {
      write(text);
      expect(Object.fromEntries(storage.items)).toEqual({ [key]: text });
    }
    write("");
    expect(storage.items.size).toBe(0);
  });

  it("is there after a reload, for its own account, case and chain alone", async () => {
    const storage = memoryStorage();
    const juror = await open(world(chain(2, "o"), {}, storage));
    write(TEXT);
    juror.unmount();
    for (const [chainId, disputeId, text] of [
      [1, 7n, TEXT],
      [1, 8n, ""],
      [100, 7n, ""],
    ] as const) {
      const view = await openCase(world(chain(2, "o", false, { chainId, disputeId }), {}, storage), {
        Routes,
        path: `/${chainId}/cases/${disputeId}`,
        wallet: await createConnectedTestWallet({ chainId }),
      });
      expect(box()?.value).toBe(text);
      view.unmount();
    }
    expect(Object.fromEntries(storage.items)).toEqual({ [key]: TEXT });
  });

  it("is of its chain: that of the same case number on another one is written and goes apart from it", async () => {
    const storage = memoryStorage({ [key]: "On Mainnet", [draftKey(A, 7, 100)]: "On Gnosis Chain" });
    const visit = async (chainId: 1 | 100, seats: string) =>
      openCase(world(chain(2, seats, false, { chainId }), {}, storage), {
        Routes,
        path: `/${chainId}/cases/7`,
        wallet: await createConnectedTestWallet({ chainId }),
      });
    const kept = () => [storage.items.get(key), storage.items.get(draftKey(A, 7, 100))];
    for (const [chainId, before, text, after] of [
      [100, "On Gnosis Chain", "Changed there", ["On Mainnet", "Changed there"]],
      [1, "On Mainnet", "Changed here", ["Changed here", "Changed there"]],
    ] as const) {
      const view = await visit(chainId, "o");
      expect(box()?.value).toBe(before);
      write(text);
      expect(kept()).toEqual(after);
      view.unmount();
    }
    (await visit(100, "v")).unmount();
    expect(kept()).toEqual(["Changed here", undefined]);
    (await visit(100, "o")).unmount();
    await visit(1, "o");
    expect(box()?.value).toBe("Changed here");
  });

  it("stays with its account when the wallet shows another one", async () => {
    const storage = memoryStorage();
    const wallet = await createConnectedTestWallet();
    await openCase(world(chain(2, [{ account: A }, { account: B }]), {}, storage), { Routes, wallet });
    write(TEXT);
    act(() => wallet.changeAccount([B]));
    await pass(0);
    expect(box()?.value).toBe("");
    expectAnswers("off");
    write("Of the other juror");
    expect(Object.fromEntries(storage.items)).toEqual({ [key]: TEXT, [draftKey(B)]: "Of the other juror" });
    act(() => wallet.changeAccount([A]));
    await pass(0);
    expect(box()?.value).toBe(TEXT);
  });

  it("goes when the votes are read cast, by this browser or another, and does not come back in the next round", async () => {
    const storage = memoryStorage({ [key]: TEXT });
    const w = world(chain(2, "oo"), {}, storage);
    await open(w);
    w.set(chain(2, "vo"));
    await pass(MINUTE);
    expect([box()?.value, Object.fromEntries(storage.items)]).toEqual([TEXT, { [key]: TEXT }]);
    w.set(chain(2, "vv"));
    await pass(MINUTE);
    expect([box(), storage.items.size]).toEqual([null, 0]);
    // The page stayed open, and this browser saw nothing of the periods between.
    w.set(chain(2, "oo", false, { lastPeriodChange: BigInt(OPENED) + 9n }));
    await pass(MINUTE);
    expect(box()?.value ?? "").toBe("");
  });

  it("goes also when the page opens on votes that were cast", async () => {
    const storage = memoryStorage({ [key]: TEXT, [draftKey(B)]: "Of the other juror" });
    await open(world(chain(2, "v"), {}, storage));
    expect(Object.fromEntries(storage.items)).toEqual({ [draftKey(B)]: "Of the other juror" });
  });

  it("stays for a juror who has not voted, whatever the period", async () => {
    for (const [period, seats, isHidden] of [
      [0, "o", false],
      [3, "o", false],
      [1, "c", true],
      [2, "", false],
    ] as const) {
      const storage = memoryStorage({ [key]: TEXT });
      const view = await open(world(chain(period, seats, isHidden), {}, storage));
      expect(Object.fromEntries(storage.items)).toEqual({ [key]: TEXT });
      view.unmount();
    }
  });
});

describe("a browser that cannot save the draft", () => {
  const CANNOT = "This browser cannot save your draft.";
  const refuses = () => {
    throw new Error("SecurityError");
  };
  const blocked = {
    getItem: refuses,
    setItem: refuses,
    removeItem: refuses,
    key: refuses,
    get length(): number {
      return refuses();
    },
  };

  it.each<[why: string, account: `0x${string}`, storage: Parameters<typeof caseWorld>[2]]>([
    ["has no storage", "0x00000000000000000000000000000000000000c1", undefined],
    ["refuses every use of it", "0x00000000000000000000000000000000000000c2", blocked],
    ["has it full", "0x00000000000000000000000000000000000000c3", memoryStorage({}, { failWrites: true })],
  ])("because it %s lets the juror vote, and says so once until that is closed", async (_why, account, storage) => {
    const wallet = await createConnectedTestWallet({ accounts: [account] });
    await openCase(caseWorld(chain(2, [{ account }]), {}, storage), { Routes, wallet });
    expect([box()?.value, screen.queryByText(CANNOT)]).toEqual(["", null]);
    write("The evidence");
    write(TEXT);
    expect(box()?.value).toBe(TEXT);
    expectAnswers("live");
    expect(screen.getAllByRole("status").map(textOf)).toEqual([CANNOT]);
    press("Close");
    write(`${TEXT} It fits.`);
    expect([screen.queryByText(CANNOT), box()?.value]).toEqual([null, `${TEXT} It fits.`]);
  });

  it("says nothing to a juror who has written nothing, or who has voted", async () => {
    const account = "0x00000000000000000000000000000000000000c4";
    const wallet = await createConnectedTestWallet({ accounts: [account] });
    const w = caseWorld(chain(2, [{ account }]));
    await openCase(w, { Routes, wallet });
    expect(screen.queryByText(CANNOT)).toBeNull();
    w.set(chain(2, [{ account, voted: true, choice: 2n }]));
    await pass(MINUTE);
    expect([textOf(screen.getByRole("status")), screen.queryByText(CANNOT)]).toEqual([
      `You voted for: “No”.${WAITING}`,
      null,
    ]);
    w.set(chain(2, [{ account }], false, { lastPeriodChange: BigInt(OPENED) }));
    await pass(MINUTE);
    expect([box()?.value, screen.queryByText(CANNOT)]).toEqual(["", null]);
  });
});
