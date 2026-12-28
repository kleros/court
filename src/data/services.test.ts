import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCaseFile, type CourtConfig, type NotificationsResult } from "../core/index.ts";
import { disputeLog, logChain, metaEvidenceLog } from "../core/testing/log-fixture.ts";
import { addresses } from "../core/testing/rpc-fixture.ts";
import { memoryStorage } from "../core/testing/vote-fixture.ts";
import { courtConfig } from "../env.ts";
import { runScript } from "../runner/index.ts";
import { stubGateway } from "../test/gateway-double.ts";
import { newestRunnerFrame, runnerFrames } from "../test/runner/runnerFrame.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createTestWallet, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createCoreWallet } from "../wallet/index.ts";
import { createServices, type Services } from "./services.ts";

const wallet = () => createCoreWallet(createTestWallet().config);

/** "Mark all as read" over a load with no rows: the notification session's record, which it keeps only in storage. */
function markAllRead(services: Services) {
  const loaded: NotificationsResult = {
    status: "ok",
    chainId: 1,
    account: TEST_ACCOUNT,
    filter: "all",
    pages: 1,
    headBlock: 100,
    rows: [],
    more: false,
    unread: 0,
    unreadExact: true,
    appealsComplete: true,
    unchecked: false,
    trimmed: false,
  };
  return services.notifications.markAllRead(loaded);
}

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createServices", () => {
  it("holds the court config and the wallet themselves, not copies", () => {
    const coreWallet = wallet();
    const services = createServices(courtConfig, memoryStorage(), coreWallet);
    expect(services.config).toBe(courtConfig);
    expect(services.wallet).toBe(coreWallet);
  });

  it("gives the passed storage to every session that stores records", () => {
    const storage = memoryStorage();
    const services = createServices(courtConfig, storage, wallet());
    expect(services.vote.storage).toBe(storage);
    expect(services.caseFile.storage).toBe(storage);
    expect(services.claims.storage).toBe(storage);
    expect(services.atlas.storage).toBe(storage);
    expect(storage).toHaveLength(0);
    expect(markAllRead(services)).toEqual({ status: "ok" });
    expect(storage.length).toBeGreaterThan(0);
  });

  it("holds one stake session for every stake-family send, beside one of each other session", () => {
    const services = createServices(courtConfig, memoryStorage(), wallet());
    expect(Object.keys(services).sort()).toEqual(
      [
        "appeal",
        "atlas",
        "caseFile",
        "claims",
        "clock",
        "config",
        "dashboard",
        "evidenceReloads",
        "notifications",
        "runScript",
        "stake",
        "vote",
        "wallet",
      ].sort(),
    );
    expect(services.stake.inFlight).toBeInstanceOf(Map);
    // Each read must give the same object: a getter that built a fresh session per read would fail here.
    for (const name of Object.keys(services) as (keyof Services)[]) expect(services[name]).toBe(services[name]);
  });

  it("works without storage: nothing is stored", () => {
    const services = createServices(courtConfig, undefined, wallet());
    expect(services.vote.storage).toBeUndefined();
    expect(services.caseFile.storage).toBeUndefined();
    expect(services.claims.storage).toBeUndefined();
    expect(services.atlas.storage).toBeUndefined();
    expect(markAllRead(services)).toEqual({ status: "error", kind: "storage-unavailable" });
  });
});

describe("the services' script runner", () => {
  /** The Dispute Resolver's default script, whose digest is on the reviewed list. Not run here. */
  const SCRIPT = `const getMetaEvidence = () => {
  resolveScript({
    arbitrableInterfaceURI: \`https://resolve.kleros.io/interact/\${scriptParameters.disputeID}\`,
  });
};
`;
  const FILE_URI = "/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/case.json";
  const FILE = {
    title: "Case",
    description: "What happened",
    rulingOptions: { type: "single-select", titles: ["Yes", "No"] },
    dynamicScriptURI: "/ipfs/QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj",
  };
  const ARBITRABLE = "0x00000000000000000000000000000000000Ab1e0";

  it("is the runner itself", () => {
    expect(createServices(courtConfig, undefined, wallet()).runScript).toBe(runScript);
  });

  it("sends the case script to the frame and merges the returned ruling options", async () => {
    const log = { emitter: ARBITRABLE, metaEvidenceId: 3n, uri: FILE_URI, block: 100, logIndex: 0 } as const;
    const dispute = { arbitrator: addresses[1].klerosLiquid, disputeId: 7n, evidenceGroupId: 9n, block: 200 };
    const config: CourtConfig = {
      rpcUrls: { 1: "https://rpc-1.invalid" },
      contracts: addresses,
      ipfsGateway: "https://gateway.invalid",
      metaEvidenceUrl: "https://service.invalid",
      transport: logChain([metaEvidenceLog(log), disputeLog({ ...log, ...dispute })]).transport,
    };
    stubGateway((url) => {
      if (new URL(url).origin === "https://service.invalid") return Response.json({ metaEvidenceUri: FILE_URI });
      return url.endsWith(FILE_URI) ? Response.json(FILE) : new Response(SCRIPT);
    });
    const services = createServices(config, undefined, wallet());
    const load = loadCaseFile(services.config, services.caseFile, {
      chainId: 1,
      disputeId: 7n,
      dispute: { arbitrated: ARBITRABLE, ruled: false },
      context: "page",
      runScript: services.runScript,
    });
    await vi.waitFor(() => expect(runnerFrames()).toHaveLength(1));
    const { message, port } = newestRunnerFrame().receiveRun();
    expect(message).toMatchObject({ text: SCRIPT, parameters: { disputeID: "7", arbitrableChainID: 1 } });
    port.postMessage({ type: "accepted" });
    const options = { type: "single-select", titles: ["Pay", "Refund"] };
    port.postMessage({ type: "done", ok: true, value: { rulingOptions: options }, duplicateKeys: false });
    expect(await load).toMatchObject({ script: "merged", caseFile: { ...FILE, rulingOptions: options } });
    expect(runnerFrames()).toEqual([]);
  });
});
