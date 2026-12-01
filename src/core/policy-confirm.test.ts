// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, stubGateway, utf8, type GatewayAnswer } from "../test/gateway-double.ts";
import type { CourtConfig } from "./config.ts";
import { loadPolicy } from "./policy.ts";

// loadPolicy's second download (D-58) of a body that is not an object or whose name is present and not a string, its
// `cache` option, and its 20 s bound over the whole call (T01#8). Small hand-written bodies; a fresh Response per GET.

const GATEWAY = "http://gateway.invalid";
const config: CourtConfig = { rpcUrls: {}, contracts: {}, ipfsGateway: GATEWAY };
const CID = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const URI = `/ipfs/${CID}/policy.json`;
const URL_ = `${GATEWAY}/ipfs/${CID}/policy.json`;
const ACCEPT = "application/json, text/plain, */*";

const POLICY = { name: "General Court", description: "d" };
const json = (value: unknown) => JSON.stringify(value);
const invalidCourtData = {
  description: "Please contact the governance team.",
  name: "Invalid Court Data",
  summary: "The data for this court is not formatted correctly or has been tampered since the time of its submission.",
};
const failed = (error: string) => ({ policy: invalidCourtData, problems: [], error });

/** Serves the policy URL: `first` to its first GET, `second` to every later one. */
function serve(first: () => GatewayAnswer | Promise<GatewayAnswer>, second = first) {
  return stubGateway((url, n) => {
    expect(url).toBe(URL_);
    return n === 0 ? first() : second();
  });
}

const after = (ms: number, value: GatewayAnswer) =>
  new Promise<GatewayAnswer>((resolve) => setTimeout(() => resolve(value), ms));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("loadPolicy: a body judged broken is downloaded once more (D-58)", () => {
  it("not an object, then an object: the object and its problems, 2 GETs, the second with cache 'reload'", async () => {
    const http = serve(
      () => answer("<html>"),
      () => answer(json({ name: "Court", summary: 5 })),
    );
    expect(await loadPolicy(config, URI)).toEqual({
      policy: { name: "Court", summary: 5 },
      problems: [{ field: "summary", problem: "not a string" }],
    });
    expect(http.requests.map((request) => request.init)).toEqual([
      { headers: { Accept: ACCEPT }, signal: expect.any(AbortSignal) },
      { headers: { Accept: ACCEPT }, signal: expect.any(AbortSignal), cache: "reload" },
    ]);
    expect(http.requests[1]?.init?.signal).toBe(http.requests[0]?.init?.signal);
  });

  it("the same non-object twice, its length declared: the text and not an object, no error, 2 GETs", async () => {
    const body = "<html>Welcome</html>";
    const http = serve(() => answer(body, { declared: body.length }));
    expect(await loadPolicy(config, URI)).toEqual({ policy: body, problems: [{ problem: "not an object" }] });
    expect(http.requests).toHaveLength(2);
  });

  it("two different non-objects: a failed GET (Network Error, Invalid Court Data)", async () => {
    const http = serve(
      () => answer("<html>one</html>"),
      () => answer("[1]"),
    );
    expect(await loadPolicy(config, URI)).toEqual(failed("Network Error"));
    expect(http.requests).toHaveLength(2);
  });

  it("the same non-object twice with a declared length above its bytes: a failed GET", async () => {
    serve(() => answer('{"name":"Gen', { declared: 40 }));
    expect(await loadPolicy(config, URI)).toEqual(failed("Network Error"));
  });

  it("a numeric name, then a valid object: the valid one, 2 GETs", async () => {
    const http = serve(
      () => answer(json({ name: 5 })),
      () => answer(json(POLICY)),
    );
    expect(await loadPolicy(config, URI)).toEqual({ policy: POLICY, problems: [] });
    expect(http.requests).toHaveLength(2);
  });

  it("the same numeric-name body twice: the body, not a string and its other problems, no error, 2 GETs", async () => {
    const body = { name: 5, summary: [] };
    const http = serve(() => answer(json(body)));
    expect(await loadPolicy(config, URI)).toEqual({
      policy: body,
      problems: [
        { field: "name", problem: "not a string" },
        { field: "summary", problem: "not a string" },
      ],
    });
    expect(http.requests).toHaveLength(2);
  });

  it("a missing or blank name or a text field that is not a string: one GET, no second download", async () => {
    for (const [body, problem] of [
      [{ description: "d" }, { field: "name", problem: "missing" }],
      [{ name: " " }, { field: "name", problem: "empty" }],
      [
        { name: "Court", summary: 5 },
        { field: "summary", problem: "not a string" },
      ],
    ] as const) {
      const http = serve(() => answer(json(body)));
      expect(await loadPolicy(config, URI)).toEqual({ policy: body, problems: [problem] });
      expect(http.requests).toHaveLength(1);
    }
  });

  it("an empty URI or one that is not content-addressed: no GET", async () => {
    const http = serve(() => answer(json(POLICY)));
    await loadPolicy(config, "");
    await loadPolicy(config, "https://example.com/policy.json");
    expect(http.requests).toHaveLength(0);
  });

  it("a 404: one GET and a failed GET, not a verdict from bytes", async () => {
    const http = serve(() => answer("<html>not found</html>", { status: 404 }));
    expect(await loadPolicy(config, URI)).toEqual(failed("Request failed with status code 404"));
    expect(http.requests).toHaveLength(1);
  });

  it("a non-object, then a 404 on the second download: Invalid Court Data with that download's own error text", async () => {
    const http = serve(
      () => answer("<html>"),
      () => answer("<html>not found</html>", { status: 404 }),
    );
    expect(await loadPolicy(config, URI)).toEqual(failed("Request failed with status code 404"));
    expect(http.requests).toHaveLength(2);
  });

  it("a valid-looking 206 on the second download: a failed GET", async () => {
    serve(
      () => answer("<html>"),
      () => answer(json(POLICY), { status: 206 }),
    );
    expect(await loadPolicy(config, URI)).toEqual(
      failed(`HTTP Error: Unable to fetch file at ${URL_}. Returned status code 206`),
    );
  });

  it("a small non-object, then a 2xx over the 24 MiB cap: a failed GET, no third GET", async () => {
    const MiB = new Uint8Array(1024 * 1024).fill(0x61);
    let left = 24 * MiB.length + 1;
    const big = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left <= 0) return controller.close();
        const chunk = MiB.subarray(0, Math.min(MiB.length, left));
        left -= chunk.length;
        controller.enqueue(chunk);
      },
    });
    const http = serve(
      () => answer("<html>"),
      () => new Response(big),
    );
    expect(await loadPolicy(config, URI)).toEqual(failed(`File larger than ${24 * MiB.length} bytes`));
    expect(http.requests).toHaveLength(2);
  });
});

describe("loadPolicy: the cache option", () => {
  it("without it the first download's init has no cache key; with it the first download uses 'reload'", async () => {
    let http = serve(() => answer(json(POLICY)));
    await loadPolicy(config, URI);
    expect(http.requests[0]?.init).toEqual({ headers: { Accept: ACCEPT }, signal: expect.any(AbortSignal) });
    expect(http.requests[0]?.init).not.toHaveProperty("cache");
    http = serve(() => answer(json(POLICY)));
    expect(await loadPolicy(config, URI, { cache: "reload" })).toEqual({ policy: POLICY, problems: [] });
    expect(http.requests[0]?.init).toEqual({
      headers: { Accept: ACCEPT },
      signal: expect.any(AbortSignal),
      cache: "reload",
    });
  });

  it("reads only the cache mode from its options: a byte cap or a second-download signal passed beside it has no effect", async () => {
    serve(() => answer(json(POLICY)));
    const capped = { cache: "reload" as const, maxBytes: 4 };
    expect(await loadPolicy(config, URI, capped)).toEqual({ policy: POLICY, problems: [] });

    vi.useFakeTimers({ now: 0 });
    const other = new AbortController();
    const http = serve(
      () => answer("<html>"),
      () => "never",
    );
    const detached = { cache: "reload" as const, confirmSignal: () => other.signal };
    const call = loadPolicy(config, URI, detached);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await call).toEqual(failed("timeout of 20000ms exceeded"));
    expect(http.requests[1]?.init?.signal).toBe(http.requests[0]?.init?.signal);
    expect(http.requests[1]?.init?.signal?.aborted).toBe(true);
  });
});

describe("loadPolicy: one call ends after 20 s (T01#8)", () => {
  const TIMEOUT = failed("timeout of 20000ms exceeded");

  /** Starts the call and records when it settles (fake timers). */
  function start() {
    const settled = { at: undefined as number | undefined };
    const call = loadPolicy(config, URI).then((load) => {
      settled.at = Date.now();
      return load;
    });
    return { call, settled };
  }

  it("a request that never answers: Invalid Court Data with axios's timeout text at 20 s, the request aborted", async () => {
    vi.useFakeTimers({ now: 0 });
    const http = serve(() => "never");
    const { call, settled } = start();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(settled.at).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await call).toEqual(TIMEOUT);
    expect(settled.at).toBe(20_000);
    expect(http.requests[0]?.init?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(http.requests).toHaveLength(1);
  });

  it("a first download at 15 s, then a second one that never answers: the timeout at 20 s from the call", async () => {
    vi.useFakeTimers({ now: 0 });
    const http = serve(
      () => after(15_000, answer("<html>")),
      () => "never",
    );
    const { call, settled } = start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(http.requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled.at).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await call).toEqual(TIMEOUT);
    expect(settled.at).toBe(20_000);
    expect(http.requests[1]?.init?.signal?.aborted).toBe(true);
  });

  it("a body that stops arriving before it is complete: the timeout at 20 s, the download aborted", async () => {
    vi.useFakeTimers({ now: 0 });
    const http = serve(() => ({ chunks: [[0, utf8('{"name":"General')]], ends: false }));
    const { call, settled } = start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await call).toEqual(TIMEOUT);
    expect(settled.at).toBe(20_000);
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]?.init?.signal?.aborted).toBe(true);
  });

  it("a valid body still arriving in parts at 20 s: the timeout at 20 s, the download aborted", async () => {
    vi.useFakeTimers({ now: 0 });
    const text = utf8(json(POLICY));
    const http = serve(() => ({
      chunks: [
        [0, text.subarray(0, 8)],
        [8_000, text.subarray(8, 16)],
        [16_000, text.subarray(16, 24)],
        [24_000, text.subarray(24)],
      ],
      ends: true,
    }));
    const { call, settled } = start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled.at).toBe(20_000);
    expect(await call).toEqual(TIMEOUT);
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]?.init?.signal?.aborted).toBe(true);
  });

  it("an answer before 20 s leaves no timer behind", async () => {
    vi.useFakeTimers({ now: 0 });
    serve(() => answer(json(POLICY)));
    expect(await loadPolicy(config, URI)).toEqual({ policy: POLICY, problems: [] });
    expect(vi.getTimerCount()).toBe(0);
  });
});
