import { vi } from "vitest";
import type { AtlasFetch } from "../atlas.ts";
import type { CaseFileStorage } from "../binding.ts";
import type { CourtConfig } from "../config.ts";

// Test support only (no app code imports it): an Atlas whose answers a test scripts and that records every request,
// made-up tokens, and a second tab's view of one storage.

export const ATLAS_CONFIG: CourtConfig = { rpcUrls: {}, contracts: {}, atlasUrl: "atlas" };

/** A token as Atlas issues them, made up: header.<base64url of the payload's JSON>.signature (only the payload is
 * ever read). */
export function token(payload: unknown): string {
  const encoded = btoa(JSON.stringify(payload)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `header.${encoded}.signature`;
}

export type AtlasAnswer =
  | { readonly status?: number; readonly body: unknown }
  | { readonly status?: number; readonly text: string }
  /** fetch rejects. */
  | "network error"
  /** No answer until the request is aborted. */
  | "hang"
  /** A body that starts and never ends (until the request is aborted), with this status (default 200). */
  | { readonly status?: number; readonly endless: true };

export const data = (value: unknown): AtlasAnswer => ({ body: { data: value } });

export const refusal = (message: string, code?: string): AtlasAnswer => ({
  body: { errors: [code === undefined ? { message } : { message, extensions: { code } }] },
});

export interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly query: string;
  readonly variables: unknown;
  readonly signal: AbortSignal;
}

/** An answer, or a function of the request that gives one (and may change storage first, as another tab would). */
export type PlannedAnswer = AtlasAnswer | ((request: SentRequest) => AtlasAnswer);

/** The n-th request gets the n-th answer; an unplanned request fails as a network error. */
export function scriptedAtlas(answers: readonly PlannedAnswer[] = []) {
  const sent: SentRequest[] = [];
  const fetch = vi.fn<AtlasFetch>(async (url, init) => {
    const parsed = JSON.parse(init.body) as { query: string; variables: unknown };
    const request: SentRequest = {
      url,
      method: init.method,
      headers: { ...init.headers },
      body: init.body,
      query: parsed.query,
      variables: parsed.variables,
      signal: init.signal,
    };
    const planned = answers[sent.length];
    sent.push(request);
    if (planned === undefined) throw new TypeError("Failed to fetch");
    return respond(typeof planned === "function" ? planned(request) : planned, init.signal);
  });
  return { fetch, sent };
}

function respond(answer: AtlasAnswer, signal: AbortSignal): Promise<Response> {
  const aborted = () => new DOMException("The operation was aborted.", "AbortError");
  if (answer === "network error") return Promise.reject(new TypeError("Failed to fetch"));
  if (answer === "hang") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(aborted())));
  if ("endless" in answer) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":'));
        signal.addEventListener("abort", () => controller.error(aborted()));
      },
    });
    return Promise.resolve(new Response(body, { status: answer.status ?? 200 }));
  }
  const text = "text" in answer ? answer.text : JSON.stringify(answer.body);
  return Promise.resolve(new Response(text, { status: answer.status ?? 200 }));
}

/** Another tab's localStorage: the same items, its own object. */
export function secondTab(items: Map<string, string>): CaseFileStorage {
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
  };
}
