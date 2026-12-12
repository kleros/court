import { vi } from "vitest";

// A fetch stand-in for gateway files that answers with any status, headers and bytes, and records each request's init.
// A request's signal is watched from when the stand-in resumes after the plan resolves: then a "never" request and a
// streamed body end when it aborts, as fetch does; an abort before that is missed. A supplied Response is returned as
// it is, its body not tied to the signal.

/**
 * One answer: a Response (made fresh per request by the plan), a failed request, a request that never answers, or a
 * 200 whose body sends each chunk `at` ms after the answer (on the timers, so fake timers move it) and then ends, or,
 * with `ends` false, stays open.
 */
export type GatewayAnswer =
  | Response
  | "network error"
  | "never"
  | {
      readonly chunks: readonly (readonly [at: number, bytes: Uint8Array])[];
      readonly ends: boolean;
    };

interface GatewayRequest {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/**
 * Stubs the global fetch. `plan(url, n)` answers the n-th request (from 0) of that URL, at once or when its promise
 * settles; a plan that throws fails the request as fetch would. `requests` lists every request in order.
 */
export function stubGateway(plan: (url: string, n: number) => GatewayAnswer | Promise<GatewayAnswer>) {
  const requests: GatewayRequest[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = String(input);
    const n = requests.filter((request) => request.url === url).length;
    requests.push({ url, init });
    const answer = await plan(url, n);
    const signal = init?.signal ?? undefined;
    if (answer === "network error") throw new TypeError("Failed to fetch");
    if (answer === "never") return never(signal);
    if (answer instanceof Response) return answer;
    return new Response(streamed(answer.chunks, answer.ends, signal));
  });
  vi.stubGlobal("fetch", fetch);
  return { requests };
}

/** A request that settles only when its signal aborts, then rejects as fetch does. */
function never(signal: AbortSignal | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), {
      once: true,
    });
  });
}

/** A body that sends each chunk at its time and then ends (or not); the signal's abort errors it as fetch does. */
function streamed(
  chunks: readonly (readonly [at: number, bytes: Uint8Array])[],
  ends: boolean,
  signal: AbortSignal | undefined,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const timers = chunks.map(([at, bytes], i) =>
        setTimeout(() => {
          controller.enqueue(bytes);
          if (ends && i === chunks.length - 1) controller.close();
        }, at),
      );
      signal?.addEventListener(
        "abort",
        () => {
          for (const timer of timers) clearTimeout(timer);
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        },
        { once: true },
      );
    },
  });
}

/** A lazy body of `total` bytes of "a" in chunks of up to 4 KiB; `pulled` counts the bytes the stream has enqueued. */
export function lazyBody(total: number) {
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

/** The error `promise` rejects with; throws when it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the call resolved");
}

/** UTF-8 bytes of a text. */
export const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** UTF-16LE bytes of a text. */
export const utf16le = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array([...text].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8]));

/**
 * A 200 answer of `body`, with `headers`; `declared` sets Content-Length to that many bytes whatever the body holds
 * (a cut body declares the full length).
 */
export function answer(
  body: string | Uint8Array<ArrayBuffer>,
  {
    status = 200,
    headers = {},
    declared,
  }: { status?: number; headers?: Record<string, string>; declared?: number } = {},
): Response {
  return new Response(body, {
    status,
    headers: declared === undefined ? headers : { ...headers, "Content-Length": String(declared) },
  });
}

/** A session clock on the timers, so fake timers move it: `sleep` waits on setTimeout, `now` reads Date.now. */
export function timerClock() {
  return {
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
}
