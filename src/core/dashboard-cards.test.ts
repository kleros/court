// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import { createCaseFileSession } from "./binding.ts";
import type { CaseFileLoad } from "./casefile.ts";
import { loadCaseFile } from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import {
  createDashboardSession,
  DASHBOARD_POLICY_TIMEOUT_MS,
  DASHBOARD_TITLE_TIMEOUT_MS,
  type OngoingCard,
} from "./dashboard.ts";
import {
  ARBITRABLE,
  E18,
  courtAnswers,
  courtsCardAnswers,
  disputeAnswers,
  drawRowsOf,
  serveSubgraph,
  type DisputeModel,
} from "./testing/dashboard-fixture.ts";
import { fixtureConfig, type Answer } from "./testing/rpc-fixture.ts";

vi.mock("./casefile.ts", () => ({ loadCaseFile: vi.fn() }));

const juror = getAddress("0x00000000000000000000000000000000000a11ce");
const other = getAddress("0x0000000000000000000000000000000000000b0b");
const CID = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
const GATEWAY = "http://gateway.invalid";

function setup(answers: readonly Answer[]): CourtConfig {
  const { config } = fixtureConfig(answers);
  return {
    ...config,
    ipfsGateway: GATEWAY,
    displaySubgraphUrls: { 1: "http://subgraph.invalid/1", 100: "http://subgraph.invalid/100" },
  };
}

type FileAnswer = { status?: number; body: unknown } | "network error" | "never";

/** Stubs fetch for the gateway: GETs by URL path. */
function serveFiles(files: Readonly<Record<string, FileAnswer>>) {
  const fetch = vi.fn(async (url: string) => {
    const answer = files[String(url).replace(`${GATEWAY}/ipfs/`, "")];
    if (answer === undefined) throw new Error(`unexpected GET ${url}`);
    if (answer === "network error") throw new TypeError("Failed to fetch");
    if (answer === "never") return new Promise<Response>(() => undefined);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => {
  vi.mocked(loadCaseFile).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("readCourtsCard (master's Courts card, P27)", () => {
  it("lists getJuror's courts in slot order with each court's name and stake, each with its own result", async () => {
    serveFiles({ [`${CID}/blockchain.json`]: { body: { name: "Blockchain", description: "x" } } });
    const config = setup(
      courtsCardAnswers(
        100,
        juror,
        [3, 0, 3, 9],
        { "2": 5_000n * E18 },
        { "2": `/ipfs/${CID}/blockchain.json`, "8": "" },
      ),
    );
    expect(await createDashboardSession(config).readCourtsCard(100, juror)).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      courts: [
        { courtId: 2n, name: { status: "named", name: "Blockchain" }, stake: { status: "ok", value: 5_000n * E18 } },
        { courtId: 8n, name: { status: "nameless" }, stake: { status: "error" } },
      ],
    });
  });

  it("tells a nameless policy, a policy that is not content-addressed or malformed, and one that could not be read apart", async () => {
    serveFiles({
      [`${CID}/missing-name.json`]: { body: { description: "no name" } },
      [`${CID}/blank-name.json`]: { body: { name: "   " } },
      [`${CID}/array.json`]: { body: ["Blockchain"] },
      [`${CID}/number-name.json`]: { body: { name: 42 } },
      [`${CID}/gone.json`]: { status: 500, body: "error" },
      [`${CID}/offline.json`]: "network error",
    });
    const policies = {
      "0": `/ipfs/${CID}/missing-name.json`,
      "1": `/ipfs/${CID}/blank-name.json`,
      "2": "https://example.invalid/policy.json",
      "3": `/ipfs/${CID}/array.json`,
      "4": `/ipfs/${CID}/number-name.json`,
      "5": `/ipfs/${CID}/gone.json`,
      "6": `/ipfs/${CID}/offline.json`,
    };
    const ids = [1, 2, 3, 4, 5, 6, 7, 8];
    const config = setup(courtsCardAnswers(1, juror, ids, {}, policies));
    const result = await createDashboardSession(config).readCourtsCard(1, juror);
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.courts.map((row) => [row.courtId, row.name])).toEqual([
      [0n, { status: "nameless" }],
      [1n, { status: "nameless" }],
      [2n, { status: "invalid", reason: "not-content-addressed" }],
      [3n, { status: "invalid", reason: "malformed" }],
      [4n, { status: "invalid", reason: "malformed" }],
      [5n, { status: "unavailable" }],
      [6n, { status: "unavailable" }],
      [7n, { status: "unavailable" }],
    ]);
  });

  it("gives a court's name as unavailable once the policy file takes longer than DASHBOARD_POLICY_TIMEOUT_MS", async () => {
    vi.useFakeTimers();
    serveFiles({ [`${CID}/slow.json`]: "never" });
    const config = setup(courtsCardAnswers(1, juror, [1], { "0": 1n }, { "0": `/ipfs/${CID}/slow.json` }));
    const read = createDashboardSession(config).readCourtsCard(1, juror);
    await vi.advanceTimersByTimeAsync(DASHBOARD_POLICY_TIMEOUT_MS);
    expect(await read).toMatchObject({
      status: "ok",
      courts: [{ courtId: 0n, name: { status: "unavailable" }, stake: { status: "ok", value: 1n } }],
    });
  });

  it("returns no court (empty) for an account not staked, and an error, never an empty list, when getJuror fails", async () => {
    serveFiles({});
    expect(
      await createDashboardSession(setup(courtsCardAnswers(1, juror, [], {}, {}))).readCourtsCard(1, juror),
    ).toEqual({ status: "ok", chainId: 1, account: juror, courts: [] });
    expect(await createDashboardSession(setup([])).readCourtsCard(1, juror)).toEqual({
      status: "error",
      kind: "read-failed",
      chainId: 1,
      account: juror,
    });
    const noViews = { ...setup([]), contracts: { 1: { klerosLiquid: "0x1000000000000000000000000000000000000001" } } };
    expect(await createDashboardSession(noViews).readCourtsCard(1, juror)).toMatchObject({
      status: "error",
      kind: "not-configured",
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------

const TIMES = [100n, 200n, 300n, 400n] as const;

function ongoingSetup(count: number) {
  const models: DisputeModel[] = Array.from({ length: count }, (_, i) => ({
    chainId: 100,
    disputeId: BigInt(2000 + i),
    period: 0,
    lastPeriodChange: BigInt(1000 + i),
    ruled: false,
    rounds: [{ seats: [{ account: juror }, { account: other }] }],
  }));
  serveSubgraph({ draws: { rows: models.flatMap((model) => drawRowsOf(model, juror)) } });
  return setup([...models.flatMap((model) => disputeAnswers(model)), ...courtAnswers(100, 0n, false, TIMES)]);
}

const loaded = (caseFile: unknown, fields: Partial<CaseFileLoad> = {}): CaseFileLoad => ({
  status: "verified",
  caseFile,
  problems: [],
  fromCache: false,
  ignoredLogs: 0,
  ...fields,
});

describe("loadOngoingTitle (S-B-bind, C17, P36)", () => {
  it("loads titles only for the cards shown, through loadCaseFile in the card context with the read's dispute facts", async () => {
    const config = ongoingSetup(5);
    const session = createDashboardSession(config);
    const ongoing = await session.readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    expect(ongoing.openCount).toBe(5);
    expect(ongoing.cards.map((card) => card.disputeId)).toEqual([2000n, 2001n, 2002n]);
    const caseFiles = createCaseFileSession();
    vi.mocked(loadCaseFile).mockResolvedValue(loaded({ title: "Is this item compliant?" }));
    const card = ongoing.cards[1] as OngoingCard;
    expect(await session.loadOngoingTitle(caseFiles, card)).toEqual({
      status: "ok",
      chainId: 100,
      account: juror,
      disputeId: 2001n,
      title: "Is this item compliant?",
      load: loaded({ title: "Is this item compliant?" }),
    });
    expect(vi.mocked(loadCaseFile).mock.calls).toEqual([
      [
        config,
        caseFiles,
        {
          chainId: 100,
          disputeId: 2001n,
          dispute: { arbitrated: getAddress(ARBITRABLE), ruled: false },
          context: "card",
        },
      ],
    ]);
  });

  it("refuses a card this session did not return, with no case file read", async () => {
    const config = ongoingSetup(1);
    const session = createDashboardSession(config);
    const ongoing = await session.readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    const card = ongoing.cards[0] as OngoingCard;
    const caseFiles = createCaseFileSession();
    expect(await session.loadOngoingTitle(caseFiles, { ...card })).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(await session.loadOngoingTitle(caseFiles, { ...card, disputeId: 1n })).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(await createDashboardSession(config).loadOngoingTitle(caseFiles, card)).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(await session.loadOngoingTitle(caseFiles, null as never)).toEqual({
      status: "error",
      kind: "invalid-request",
    });
    expect(loadCaseFile).not.toHaveBeenCalled();
  });

  it("drops a title for an account no longer named: before the load and when it comes back late", async () => {
    const config = ongoingSetup(1);
    const session = createDashboardSession(config);
    const ongoing = await session.readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    const card = ongoing.cards[0] as OngoingCard;
    const caseFiles = createCaseFileSession();
    let finish: (load: CaseFileLoad) => void = () => undefined;
    vi.mocked(loadCaseFile).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const late = session.loadOngoingTitle(caseFiles, card);
    serveSubgraph({ shifts: { rows: [] } });
    await session.readRewards(100, other);
    finish(loaded({ title: "late" }));
    expect(await late).toEqual({ status: "superseded", chainId: 100, account: juror });
    expect(await session.loadOngoingTitle(caseFiles, card)).toEqual({
      status: "superseded",
      chainId: 100,
      account: juror,
    });
    expect(loadCaseFile).toHaveBeenCalledTimes(1);
  });

  it("gives unavailable once the case file load takes longer than DASHBOARD_TITLE_TIMEOUT_MS", async () => {
    const config = ongoingSetup(1);
    const session = createDashboardSession(config);
    const ongoing = await session.readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    const card = ongoing.cards[0] as OngoingCard;
    vi.useFakeTimers();
    vi.mocked(loadCaseFile).mockReturnValue(new Promise(() => undefined));
    let result: unknown = "not settled";
    void session.loadOngoingTitle(createCaseFileSession(), card).then((title) => (result = title));
    await vi.advanceTimersByTimeAsync(DASHBOARD_TITLE_TIMEOUT_MS - 1);
    expect(result).toBe("not settled");
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ status: "error", kind: "unavailable", chainId: 100, account: juror });
    expect(DASHBOARD_TITLE_TIMEOUT_MS).toBeGreaterThan(120_000);
  });

  it("gives not-configured when loadCaseFile cannot load on this config, and no title for a file without a text title", async () => {
    const config = ongoingSetup(1);
    const session = createDashboardSession(config);
    const ongoing = await session.readOngoingCases(100, juror);
    if (ongoing.status !== "ok") throw new Error("expected ok");
    const card = ongoing.cards[0] as OngoingCard;
    const caseFiles = createCaseFileSession();
    vi.mocked(loadCaseFile).mockRejectedValueOnce(new Error("No case file service configured"));
    expect(await session.loadOngoingTitle(caseFiles, card)).toEqual({
      status: "error",
      kind: "not-configured",
      chainId: 100,
      account: juror,
    });
    for (const caseFile of [{ title: 7 }, "text", null, {}]) {
      vi.mocked(loadCaseFile).mockResolvedValueOnce(loaded(caseFile, { status: "unverifiable", reason: "failed" }));
      expect(await session.loadOngoingTitle(caseFiles, card)).toMatchObject({ status: "ok", title: undefined });
    }
  });
});
