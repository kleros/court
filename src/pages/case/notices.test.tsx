import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../../test/deferred.ts";
import type { CaseFileLoad } from "../../core/index.ts";
import { courtAnswers, disputeAnswers } from "../../core/testing/dashboard-fixture.ts";
import { providerErrors } from "../../core/testing/log-fixture.ts";
import { D } from "../../core/testing/reality-fixture.ts";
import { LENGTHS, loaded, model, OPENED, pass, world } from "../../test/case/caseWorld.ts";
import { rulingAnswer, voted } from "../../test/case/decidedCase.ts";
import { courts, openCase, serve } from "../../test/case/openCase.tsx";
import { questionReadFails, realLoad, SCRIPT_LINK, scriptedLoad, TOO_SOON } from "../../test/case/realLoads.ts";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { createConnectedTestWallet } from "../../test/wallet/testWallet.ts";

const core = vi.hoisted(() => ({ loadCaseFile: vi.fn<() => Promise<CaseFileLoad>>() }));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TRY_AGAIN =
  "This does not mean the case is invalid. Try again. If it keeps failing, use another browser or network, or turn off content blockers.";
const NOT_LOADED = `We could not load this case's description and answer options.${TRY_AGAIN}`;
const OPTIONS_NOT_LOADED = `We could not load this case's answer options.${TRY_AGAIN}`;
const FLAGGED =
  "Invalid or tampered case data.The data for this case is not formatted correctly or has been tampered since the time of its submission. Refresh the page to check again.";
const UNDETERMINED = "The answer options of this question could not be determined";
const MALFORMED = "The question parameters are malformed";
const BEST_EFFORT =
  "The question's data does not match its template. The answer options shown here were read from that data as far as it goes. Compare them with the question recorded on-chain.";
const UNREADABLE = "Some characters of the recorded question cannot be displayed.";
const DIVERGENT =
  "Other interfaces may show different answer options for this questionThe question recorded on-chain is displayed with different answer options by interfaces that render it with the reality.eth library, including the evidence display below. The options shown here were derived by the court from the on-chain question and its template: vote according to them.";
const UNVERIFIED =
  "The answer options of this question could not be verifiedThe court interface could not independently verify the answer options of this Reality.eth question. Read the question and the arbitrable application's data carefully before voting.";
const NOT_CHECKED = "This case file could not be checked on the chain.";
const CHECK_AGAIN = `${NOT_CHECKED} Refresh the page to check again.`;
const LOOK_ALIKE = "Warning: Some answers of this case look alike. Read each one in full and check its number.";

/** What the vote card of a case that is not closed tells a visitor. */
const CONNECT = "Connect your wallet to see whether you were drawn in this case.";
const ONLY_REFUSE = "You can only refuse to arbitrate.";
const AFTER_REFRESH = "If this stays the same after you refresh the page, refuse to arbitrate.";

const FILE = {
  title: "The case's title",
  description: "What happened",
  rulingOptions: { type: "single-select", titles: ["Pay", "Do not pay"] },
};
const withOptions = (rulingOptions: unknown) => ({ ...FILE, rulingOptions });
const REALITY_FILE = { title: "A question on Reality.eth", description: "Answer it" };

const BOOL = '{"title": "%s", "type": "bool", "category": "%s", "lang": "%s"}';
const SELECT = '{"title": "%s", "type": "single-select", "outcomes": [%s], "category": "%s", "lang": "%s"}';
const question = (template: string, ...parts: readonly string[]) => ({
  file: REALITY_FILE,
  question: { template, text: parts.join(D) },
});
const bytes = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The notices on the page, in order. */
const notices = () =>
  [...document.querySelectorAll('[role="alert"], [role="status"]')].map((notice) => notice.textContent);
/** What the page says to refuse for: the advice of the vote card, whose own answer has another name. */
const advice = () => document.body.textContent?.match(/[^.?]*refuse to arbitrate\./g) ?? [];
const caseCard = () => document.querySelector(".overflow-clip")?.textContent;
const retry = () => screen.queryByRole("button", { name: "Retry" });

async function openWith(load: CaseFileLoad, changes: Parameters<typeof model>[0] = {}) {
  return openFor(undefined, load, model(changes));
}

/** Opens the case for a visitor, or for a juror who has a vote to cast. */
async function openFor(juror: "juror" | undefined, load: CaseFileLoad, dispute: ReturnType<typeof model>) {
  serve();
  core.loadCaseFile.mockResolvedValue(load);
  const openVotes = juror === undefined ? [] : courtAnswers(1, 2n, false, LENGTHS);
  const view = await openCase(world([...disputeAnswers(dispute), ...openVotes, ...courts(), rulingAnswer(1n)]), {
    path: `/1/cases/${dispute.disputeId}`,
    ...(juror === undefined ? {} : { wallet: await createConnectedTestWallet() }),
  });
  // The table of look-alike characters is a file of its own.
  await vi.dynamicImportSettled();
  await pass(0);
  return view;
}

interface Row {
  readonly load: () => Promise<CaseFileLoad>;
  readonly notices: readonly string[];
  readonly retry?: boolean;
  /** Whether the file's title and description show. */
  readonly file?: boolean;
  /** The question recorded on the chain, when it shows. */
  readonly recorded?: string;
  /** What a juror who can vote is advised. */
  readonly advice?: string;
}

const ROWS: Readonly<Record<string, Row>> = {
  "a good file": { load: () => realLoad({ file: FILE }), notices: [], file: true },
  "a file that never arrives": { load: () => realLoad({}), notices: [NOT_LOADED], retry: true },
  "a refused file the chain did not confirm": {
    load: () => realLoad({ file: { description: "only" }, fail: () => providerErrors.throttled() }),
    notices: [NOT_LOADED],
    retry: true,
  },
  "a file in the wrong form": {
    load: () => realLoad({ file: { ...FILE, description: 5 } }),
    notices: [FLAGGED],
    advice: AFTER_REFRESH,
  },
  "a file whose script is not on the list": {
    load: () => realLoad({ file: { ...FILE, dynamicScriptURI: `/ipfs/Qm${"u".repeat(44)}` } }),
    notices: [FLAGGED],
    advice: AFTER_REFRESH,
  },
  "a file whose script failed": {
    load: () => realLoad({ file: { ...withOptions(undefined), dynamicScriptURI: SCRIPT_LINK } }),
    notices: [OPTIONS_NOT_LOADED],
    retry: true,
    file: true,
  },
  "a question that could not be looked up": {
    load: () => realLoad({ ...question(BOOL, "Did it happen?", "misc", "en"), fail: questionReadFails }),
    notices: [OPTIONS_NOT_LOADED],
    retry: true,
    file: true,
  },
  "a question whose log names another template": {
    load: () => {
      const real = question(BOOL, "Did it happen?", "misc", "en");
      return realLoad({ ...real, question: { ...real.question, templateId: 11 } });
    },
    notices: [`${UNDETERMINED}The recorded data of this question cannot be used.`],
    file: true,
    advice: AFTER_REFRESH,
  },
  "a question with too many answers": {
    load: () =>
      realLoad(question(SELECT, "Which one?", Array.from({ length: 129 }, (_, n) => `"O${n}"`).join(","), "m", "en")),
    notices: [`${UNDETERMINED}This question has more answers than the court can offer.`],
    file: true,
    recorded: "Which one?",
    advice: ONLY_REFUSE,
  },
  "a question of a type the court does not have": {
    load: () => realLoad(question('{"title": "%s", "type": "int"}', "How many?")),
    notices: [`${UNDETERMINED}The court does not support this type of question.`],
    file: true,
    recorded: "How many?",
    advice: ONLY_REFUSE,
  },
  "a question whose answers cannot be read": {
    load: () => realLoad(question(SELECT, "Who?", '"A"],"type":"bool","z":["', "misc", "en_US")),
    notices: [`${UNDETERMINED}The question recorded on-chain is malformed.`],
    file: true,
    advice: ONLY_REFUSE,
  },
  "a question whose script read a key twice": {
    load: () => scriptedLoad(withOptions({ type: "single-select", titles: [] }), { status: "unresolvable" }),
    notices: [`${UNDETERMINED}The question recorded on-chain is malformed.`],
    file: true,
    advice: ONLY_REFUSE,
  },
  "a question no one checked": {
    load: () => scriptedLoad(FILE, { status: "unverified" }),
    notices: [UNVERIFIED],
    file: true,
  },
  "a question other interfaces show with other answers": {
    load: () =>
      realLoad(
        question(
          '{"lang":"en","type":"bool","category":"Proposal","title":"Did proposal %s pass with hash 0x%s?"}',
          '0x12ab","type":"single-select","outcomes":["Yes","No"],"extra":"',
          "77ff",
        ),
      ),
    notices: [DIVERGENT],
    file: true,
    recorded: 'Did proposal 0x12ab","type":"single-select","outcomes":["Yes","No"],"extra":" pass with hash 0x77ff?',
  },
  "a question that fills its template in part": {
    load: () => realLoad(question(SELECT, "Who?", '"A","B"', "misc")),
    notices: [expect.stringContaining(`${MALFORMED}${BEST_EFFORT}`) as unknown as string],
    file: true,
    recorded: "Who?",
  },
  "a question whose answers come from its template alone": {
    load: () => realLoad(question('{"title": "%s", "type": "bool", "askedBy": %s}', "T", "not a value")),
    notices: [
      expect.stringContaining("Other interfaces") as unknown as string,
      `${MALFORMED}The answer options shown here were derived from the question template only. Read the question carefully before voting.`,
    ],
    file: true,
  },
  "a question with bytes that are no text": {
    load: () =>
      realLoad({
        file: REALITY_FILE,
        question: {
          template: SELECT,
          text: { hex: `${bytes("Who? ")}ff${bytes([D, '"A","B"', D, "m", D, "en"].join(""))}` },
        },
      }),
    notices: [`${MALFORMED}${UNREADABLE}`],
    file: true,
    recorded: "Who? �",
  },
  "a file without answers": {
    load: () => realLoad({ file: withOptions({ type: "single-select", titles: [] }) }),
    notices: ["Warning: This case has no answer options."],
    file: true,
    advice: ONLY_REFUSE,
  },
  "a file with no answer options at all": {
    load: () => realLoad({ file: { title: FILE.title, description: FILE.description } }),
    notices: ["Warning: This case has no answer options."],
    file: true,
    advice: ONLY_REFUSE,
  },
  "a ruling type the court does not have, with a reserved answer": {
    load: () => realLoad({ file: withOptions({ type: "int", titles: [], reserved: { [TOO_SOON]: "Too soon" } }) }),
    notices: ["Warning: The court does not support this ruling type."],
    file: true,
    advice: ONLY_REFUSE,
  },
  "a file with too many answers": {
    load: () =>
      realLoad({
        file: withOptions({ type: "multiple-select", titles: Array.from({ length: 256 }, (_, n) => `O${n}`) }),
      }),
    notices: ["Warning: This case has more answers than the court can offer."],
    file: true,
    advice: ONLY_REFUSE,
  },
  "a number format that cannot be read": {
    load: () => realLoad({ file: withOptions({ type: "uint", titles: [], precision: "x" }) }),
    notices: ["Warning: The number format of this case cannot be read."],
    file: true,
    advice: ONLY_REFUSE,
  },
  "answers that look alike": {
    // The second one starts with a Greek letter.
    load: () => realLoad({ file: withOptions({ type: "single-select", titles: ["Pay", "\u03A1ay"] }) }),
    notices: [LOOK_ALIKE],
    file: true,
  },
  "a file the chain's logs do not name": {
    load: () => realLoad({ file: FILE, unknown: true }),
    notices: [NOT_CHECKED],
    file: true,
  },
  "a file the chain could not check": {
    load: () => realLoad({ file: FILE, fail: () => providerErrors.failed() }),
    notices: [CHECK_AGAIN],
    file: true,
  },
};

describe("the notices of a case file", () => {
  it.each(Object.entries(ROWS))(
    "say what is wrong with %s, once, and only what is shown to be so",
    async (_name, row) => {
      const load = await row.load();
      const view = await openWith(load);
      const text = document.body.textContent ?? "";
      expect(notices()).toEqual([...row.notices, CONNECT]);
      expect(retry() !== null).toBe(row.retry ?? false);
      expect([caseCard(), advice()]).toEqual([expect.not.stringMatching(/refuse/i), []]);
      const title = screen.queryByRole("heading", {
        level: 2,
        name: /^(?:The case's title|A question on Reality.eth)$/,
      });
      expect(title !== null).toBe(row.file ?? false);
      expect(/What happened|Answer it/.test(text)).toBe(row.file ?? false);
      const recorded = /Question recorded on-chain: /.test(text);
      expect(recorded).toBe(row.recorded !== undefined);
      if (row.recorded !== undefined) expect(text).toContain(`Question recorded on-chain: ${row.recorded}`);
      view.unmount();
      await openFor("juror", load, model({ period: 2 }));
      expect(notices()).toEqual(row.notices);
      expect([caseCard(), advice()]).toEqual([
        expect.not.stringMatching(/refuse/i),
        row.advice === undefined ? [] : [row.advice],
      ]);
    },
  );
});

describe("the notice of a flagged file", () => {
  it.each([
    ["in its first period", { period: 0 }, [CONNECT]],
    ["whose votes are committed", { period: 1 }, [CONNECT]],
    ["that is closed", { period: 4, ruled: true, rounds: [voted(1n, 1n)] }, []],
  ])("says the same in a case %s", async (_when, changes, others) => {
    await openWith(await realLoad({ file: { description: "only" } }), changes);
    expect(notices()).toEqual([FLAGGED, ...others]);
    expect(retry()).toBeNull();
    expect([caseCard(), advice()]).toEqual([expect.not.stringMatching(/refuse/i), []]);
  });
});

describe("the line about the chain's check", () => {
  it.each([
    ["dispute-log-count", NOT_CHECKED],
    ["no-metaevidence-before", NOT_CHECKED],
    ["invalid-log", NOT_CHECKED],
    ["range-error", CHECK_AGAIN],
    ["throttled", CHECK_AGAIN],
    ["failed", CHECK_AGAIN],
    ["cap-reached", CHECK_AGAIN],
  ] as const)("after %s says to refresh only when that may help", async (reason, line) => {
    await openWith(loaded({ status: "unverifiable", reason, caseFile: FILE }));
    expect(notices()).toEqual([line, CONNECT]);
    expect(retry()).toBeNull();
  });

  it("stands under the notice of a file without its answers", async () => {
    const load = loaded({
      status: "unverifiable",
      reason: "failed",
      script: "failed",
      caseFile: withOptions(undefined),
    });
    await openWith(load);
    expect(notices()).toEqual([OPTIONS_NOT_LOADED, CHECK_AGAIN, CONNECT]);
  });

  it.each(["mismatch", "no-pointer"] as const)("is not shown for %s", async (status) => {
    await openWith(loaded({ status, caseFile: FILE }));
    expect(notices()).toEqual([CONNECT]);
  });
});

describe("the notices", () => {
  it("take nothing about a question from the file itself", async () => {
    await openWith(await realLoad({ file: { ...FILE, realityQuestion: { status: "unverified", divergent: true } } }));
    expect(notices()).toEqual([CONNECT]);
  });

  it("add to a question without answers that some of its characters cannot be displayed", async () => {
    const text = { hex: `${bytes("Q ")}ff${bytes(D + "3")}` };
    await openWith(
      await realLoad({
        file: REALITY_FILE,
        question: { template: '{"title": "%s", "type": "int", "decimals": %s}', text },
      }),
    );
    expect(notices()).toEqual([
      `${UNDETERMINED}The court does not support this type of question. ${UNREADABLE}`,
      CONNECT,
    ]);
  });

  it("show the recorded question as plain text, its addresses included", async () => {
    await openWith(await realLoad(question(SELECT, "See https://site.invalid/ *now*", '"A","B"', "misc")));
    const recorded = screen.getByText(/^Question recorded on-chain: /);
    expect(recorded.textContent).toBe("Question recorded on-chain: See https://site.invalid/ *now*");
    expect(recorded.querySelector("a")).toBeNull();
  });

  it("do not say that answers look alike when they could not be compared one by one", async () => {
    await openWith(await realLoad({ file: withOptions({ type: "multiple-select", titles: ["A / B", "A", "B"] }) }));
    expect(notices()).toEqual([CONNECT]);
  });
});

describe("the line about Omen", () => {
  const line = () => screen.queryByText(/^This realitio dispute has been created by Omen/);

  it.each([302n, 532n])("shows on Ethereum Mainnet's case %d, with its two links", async (disputeId) => {
    await openWith(loaded({ caseFile: FILE }), { disputeId });
    expect(line()?.textContent).toBe(
      "This realitio dispute has been created by Omen, we advise you to read the Omen Rules and consult the evidence provided in the Market Comments.",
    );
    const links = within(line() as HTMLElement).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Omen Rules", "Market Comments."]);
    fireEvent.click(links[0] as HTMLElement);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("shows on no other case, nor on the case of that number on Gnosis Chain", async () => {
    await openWith(loaded({ caseFile: FILE }));
    expect(line()).toBeNull();
    serve();
    await openCase(world([...disputeAnswers(model({ chainId: 100, disputeId: 302n })), ...courts(100)]), {
      path: "/100/cases/302",
    });
    expect(screen.getByText("Case #302")).toBeTruthy();
    expect(line()).toBeNull();
  });
});

describe("Retry", () => {
  const skeleton = () => screen.queryByRole("status", { name: "Loading the answer options" });

  it("after a missing case file loads it once, however often it is pressed, with no notice meanwhile", async () => {
    await openWith(await realLoad({}));
    const second = deferred<CaseFileLoad>();
    core.loadCaseFile.mockReset().mockReturnValue(second.promise);
    const button = retry() as HTMLElement;
    act(() => {
      for (let press = 0; press < 5; press++) button.click();
    });
    await pass(0);
    expect(notices()).toEqual([CONNECT]);
    expect(retry()).toBeNull();
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
    second.resolve(loaded({ caseFile: FILE }));
    await pass(0);
    expect(notices()).toEqual([CONNECT]);
    expect(screen.getByText("What happened")).toBeTruthy();
  });

  it("after missing answers keeps the title and the text, and loads only the answers' place", async () => {
    await openWith(await realLoad({ file: { ...withOptions(undefined), dynamicScriptURI: SCRIPT_LINK } }));
    const second = deferred<CaseFileLoad>();
    core.loadCaseFile.mockReset().mockReturnValue(second.promise);
    act(() => retry()?.click());
    await pass(0);
    expect(skeleton()).not.toBeNull();
    expect(notices()).toEqual(["", CONNECT]);
    expect(screen.getByRole("heading", { level: 2, name: FILE.title })).toBeTruthy();
    expect(screen.getByText("What happened")).toBeTruthy();
    second.resolve(await realLoad({}));
    serve();
    await pass(0);
    expect(skeleton()).toBeNull();
    expect(notices()).toEqual([NOT_LOADED, CONNECT]);
  });
});
