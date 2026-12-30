// @vitest-environment node
import { sha256 } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, lazyBody, rejection, stubGateway, utf8, type GatewayAnswer } from "../test/gateway-double.ts";
import { runScriptStep, type ScriptParameters, type ScriptRunResult, type ScriptRunner } from "./dynamic-script.ts";
import { MAX_FILE_BYTES } from "./ipfs.ts";

// Made-up scripts, each listed under the digest of its own bytes. None is ever run: the runner is a stand-in.

const URL_ = "https://gateway.invalid/ipfs/script.js";
const PLAIN = "// caf\u00e9\nconst getMetaEvidence = () => {};";
const REALITY = "const populatedJSONForTemplate = () => {}; const getMetaEvidence = () => {};";
const OTHER = "const getMetaEvidence = () => { /* other */ };";

const parameters: ScriptParameters = {
  disputeID: "7",
  arbitrableContractAddress: "0x00000000000000000000000000000000000AB1e0",
  arbitratorChainID: 1,
  arbitrableChainID: "100",
  arbitratorJsonRpcUrl: "http://rpc.invalid/1",
  arbitrableJsonRpcUrl: null,
};

/** The step for `text` as the listed script, the gateway sending `body` (the script itself by default). */
function step(text: string, runScript: ScriptRunner, body: (n: number) => GatewayAnswer = () => answer(text)) {
  const http = stubGateway((_url, n) => body(n));
  const { signal } = new AbortController();
  const outcome = runScriptStep(runScript, { url: URL_, sha256: sha256(utf8(text)), parameters }, { signal });
  return { outcome, requests: http.requests, signal };
}

const answering = (result: unknown) => vi.fn<ScriptRunner>(async () => result as ScriptRunResult);
const setting = (value: unknown, duplicateKeys = false) => answering({ ok: true, value, duplicateKeys });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("runScriptStep: the download and its digest", () => {
  it("runs the listed bytes as UTF-8 text, whatever charset the gateway declares, after one GET", async () => {
    const runner = setting({ title: "From the script" });
    const headers = { "Content-Type": "text/javascript; charset=utf-16le" };
    const { outcome, requests, signal } = step(PLAIN, runner, () => answer(PLAIN, { headers }));
    expect(await outcome).toEqual({ outcome: "merged", fields: { title: "From the script" } });
    expect(runner.mock.calls).toEqual([[{ text: PLAIN, parameters, guardJson: false, signal: expect.anything() }]]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.init?.signal).toBe(signal);
  });

  it("the same other bytes twice: a mismatch, never run; the second GET uses 'reload' and the same signal", async () => {
    const runner = setting({});
    const { outcome, requests, signal } = step(PLAIN, runner, () => answer(OTHER));
    expect(await outcome).toEqual({ outcome: "mismatch" });
    expect(requests.map(({ init }) => [init?.cache, init?.signal === signal])).toEqual([
      [undefined, true],
      ["reload", true],
    ]);
    expect(runner).not.toHaveBeenCalled();
  });

  it("other bytes, then the listed ones: the listed ones run", async () => {
    const runner = setting({ title: "T" });
    const { outcome } = step(PLAIN, runner, (n) => answer(n === 0 ? OTHER : PLAIN));
    expect(await outcome).toEqual({ outcome: "merged", fields: { title: "T" } });
    expect(runner.mock.calls.map(([run]) => run.text)).toEqual([PLAIN]);
  });

  it("changing bytes, or the same cut twice under its full declared length: a failed download, not a mismatch", async () => {
    const runner = setting({});
    const changing = step(PLAIN, runner, (n) => answer(n === 0 ? OTHER : `${OTHER}\n`));
    expect((await rejection(changing.outcome)).message).toBe("Network Error");
    const cut = step(PLAIN, runner, () => answer(PLAIN.slice(0, 9), { declared: utf8(PLAIN).length }));
    expect((await rejection(cut.outcome)).message).toBe("Network Error");
    expect(runner).not.toHaveBeenCalled();
  });

  it("a 206 with the listed bytes, a 404, a failed request and an over-cap body are failed downloads", async () => {
    const runner = setting({});
    const over = () => new Response(lazyBody(MAX_FILE_BYTES + 1).body);
    for (const body of [
      () => answer(PLAIN, { status: 206 }),
      () => answer(PLAIN, { status: 404 }),
      () => "network error" as const,
      over,
    ])
      await expect(step(PLAIN, runner, body).outcome).rejects.toBeInstanceOf(Error);
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("runScriptStep: what a result sets", () => {
  it("a script that builds Reality questions runs with the JSON guard and is marked unverified; another is neither", async () => {
    const reality = setting({ question: "Q" });
    expect(await step(REALITY, reality).outcome).toEqual({
      outcome: "merged",
      fields: { question: "Q", realityQuestion: { status: "unverified" } },
    });
    expect(reality.mock.calls[0]?.[0].guardJson).toBe(true);
    const plain = setting({ question: "Q" });
    expect(await step(PLAIN, plain).outcome).toEqual({ outcome: "merged", fields: { question: "Q" } });
    expect(plain.mock.calls[0]?.[0].guardJson).toBe(false);
  });

  it("duplicate keys under the guard: unresolvable with no options, or duplicate-keys when the run failed; ignored without the guard", async () => {
    const value = { question: "Q", rulingOptions: { type: "single-select", titles: ["Yes", "No"] } };
    expect(await step(REALITY, setting(value, true)).outcome).toEqual({
      outcome: "merged",
      fields: {
        question: "Q",
        rulingOptions: { type: "single-select", titles: [] },
        realityQuestion: { status: "unresolvable" },
      },
    });
    const failed = answering({ ok: false, duplicateKeys: true });
    expect(await step(REALITY, failed).outcome).toEqual({ outcome: "duplicate-keys" });
    expect(await step(PLAIN, setting(value, true)).outcome).toEqual({ outcome: "merged", fields: value });
    expect(await step(PLAIN, failed).outcome).toEqual({ outcome: "failed" });
  });

  it("the script's own realityQuestion is dropped", async () => {
    const value = { title: "T", realityQuestion: { status: "verified", title: "From the script" } };
    expect(await step(PLAIN, setting(value)).outcome).toEqual({ outcome: "merged", fields: { title: "T" } });
    expect(await step(REALITY, setting(value)).outcome).toEqual({
      outcome: "merged",
      fields: { title: "T", realityQuestion: { status: "unverified" } },
    });
  });

  it("a result that is not an object of fields sets nothing, and a __proto__ key stays data", async () => {
    for (const value of [null, undefined, 5, true, "ab", ["a"], new Map([["title", "T"]]), new Uint8Array([7])])
      expect(await step(PLAIN, setting(value)).outcome).toEqual({ outcome: "merged", fields: {} });
    expect(await step(REALITY, setting(null, true)).outcome).toEqual({
      outcome: "merged",
      fields: { rulingOptions: { type: "single-select", titles: [] }, realityQuestion: { status: "unresolvable" } },
    });
    const outcome = await step(PLAIN, setting(JSON.parse('{"__proto__":{"title":"From the script"}}'))).outcome;
    if (outcome.outcome !== "merged") throw new Error("not merged");
    expect(outcome.fields.title).toBeUndefined();
  });
});

describe("runScriptStep: a run that fails", () => {
  it("a rejection, a throw, no answer and ok: false are all a failed run, logged with one fixed line", async () => {
    for (const runner of [
      vi.fn<ScriptRunner>(async () => {
        throw new Error("from the script");
      }),
      vi.fn<ScriptRunner>(() => {
        throw new Error("from the runner");
      }),
      answering(undefined),
      answering({ ok: false, duplicateKeys: false }),
    ]) {
      vi.mocked(console.warn).mockClear();
      expect(await step(PLAIN, runner).outcome).toEqual({ outcome: "failed" });
      expect(runner).toHaveBeenCalledTimes(1);
      expect(vi.mocked(console.warn).mock.calls).toEqual([["The dynamic script failed."]]);
    }
  });

  it("a run without an answer fails 180 s after the runner's call, its signal aborted; what it says then or later is ignored", async () => {
    vi.useFakeTimers({ now: 0 });
    let settle: ((result: ScriptRunResult) => void) | undefined;
    const late: ScriptRunResult = { ok: false, duplicateKeys: true };
    const silent = vi.fn<ScriptRunner>(() => new Promise((resolve) => (settle = resolve)));
    const onAbort = vi.fn<ScriptRunner>(
      ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(late))),
    );
    for (const runner of [silent, onAbort]) {
      const settled = vi.fn();
      const { outcome } = step(REALITY, runner);
      void outcome.then(settled);
      await vi.advanceTimersByTimeAsync(179_999);
      expect(runner.mock.calls[0]?.[0].signal.aborted).toBe(false);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(runner.mock.calls[0]?.[0].signal.aborted).toBe(true);
      expect(settled).toHaveBeenCalledWith({ outcome: "failed" });
      settle?.(late);
      expect(await outcome).toEqual({ outcome: "failed" });
    }
  });

  it("an answered run leaves no timer and its signal alone", async () => {
    vi.useFakeTimers({ now: 0 });
    const runner = setting({});
    await step(PLAIN, runner).outcome;
    expect(vi.getTimerCount()).toBe(0);
    expect(runner.mock.calls[0]?.[0].signal.aborted).toBe(false);
  });
});
