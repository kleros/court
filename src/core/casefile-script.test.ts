// @vitest-environment node
import { getAddress, type Address } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, lazyBody, stubGateway, timerClock, type GatewayAnswer } from "../test/gateway-double.ts";
import { createCaseFileSession, writeCachedEntry, type CachedEntry } from "./binding.ts";
import { TAMPER_NOTICE_TITLE, loadCaseFile, type CaseFileRequest } from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import type { ScriptRunResult, ScriptRunner } from "./dynamic-script.ts";
import { MAX_FILE_BYTES } from "./ipfs.ts";
import { fakeClock, memoryStorage } from "./testing/http-fixture.ts";
import { disputeLog, logChain, metaEvidenceLog } from "./testing/log-fixture.ts";
import { addresses } from "./testing/rpc-fixture.ts";

// The script step of a case file load, with the real reviewed list. The gateway serves the Dispute Resolver's default
// script, whose digest is on it; no script is run: the runner is a stand-in.

const KL = addresses[1].klerosLiquid;
const ARBITRABLE = getAddress("0x00000000000000000000000000000000000ab1e0");
const RPC = "http://rpc.invalid/1";
const RPC_GNOSIS = "http://rpc.invalid/100";
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const GATEWAY = "http://gateway.invalid";
const CASE_URI = "/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/case.json";
const CASE_URL = `${GATEWAY}${CASE_URI}`;

const DR_SCRIPT = `const getMetaEvidence = () => {
  resolveScript({
    arbitrableInterfaceURI: \`https://resolve.kleros.io/interact/\${scriptParameters.disputeID}\`,
  });
};
`;
const DR_LINK = "/ipfs/QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj";
const DR_URL = `${GATEWAY}${DR_LINK}`;
const DR_SHA256 = "0x8efafea3fa9bd1261cf1b5b7588156f7176f396a5310787d9665517fec8346fd";
const POH_GOVERNOR_LINK = "/ipfs/QmdpXXmNxmdmLqZCabRUC9bZ65c2BN54EuUTRi5SdtiHQ4";
const POH_GOVERNOR_SHA256 = "0xfec1f9ec7d00207b21dde1310dd84993e794b97e27fc5eb2dd292d93bd9a2025";
const OVERRIDE_1621_URL = `${GATEWAY}/ipfs/Qmf1k727vP7qZv21MDB8vwL6tfVEKPCUQAiw8CTfHStkjf`;
const OVERRIDE_1621_SHA256 = "0x7685e20154ed18efd228475fac1c53757fdff237a5672fd8cd7cbb50d1a1aa1c";
const REALITY_LINK = "/ipfs/QmTtFgmyfNiWdde5pVa2h75rfesvSxp8i4wbSmuAieWx9o/realitio.js";
const REALITY_SHA256 = "0xb68f4c4f8f6acebed9b12a66c1ff7f125878dae5d1644f8794606f877b1a8ab9";
const GNOSIS_ONLY_LINK = "/ipfs/QmPAHCRtSU844fdjNoEws8AgTpzzwsYwMF2wydtpvXAcoZ/linguo-script.js";
const UNLISTED_LINK = "/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const FILE = {
  title: "Case",
  description: "What happened",
  rulingOptions: { type: "single-select", titles: ["Yes", "No"] },
  dynamicScriptURI: DR_LINK,
};
const NO_OPTIONS = { type: "single-select", titles: [] };
const UNSCRIPTED = { ...FILE, rulingOptions: NO_OPTIONS };
const RESULT = { arbitrableInterfaceURI: "https://example.com/interact/7", rulingOptions: { titles: ["A", "B"] } };
const MERGED = { ...FILE, ...RESULT, rulingOptions: { titles: ["A", "B"], type: "single-select" } };

interface WorldOptions {
  /** The case file, or the gateway's answer to its GET. */
  readonly file?: unknown;
  readonly fileAnswer?: () => GatewayAnswer | Promise<GatewayAnswer>;
  /** The gateway's answer to the n-th GET of any other URL: the Dispute Resolver's default script by default. */
  readonly script?: (n: number) => GatewayAnswer | Promise<GatewayAnswer>;
  readonly disputeId?: bigint;
  readonly arbitrable?: Address;
  /** The chain has no logs of the dispute. */
  readonly unbound?: boolean;
  readonly storage?: ReturnType<typeof memoryStorage>;
  /** A session clock on the fake timers instead of one that jumps at once. */
  readonly timers?: boolean;
  readonly load?: typeof loadCaseFile;
}

function world(options: WorldOptions = {}) {
  const { file = FILE, disputeId = 7n, arbitrable = ARBITRABLE, load = loadCaseFile } = options;
  const meta = { emitter: arbitrable, metaEvidenceId: 3n, uri: CASE_URI, block: 100, logIndex: 0 };
  const chain = logChain(
    options.unbound
      ? []
      : [
          metaEvidenceLog(meta),
          disputeLog({ ...meta, arbitrator: KL, disputeId, evidenceGroupId: 9n, block: 200, logIndex: 1 }),
        ],
  );
  const config: CourtConfig = {
    rpcUrls: { 1: RPC, 100: RPC_GNOSIS },
    contracts: { ...addresses, 100: addresses[1] },
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    transport: chain.transport,
  };
  const http = stubGateway((url, n) => {
    if (url.startsWith(SERVICE)) return Response.json({ metaEvidenceUri: CASE_URI });
    if (url === CASE_URL) return options.fileAnswer ? options.fileAnswer() : answer(JSON.stringify(file));
    return options.script ? options.script(n) : answer(DR_SCRIPT);
  });
  const clock = options.timers ? timerClock() : fakeClock();
  const session = createCaseFileSession({ clock, storage: options.storage });
  const gets = (wanted: (url: string) => boolean) => http.requests.filter(({ url }) => wanted(url));
  const caseGets = () => gets((url) => url === CASE_URL);
  const scriptGets = () => gets((url) => url !== CASE_URL && !url.startsWith(SERVICE));
  return {
    clock,
    caseGets,
    scriptGets,
    counts: () => [caseGets().length, scriptGets().length],
    /** Every request sent, chain reads included. */
    requests: () => http.requests.length + chain.requests.length,
    load: ({ ruled = false, ...overrides }: Partial<CaseFileRequest> & { ruled?: boolean } = {}) =>
      load(config, session, {
        chainId: 1,
        disputeId,
        dispute: { arbitrated: arbitrable, ruled },
        context: "page",
        ...overrides,
      }),
  };
}

const answering = (result: ScriptRunResult) => vi.fn<ScriptRunner>(async () => result);
const setting = (value: unknown) => answering({ ok: true, value, duplicateKeys: false });
const failing = () => answering({ ok: false, duplicateKeys: false });

/** `load` settled on the fake timers: its result and when it came. */
async function settled<T>(load: Promise<T>, within: number) {
  const done = load.then((result) => ({ result, at: Date.now() }));
  await vi.advanceTimersByTimeAsync(within);
  return done;
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("loadCaseFile: a listed script", () => {
  it("runs after the case file's GET; its result goes over the file and the merged file is checked", async () => {
    const { load, clock, caseGets, scriptGets } = world();
    const runScript = setting(RESULT);
    const result = await load({ runScript });
    expect(result).toMatchObject({ status: "verified", script: "merged", problems: [], uri: CASE_URI });
    expect(result.fallback).toBeUndefined();
    expect(result.caseFile).toEqual(MERGED);
    expect(caseGets().map(({ url }) => url)).toEqual([CASE_URL]);
    expect(scriptGets().map(({ url }) => url)).toEqual([DR_URL]);
    expect(runScript.mock.calls[0]?.[0].text).toBe(DR_SCRIPT);
    expect(clock.now()).toBe(0);
  });

  it("a result without ruling options, as the Dispute Resolver's default script gives, leaves the file's own", async () => {
    const link = { arbitrableInterfaceURI: "https://example.com/interact/7" };
    const result = await world().load({ runScript: setting(link) });
    expect(result.script).toBe("merged");
    expect(result.caseFile).toEqual({ ...FILE, ...link });
  });

  it("a merged file that fails the schema is the tamper notice at once: one GET each, one run", async () => {
    const { load, clock, counts } = world();
    const runScript = setting({ title: 5 });
    const result = await load({ runScript });
    expect(result).toMatchObject({
      status: "verified",
      fallback: "schema",
      problems: [{ field: "title", problem: "not a string" }],
      caseFile: { title: TAMPER_NOTICE_TITLE },
      uri: CASE_URI,
    });
    expect(result.script).toBeUndefined();
    expect(counts()).toEqual([1, 1]);
    expect(runScript).toHaveBeenCalledTimes(1);
    expect(clock.now()).toBe(0);
  });

  it("gets the dispute's id and address, the file's chain ids as written or the dispute's chain, and our read RPCs", async () => {
    const own = {
      arbitratorJsonRpcUrl: "http://other.invalid/1",
      arbitrableJsonRpcUrl: "http://other.invalid/2",
      arbitrableContractAddress: KL,
      disputeID: "8",
    };
    for (const [value, id, url] of [
      [undefined, 1, RPC],
      [null, 1, RPC],
      [0, 1, RPC],
      [100, 100, RPC_GNOSIS],
      ["100", "100", RPC_GNOSIS],
      [42161, 42161, null],
      ["0", "0", null],
    ]) {
      const runScript = setting({});
      const file = { ...FILE, ...own, arbitratorChainID: value, arbitrableChainID: value };
      expect(await world({ file }).load({ runScript })).toMatchObject({ script: "merged" });
      expect(runScript.mock.calls[0]?.[0].parameters).toEqual({
        disputeID: "7",
        arbitrableContractAddress: ARBITRABLE,
        arbitratorChainID: id,
        arbitrableChainID: id,
        arbitratorJsonRpcUrl: url,
        arbitrableJsonRpcUrl: url,
      });
    }
    const runScript = setting({});
    await world({ file: { ...FILE, arbitrableChainID: 100 } }).load({ runScript });
    expect(runScript.mock.calls[0]?.[0].parameters).toMatchObject({
      arbitratorChainID: 1,
      arbitrableChainID: 100,
      arbitratorJsonRpcUrl: RPC,
      arbitrableJsonRpcUrl: RPC_GNOSIS,
    });
  });
});

describe("loadCaseFile: a scripted file refused before its script is downloaded", () => {
  it("a field of the wrong type, malformed chain ids included: the schema fallback at once, with or without a runner", async () => {
    const cases: [string, unknown, string][] = [
      ["description", {}, "not a string"],
      ...["arbitratorChainID", "arbitrableChainID"].flatMap((field) =>
        ["0x64", "1e2", -1, 1.5, {}, [100], true, "", false].map((value): [string, unknown, string] => [
          field,
          value,
          "not a chain id",
        ]),
      ),
    ];
    for (const [field, value, problem] of cases)
      for (const runScript of [setting(RESULT), undefined]) {
        const { load, clock, counts } = world({ file: { ...FILE, [field]: value } });
        const result = await load({ runScript });
        expect(result).toMatchObject({ fallback: "schema", problems: [{ field, problem }], uri: CASE_URI });
        expect(result.script).toBeUndefined();
        expect(counts()).toEqual([2, 0]);
        expect(clock.now()).toBe(0);
      }
  });

  it("a script listed only for another chain, which the file names: not allowlisted, at once", async () => {
    const file = { ...FILE, dynamicScriptURI: GNOSIS_ONLY_LINK, arbitratorChainID: 100, arbitrableChainID: 100 };
    const { load, clock, counts } = world({ file });
    const runScript = setting(RESULT);
    expect(await load({ runScript })).toMatchObject({
      fallback: "script-not-allowlisted",
      caseFile: { title: TAMPER_NOTICE_TITLE },
    });
    expect(counts()).toEqual([2, 0]);
    expect(clock.now()).toBe(0);
    expect(runScript).not.toHaveBeenCalled();
  });

  it("a registry Reality dispute never reaches the script step, though its link is listed", async () => {
    const arbitrable = getAddress("0xf72cfd1b34a91a64f9a98537fe63fbab7530adca");
    for (const context of ["page", "card"] as const) {
      const { load, scriptGets } = world({ arbitrable });
      const runScript = setting(RESULT);
      const result = await load({ runScript, context });
      expect(result.fallback).toBeUndefined();
      expect(result.script).toBeUndefined();
      expect(scriptGets()).toHaveLength(0);
      expect(runScript).not.toHaveBeenCalled();
    }
  });
});

describe("loadCaseFile: the replacement script of Mainnet dispute 1621 (P42)", () => {
  it("is downloaded in place of the file's own and must have its own digest", async () => {
    const { load, clock, counts, scriptGets } = world({ disputeId: 1621n });
    const runScript = setting(RESULT);
    expect(await load({ runScript })).toMatchObject({
      fallback: "script-mismatch",
      caseFile: { title: TAMPER_NOTICE_TITLE },
      uri: CASE_URI,
    });
    expect(scriptGets().map(({ url, init }) => [url, init?.cache])).toEqual([
      [OVERRIDE_1621_URL, undefined],
      [OVERRIDE_1621_URL, "reload"],
    ]);
    expect(counts()).toEqual([1, 2]);
    expect(runScript).not.toHaveBeenCalled();
    expect(clock.now()).toBe(0);
  });

  it("is not used on another chain, nor when the file's own link is not listed", async () => {
    const gnosis = world({ disputeId: 1621n });
    expect(await gnosis.load({ chainId: 100, runScript: setting(RESULT) })).toMatchObject({ script: "merged" });
    expect(gnosis.scriptGets().map(({ url }) => url)).toEqual([DR_URL]);
    const unlisted = world({ disputeId: 1621n, file: { ...FILE, dynamicScriptURI: UNLISTED_LINK } });
    expect(await unlisted.load({ runScript: setting(RESULT) })).toMatchObject({ fallback: "script-not-allowlisted" });
    expect(unlisted.scriptGets()).toHaveLength(0);
  });
});

describe("loadCaseFile: a script that cannot be downloaded, or fails", () => {
  const FAILED = { status: "verified", script: "failed", uri: CASE_URI, caseFile: UNSCRIPTED, problems: [] };

  it("is tried again after 5 s, both files with 'reload'; an over-cap body counts as such a failure", async () => {
    for (const bad of [() => answer("", { status: 404 }), () => new Response(lazyBody(MAX_FILE_BYTES + 1).body)]) {
      const { load, clock, caseGets, scriptGets } = world({ script: (n) => (n === 0 ? bad() : answer(DR_SCRIPT)) });
      const result = await load({ runScript: setting(RESULT) });
      expect(result).toMatchObject({ script: "merged", caseFile: MERGED });
      expect(clock.now()).toBe(5000);
      for (const gets of [caseGets(), scriptGets()])
        expect(gets.map(({ init }) => init?.cache)).toEqual([undefined, "reload"]);
    }
  });

  it("until the window ends: the checked file with no options, never the notice, and nothing cached", async () => {
    const storage = memoryStorage();
    const { load, clock, counts } = world({ storage, script: () => answer("", { status: 404 }) });
    const runScript = setting(RESULT);
    const result = await load({ runScript, ruled: true });
    expect(result).toMatchObject(FAILED);
    expect(result.caseFile).toEqual(UNSCRIPTED);
    expect(result.fallback).toBeUndefined();
    expect(clock.now()).toBe(120_000);
    expect(counts()).toEqual([24, 24]);
    expect(runScript).not.toHaveBeenCalled();
    expect(storage.items.size).toBe(0);
  });

  const stalled: [string, number, (n: number) => GatewayAnswer][] = [
    ["first", 1, () => "never"],
    ["second", 2, (n) => (n === 0 ? answer("// not the listed script") : "never")],
  ];
  it.each(stalled)(
    "a script GET that never answers, the %s download, is cut at the window's end: failed at 125 s",
    async (_download, gets, script) => {
      vi.useFakeTimers({ now: 0 });
      const storage = memoryStorage();
      const { load, counts, scriptGets } = world({ timers: true, storage, script });
      const loading = load({ runScript: setting(RESULT), ruled: true });
      await vi.advanceTimersByTimeAsync(119_999);
      expect(counts()).toEqual([1, gets]);
      expect(scriptGets().at(-1)?.init?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(scriptGets().at(-1)?.init?.signal?.aborted).toBe(true);
      const { result, at } = await settled(loading, 5000);
      expect(at).toBe(125_000);
      expect(result).toMatchObject(FAILED);
      expect(result.fallback).toBeUndefined();
      expect(counts()).toEqual([1, gets]);
      expect(storage.items.size).toBe(0);
    },
  );

  it("a case file that arrives 1 s before the window's end: its script GET is cut at the end, failed at 125 s", async () => {
    vi.useFakeTimers({ now: 0 });
    const late = () =>
      new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve(answer(JSON.stringify(FILE))), 119_000));
    const { load, counts } = world({ timers: true, fileAnswer: late, script: () => "never" });
    const { result, at } = await settled(load({ runScript: setting(RESULT) }), 125_000);
    expect(at).toBe(125_000);
    expect(result).toMatchObject(FAILED);
    expect(result.fallback).toBeUndefined();
    expect(counts()).toEqual([1, 1]);
  });

  it("a run that starts before the window's end keeps its own 180 s", async () => {
    vi.useFakeTimers({ now: 0 });
    const { load } = world({
      timers: true,
      script: () => new Promise((resolve) => setTimeout(() => resolve(answer(DR_SCRIPT)), 119_000)),
    });
    const runScript = vi.fn<ScriptRunner>(
      () =>
        new Promise((resolve) => setTimeout(() => resolve({ ok: true, value: RESULT, duplicateKeys: false }), 179_000)),
    );
    const { result, at } = await settled(load({ runScript }), 298_000);
    expect(at).toBe(298_000);
    expect(result).toMatchObject({ script: "merged", caseFile: MERGED });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a run that fails gives the checked file with no options after one run, and the next load runs again", async () => {
    const storage = memoryStorage();
    const { load, clock, counts } = world({ storage });
    const runScript = failing();
    const result = await load({ runScript, ruled: true });
    expect(result).toMatchObject(FAILED);
    expect(result.caseFile).toEqual(UNSCRIPTED);
    expect(result.fallback).toBeUndefined();
    expect(runScript).toHaveBeenCalledTimes(1);
    expect(counts()).toEqual([1, 1]);
    expect(clock.now()).toBe(0);
    expect(storage.items.size).toBe(0);
    expect(await load({ runScript: setting(RESULT), ruled: true })).toMatchObject({ script: "merged" });
  });

  it("a failed run that read duplicate keys is the tamper notice", async () => {
    // The scripts this happens to are too large for a test, so the step itself is stubbed.
    vi.doMock("./dynamic-script.ts", async (original) => ({
      ...(await original<object>()),
      runScriptStep: async () => ({ outcome: "duplicate-keys" }),
    }));
    vi.resetModules();
    try {
      const stubbed = await import("./casefile.ts");
      const { load } = world({ load: stubbed.loadCaseFile });
      const result = await load({ runScript: failing() });
      expect(result).toMatchObject({
        status: "verified",
        fallback: "script-duplicate-keys",
        caseFile: { title: TAMPER_NOTICE_TITLE },
        uri: CASE_URI,
      });
      expect(result.script).toBeUndefined();
    } finally {
      vi.doUnmock("./dynamic-script.ts");
      vi.resetModules();
    }
  });

  it("no failure text and no RPC URL reaches the console", async () => {
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const runScript = vi.fn<ScriptRunner>(async ({ parameters }) => {
      throw new Error(`marker ${parameters.arbitratorJsonRpcUrl}`);
    });
    expect(await world().load({ runScript })).toMatchObject({ script: "failed" });
    const printed = consoles.flatMap((spy) => spy.mock.calls.flat().map(String));
    expect(printed).toEqual(["The dynamic script failed."]);
  });
});

describe("loadCaseFile: without a runner", () => {
  it.each([
    ["valid options", FILE],
    ["invalid options and a chain with no RPC", { ...FILE, arbitrableChainID: 42161, rulingOptions: { titles: [1] } }],
  ])("a page and a card get the checked file with no options and no script GET: a file with %s", async (_, file) => {
    for (const context of ["page", "card"] as const) {
      const storage = memoryStorage();
      const { load, counts } = world({ storage, file });
      const result = await load({ context, ruled: true });
      expect(result).toMatchObject({ status: "verified", script: "not-run", uri: CASE_URI });
      expect(result.fallback).toBeUndefined();
      expect(result.caseFile).toEqual({ ...file, rulingOptions: NO_OPTIONS });
      expect(counts()).toEqual([1, 0]);
      expect(storage.items.size).toBe(0);
    }
  });

  it("an unlisted script is the tamper notice there too, after the file's second download", async () => {
    for (const context of ["page", "card"] as const) {
      const { load, counts, clock } = world({ file: { ...FILE, dynamicScriptURI: UNLISTED_LINK } });
      const result = await load({ context });
      expect(result).toMatchObject({
        fallback: "script-not-allowlisted",
        caseFile: { title: TAMPER_NOTICE_TITLE },
      });
      expect(result.script).toBeUndefined();
      expect(counts()).toEqual([2, 0]);
      expect(clock.now()).toBe(0);
    }
  });

  it("a file with no title is not flagged before its script can set one", async () => {
    const file = { description: "What happened", dynamicScriptURI: DR_LINK };
    const without = await world({ file }).load();
    expect(without).toMatchObject({ script: "not-run" });
    expect(without.fallback).toBeUndefined();
    expect(without.caseFile).toEqual({ ...file, rulingOptions: NO_OPTIONS });
    const merged = await world({ file }).load({ runScript: setting({ title: "From the script" }) });
    expect(merged).toMatchObject({ script: "merged", caseFile: { ...file, title: "From the script" } });
  });
});

describe("loadCaseFile: the cache of a merged file", () => {
  it("a ruled case's merged file is served again with no request, to a page and to a card", async () => {
    const storage = memoryStorage();
    const first = world({ storage });
    const loaded = await first.load({ runScript: setting(RESULT), ruled: true });
    expect(storage.items.size).toBe(1);
    for (const request of [{ runScript: setting({}) }, {}, { context: "card" as const }]) {
      const again = world({ storage });
      const served = await again.load({ ...request, ruled: true });
      expect(served).toMatchObject({ fromCache: true, script: "merged", status: "verified", uri: CASE_URI });
      expect(served.caseFile).toEqual(loaded.caseFile);
      expect(again.requests()).toBe(0);
    }
  });

  it("nothing is cached for an unruled dispute, one that is unverifiable, or a merged file that is flagged", async () => {
    for (const [options, ruled, runScript] of [
      [{}, false, setting(RESULT)],
      [{ unbound: true }, true, setting(RESULT)],
      [{}, true, setting({ title: 5 })],
    ] as const) {
      const storage = memoryStorage();
      await world({ ...options, storage }).load({ runScript, ruled });
      expect(storage.items.size).toBe(0);
    }
  });

  /** A cached entry of dispute `disputeId` holding `file`, its storage, and the world that finds it. */
  function seeded(file: object, marks: Partial<CachedEntry>, options: WorldOptions = {}) {
    const { disputeId = 7n, arbitrable = ARBITRABLE } = options;
    const storage = memoryStorage();
    const transactionHash = `0x${"11".repeat(32)}` as const;
    writeCachedEntry(createCaseFileSession({ storage }), 1, disputeId, {
      status: "verified",
      pointer: CASE_URI,
      facts: {
        arbitrated: arbitrable,
        arbitrator: KL,
        disputeLog: { blockNumber: 200n, logIndex: 1, transactionHash, metaEvidenceId: 3n, evidenceGroupId: 9n },
        metaEvidence: { blockNumber: 100n, logIndex: 0, transactionHash, uri: CASE_URI },
        metaEvidenceCandidates: 1,
      },
      file,
      ...marks,
    });
    expect(storage.items.size).toBe(1);
    return { ...world({ ...options, storage }), storage };
  }

  it("serves an entry whose digest is that of the script the dispute would run now", async () => {
    const link1621 = { ...MERGED, dynamicScriptURI: POH_GOVERNOR_LINK };
    const reality = { ...MERGED, dynamicScriptURI: REALITY_LINK, realityQuestion: { status: "unverified" } };
    for (const [file, scriptSha256, options] of [
      [MERGED, DR_SHA256, {}],
      [link1621, OVERRIDE_1621_SHA256, { disputeId: 1621n }],
      [reality, REALITY_SHA256, {}],
      [{ ...reality, realityQuestion: { status: "unresolvable" } }, REALITY_SHA256, {}],
    ] as const) {
      const { load, requests } = seeded(file, { scriptSha256 }, options);
      const served = await load({ ruled: true });
      expect(served).toMatchObject({ fromCache: true, script: "merged" });
      expect(served.caseFile).toEqual(file);
      expect(requests()).toBe(0);
    }
  });

  it("drops any other entry of a scripted file from the storage and loads the case again", async () => {
    const reality = { ...MERGED, dynamicScriptURI: REALITY_LINK };
    const registry = getAddress("0xf72cfd1b34a91a64f9a98537fe63fbab7530adca");
    const derived = { ...MERGED, realityQuestion: { status: "verified" } };
    const cases: [object, Partial<CachedEntry>, WorldOptions?][] = [
      // Mainnet dispute 1621 runs its replacement, so the digest of its file's own script is the wrong one.
      [{ ...MERGED, dynamicScriptURI: POH_GOVERNOR_LINK }, { scriptSha256: POH_GOVERNOR_SHA256 }, { disputeId: 1621n }],
      [{ ...reality, realityQuestion: { status: "verified" } }, { scriptSha256: REALITY_SHA256 }],
      [{ ...reality, realityQuestion: { status: "verified", title: "Another" } }, { scriptSha256: REALITY_SHA256 }],
      [{ ...reality, realityQuestion: { status: "unverified", title: "Another" } }, { scriptSha256: REALITY_SHA256 }],
      [{ ...reality, realityQuestion: "unverified" }, { scriptSha256: REALITY_SHA256 }],
      [MERGED, {}],
      [{ ...MERGED, dynamicScriptURI: UNLISTED_LINK }, {}],
      [{ ...MERGED, dynamicScriptURI: UNLISTED_LINK }, { scriptSha256: DR_SHA256 }],
      [MERGED, { scriptSha256: OVERRIDE_1621_SHA256 }],
      [{ ...MERGED, dynamicScriptURI: undefined }, { scriptSha256: DR_SHA256 }],
      [derived, { scriptSha256: DR_SHA256, realityDerived: true }, { arbitrable: registry }],
    ];
    for (const [file, marks, options] of cases) {
      const { load, caseGets, storage } = seeded(file, marks, options);
      // A card's load has no runner, so it writes no new entry.
      const loaded = await load({ ruled: true, context: "card" });
      expect(loaded.fromCache).toBe(false);
      expect(caseGets()).toHaveLength(1);
      expect(storage.items.size).toBe(0);
    }
  });
});
