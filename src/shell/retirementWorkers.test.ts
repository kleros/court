// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

/** The two files the browser fetches when it checks Court's old workers for an update. */
const FILES = {
  "service-worker.js": readFileSync(fileURLToPath(new URL("../../public/service-worker.js", import.meta.url)), "utf8"),
  "sw.js": readFileSync(fileURLToPath(new URL("../../public/sw.js", import.meta.url)), "utf8"),
};

interface FakeClient {
  readonly url: string;
  readonly navigate: ReturnType<typeof vi.fn>;
}

/**
 * A worker global as a browser gives it, with nothing else in reach: no fetch, no import, no network. `fail` makes
 * those of its calls reject.
 */
function workerGlobal(fail: ReadonlySet<"skipWaiting" | "unregister" | "matchAll" | "navigate"> = new Set()) {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const calls: string[] = [];
  const answer = (name: "skipWaiting" | "unregister" | "matchAll" | "navigate", value: unknown) => {
    calls.push(name);
    return fail.has(name) ? Promise.reject(new Error(`${name} failed`)) : Promise.resolve(value);
  };
  const clients: FakeClient[] = ["https://court.invalid/1/courts", "https://court.invalid/100/cases/5"].map((url) => ({
    url,
    navigate: vi.fn((to: string) => answer("navigate", { url: to })),
  }));
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    skipWaiting: () => answer("skipWaiting", undefined),
    registration: { unregister: () => answer("unregister", true) },
    clients: {
      matchAll: (options: unknown) => {
        calls.push(`matchAll ${JSON.stringify(options)}`);
        return fail.has("matchAll") ? Promise.reject(new Error("matchAll failed")) : Promise.resolve(clients);
      },
    },
  };
  const network = { fetch: vi.fn(), importScripts: vi.fn(), XMLHttpRequest: vi.fn() };
  const context = createContext({ self, ...network });
  /** Fires an event at the worker and resolves once every promise it handed waitUntil settled. */
  const fire = async (type: string) => {
    const waits: Promise<unknown>[] = [];
    for (const listener of listeners.get(type) ?? [])
      listener({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await Promise.all(waits);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { context, listeners, calls, clients, network, fire };
}

describe.each(Object.entries(FILES))("public/%s", (_file, code) => {
  it("is a classic script that imports and requests nothing, installed and activated", async () => {
    const worker = workerGlobal();
    // An import or export statement is a syntax error in a classic script.
    expect(() => runInContext(code, worker.context)).not.toThrow();
    await worker.fire("install");
    await worker.fire("activate");
    expect(worker.network.fetch).not.toHaveBeenCalled();
    expect(worker.network.importScripts).not.toHaveBeenCalled();
    expect(worker.network.XMLHttpRequest).not.toHaveBeenCalled();
  });

  it("has no fetch handler, so it never answers a request", () => {
    const worker = workerGlobal();
    runInContext(code, worker.context);
    expect([...worker.listeners.keys()].sort()).toEqual(["activate", "install"]);
  });

  it("takes over at once when installed", async () => {
    const worker = workerGlobal();
    runInContext(code, worker.context);
    await worker.fire("install");
    expect(worker.calls).toEqual(["skipWaiting"]);
  });

  it("removes its registration when it activates", async () => {
    const worker = workerGlobal();
    runInContext(code, worker.context);
    await worker.fire("activate");
    expect(worker.calls[0]).toBe("unregister");
  });

  // One failure at a time, so each step after a call that succeeds is reached and its own failure is the one tested.
  for (const failing of ["skipWaiting", "unregister", "matchAll", "navigate"] as const) {
    it(`swallows a failed ${failing}`, async () => {
      const worker = workerGlobal(new Set([failing]));
      runInContext(code, worker.context);
      await expect(worker.fire("install")).resolves.toBeUndefined();
      await expect(worker.fire("activate")).resolves.toBeUndefined();
    });
  }
});

describe("public/service-worker.js, the cached app's old worker", () => {
  it("then loads each page it controls again at its own address, so the page shows the current app", async () => {
    const worker = workerGlobal();
    runInContext(FILES["service-worker.js"], worker.context);
    await worker.fire("activate");
    expect(worker.calls).toEqual(["unregister", 'matchAll {"type":"window"}', "navigate", "navigate"]);
    for (const client of worker.clients) expect(client.navigate).toHaveBeenCalledWith(client.url);
  });

  it("still loads the other pages again when one of them refuses", async () => {
    const worker = workerGlobal();
    worker.clients[0]?.navigate.mockImplementationOnce(() => Promise.reject(new Error("navigate failed")));
    runInContext(FILES["service-worker.js"], worker.context);
    await worker.fire("activate");
    expect(worker.clients[1]?.navigate).toHaveBeenCalledWith(worker.clients[1]?.url);
  });
});

describe("public/sw.js, the empty old worker", () => {
  it("loads no page again: its pages already show the current app", async () => {
    const worker = workerGlobal();
    runInContext(FILES["sw.js"], worker.context);
    await worker.fire("activate");
    expect(worker.calls).toEqual(["unregister"]);
    for (const client of worker.clients) expect(client.navigate).not.toHaveBeenCalled();
  });
});
