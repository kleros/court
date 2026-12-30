// @vitest-environment node
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubGateway, timerClock, utf8, type GatewayAnswer } from "../test/gateway-double.ts";
import { createCaseFileSession } from "./binding.ts";
import { TAMPER_NOTICE_TITLE, loadCaseFile } from "./casefile.ts";
import type { CourtConfig } from "./config.ts";
import { disputeLog, logChain, metaEvidenceLog, providerErrors, type RawLog } from "./testing/log-fixture.ts";
import {
  callData,
  D,
  questionLog,
  realityTopics,
  selectors,
  templateLog,
  uintResult,
} from "./testing/reality-fixture.ts";
import { addresses } from "./testing/rpc-fixture.ts";

// The time limits of one case file load, on fake timers: 20 s for a request to the case file service, and the 120 s
// window, which starts once the chain check and the first service answer are in, for every request after that. A wait
// of 5 s follows every failed attempt, the last one too.

const KL = addresses[1].klerosLiquid;
const SERVICE = "http://service.invalid/get-dispute-metaevidence";
const GATEWAY = "http://gateway.invalid";
const URI = "/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/case.json";
const CASE = { title: "Case", rulingOptions: { titles: ["Yes", "No"], type: "single-select" } };
const NOTICE = { fallback: "retry-window", caseFile: { title: TAMPER_NOTICE_TITLE } };

/** The registry Reality dispute 929 of core/reality-known-questions.ts, its question and its template. */
const PROXY = getAddress("0xf72cfd1b34a91a64f9a98537fe63fbab7530adca");
const REALITY = "0x5b7dd1e86623548af054a4985f7fc8ccbb554e2c";
const TEMPLATE_BLOCK = 13200000;
const REALITY_LOGS = [
  questionLog({
    reality: REALITY,
    block: 13381702,
    questionId: "0xc586f8529d1de6c1f468aef06ba992c2e4e947fb69a73da12cd2b63ad192ee29",
    templateId: 10,
    question: `Did it happen?${D}misc${D}en`,
  }),
  templateLog({
    reality: REALITY,
    block: TEMPLATE_BLOCK,
    templateId: 10,
    template: '{"title": "%s", "type": "bool", "category": "%s", "lang": "%s"}',
  }),
];

const named = () => Response.json({ metaEvidenceUri: URI });
const file = () => Response.json(CASE);
/** A 200 whose body arrives whole `at` ms after the request. */
const bodyAt = (at: number, body: object): GatewayAnswer => ({
  chunks: [[at, utf8(JSON.stringify(body))]],
  ends: true,
});

interface WorldOptions {
  /** Whether the chain names the case file (default). */
  readonly bound?: boolean;
  /** The chain answers no log read before this time (default 0). */
  readonly chainAt?: number;
  readonly service?: (n: number) => GatewayAnswer;
  readonly file?: (n: number) => GatewayAnswer | Promise<GatewayAnswer>;
  /** The registry Reality dispute, whose question read fails while `down()`. */
  readonly reality?: { readonly down: () => boolean };
}

/**
 * One load, settled `within` ms and with no timer left: its result, when it settled, and per request when it started
 * and when it was cut (undefined: it was not).
 */
async function load(
  { bound = true, chainAt = 0, service = named, file: serve = file, reality }: WorldOptions,
  within: number,
) {
  const emitter = reality === undefined ? getAddress("0x00000000000000000000000000000000000ab1e0") : PROXY;
  const disputeId = reality === undefined ? 7n : 929n;
  const meta = { emitter, metaEvidenceId: 3n, uri: URI, block: 100, logIndex: 0 };
  const logs: RawLog[] = bound
    ? [
        metaEvidenceLog(meta),
        disputeLog({ ...meta, arbitrator: KL, disputeId, evidenceGroupId: 9n, block: 200, logIndex: 1 }),
      ]
    : [];
  const chain = logChain([...logs, ...REALITY_LOGS], {
    answers: [{ chainId: 1, to: REALITY, data: callData(selectors.templates, 10), result: uintResult(TEMPLATE_BLOCK) }],
    fail: (_index, { topics }) =>
      topics?.[0] === realityTopics.question && reality?.down() ? providerErrors.failed() : undefined,
    hold: async () => {
      if (Date.now() < chainAt) await timerClock().sleep(chainAt - Date.now());
    },
  });
  const requests: { readonly service: boolean; readonly from: number; cutAt?: number }[] = [];
  const http = stubGateway((url, n) => {
    const request: (typeof requests)[number] = { service: url.startsWith(SERVICE), from: Date.now() };
    http.requests.at(-1)?.init?.signal?.addEventListener("abort", () => (request.cutAt = Date.now()));
    requests.push(request);
    return request.service ? service(n) : serve(n);
  });
  const config: CourtConfig = {
    rpcUrls: { 1: "http://rpc.invalid/1" },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    transport: chain.transport,
  };
  let settledAt: number | undefined;
  const loading = loadCaseFile(config, createCaseFileSession({ clock: timerClock() }), {
    chainId: 1,
    disputeId,
    dispute: { arbitrated: emitter, ruled: false },
    context: "page",
  }).finally(() => (settledAt = Date.now()));
  await vi.advanceTimersByTimeAsync(within);
  expect(settledAt).toBeDefined();
  expect(vi.getTimerCount()).toBe(0);
  const times = (ofService: boolean) =>
    requests.filter((request) => request.service === ofService).map(({ from, cutAt }) => [from, cutAt]);
  return { result: await loading, settledAt, services: times(true), files: times(false) };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("loadCaseFile: the case file service's time limit", () => {
  it("never answering, for a file the chain names: cut at 20 s, then that file, the service not asked again", async () => {
    const { result, settledAt, services } = await load({ service: () => "never" }, 20_000);
    expect(result).toMatchObject({ status: "no-pointer", caseFile: CASE });
    expect(settledAt).toBe(20_000);
    expect(services).toEqual([[0, 20_000]]);
  });

  it("answering just inside 20 s: its answer is used", async () => {
    const { result, services } = await load({ service: () => bodyAt(19_999, { metaEvidenceUri: URI }) }, 19_999);
    expect(result).toMatchObject({ status: "verified", caseFile: CASE });
    expect(services).toEqual([[0, undefined]]);
  });

  it("never answering, with no file named by the chain: a window of 120 s from the first cut, whose last request is cut at its end", async () => {
    const { result, settledAt, services } = await load({ bound: false, service: () => "never" }, 145_000);
    expect(result).toMatchObject({ status: "unverifiable", ...NOTICE });
    expect(services).toEqual([
      [0, 20_000],
      [25_000, 45_000],
      [50_000, 70_000],
      [75_000, 95_000],
      [100_000, 120_000],
      [125_000, 140_000],
    ]);
    expect(settledAt).toBe(145_000);
  });
});

describe("loadCaseFile: the case file's time limit", () => {
  it.each([true, false])(
    "never answering (named by the chain: %s): cut at the window's end, not repeated",
    async (bound) => {
      const { result, settledAt, files } = await load({ bound, file: () => "never" }, 125_000);
      expect(result).toMatchObject(NOTICE);
      expect(files).toEqual([[0, 120_000]]);
      expect(settledAt).toBe(125_000);
    },
  );

  it.each<[string, WorldOptions]>([
    ["service answer", { service: () => bodyAt(15_000, { metaEvidenceUri: URI }) }],
    ["chain check", { chainAt: 15_000 }],
  ])("a window that starts with a late %s: the file has 120 s from then", async (_late, options) => {
    const { result, files } = await load({ ...options, file: () => "never" }, 140_000);
    expect(result).toMatchObject(NOTICE);
    expect(files).toEqual([[15_000, 135_000]]);
  });

  it("arriving slowly, but inside the window: it is used", async () => {
    const { result, settledAt, files } = await load({ file: () => bodyAt(119_999, CASE) }, 119_999);
    expect(result).toMatchObject({ status: "verified", caseFile: CASE });
    expect(files).toEqual([[0, undefined]]);
    expect(settledAt).toBe(119_999);
  });

  it("failing after 100 s, then never answering: both requests share one window", async () => {
    const failing = () => new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve("network error"), 100_000));
    const { result, settledAt, files } = await load({ file: (n) => (n === 0 ? failing() : "never") }, 125_000);
    expect(result).toMatchObject(NOTICE);
    expect(files).toEqual([
      [0, undefined],
      [105_000, 120_000],
    ]);
    expect(settledAt).toBe(125_000);
  });
});

describe("loadCaseFile: the service asked again before a Reality question's next lookup", () => {
  // A lookup that fails takes 2.5 s, and the next one follows 5 s later, so one starts 105 s into the window.
  it("never answering 105 s into the window: cut at its end, and the question not looked up again", async () => {
    const service = () => (Date.now() < 105_000 ? named() : "never");
    const questionReads: number[] = [];
    const down = () => {
      questionReads.push(Date.now());
      return true;
    };
    const { result, settledAt, services } = await load({ bound: false, service, reality: { down } }, 130_000);
    expect(result).toMatchObject({ status: "unverifiable", reality: { outcome: "unavailable" } });
    expect(services.at(-1)).toEqual([105_000, 120_000]);
    expect(questionReads.at(-1)).toBe(100_000);
    expect(settledAt).toBe(120_000);
  });

  it("answering, the question failing until the window ends: not asked again at its end", async () => {
    const { settledAt, services } = await load({ bound: false, reality: { down: () => true } }, 120_000);
    expect(services.at(-1)).toEqual([112_500, undefined]);
    expect(settledAt).toBe(120_000);
  });

  it("answering, then the question reads: the options, with no timer left", async () => {
    const down = () => Date.now() < 7_500;
    const { result, settledAt, services } = await load({ bound: false, reality: { down } }, 7_500);
    expect(result).toMatchObject({ status: "unverifiable", reality: { outcome: "derived" } });
    expect(services).toHaveLength(2);
    expect(settledAt).toBe(7_500);
  });
});
