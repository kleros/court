// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import type { CourtConfig } from "./config.ts";
import { createDashboardSession, DASHBOARD_POLICY_TIMEOUT_MS } from "./dashboard.ts";
import { E18, courtsCardAnswers } from "./testing/dashboard-fixture.ts";
import { fixtureConfig, type Answer } from "./testing/rpc-fixture.ts";

const juror = getAddress("0x00000000000000000000000000000000000a11ce");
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("readCourtsCard (the Courts card, P27)", () => {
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
