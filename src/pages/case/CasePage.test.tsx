import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, CaseFileRequest } from "../../core/index.ts";
import {
  courtAnswers,
  disputeAnswers,
  E18,
  shiftRow,
  type DisputeModel,
} from "../../core/testing/dashboard-fixture.ts";
import { calldata } from "../../core/testing/rpc-fixture.ts";
import {
  A,
  at,
  B,
  calls,
  disputeZeros,
  FIRST,
  LENGTHS,
  loaded,
  MINUTE,
  model,
  OPENED,
  pass,
  PERIOD_START,
  world,
} from "../../test/case/caseWorld.ts";
import { rulingAnswer } from "../../test/case/decidedCase.ts";
import { FALSE_VALUES, courts, fileUri, openCase, serve } from "../../test/case/openCase.tsx";
import { reports } from "../../test/courts/coreMocks.ts";
import { deferred } from "../../test/deferred.ts";
import { installMarkdownWorker } from "../../test/safe-content/markdownWorker.ts";
import { createConnectedTestWallet } from "../../test/wallet/testWallet.ts";

const core = vi.hoisted(() => ({
  loadCaseFile: vi.fn<(config: unknown, session: unknown, request: CaseFileRequest) => Promise<CaseFileLoad>>(),
}));
const broken = vi.hoisted(() => ({
  countdown: false,
  /** The icon that cannot be drawn: of the cards that fold and of the decision, each has its own. */
  icon: undefined as string | undefined,
  ownVotes: false,
}));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  loadCaseFile: core.loadCaseFile,
}));
vi.mock("../../ui/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../ui/index.ts")>();
  function useCountdown(endsAt: number) {
    const left = original.useCountdown(endsAt);
    if (broken.countdown) throw new Error("broken");
    return left;
  }
  function StrokeIcon(props: Parameters<typeof original.StrokeIcon>[0]) {
    if (props.name === broken.icon) throw new Error("broken");
    return <original.StrokeIcon {...props} />;
  }
  return { ...original, useCountdown, StrokeIcon };
});
vi.mock("./vote/VoteLines.tsx", async (importOriginal) => {
  const original = await importOriginal<typeof import("./vote/VoteLines.tsx")>();
  function VoteLines(props: Parameters<typeof original.VoteLines>[0]) {
    if (broken.ownVotes) throw new Error("broken");
    return <original.VoteLines {...props} />;
  }
  return { VoteLines };
});
vi.mock("../../shell/sentry.ts", async (importOriginal) =>
  (await import("../../test/courts/coreMocks.ts")).mockedSentry(await importOriginal<object>()),
);
vi.mock("../../env.ts", async (importOriginal) =>
  (await import("../../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../../env.ts")>()),
);

const FILE = {
  title: "Add a tag to Address Tags",
  description: "Someone requested to add a tag",
  rulingOptions: { type: "single-select", titles: ["Yes, Add It", "No, Don't Add It"] },
  evidenceDisplayInterfaceURI: "https://display.example.org/index.html?a=1",
  arbitrableInterfaceURI: "https://app.example.org/tag/1",
  fileURI: fileUri("p", "policy.pdf"),
};

beforeEach(() => {
  vi.useFakeTimers({ now: OPENED * 1000 });
  installMarkdownWorker();
  core.loadCaseFile.mockReset().mockImplementation(() => Promise.resolve(loaded({ caseFile: FILE })));
});

afterEach(() => {
  broken.countdown = false;
  broken.icon = undefined;
  broken.ownVotes = false;
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type World = ReturnType<typeof world>;

/** What holds a request for good. */
const never = () => new Promise<never>(() => undefined);

/** The case and its courts; nobody voted, so its ruling is 0. */
const answers = (changes: Partial<DisputeModel> = {}) => [
  ...disputeAnswers(model(changes)),
  ...courts(changes.chainId ?? 1),
  rulingAnswer(0n),
];

/** A round with one seat for each account named. */
const round = (...accounts: readonly `0x${string}`[]) => ({ seats: accounts.map((account) => ({ account })) });

const text = () => (document.body.textContent ?? "").replaceAll("\u00A0", " ");
/** What the page announces, top down. */
const announced = () =>
  [...document.querySelectorAll('[role="alert"], [role="status"]')].map(({ textContent }) => textContent);
/** What the vote card tells a visitor. */
const CONNECT = "Connect your wallet to see whether you were drawn in this case.";
/** The case card's title: its heading comes before those of the cards under it. */
const caseTitle = () => screen.getAllByRole("heading", { level: 2 })[0]?.textContent;
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0);
};

async function go(view: Awaited<ReturnType<typeof openCase>>, path: string) {
  act(() => void view.navigate()(path));
  await pass(0);
}

/** What each part of the page shows for the case of `answers()` while all its reads answer. */
const PARTS = {
  number: "Case #7",
  figure: "|1,000 PNK Locked",
  running: "1 Evidence00d 00h 49m",
  later: "2 Commit00d 02h 00m3 Voting00d 03h 00m4 Appeal00d 04h 00m",
  title: "Add a tag to Address Tags",
  court: "General Court / Technical",
  policies: "Policies",
  description: "Someone requested to add a tag",
  display: "This case has a page on another website: display.example.org/index.html?a=1",
  application: "Go to the Arbitrable Application",
  document: "Primary Documents",
} as const;
type Part = keyof typeof PARTS;

/** The parts of the page that show their values. */
const parts = () => (Object.keys(PARTS) as Part[]).filter((part) => text().includes(PARTS[part]));
const without = (...missing: readonly Part[]) =>
  (Object.keys(PARTS) as Part[]).filter((part) => !missing.includes(part));

/** The part of the page's text between two of its other parts. */
function between(from: string, to: string) {
  const shown = text();
  const start = shown.indexOf(from);
  const end = shown.indexOf(to, start);
  expect(start).not.toBe(-1);
  expect(end).not.toBe(-1);
  return shown.slice(start + from.length, end);
}

/** Fails every request `matches` picks until `up` is called. */
function fail(w: World, matches: (request: Parameters<NonNullable<World["node"]["before"]>>[0]) => boolean) {
  w.node.before = (request) => {
    if (matches(request)) throw new Error("SENTINEL-read-error-text");
  };
  return {
    up() {
      w.node.before = undefined;
    },
  };
}

describe("the case page", () => {
  it("shows the head with its periods, the case card, then the evidence, in the approved order", async () => {
    serve();
    await openCase(world(answers()), { wallet: await createConnectedTestWallet() });
    const shown = text();
    const places = ["Case Details", "Ethereum Mainnet", ...Object.values(PARTS)].map((part) => shown.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(screen.getAllByRole("heading").map(({ tagName, textContent }) => `${tagName} ${textContent}`)).toEqual([
      "H1 Case Details",
      `H2 ${FILE.title}`,
      "H2 Evidence",
      "H2 What is your decision?",
      "H2 Dispute History (Current Round: 1)",
    ]);
    expect(announced()).toEqual(["Waiting for evidence."]);
    expect(text()).not.toContain("Resolved");
  });

  it("links to the current court's policies: a press shows them in this tab, one with Ctrl is the browser's", async () => {
    serve();
    const view = await openCase(world(answers()));
    const link = screen.getByRole("link", { name: "Policies" });
    expect(link.getAttribute("href")).toBe("/1/courts/join?court=2");
    // fireEvent gives false for a press the page took from the browser.
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    await pass(0);
    expect(view.current().pathname).toBe("/1/cases/7");
    fireEvent.click(link);
    await pass(0);
    expect(view.current()).toMatchObject({ pathname: "/1/courts/join", search: "?court=2" });
  });

  it("asks the wallet for nothing", async () => {
    serve();
    const w = world(answers());
    const wallet = await createConnectedTestWallet();
    const asked = wallet.requests.length;
    await openCase(w, { wallet });
    await pass(MINUTE);
    expect(wallet.requests).toHaveLength(asked);
    expect(w.walletRequests).toEqual([]);
  });
});

describe("a read of the case page that fails", () => {
  const cases: readonly {
    readonly what: string;
    readonly fails: (request: Parameters<typeof calls>[1]) => boolean;
    readonly says: string;
    readonly retry: string;
    readonly missing: readonly Part[];
    /** The part of the page the read is for. */
    readonly own: () => string;
  }[] = [
    {
      what: "the period times",
      fails: (request) => calls("getSubcourt(uint96)", request),
      says: "The period times could not load.",
      retry: "Retry period times",
      missing: ["running", "later"],
      own: () => between("Locked", FILE.title),
    },
    {
      what: "the court",
      fails: (request) => calls("courts(uint256)", request),
      says: "The periods of this case could not load.",
      retry: "Retry periods",
      missing: ["running", "later", "court"],
      own: () => between("Locked", FILE.title) + between(FILE.title, "Policies").replace("Court #2", ""),
    },
    {
      what: "a court's policy address",
      fails: (request) => calls("policies(uint256)", request),
      says: "The court's name could not load.",
      retry: "Retry court name",
      missing: ["court"],
      own: () => between(FILE.title, "Policies").replace("Court #0 / Court #2", ""),
    },
    {
      what: "the viewer's figure",
      fails: ({ method }) => method === "eth_blockNumber",
      says: "Not loaded",
      retry: "Retry figure",
      missing: ["figure"],
      own: () => between("Case #7", "1 Evidence"),
    },
  ];

  it.each(cases)("shows no value of its own and leaves every other part, loading too: $what", async (row) => {
    serve();
    const w = world(answers());
    const held = deferred<never>();
    w.node.before = (request) => (row.fails(request) ? held.promise : undefined);
    await openCase(w, { wallet: await createConnectedTestWallet() });
    expect(text()).not.toContain(row.says);
    expect(parts()).toEqual(without(...row.missing));
    expect(row.own()).not.toMatch(FALSE_VALUES);
    held.reject(new Error("SENTINEL-read-error-text"));
    await pass(0);
    expect(text()).toContain(row.says);
    expect(text()).not.toMatch(/could not refresh|SENTINEL/);
    expect(parts()).toEqual(without(...row.missing));
    expect(row.own()).not.toMatch(FALSE_VALUES);
    w.node.before = undefined;
    await press(row.retry);
    expect(text()).not.toContain(row.says);
    expect(parts()).toEqual(without());
  });

  it("names a court by its number when its policy cannot be downloaded", async () => {
    const http = serve();
    http.policy("Technical", false);
    await openCase(world(answers()), { wallet: await createConnectedTestWallet() });
    expect(text()).toContain("General Court / Court #2The court's name could not load.");
    expect(parts()).toEqual(without("court"));
    http.policy("Technical", true);
    await press("Retry court name");
    expect(parts()).toEqual(without());
  });

  it("names the case's court by its number, and keeps its periods, while a court above it cannot be read", async () => {
    serve();
    const w = world(answers({ period: 2 }));
    const read = fail(w, ({ data }) => data === calldata("courts(uint256)", 0n));
    await openCase(w);
    expect(text()).toContain("2 CommitConcluded 3 Voting00d 02h 49m4 Appeal00d 04h 00m");
    expect(text()).not.toContain("The periods of this case could not load.");
    expect(text()).toContain(`${FILE.title}Court #2The court's name could not load.`);
    read.up();
    await press("Retry court name");
    expect(text()).toContain(PARTS.court);
    expect(text()).not.toContain("could not");
  });

  it("leaves the head and the court while the case file does not load", async () => {
    serve();
    core.loadCaseFile.mockRejectedValue(new Error("SENTINEL-read-error-text"));
    await openCase(world(answers()), { wallet: await createConnectedTestWallet() });
    expect(text()).toContain("We could not load this case's description and answer options.");
    expect(parts()).toEqual(["number", "figure", "running", "later", "court", "policies"]);
    expect(text()).not.toContain("SENTINEL");
  });

  it("leaves out the line about the jurors' draw while the rounds do not load, and nothing else", async () => {
    serve();
    const w = world(answers({ rounds: [round(A), round(A)] }));
    let reads = 0;
    fail(w, (request) => calls("getDispute(uint256)", request) && reads++ === 0);
    await openCase(w, { wallet: await createConnectedTestWallet() });
    expect(text()).not.toContain("as soon as all jurors are drawn");
    expect(parts()).toEqual(without("figure"));
    expect(text()).toContain("|2,000 PNK Locked");
  });

  it.each([
    ["by its Retry", () => press("Retry")],
    ["within a minute", () => pass(MINUTE)],
  ])("is read again %s when the case itself could not load", async (_how, again) => {
    serve();
    const w = world(answers());
    const read = fail(w, () => true);
    await openCase(w);
    expect(text()).toContain("Case 7 could not load.");
    read.up();
    await again();
    expect(parts()).toContain("title");
  });

  it("keeps the last values under a line that says so, and its Retry reads the case again", async () => {
    serve();
    const w = world(answers());
    await openCase(w, { wallet: await createConnectedTestWallet() });
    const read = fail(w, () => true);
    await pass(MINUTE);
    const stale = "Warning: This page could not refresh. What you see may be out of date.";
    expect(text().startsWith(stale)).toBe(true);
    expect(parts()).toEqual(without("running"));
    expect(text()).toContain("1 Evidence00d 00h 48m");
    read.up();
    await press("Retry");
    expect(text()).not.toContain(stale);
  });

  it.each<[what: string, matches: Parameters<typeof fail>[1], minutes: number, failing: number, reads: number]>([
    ["the case is", ({ method }) => method === "eth_getBlockByNumber", 1, 1, 1],
    ["the period times are", (request) => calls("getSubcourt(uint96)", request), 1, 1, 1],
    ["the policy addresses of its courts are", (request) => calls("policies(uint256)", request), 1, 2, 2],
    // This read ends at the first court that fails.
    ["the courts above its own are", (request) => calls("courts(uint256)", request), 10, 1, 2],
  ])("says so too when only %s not read again, and its Retry reads that once", async (...row) => {
    const [, matches, minutes, failing, reads] = row;
    serve();
    const w = world(answers());
    await openCase(w);
    let asked = 0;
    let up = false;
    fail(w, (request) => {
      if (!matches(request)) return false;
      asked += 1;
      return !up;
    });
    await pass(minutes * MINUTE);
    expect(asked).toBe(failing);
    const stale = "This page could not refresh. What you see may be out of date.";
    expect(text()).toContain(stale);
    expect(text()).toContain(`1 Evidence00d 00h ${49 - minutes}m`);
    expect(text()).toContain(PARTS.court);
    up = true;
    await press("Retry");
    expect(text()).not.toContain(stale);
    expect(asked).toBe(failing + reads);
  });

  it("says nothing of the period times once the case is closed, which shows none, and reads them no more", async () => {
    serve();
    const w = world(answers({ period: 3 }));
    await openCase(w);
    let asked = 0;
    fail(w, (request) => calls("getSubcourt(uint96)", request) && ++asked > 0);
    await pass(MINUTE);
    expect(text()).toContain("could not refresh");
    w.set(answers({ period: 4, ruled: true, lastPeriodChange: BigInt(OPENED) }));
    await pass(MINUTE);
    expect(text()).toContain("Resolved");
    expect(text()).not.toContain("could not");
    const before = asked;
    await pass(2 * MINUTE);
    expect(asked).toBe(before);
  });
});

describe("a browser that reports no connection", () => {
  const stale = "Warning: This page could not refresh. What you see may be out of date.Retry";
  const several = [7n, 8n].flatMap((disputeId) => disputeAnswers(model({ disputeId })));

  /** Takes the browser's connection away, with every request; gives what brings both back. */
  async function disconnect(w: World) {
    const requests = fail(w, () => true);
    act(() => void window.dispatchEvent(new Event("offline")));
    await pass(0);
    return async () => {
      requests.up();
      act(() => void window.dispatchEvent(new Event("online")));
      await pass(0);
    };
  }

  it("has an open case say within a minute that it could not refresh, until the connection is back", async () => {
    serve();
    const w = world(answers());
    await openCase(w);
    const reconnect = await disconnect(w);
    await pass(MINUTE);
    expect(text().startsWith(stale)).toBe(true);
    expect(parts()).toEqual(without("figure", "running"));
    await reconnect();
    expect(text()).not.toContain("could not");
    expect(parts()).toEqual(without("figure", "running"));
  });

  it("has a case opened then say that it could not load, with Retry, until the connection is back", async () => {
    serve();
    const w = world([...several, ...courts()]);
    const view = await openCase(w, { path: "/1/cases/8" });
    const reconnect = await disconnect(w);
    await go(view, "/1/cases/7");
    expect(text()).toBe("Case DetailsEthereum MainnetCase #7Case 7 could not load.Retry");
    await reconnect();
    expect(text()).not.toContain("could not");
    expect(parts()).toEqual(without("figure"));
  });

  it("has a case that was read before, opened again, show what was read under the same words", async () => {
    serve();
    const w = world([...several, ...courts()]);
    const view = await openCase(w);
    await go(view, "/1/cases/8");
    const reconnect = await disconnect(w);
    await go(view, "/1/cases/7");
    expect(text().startsWith(stale)).toBe(true);
    expect(parts()).toEqual(without("figure"));
    await reconnect();
    expect(text()).not.toContain("could not");
  });
});

describe("the periods", () => {
  const steps = () =>
    [...document.querySelectorAll("ol > li")].map(
      (step) => `${step.getAttribute("aria-current") === "step" ? "> " : ""}${step.textContent}`,
    );
  const publicCourt = (changes: Partial<DisputeModel>) => [
    ...disputeAnswers(model({ subcourtID: 0n, ...changes })),
    ...courts(),
  ];

  /** Said in the appeal period of a contract the app does not know. */
  const LESS_TIME = "The losing side may have less time to fund an appeal than the full period.";

  it.each([
    [0, ["> 1 Evidence00d 00h 49m", "2 Commit00d 02h 00m", "3 Voting00d 03h 00m", "4 Appeal00d 04h 00m"]],
    [1, ["1 EvidenceConcluded ", "> 2 Commit00d 01h 49m", "3 Voting00d 03h 00m", "4 Appeal00d 04h 00m"]],
    [2, ["1 EvidenceConcluded ", "2 CommitConcluded ", "> 3 Voting00d 02h 49m", "4 Appeal00d 04h 00m"]],
    [3, ["1 EvidenceConcluded ", "2 CommitConcluded ", "3 VotingConcluded ", `> 4 Appeal00d 03h 49m${LESS_TIME}`]],
    [4, ["1 EvidenceConcluded ", "2 CommitConcluded ", "3 VotingConcluded ", "4 AppealConcluded "]],
  ])("of a court with hidden votes, in period %d", async (period, expected) => {
    serve();
    await openCase(world(answers({ period })));
    expect(steps()).toEqual(expected);
  });

  it.each([true, false])("of a closed case are under Resolved only once its ruling is executed: %s", async (ruled) => {
    serve();
    await openCase(world(answers({ period: 4, ruled })));
    expect(text().includes("Resolved")).toBe(ruled);
  });

  it("of a court without hidden votes have no Commit", async () => {
    serve();
    await openCase(world(publicCourt({ period: 2 })));
    expect(steps()).toEqual(["1 EvidenceConcluded ", "> 2 Voting00d 02h 49m", "3 Appeal00d 04h 00m"]);
  });

  it.each([
    [0, undefined],
    [1, ["1 EvidenceConcluded ", "> 2 Commit00d 01h 49m", "3 Voting00d 03h 00m", "4 Appeal00d 04h 00m"]],
    [2, undefined],
  ])("in period %d, while the court cannot be read, are those the period itself proves", async (period, expected) => {
    serve();
    const w = world(answers({ period }));
    fail(w, (request) => calls("courts(uint256)", request));
    await openCase(w);
    expect(steps()).toEqual(expected ?? []);
    expect(text().includes("The periods of this case could not load.")).toBe(expected === undefined);
  });

  it.each([true, false])(
    "on a phone give the wait at the end of Voting a wider place than Appeal, with Commit: %s",
    async (hiddenVotes) => {
      serve();
      const over = { period: 2, lastPeriodChange: BigInt(PERIOD_START - LENGTHS[2]) };
      await openCase(world(hiddenVotes ? answers(over) : publicCourt(over)));
      const [voting, appeal] = [...document.querySelectorAll("ol > li")].slice(-2);
      expect(voting?.textContent).toContain("Waiting for the next period");
      const columns = (face: Element | undefined) => Number(/\bcol-span-(\d+)/.exec(face?.className ?? "")?.[1]);
      expect(columns(voting)).toBeGreaterThan(columns(appeal));
    },
  );

  it("of a closed case stand two by two on a phone", async () => {
    serve();
    await openCase(world(answers({ period: 4 })));
    expect(document.querySelector("ol")?.classList).toContain("grid-cols-2");
    const faces = [...document.querySelectorAll("ol > li")].map(({ classList }) => classList.contains("col-span-full"));
    expect(faces).toEqual([false, false, false, false]);
  });

  it("wait for the next one when the running one is over", async () => {
    serve();
    await openCase(world(answers({ lastPeriodChange: BigInt(PERIOD_START - LENGTHS[0]) })));
    expect(steps()[0]).toBe("> 1 EvidenceWaiting for the next period");
  });

  it.each([
    ["the first round", 1, 0, false],
    ["a later round", 2, 0, true],
    ["a later round's voting", 2, 2, false],
  ])("say in %s whether the draw can end the evidence period", async (_when, rounds, period, says) => {
    serve();
    await openCase(world(answers({ period, rounds: Array.from({ length: rounds }, () => round(B)) })));
    expect(text().includes("This period can end as soon as all jurors are drawn.")).toBe(says);
  });
});

describe("the viewer's figure", () => {
  const closed = (...accounts: readonly `0x${string}`[]) =>
    answers({ period: 4, ruled: true, rounds: [round(...accounts)] });
  const figure = () => /Case #7(.*?) ?(?:Resolved|1 Evidence)/.exec(text())?.[1];

  it("asks for a wallet", async () => {
    serve();
    await openCase(world(answers()));
    expect(figure()).toBe("|Connect your wallet");
  });

  it("is 0 for an account without a seat in a running case, and absent once the case is closed", async () => {
    serve();
    const wallet = await createConnectedTestWallet({ accounts: [B] });
    const running = await openCase(world(answers({ rounds: [round(A)] })), { wallet });
    expect(figure()).toBe("|0 PNK Locked");
    running.unmount();
    await openCase(world(closed(A)), { wallet });
    expect(figure()).toBe("");
  });

  it("is what the account gained or lost once every seat of its is paid, and says so while it is not", async () => {
    serve({ shifts: { rows: [shiftRow(A, 7, 0, 73n * 10n ** 14n, 0n)] } });
    const wallet = await createConnectedTestWallet();
    const pending = await openCase(world(closed(A, A)), { wallet });
    expect(figure()).toBe("|Payout pending");
    pending.unmount();
    serve({ shifts: { rows: [shiftRow(A, 7, 0, 73n * 10n ** 14n, 0n), shiftRow(A, 7, 1, 0n, -2000n * E18)] } });
    await openCase(world(closed(A, A)), { wallet });
    expect(figure()).toBe("|Result: +0.0073 ETH, -2,000 PNK");
  });

  it("is in stPNK and xDAI on Gnosis Chain", async () => {
    serve({ shifts: { rows: [shiftRow(A, 7, 0, 73n * 10n ** 14n, 0n)] } });
    const opening = { path: "/100/cases/7", wallet: await createConnectedTestWallet({ chainId: 100 }) };
    const running = await openCase(world(answers({ chainId: 100 })), opening);
    expect(figure()).toBe("|1,000 stPNK Locked");
    running.unmount();
    await openCase(world(answers({ chainId: 100, period: 4, ruled: true, rounds: [round(A)] })), opening);
    expect(figure()).toBe("|Result: +0.0073 xDAI, 0 stPNK");
  });

  it("of another account replaces it alone, and nothing stands for it while it loads", async () => {
    serve();
    const w = world(answers({ rounds: [round(A, A, B)] }));
    const wallet = await createConnectedTestWallet();
    await openCase(w, { wallet });
    expect(figure()).toBe("|2,000 PNK Locked");
    const before = { ...w.counts() };
    const read = deferred<undefined>();
    w.node.before = () => read.promise;
    act(() => wallet.changeAccount([B]));
    await pass(0);
    expect(figure()).toBe("|");
    read.resolve(undefined);
    await pass(0);
    expect(figure()).toBe("|1,000 PNK Locked");
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
    // The figure's three, and the four of the votes, which share its head.
    expect(w.counts()).toEqual({ blocks: before.blocks, heads: before.heads + 1, eth_calls: before.eth_calls + 7 });
  });
});

describe("a part of the case page without its data", () => {
  const down = () => Promise.reject(new Error("down"));

  it("shows no value for the case file, loading or failed", async () => {
    serve();
    for (const file of [never, down]) {
      core.loadCaseFile.mockImplementation(file);
      const view = await openCase(world(answers()));
      const card = text().slice(text().indexOf("4 Appeal00d 04h 00m") + "4 Appeal00d 04h 00m".length);
      // Refuse to Arbitrate, which every case has, is answer 0.
      const [refuse = "", ...others] = card.match(/0Refuse to Arbitrate \/ Invalid, answer 0/g) ?? [];
      expect([refuse === "", others]).toEqual([false, []]);
      expect(card.replace(refuse, "")).not.toMatch(FALSE_VALUES);
      expect(card).toContain("General Court / Technical");
      view.unmount();
    }
  });

  it("shows nothing but its number while the case itself loads or cannot be read", async () => {
    serve();
    for (const outcome of [never, down]) {
      const w = world(answers());
      w.node.before = outcome;
      const view = await openCase(w, { wallet: await createConnectedTestWallet() });
      expect(text()).toMatch(
        /^Case DetailsEthereum MainnetCase #7(?:\|EvidenceDispute History|Case 7 could not load\.Retry)$/,
      );
      expect(document.querySelector(".animate-pulse") !== null).toBe(outcome === never);
      view.unmount();
    }
  });
});

describe("a case number without a case", () => {
  const seven = (chainId: 1 | 100) => [...disputeAnswers(model({ chainId })), ...courts(chainId)];
  /** Ethereum Mainnet answers for case 0 alone, so a read of any other fails. */
  const zero = disputeAnswers(model({ disputeId: 0n }));
  const link = () => screen.queryByRole("link", { name: /^Go to case/ });

  it("is said to be missing on its chain, and the same number's case on the other chain is offered", async () => {
    serve();
    const w = world([disputeZeros(100, 7n), ...zero, ...seven(1)]);
    const view = await openCase(w, { path: "/100/cases/7" });
    expect(text()).toBe(
      "Case not foundGnosis ChainCase 7 does not exist on Gnosis Chain.Case 7 on Ethereum Mainnet is a different case.Go to case 7 on Ethereum Mainnet",
    );
    expect(core.loadCaseFile).not.toHaveBeenCalled();
    fireEvent.click(link() as HTMLElement);
    await pass(0);
    expect(view.current()).toMatchObject({ pathname: "/1/cases/7" });
    expect(parts()).toContain("title");
  });

  it("opened on the other chain by a node without older states, still says that the draw can end its period", async () => {
    serve();
    const round2 = disputeAnswers(model({ rounds: [round(B), round(B)] }));
    const w = world([disputeZeros(100, 7n), ...round2]);
    await openCase(w, { path: "/100/cases/7" });
    w.node.latest = () => ({ number: FIRST + 150n, timestamp: OPENED + 1800 });
    w.set(at(FIRST + 150n, round2), courts());
    fireEvent.click(link() as HTMLElement);
    await pass(0);
    expect(text()).toContain("This period can end as soon as all jurors are drawn.");
  });

  it("opened on the other chain by a node behind, says the draw can end its period once the node catches up", async () => {
    serve();
    const round2 = disputeAnswers(model({ rounds: [round(B), round(B)] }));
    const w = world([disputeZeros(100, 7n), ...round2]);
    await openCase(w, { path: "/100/cases/7" });
    w.node.latest = () => ({ number: FIRST - 1n, timestamp: OPENED - 12 });
    w.set(at(FIRST - 1n, round2), courts());
    fireEvent.click(link() as HTMLElement);
    await pass(0);
    expect(parts()).toContain("title");
    expect(text()).not.toMatch(/could not (?:load|refresh)/);
    w.node.latest = () => ({ number: FIRST + 5n, timestamp: OPENED + 60 });
    w.set(round2, courts());
    await pass(MINUTE);
    expect(text()).toContain("This period can end as soon as all jurors are drawn.");
  });

  it("found by the check alone, then opened by a node that does not have it yet, could not load, with Retry", async () => {
    serve();
    const w = world([disputeZeros(100, 7n), ...zero, ...seven(1)]);
    fail(w, (request) => request.chainId === 1 && calls("disputes(uint256)", request));
    await openCase(w, { path: "/100/cases/7" });
    w.node.before = undefined;
    w.node.latest = () => ({ number: FIRST - 1n, timestamp: OPENED - 12 });
    w.set([disputeZeros(100, 7n)], zero);
    fireEvent.click(link() as HTMLElement);
    await pass(0);
    expect(text()).toBe("Case DetailsEthereum MainnetCase #7Case 7 could not load.Retry");
    w.node.latest = () => ({ number: FIRST + 1n, timestamp: OPENED + 12 });
    w.set(zero, seven(1));
    const read = deferred<undefined>();
    w.node.before = () => read.promise;
    await press("Retry");
    expect(text()).toBe("Case DetailsEthereum MainnetCase #7|EvidenceDispute History");
    read.resolve(undefined);
    await pass(0);
    expect(parts()).toContain("title");
  });

  it("is no longer called missing once a newer check finds it, also when its read fails", async () => {
    serve();
    const w = world(zero);
    await openCase(w);
    expect(text()).toContain("Case 7 does not exist on Ethereum Mainnet");
    w.set(zero, seven(1));
    const read = fail(w, (request) => calls("disputes(uint256)", request));
    await pass(MINUTE);
    expect(text()).toBe("Case DetailsEthereum MainnetCase #7Case 7 could not load.Retry");
    read.up();
    await pass(MINUTE);
    expect(parts()).toContain("title");
  });

  it("is said to be missing on both chains once both say so", async () => {
    serve();
    const w = world([disputeZeros(100, 7n), ...zero]);
    await openCase(w, { path: "/100/cases/7" });
    const missing = "Case not foundGnosis ChainCase 7 does not exist on Gnosis Chain";
    expect(text()).toBe(`${missing} or on Ethereum Mainnet.`);
    expect(link()).toBeNull();
    fail(w, () => true);
    await pass(MINUTE);
    expect(text()).toBe(`Warning: This page could not refresh. What you see may be out of date.Retry${missing}.`);
  });

  it("on Ethereum Mainnet, whose contract refuses the number, is found on Gnosis Chain", async () => {
    serve();
    await openCase(world([...zero, ...seven(100)]));
    expect(text()).toBe(
      "Case not foundEthereum MainnetCase 7 does not exist on Ethereum Mainnet.Case 7 on Gnosis Chain is a different case.Go to case 7 on Gnosis Chain",
    );
  });
});

describe("a page that followed the wallet to another chain", () => {
  const state = { followedFrom: 1 };
  const line = "This is case 7 on Gnosis Chain. It is a different case from case 7 on Ethereum Mainnet.";

  it("says that this is another case, while it loads, once it is there and when it cannot be read", async () => {
    serve();
    const w = world(answers({ chainId: 100 }));
    const read = deferred<undefined>();
    w.node.before = () => read.promise;
    const view = await openCase(w, { path: "/100/cases/7", state });
    expect(text()).toContain(line);
    read.resolve(undefined);
    await pass(0);
    expect(parts()).toContain("title");
    expect(text()).toContain(line);
    view.unmount();
    await openCase(world([]), { path: "/100/cases/7", state });
    expect(text()).toContain("Case 7 could not load.");
    expect(text()).toContain(line);
  });

  it("does not call it another case when there is none", async () => {
    serve();
    await openCase(world([disputeZeros(100, 7n)]), { path: "/100/cases/7", state });
    expect(text()).toContain("Case 7 does not exist on Gnosis Chain");
    expect(text()).not.toContain("different case");
  });
});

describe("the page's requests", () => {
  it("are, for an open case, two for blocks and fourteen reads, then four reads each minute at one new block", async () => {
    const http = serve();
    const w = world(answers());
    await openCase(w, { wallet: await createConnectedTestWallet() });
    // The case, its rounds, the court's times, the two courts and their policy addresses, and the figure's three; the
    // votes' four, which share the figure's block.
    expect(w.counts()).toEqual({ blocks: 1, heads: 1, eth_calls: 14 });
    expect(http.files()).toHaveLength(2);
    expect(w.requests.every(({ chainId }) => chainId === 1)).toBe(true);
    await pass(MINUTE);
    // The case, the court's times and the two policy addresses.
    expect(w.counts()).toEqual({ blocks: 2, heads: 1, eth_calls: 18 });
    expect(http.files()).toHaveLength(2);
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("are, for a number without a case, its read on both main chains, then the same each minute", async () => {
    serve();
    const w = world([disputeZeros(100, 7n), ...disputeAnswers(model({ disputeId: 0n }))]);
    await openCase(w, { path: "/100/cases/7" });
    // Ethereum Mainnet's contract fails the read of a missing case, so a second call there tells it from an outage.
    expect(w.counts()).toEqual({ blocks: 2, heads: 0, eth_calls: 3 });
    await pass(MINUTE);
    expect(w.counts()).toEqual({ blocks: 4, heads: 0, eth_calls: 6 });
  });

  it("show the end of a period whose length the court's governor changed within a minute", async () => {
    serve();
    const w = world(answers());
    await openCase(w);
    expect(text()).toContain("1 Evidence00d 00h 49m");
    w.set(disputeAnswers(model()), courts(1, [7200, 7200, 10_800, 14_400]));
    await pass(MINUTE);
    expect(text()).toContain("1 Evidence00d 01h 48m");
  });

  it("show it when the old end passes, in place of the words for a period that is over", async () => {
    serve();
    vi.setSystemTime((PERIOD_START + LENGTHS[0] - 30) * 1000);
    const w = world(answers());
    w.node.latest = () => ({ number: FIRST, timestamp: Math.floor(Date.now() / 1000) });
    await openCase(w);
    expect(text()).toContain("1 Evidence00d 00h 00m");
    w.set(disputeAnswers(model()), courts(1, [7200, 7200, 10_800, 14_400]));
    const read = deferred<undefined>();
    w.node.before = () => read.promise;
    await pass(35_000);
    expect(text()).toContain("1 EvidenceWaiting for the next period");
    read.resolve(undefined);
    await pass(0);
    expect(text()).toContain("1 Evidence00d 00h 59m");
  });
});

describe("the case file of the page", () => {
  const several = [7n, 8n].flatMap((disputeId) => disputeAnswers(model({ disputeId })));

  it("loads again on a return when it was refused, and what arrives replaces the notice", async () => {
    serve();
    core.loadCaseFile.mockResolvedValueOnce(loaded({ fallback: "schema" }));
    const view = await openCase(world([...several, ...courts()]));
    expect(announced()).toEqual([expect.stringContaining("Invalid or tampered case data."), CONNECT]);
    await go(view, "/1/cases/8");
    await go(view, "/1/cases/7");
    expect(core.loadCaseFile).toHaveBeenCalledTimes(3);
    expect(announced()).toEqual([CONNECT]);
    expect(caseTitle()).toBe(FILE.title);
  });
});

describe("another case, or the same number on another chain", () => {
  const SHORT = [1800, 1800, 1800, 1800] as const;
  /** Of the same period, draws and execution as the case of `answers()`: two cases can move in one block. */
  const later = (changes: Partial<DisputeModel>) =>
    disputeAnswers(model({ rounds: [round(B), round(A, A, B)], ...changes }));
  /** Case 8 in the General Court, whose periods are shorter. */
  const eighth = [...later({ disputeId: 8n, subcourtID: 0n }), ...courtAnswers(1, 0n, false, SHORT)];
  const gnosis = [...later({ chainId: 100 }), ...courts(100, SHORT)];
  const reads = ["getSubcourt(uint96)", "courts(uint256)"];

  beforeEach(() => {
    core.loadCaseFile.mockImplementation((_config, _session, { chainId, disputeId }) =>
      Promise.resolve(loaded({ caseFile: { ...FILE, title: `File ${chainId}-${disputeId}` } })),
    );
  });

  it("shows its own values for another number", async () => {
    serve();
    const view = await openCase(world([...eighth, ...answers()]), { wallet: await createConnectedTestWallet() });
    expect(text()).toContain("File 1-7");
    await go(view, "/1/cases/8");
    for (const own of ["|2,000 PNK Locked", "1 Evidence00d 00h 19m", "as soon as all jurors are drawn", "File 1-8"])
      expect(text()).toContain(own);
    expect(text()).not.toContain("Technical");
  });

  it("shows only its number on another chain until that chain answers, then its own values", async () => {
    serve();
    const w = world([...answers(), ...gnosis]);
    const wallet = await createConnectedTestWallet();
    await openCase(w, { wallet });
    const read = deferred<undefined>();
    w.node.before = ({ chainId }) => (chainId === 100 ? read.promise : undefined);
    act(() => wallet.changeChain(100));
    await pass(0);
    expect(text()).toContain("Gnosis Chain");
    expect(parts()).toEqual(["number"]);
    read.resolve(undefined);
    await pass(0);
    for (const own of ["|2,000 stPNK Locked", "1 Evidence00d 00h 19m", "as soon as all jurors are drawn", "File 100-7"])
      expect(text()).toContain(own);
  });

  it.each(reads)("shows nothing of the last case for %s while its own read runs", async (signature) => {
    serve();
    const w = world([...eighth, ...answers()]);
    const view = await openCase(w);
    w.node.before = (request) => (calls(signature, request) ? never() : undefined);
    await go(view, "/1/cases/8");
    expect(text()).toContain("File 1-8");
    expect(text()).not.toMatch(/00h 49m|Technical/);
  });

  it.each(reads)("shows nothing of the last chain for %s while its own read runs", async (signature) => {
    serve();
    const w = world([...answers(), ...gnosis]);
    const wallet = await createConnectedTestWallet();
    await openCase(w, { wallet });
    w.node.before = (request) => (request.chainId === 100 && calls(signature, request) ? never() : undefined);
    act(() => wallet.changeChain(100));
    await pass(0);
    expect(text()).toContain("File 100-7");
    expect(text()).not.toMatch(signature === reads[0] ? /00h 49m/ : /Technical/);
  });
});

describe("a part of the case page that cannot be drawn", () => {
  it("is said in the band's place, and leaves the case card", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    serve();
    broken.countdown = true;
    await openCase(world(answers()));
    expect(screen.getByRole("alert").textContent).toContain("The periods of this case could not be shown.");
    expect(parts()).toEqual(without("figure", "running", "later"));
    expect(screen.getByRole("status").textContent).toBe(CONNECT);
  });

  it.each([
    ["evidence", "folder", 1, 4],
    ["decision", "ballot", 2, 4],
    ["history", "scales", 3, 4],
    ["evidence", "folder", 1, 0],
    ["voting section", "ballot", 2, 0],
    ["history", "scales", 3, 0],
  ])("is said in the place of the %s, and leaves every other part", async (part, icon, place, period) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    serve();
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: { ...FILE, question: "Does the tag comply?" } }));
    await openCase(world(answers({ period })));
    // The cards that fold have the same icon while the case loads.
    broken.icon = icon;
    await pass(MINUTE);
    const isClosed = period === 4;
    const cards = [FILE.title, "Evidence", "QuestionDoes the tag comply?", "Dispute History (Current Round: 1)"];
    cards[place] = `The ${part} of this case could not be shown.`;
    expect(screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent)).toEqual(cards);
    expect(screen.getByRole("alert").textContent).toContain(cards[place]);
    expect(parts()).toEqual(isClosed ? without("figure", "running", "later") : without("figure", "running"));
    expect(text().includes(CONNECT)).toBe(!isClosed && icon !== "ballot");
    broken.icon = undefined;
    await press("Retry");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is said in the place of the viewer's own votes, and leaves the decision", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    serve();
    broken.ownVotes = true;
    await openCase(world(answers({ period: 4 })), { wallet: await createConnectedTestWallet() });
    expect(screen.getByRole("alert").textContent).toBe(
      "Your votes in this case could not be shown.Please try again.Retry",
    );
    expect(text()).toMatch(/Your votes in this case could not be shown\..*No juror voted, so the court defaulted/);
    broken.ownVotes = false;
    await press("Retry");
    expect(announced()).toEqual(["You did not commit a vote in the previous period. You cannot vote anymore."]);
  });

  it("is said in the card's place, leaves the head as it is, is reported once, and is not left to the next case", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    reports.render.mockClear();
    serve();
    const w = world([7n, 8n].flatMap((disputeId) => disputeAnswers(model({ disputeId }))).concat(courts()));
    const view = await openCase(w, { path: "/1/cases/8" });
    const unreadable = {
      get title(): string {
        throw new Error("broken");
      },
    };
    core.loadCaseFile.mockResolvedValue(loaded({ caseFile: unreadable }));
    await go(view, "/1/cases/7");
    expect(screen.getByRole("alert").textContent).toContain("The details of this case could not be shown.");
    expect(parts()).toEqual(["number", "running", "later"]);
    expect(screen.getByRole("status").textContent).toBe(CONNECT);
    expect(reports.render).toHaveBeenCalledTimes(1);
    await go(view, "/1/cases/8");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(text()).toContain(FILE.title);
  });
});

describe("a case that goes on while its page is open", () => {
  it("shows its next period and the figure of the account's new seats", async () => {
    serve();
    const w = world(answers());
    await openCase(w, { wallet: await createConnectedTestWallet() });
    w.set(
      answers({
        period: 1,
        lastPeriodChange: BigInt(PERIOD_START + 650),
        rounds: [round(A, A, B)],
      }),
    );
    await pass(MINUTE);
    expect(text()).toContain("|2,000 PNK Locked");
    expect(text()).toContain("1 EvidenceConcluded 2 Commit00d 01h 59m");
    expect(core.loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("shows its new round when an appeal brought back the period it showed before", async () => {
    serve();
    const w = world(answers({ rounds: [round(A, B, B)] }));
    await openCase(w, { wallet: await createConnectedTestWallet() });
    expect(text()).not.toContain("as soon as all jurors are drawn");
    w.set(
      answers({
        lastPeriodChange: BigInt(PERIOD_START + 650),
        rounds: [round(A, B, B), round(A, A, B)],
      }),
    );
    await pass(MINUTE);
    expect(text()).toContain("as soon as all jurors are drawn");
    expect(text()).toContain("|3,000 PNK Locked");
  });

  it("shows what was read of it before at once when it is opened again, with no line over it, while it is read", async () => {
    serve();
    const w = world([...disputeAnswers(model({ disputeId: 8n })), ...answers()]);
    const view = await openCase(w);
    await go(view, "/1/cases/8");
    w.node.before = never;
    await go(view, "/1/cases/7");
    expect(parts()).toEqual(without("figure"));
    expect(text()).not.toContain("could not refresh");
  });
});
