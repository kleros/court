// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchConfirmedFile, isFileTooLarge, MAX_FILE_BYTES } from "./ipfs.ts";

// fetchConfirmedFile's opt-in limits: `maxBytes` caps a successful body (a declared length over it refused before
// reading, the stream cancelled at it); a refused answer keeps the general MAX_FILE_BYTES cap; `signal` reaches fetch.
// Without them the GET is fetchFile's (ipfs.test.ts, ipfs-size.test.ts). Each body is judged valid: one GET per call.

const LIMIT = 65_536;

/** A lazy body of `total` bytes of "a" in 4 KiB chunks; `pulled` counts what the reader took. */
function lazy(total: number) {
  const chunk = new Uint8Array(4096).fill(0x61);
  const counter = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (counter.pulled >= total) return controller.close();
      const part = chunk.subarray(0, Math.min(chunk.length, total - counter.pulled));
      counter.pulled += part.length;
      controller.enqueue(part);
    },
  });
  return { body, counter };
}

function serve(response: () => Response) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** One GET with `options`, its body judged valid: the downloaded file. */
const fetchOne = (options: { maxBytes?: number; signal?: AbortSignal }) =>
  fetchConfirmedFile("u", options, (file) => ({ value: file, invalid: false }));

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the call resolved");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchConfirmedFile options", () => {
  it("maxBytes caps a 2xx body: the size error names that cap, is final, and the stream stops near it", async () => {
    const { body, counter } = lazy(MAX_FILE_BYTES);
    serve(() => new Response(body, { status: 200 }));
    const error = await rejection(fetchOne({ maxBytes: LIMIT }));
    expect(error.message).toBe(`File larger than ${LIMIT} bytes`);
    expect(isFileTooLarge(error)).toBe(true);
    expect(counter.pulled).toBeLessThanOrEqual(LIMIT + 4096 * 2);
  });

  it("maxBytes lets a 2xx body of exactly that many bytes through", async () => {
    serve(() => new Response(`"${"a".repeat(LIMIT - 2)}"`));
    expect((await fetchOne({ maxBytes: LIMIT })).data).toHaveLength(LIMIT - 2);
  });

  it("a 2xx answer declaring a length above maxBytes is refused before any byte is read", async () => {
    const { body, counter } = lazy(LIMIT + 1);
    serve(() => new Response(body, { status: 200, headers: { "Content-Length": String(LIMIT + 1) } }));
    const error = await rejection(fetchOne({ maxBytes: LIMIT }));
    expect(error.message).toBe(`File larger than ${LIMIT} bytes`);
    expect(isFileTooLarge(error)).toBe(true);
    expect(counter.pulled).toBeLessThanOrEqual(4096);
  });

  it("a refused answer keeps the general cap: a 404 body above maxBytes is a status error, not a size error", async () => {
    serve(() => new Response("x".repeat(LIMIT * 2), { status: 404 }));
    const error = await rejection(fetchOne({ maxBytes: LIMIT }));
    expect(error.message).toBe("Request failed with status code 404");
    expect(isFileTooLarge(error)).toBe(false);
  });

  it("passes the signal to fetch with axios's Accept header", async () => {
    const fetch = serve(() => Response.json({ ok: true }));
    const { signal } = new AbortController();
    await fetchOne({ maxBytes: LIMIT, signal });
    expect(fetch).toHaveBeenCalledWith("u", { headers: { Accept: "application/json, text/plain, */*" }, signal });
  });
});
