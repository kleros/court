import { vi } from "vitest";

// Stubs fetch for the case file service, the IPFS gateway and the display
// subgraph, and records every planned request. An unplanned URL is not in `seen` and rejects the mocked fetch, which
// fails the test only when the rejection goes unhandled or changes what the test asserts.

export type HttpAnswer =
  { readonly status?: number; readonly body: unknown; readonly text?: boolean } | "network error";

export interface HttpPlan {
  /** Service base URL and its answer to the n-th request (0-based). */
  readonly service?: { readonly url: string; readonly answer: (n: number) => HttpAnswer };
  /** Gateway answers by URL; a function gets the n-th request of that URL. */
  readonly files?: Readonly<Record<string, HttpAnswer | ((n: number) => HttpAnswer)>>;
  /** Display subgraph URL and the evidence rows it answers ("error": an answer without data). */
  readonly subgraph?: { readonly url: string; readonly rows: readonly unknown[] | "error" };
}

export function serveHttp(plan: HttpPlan) {
  const seen = { service: [] as string[], files: [] as string[], subgraph: 0 };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = String(input);
    if (init?.method === "POST") {
      if (url !== plan.subgraph?.url) throw new Error(`unexpected POST ${url}`);
      seen.subgraph++;
      const { rows } = plan.subgraph;
      if (rows === "error") return Response.json({ errors: [{ message: "evidenceGroup is null" }] });
      return Response.json({ data: { dispute: { evidenceGroup: { evidence: rows } } } });
    }
    if (plan.service !== undefined && url.startsWith(plan.service.url)) {
      const n = seen.service.length;
      seen.service.push(url);
      return respond(plan.service.answer(n));
    }
    const planned = plan.files?.[url];
    if (planned === undefined) throw new Error(`unexpected GET ${url}`);
    const n = seen.files.filter((seenUrl) => seenUrl === url).length;
    seen.files.push(url);
    return respond(typeof planned === "function" ? planned(n) : planned);
  });
  vi.stubGlobal("fetch", fetch);
  return seen;
}

function respond(answer: HttpAnswer): Response {
  if (answer === "network error") throw new TypeError("Failed to fetch");
  const status = answer.status ?? 200;
  if (status === 204) return new Response(null, { status });
  const body = answer.text === true ? String(answer.body) : JSON.stringify(answer.body);
  return new Response(body, { status });
}

/** A clock whose sleep moves time forward at once. */
export function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
}

/** An in-memory Web Storage stand-in that records every key it is asked for. */
export function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const reads: string[] = [];
  return {
    items,
    reads,
    getItem: (key: string) => {
      reads.push(key);
      return items.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}
