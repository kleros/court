import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, LookAlikeSettings } from "../../core/index.ts";
import { ARBITRABLE, disputeAnswers, type DisputeModel } from "../../core/testing/dashboard-fixture.ts";
import { evidenceLog, topic0 } from "../../core/testing/log-fixture.ts";
import { addresses, type Answer } from "../../core/testing/rpc-fixture.ts";
import {
  at,
  calls,
  GATEWAY,
  JUSTIFICATIONS,
  loaded,
  MINUTE,
  model,
  OPENED,
  pass,
  SERVICE,
  SUBGRAPH,
  world,
} from "../../test/case/caseWorld.ts";
import { KLEROS_FILE_SERVERS } from "../../routing/index.ts";
import { appliedLog, BINDING, CREATED, created, ruled, voted } from "../../test/case/decidedCase.ts";
import { courts, FALSE_VALUES, fileUri, openCase } from "../../test/case/openCase.tsx";
import { deferred } from "../../test/deferred.ts";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { createConnectedTestWallet } from "../../test/wallet/testWallet.ts";

// The evidence, the decision and the history on one page: their order, each without the data of one read, the ruling
// both the evidence and the decision name, and the page's requests.

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<(...input: never[]) => Promise<CaseFileLoad>>(),
  real: undefined as unknown as (...input: never[]) => Promise<CaseFileLoad>,
  /** Stands for the download of the characters that look alike. */
  table: undefined as LookAlikeSettings["load"],
}));

vi.mock("../../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/index.ts")>();
  core.real = original.loadCaseFile as typeof core.real;
  return {
    ...original,
    loadCaseFile: core.loadCaseFile,
    classifyLookAlikes: ((options) =>
      original.classifyLookAlikes(options, { load: core.table })) satisfies typeof original.classifyLookAlikes,
  };
});
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

const ALICE = "0xab5801a7d398351b8be11c439e05c5b3259aec9b";
const QUESTION = "Does the tag comply?";
const FILE = {
  title: "Add a tag",
  description: "Someone requested to add a tag",
  question: QUESTION,
  rulingOptions: { type: "single-select", titles: ["Yes, Add It", "No, Don't Add It"] },
  aliases: { [ALICE]: "Requester" },
};
const CASE_FILE = BINDING.metaEvidence.uri;
const [OLDER, NEWER, LATER] = ["one", "two", "three"].map((name) => fileUri("e", `${name}.json`)) as [
  string,
  string,
  string,
];
const RULING_LOG = appliedLog(0n).topics[0];

type Request = Parameters<typeof calls>[1];

/** What the index, the file servers, the case-file service and the reasons' service answer. */
let web: {
  readonly rows: object[];
  readonly files: Map<string, unknown>;
  reasons: object[];
  /** Runs before each answer: a promise holds it, an error fails it. */
  before: ((what: string) => Promise<void> | void) | undefined;
  /** Every request: a file's address, "type of" it, "index", "draws", "service" or "reasons". */
  readonly asked: string[];
};

const NAMES: readonly (readonly [start: string, name: string])[] = [
  [SERVICE, "service"],
  [JUSTIFICATIONS, "reasons"],
];

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
  web = {
    rows: [],
    files: new Map<string, unknown>([
      [fileUri("g", "general.json"), { name: "General Court" }],
      [fileUri("t", "technical.json"), { name: "Technical" }],
      [CASE_FILE, FILE],
      [OLDER, { title: "Older", description: "The older text" }],
      [NEWER, { title: "Newer" }],
      [LATER, { title: "Later" }],
    ]),
    reasons: [],
    before: undefined,
    asked: [],
  };
  core.table = undefined;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const isEvidence = String(init?.body).includes("evidenceGroup");
    const what =
      url === SUBGRAPH
        ? isEvidence
          ? "index"
          : "draws"
        : (NAMES.find(([start]) => url.startsWith(start))?.[1] ?? url.replace(GATEWAY, ""));
    web.asked.push(init?.method === "HEAD" ? `type of ${what}` : what);
    await web.before?.(what);
    const services: Record<string, unknown> = {
      index: { data: { dispute: { evidenceGroup: { evidence: web.rows } } } },
      draws: { data: { draws: [], tokenAndETHShifts: [] } },
      service: { metaEvidenceUri: CASE_FILE },
      reasons: { payload: { justifications: web.reasons } },
    };
    const body = services[what] ?? web.files.get(what);
    if (body === undefined) throw new TypeError("Failed to fetch");
    return Response.json(body);
  });
  core.loadCaseFile.mockReset().mockResolvedValue(loaded({ caseFile: FILE, binding: BINDING }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Puts submissions on the chain and in the index, each in a later block. */
function submit(w: ReturnType<typeof world>, ...uris: readonly string[]) {
  for (const uri of uris) {
    const block = 210 + 10 * web.rows.length;
    const place = { emitter: ARBITRABLE, arbitrator: addresses[1].klerosLiquid, evidenceGroupId: 5n };
    w.node.logs.push(evidenceLog({ ...place, party: ALICE, uri, block, logIndex: 0 }));
    web.rows.push({ URI: uri, sender: ALICE, creationTime: String(1_700_000_000 + block) });
  }
}

/** The case with its creation and two submissions on the chain. */
function submitted(...answers: readonly (readonly Answer[])[]) {
  const w = world([...courts(), ...answers.flat()]);
  w.node.logs.push(...created);
  submit(w, OLDER, NEWER);
  return w;
}

/**
 * The case once it is executed, after an appeal that moved it from the General Court to court 2: the jurors ruled for
 * the first answer, the case's contract applied the second.
 */
function decided(changes: Partial<DisputeModel> = {}) {
  const rounds = [voted(1n), voted(1n, 1n)];
  const start = at(BigInt(CREATED), disputeAnswers(model({ subcourtID: 0n })));
  const w = submitted(start, ruled(1n, { period: 4, ruled: true, rounds, ...changes }));
  w.node.logs.push(appliedLog(2n));
  web.reasons = [{ voteID: 0, justification: "It says what it does.", disputeIDAndAppeal: "7-1" }];
  return w;
}

const text = () => (document.body.textContent ?? "").replaceAll("\u00A0", " ");
const pressAll = async (name: string | RegExp) => {
  for (const button of screen.getAllByRole("button", { name })) fireEvent.click(button);
  await pass(0);
};
/** One folding card, or the decision's, by its title. */
const card = (title: RegExp) => screen.getByRole("heading", { level: 2, name: title }).closest(".overflow-clip");
const cardText = (title: RegExp) => (card(title)?.textContent ?? "").replaceAll("\u00A0", " ");
const policies = () => screen.queryByRole("link", { name: "Policies" })?.getAttribute("href");

/** Opens the case, then its evidence and its history. */
async function openAll(w: ReturnType<typeof world>) {
  const view = await openCase(w, { wallet: await createConnectedTestWallet() });
  await pressAll(/^(?:Evidence|Dispute History)/);
  await pass(1_000);
  return view;
}

/** The visitor comes back to the tab. */
async function comeBack() {
  act(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await pass(0);
}

const REFUSED = "Refuse to Arbitrate / Invalid";
const STALE = "This page could not refresh. What you see may be out of date.";
const APPLIED = "The winner in this case was: “No, Don't Add It”.";
const RULED = "The jurors ruled “Yes, Add It”.";
const PILL = "Jurors ruled: Yes, Add It";
const OWN = "You voted for: “Yes, Add It”.";
/** What the page announces, top down. */
const announced = () => screen.queryAllByRole("status").map(({ textContent }) => textContent);

describe("a decided case's page", () => {
  it("has its parts in the approved order", async () => {
    await openAll(decided());
    const shown = text();
    const order = [
      ...["Case Details", "Case #7", "Resolved", "4 AppealConcluded"],
      ...["Add a tag", "General Court / Technical", "Policies", "Someone requested to add a tag"],
      ...["Evidence (2)", "Latest", PILL, "Newer", "Older", "Dispute Created"],
      ...[QUESTION, OWN, APPLIED, RULED],
      ...["Dispute History (Current Round: 2)", "2 of 3 votes cast", "Yes, Add It (2)", "It says what it does."],
    ];
    const places = order.map((part) => shown.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(policies()).toBe("/1/courts/join?court=0");
    expect(announced()).toEqual([OWN]);
  });

  it("names a submission's sender by the case file it shows, not by one it does not", async () => {
    const view = await openAll(decided());
    expect(cardText(/^Evidence/)).toContain("Requester (name from the case file)");
    view.unmount();
    web.rows.length = 0;
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: FILE, binding: BINDING, fallback: "schema" }));
    const w = decided();
    const beforeTheCase = { evidenceGroupId: 5n, party: ALICE, uri: LATER, block: CREATED - 10, logIndex: 0 };
    w.node.logs.push(evidenceLog({ emitter: ARBITRABLE, arbitrator: addresses[1].klerosLiquid, ...beforeTheCase }));
    await openAll(w);
    expect(text()).toContain("Invalid or tampered case data.");
    // The place of the case's creation is the chain's word, not the file's.
    expect(cardText(/^Evidence/)).toMatch(/Older.*Dispute Created.*Later/);
    expect(text()).not.toContain("Requester");
  });
});

/** The parts of a decided case's page that come from its reads. */
const PARTS = {
  title: () => text().includes("Someone requested to add a tag"),
  policies: () => policies() === "/1/courts/join?court=0",
  count: () => text().includes("Evidence (2)"),
  entry: () => cardText(/^Evidence/).includes("OlderThe older text"),
  dates: () => cardText(/^Evidence/).includes("14 Nov 2023 22:16 UTC"),
  pill: () => text().includes(PILL),
  question: () => text().includes(QUESTION),
  winner: () => text().includes(APPLIED),
  ruling: () => text().includes(RULED),
  rounds: () => text().includes("Dispute History (Current Round: 2)"),
  turnout: () => text().includes("2 of 3 votes cast"),
  votes: () => text().includes("Yes, Add It (2)"),
  reason: () => text().includes("It says what it does."),
} as const;
type Part = keyof typeof PARTS;
const parts = () => (Object.keys(PARTS) as Part[]).filter((part) => PARTS[part]());
const without = (...missing: readonly Part[]) =>
  (Object.keys(PARTS) as Part[]).filter((part) => !missing.includes(part));

interface Row {
  readonly what: string;
  /** The read's requests to the node, those to the other services, or the case file's load. */
  readonly node?: () => (request: Request) => boolean;
  readonly web?: string;
  readonly file?: true;
  /** What says that it failed. */
  readonly says: readonly string[];
  readonly retry: string;
  readonly missing: readonly Part[];
  /** What more is missing while it loads. */
  readonly loading?: readonly Part[];
  /** The part of the page the read is for. */
  readonly own: () => string;
}

const EVIDENCE = /^Evidence/;
const HISTORY = /^Dispute History/;
const DECISION = /^(?:QuestionDoes the tag comply|Decision)/;
const evidenceLogs =
  () =>
  ({ method, topics }: Request) =>
    method === "eth_getLogs" && topics?.[0] === topic0.Evidence;

/** The second read of the case's state is of the court it started in. */
function firstCourtRead() {
  let reads = 0;
  return (request: Request) => calls("disputes(uint256)", request) && ++reads > 1;
}

const rows: readonly Row[] = [
  {
    what: "the evidence list",
    node: evidenceLogs,
    web: "index",
    says: ["The evidence could not load."],
    retry: "Retry evidence",
    missing: ["count", "entry", "dates", "pill"],
    own: () => cardText(EVIDENCE),
  },
  {
    what: "one submission's file",
    web: OLDER,
    says: ["This evidence did not load."],
    retry: "Reload this evidence",
    missing: ["entry"],
    own: () =>
      (card(EVIDENCE)?.querySelectorAll("li")[1]?.textContent ?? "").replace(/^14 Nov 2023 22:16 UTC|0xab58/g, ""),
  },
  {
    what: "the rounds",
    node: () => (request) => calls("getDispute(uint256)", request),
    says: ["The dispute history could not load.", "The ruling could not load.", "started in could not be read."],
    retry: "Retry dispute history",
    missing: ["policies", "pill", "winner", "ruling", "rounds", "turnout", "votes", "reason"],
    own: () => cardText(HISTORY) + cardText(DECISION),
  },
  {
    what: "the court's ruling",
    node: () => (request) => calls("currentRuling(uint256)", request),
    says: ["The ruling could not load."],
    retry: "Retry ruling",
    missing: ["pill", "winner", "ruling", "reason"],
    own: () => cardText(DECISION),
  },
  {
    what: "the votes",
    node: () => (request) => calls("getVoteCounter(uint256,uint256)", request),
    says: ["The vote counts could not load."],
    retry: "Retry vote counts",
    missing: ["votes"],
    own: () => cardText(HISTORY).split("Votes")[1]?.split("Justification")[0] ?? "",
  },
  {
    what: "the reasons",
    web: "reasons",
    says: ["The justifications could not load."],
    retry: "Retry justifications",
    missing: ["reason"],
    own: () => cardText(HISTORY).split("Justification").slice(1).join(""),
  },
  {
    what: "the ruling the contract applied",
    node:
      () =>
      ({ method, topics }) =>
        method === "eth_getLogs" && topics?.[0] === RULING_LOG,
    says: ["The winner in this case could not load."],
    retry: "Retry winner",
    missing: ["winner"],
    loading: ["ruling"],
    own: () => cardText(DECISION),
  },
  {
    what: "the court the case started in",
    node: firstCourtRead,
    says: ["The court this case started in could not be read.", "Policies of the current court"],
    retry: "Retry the first court",
    missing: ["policies"],
    own: () => cardText(/^Add a tag/).replace(FILE.description, ""),
  },
  {
    what: "the case file",
    file: true,
    says: [
      "We could not load this case's description and answer options.",
      "We could not load this case's answer options.",
    ],
    retry: "^Retry$",
    missing: ["title", "policies", "pill", "question", "winner", "ruling", "votes", "reason"],
    own: () =>
      text()
        .replace(/.*Dispute Created/, "")
        .replace("2 of 3 votes cast", ""),
  },
];

/** Longer than a read is tried again by itself before it has failed. */
const RETRIED = 20_000;

/** Runs `answer` for each request of the row's read; the returned function lets them through again. */
function onRead(w: ReturnType<typeof world>, row: Row, answer: () => Promise<never>) {
  const isOwn = row.node?.();
  if (isOwn !== undefined) w.node.before = (request) => (isOwn(request) ? answer() : undefined);
  if (row.web !== undefined) web.before = (what) => (what === row.web ? answer() : undefined);
  if (row.file) core.loadCaseFile.mockImplementationOnce(answer);
  return () => {
    w.node.before = undefined;
    web.before = undefined;
  };
}

describe("a part of a decided case's page without its data", () => {
  it.each(rows)("shows no value nobody read, leaves every other part, and is there after Retry: $what", async (row) => {
    const w = decided();
    const held = deferred<never>();
    const restore = onRead(w, row, () => held.promise);
    await openAll(w);
    expect(parts()).toEqual(without(...row.missing, ...(row.loading ?? [])));
    expect(row.own()).not.toMatch(FALSE_VALUES);
    for (const sentence of row.says) expect(text()).not.toContain(sentence);
    held.reject(new Error("down"));
    await pass(RETRIED);
    expect(parts()).toEqual(without(...row.missing));
    expect(row.own()).not.toMatch(FALSE_VALUES);
    for (const sentence of row.says) expect(text()).toContain(sentence);
    restore();
    await pressAll(new RegExp(row.retry));
    await pass(1_000);
    expect(parts()).toEqual(without());
    for (const sentence of row.says) expect(text()).not.toContain(sentence);
  });
});

/** The case once it is executed, after a round whose votes tied. */
function tied() {
  const w = submitted(ruled(0n, { period: 4, ruled: true, rounds: [voted(1n, 2n)] }));
  w.node.logs.push(appliedLog(0n));
  return w;
}

describe("the ruling over the evidence", () => {
  const pill = () =>
    /(?:Jurors ruled|Court’s ruling): .*?(?=Newer|Older|No evidence|14 Nov)/.exec(cardText(EVIDENCE))?.[0];

  it("is the court's own when the votes tied, and is there without a submission", async () => {
    const w = world([...courts(), ...ruled(0n, { period: 4, ruled: true, rounds: [voted(1n, 2n)] })]);
    w.node.logs.push(...created, appliedLog(0n));
    await openAll(w);
    expect(text()).toContain("Evidence (0)");
    expect(text()).toContain(`Court’s ruling: ${REFUSED}`);
    // Beside "Latest" it would break into two lines on a phone.
    expect([...(screen.getByText("Latest").parentElement?.classList ?? [])]).toEqual(
      expect.arrayContaining(["flex-col", "sm:flex-row"]),
    );
  });

  it("is not there before the votes are counted", async () => {
    await openAll(submitted(ruled(1n, { period: 2 })));
    expect(text()).toContain("Evidence (2)");
    expect(pill()).toBeUndefined();
  });

  it("is not there while how it was reached loads or failed, until Retry; every other part stays", async () => {
    const w = tied();
    const held = deferred<never>();
    w.node.before = (request) => (calls("getVoteCounter(uint256,uint256)", request) ? held.promise : undefined);
    const others = ["title", "count", "entry", "dates", "question", "turnout"];
    await openAll(w);
    expect(pill()).toBeUndefined();
    expect(parts()).toEqual(expect.arrayContaining(others));
    held.reject(new Error("down"));
    await pass(RETRIED);
    expect(pill()).toBeUndefined();
    expect(text()).toContain("How this ruling was reached could not load.");
    expect(parts()).toEqual(expect.arrayContaining(others));
    w.node.before = undefined;
    await pressAll("Retry how the ruling was reached");
    expect(text()).toContain(`Court’s ruling: ${REFUSED}`);
  });
});

describe("an answer titled as the court's refusal", () => {
  it("is named only once it is known that the two look alike, and then with its number", async () => {
    const titles = [REFUSED, "Another"];
    const file = { ...FILE, rulingOptions: { type: "single-select", titles } };
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: file, binding: BINDING }));
    const table = deferred<never>();
    core.table = () => table.promise;
    const w = submitted(ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(1n));
    await openAll(w);
    expect(parts()).toEqual(expect.arrayContaining(["title", "entry", "question", "turnout"]));
    expect(text()).not.toMatch(new RegExp(`${REFUSED}|Unknown Choice|You voted for`));
    table.reject(new Error("down"));
    await pass(0);
    expect(cardText(DECISION)).toContain(`You voted for: “${REFUSED}” (ruling 1).`);
    expect(cardText(DECISION)).toContain(`The winner in this case was: “${REFUSED}” (ruling 1).`);
    expect(cardText(EVIDENCE)).toContain(`Jurors ruled: ${REFUSED} (ruling 1)`);
    expect(cardText(HISTORY)).toContain(`${REFUSED} (ruling 0) (0)${REFUSED} (ruling 1) (2)`);
  });
});

describe("answers that are still compared with each other", () => {
  it("are held by bars in the vote card, for a visitor too, and stand there after", async () => {
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: FILE, binding: BINDING }));
    const table = deferred<never>();
    core.table = () => table.promise;
    await openCase(submitted(ruled(1n, { period: 0 })));
    const vote = () => screen.getByRole("group", { name: "Vote" });
    expect([vote().querySelectorAll(".animate-pulse").length, vote().textContent]).toEqual([
      2,
      expect.not.stringContaining("Yes, Add It"),
    ]);
    table.reject(new Error("down"));
    await pass(0);
    expect([vote().querySelectorAll(".animate-pulse").length, vote().textContent]).toEqual([
      0,
      expect.stringContaining("Yes, Add It"),
    ]);
  });
});

describe("an answer of which nothing is drawn", () => {
  it("has its number wherever it is named", async () => {
    const file = { ...FILE, rulingOptions: { type: "single-select", titles: ["\u200B", "Another"] } };
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: file, binding: BINDING }));
    const w = submitted(ruled(1n, { period: 4, ruled: true }));
    w.node.logs.push(appliedLog(1n));
    await openAll(w);
    expect(cardText(DECISION)).toContain("The winner in this case was: “\u200B” (ruling 1).");
    expect(cardText(EVIDENCE)).toContain("Jurors ruled: \u200B (ruling 1)");
    expect(cardText(HISTORY)).toContain("\u200B (ruling 1) (2)Another (0)");
  });
});

describe("a case file with more answers than the court can offer", () => {
  const TOO_MANY = "This case has more answers than the court can offer.";
  const labels = Array.from({ length: 256 }, (_, n) => `Answer ${n}`);
  const reserved = Object.fromEntries(labels.map((label, n) => [n + 10, label]));
  it.each([
    ["titles", { titles: labels }],
    ["reserved answers", { titles: ["Yes"], reserved }],
    ["reserved answers of an unsupported type", { type: "int", reserved }],
  ])("names none of them in any part and keeps its text, for too many %s", async (_what, options) => {
    const file = { ...FILE, rulingOptions: { type: "single-select", ...options } };
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: file, binding: BINDING }));
    const executed = (applied: bigint) => {
      const w = submitted(ruled(10n, { period: 4, ruled: true, numberOfChoices: 300n }));
      w.node.logs.push(appliedLog(applied));
      return w;
    };
    const view = await openAll(executed(10n));
    const own = "You voted for answer number 10. Its name could not be loaded.";
    expect(announced()).toEqual([expect.stringContaining(TOO_MANY), own]);
    expect(parts()).toEqual(expect.arrayContaining(["title", "question"]));
    expect(cardText(DECISION)).toBe(`Question${QUESTION}${own}The winner in this case was: “Unknown Choice”.`);
    expect(cardText(EVIDENCE)).toContain("Jurors ruled: Unknown Choice");
    expect(cardText(HISTORY)).toContain(TOO_MANY);
    view.unmount();
    // Whether another ruling than the court's is one of them is not known either.
    await openAll(executed(1n));
    expect(cardText(DECISION)).toBe(`Question${QUESTION}${own}The jurors ruled “Unknown Choice”.`);
  });
});

describe("words of a case file that turn the text after them around", () => {
  it("cannot reach past the place where each stands", async () => {
    const turned = "\u202Eton oD";
    const rulingOptions = { type: "single-select", titles: [turned, "Another"] };
    const file = { ...FILE, rulingOptions, aliases: { [ALICE]: turned } };
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: file, binding: BINDING }));
    await openAll(decided());
    for (const name of [EVIDENCE, DECISION, HISTORY]) {
      const holders = [...(card(name)?.querySelectorAll("*") ?? [])].filter((element) =>
        [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.includes(turned)),
      );
      // Of the evidence: the ruling over it and the sender of each submission. Of the decision: it and the own vote.
      const count = new Map([
        [EVIDENCE, 3],
        [DECISION, 2],
        [HISTORY, 1],
      ]).get(name);
      expect(holders.map(({ tagName }) => tagName)).toEqual(Array(count).fill("BDI"));
    }
  });
});

describe("a page that could not refresh", () => {
  const notices = () => screen.queryAllByText(STALE, { exact: false });

  it("says so in one line, whose Retry reads all that is out of date: the evidence and the losing side", async () => {
    const w = submitted(ruled(1n));
    await openAll(w);
    expect(notices()).toHaveLength(0);
    const failing = (request: Request) => evidenceLogs()(request) || request.method === "eth_getCode";
    w.node.before = (request) => (failing(request) ? Promise.reject(new Error("down")) : undefined);
    await pass(MINUTE);
    await comeBack();
    await pass(RETRIED);
    expect(notices()).toHaveLength(1);
    expect(text()).toContain("Evidence (2)");
    expect(cardText(EVIDENCE)).toContain("OlderThe older text");
    const asked = { evidence: 0, code: 0 };
    w.node.before = (request) => {
      if (evidenceLogs()(request)) asked.evidence++;
      if (request.method === "eth_getCode") asked.code++;
    };
    await pressAll("Retry");
    expect(asked).toEqual({ evidence: 1, code: 1 });
    expect(notices()).toHaveLength(0);
  });
});

describe("the requests of the whole page", () => {
  /** What the page asked for since the last call: the node by method, the other services by name. */
  function requests(w: ReturnType<typeof world>) {
    const count = (names: readonly string[]) =>
      Object.fromEntries([...new Set(names)].sort().map((name) => [name, names.filter((n) => n === name).length]));
    const answer = { node: count(w.requests.map(({ method }) => method)), web: count(web.asked) };
    w.requests.length = 0;
    web.asked.length = 0;
    return answer;
  }
  const POLICY_FILES = { [fileUri("g", "general.json")]: 1, [fileUri("t", "technical.json")]: 1 };
  const EACH_MINUTE = { node: { eth_call: 4, eth_getBlockByNumber: 1 }, web: {} };
  const NOTHING = { node: {}, web: {} };

  beforeEach(() => {
    core.loadCaseFile.mockImplementation(core.real);
  });

  it("are one load of the case's file, whatever is opened, also after its script failed", async () => {
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: FILE, binding: BINDING, script: "failed" }));
    await openAll(decided());
    await pressAll(/^(?:Evidence|Dispute History)/);
    await pressAll(/^(?:Evidence|Dispute History)/);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("are these on its first view, when a card opens, each minute, and on a return to the tab", async () => {
    const linked = `${KLEROS_FILE_SERVERS[0]}${fileUri("d", "document.pdf")}`;
    web.files.set(NEWER, { title: "Newer", description: `See [the document](${linked}).` });
    const w = submitted(disputeAnswers(model()));
    await openCase(w, { wallet: await createConnectedTestWallet() });
    // The case, its rounds, the court's times, two courts, two policy addresses and the figure's three; the logs of the
    // case's file, two, and of its evidence. The votes' four calls share the figure's block.
    expect(requests(w)).toEqual({
      node: { eth_blockNumber: 1, eth_call: 14, eth_getBlockByNumber: 1, eth_getLogs: 3 },
      web: { ...POLICY_FILES, [CASE_FILE]: 1, draws: 1, index: 1, service: 1 },
    });
    await comeBack();
    expect(requests(w)).toEqual(NOTHING);
    await pressAll(/^Dispute History/);
    expect(requests(w)).toEqual(NOTHING);
    await pressAll(/^Evidence/);
    // The files of the submissions, and the type of the file one of them links to.
    expect(requests(w)).toEqual({ node: {}, web: { [OLDER]: 1, [NEWER]: 1, [`type of ${linked}`]: 1 } });
    await pass(MINUTE);
    expect(requests(w)).toEqual(EACH_MINUTE);
    submit(w, LATER);
    await comeBack();
    expect(requests(w)).toEqual({ node: { eth_getLogs: 1 }, web: { index: 1, [LATER]: 1 } });
    expect(text()).toContain("Evidence (3)");
  });

  it("of an executed case are none on a return to the tab", async () => {
    const w = decided();
    await openAll(w);
    await pass(MINUTE);
    requests(w);
    await comeBack();
    expect(requests(w)).toEqual(NOTHING);
  });
});
