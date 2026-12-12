import type { Root } from "hast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormatAnswer, FormatRequest } from "./formatProtocol.ts";
import { createFormatQueue, FORMAT_TIMEOUT_MS } from "./formatQueue.ts";

/** A worker that answers only when the test says so. */
class HeldWorker {
  onmessage: ((event: MessageEvent<FormatAnswer>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  readonly requests: FormatRequest[] = [];
  terminated = false;
  postMessage(request: FormatRequest) {
    this.requests.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  answer(index = 0, failed = false) {
    const request = this.requests[index];
    if (request === undefined) throw new Error("no such request");
    const tree: Root = { type: "root", children: [{ type: "text", value: request.text }] };
    this.onmessage?.(
      new MessageEvent("message", { data: failed ? { id: request.id, failed: true } : { id: request.id, tree } }),
    );
  }
}

let workers: HeldWorker[];
const start = () => {
  const worker = new HeldWorker();
  workers.push(worker);
  return worker as unknown as Worker;
};
const text = (tree: Root | undefined) => (tree?.children[0] as { value?: string } | undefined)?.value;
/** Every text sent to any worker, in the order sent. */
const posted = () => workers.flatMap((worker) => worker.requests.map((request) => request.text));
/** A queue whose first worker starts and whose later ones do not. */
const firstWorkerOnly = () => {
  let started = 0;
  return createFormatQueue(() => {
    started += 1;
    if (started > 1) throw new DOMException("refused", "SecurityError");
    return start();
  });
};
/** Lets the queue end a burst of cancels: the cancelled worker's live texts go to a new one in a microtask. */
const burstEnd = () => Promise.resolve();

beforeEach(() => {
  workers = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the format queue", () => {
  it("sends every text to one worker as it is asked, and calls back in the order asked", () => {
    const queue = createFormatQueue(start);
    const done = vi.fn<(tree: Root | undefined) => void>();
    queue.format("first", (tree) => done(tree));
    queue.format("second", (tree) => done(tree));
    expect(workers).toHaveLength(1);
    expect(workers[0]?.requests.map((request) => request.text)).toEqual(["first", "second"]);
    workers[0]?.answer(0);
    workers[0]?.answer(1);
    expect(done.mock.calls.map(([tree]) => text(tree))).toEqual(["first", "second"]);
  });

  it("sends 20 texts asked at once to one worker at once, and calls each back once with its own tree", () => {
    const queue = createFormatQueue(start);
    const texts = Array.from({ length: 20 }, (_, index) => `text ${String(index)}`);
    const done = texts.map(() => vi.fn<(tree: Root | undefined) => void>());
    texts.forEach((value, index) => queue.format(value, done[index] as (tree: Root | undefined) => void));
    expect(workers).toHaveLength(1);
    expect(workers[0]?.requests.map((request) => request.text)).toEqual(texts);
    texts.forEach((_, index) => workers[0]?.answer(index));
    expect(done.map((callback) => callback.mock.calls.map(([tree]) => text(tree)))).toEqual(
      texts.map((value) => [value]),
    );
  });

  it("starts the worker before any text when asked to, once, and sends the first text to it", () => {
    const queue = createFormatQueue(start);
    queue.prepare();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.requests).toEqual([]);
    queue.prepare();
    expect(workers).toHaveLength(1);
    queue.format("text", vi.fn());
    expect(workers).toHaveLength(1);
    expect(workers[0]?.requests.map((request) => request.text)).toEqual(["text"]);
  });

  it("gives each text the whole timeout from when the text before it is answered", () => {
    const queue = createFormatQueue(start);
    const second = vi.fn();
    const third = vi.fn<(tree: Root | undefined) => void>();
    queue.format("first", vi.fn());
    queue.format("second", second);
    queue.format("third", third);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS - 1);
    workers[0]?.answer(0);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS - 1);
    expect(second).not.toHaveBeenCalled();
    expect(workers[0]?.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(second).toHaveBeenCalledWith(undefined);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["third"]);
    workers[1]?.answer(0);
    expect(text(third.mock.calls[0]?.[0])).toBe("third");
  });

  it("answers undefined for a text the worker could not format", () => {
    const queue = createFormatQueue(start);
    const done = vi.fn();
    queue.format("broken", done);
    workers[0]?.answer(0, true);
    expect(done).toHaveBeenCalledWith(undefined);
  });

  it("stops a worker that never answers, starts a new one, and formats the next text there", () => {
    const queue = createFormatQueue(start);
    const stuck = vi.fn();
    const next = vi.fn<(tree: Root | undefined) => void>();
    queue.format("stuck", stuck);
    queue.format("next", next);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS - 1);
    expect(stuck).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stuck).toHaveBeenCalledWith(undefined);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    workers[1]?.answer(0);
    expect(text(next.mock.calls[0]?.[0])).toBe("next");
  });

  it("drops a late answer from a stopped worker", () => {
    const queue = createFormatQueue(start);
    const done = vi.fn();
    queue.format("slow", done);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS);
    workers[0]?.answer(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(undefined);
  });

  it("gives a text only the answer with its id, never a repeated answer for an earlier text or one with an unknown id", () => {
    const queue = createFormatQueue(start);
    const second = vi.fn<(tree: Root | undefined) => void>();
    queue.format("first", vi.fn());
    queue.format("second", second);
    workers[0]?.answer(0);
    // The same worker answers again for the text already answered, then with an id no text has.
    workers[0]?.answer(0);
    workers[0]?.onmessage?.(new MessageEvent("message", { data: { id: 999, failed: true } }));
    expect(second).not.toHaveBeenCalled();
    expect(workers[0]?.terminated).toBe(false);
    workers[0]?.answer(1);
    expect(second.mock.calls.map(([tree]) => text(tree))).toEqual(["second"]);
  });

  it("never calls back a cancelled text; cancelling the one the worker is on stops it and the live ones go to a new one", async () => {
    const queue = createFormatQueue(start);
    const running = vi.fn();
    const waiting = vi.fn();
    const after = vi.fn<(tree: Root | undefined) => void>();
    const cancelRunning = queue.format("running", running);
    const cancelWaiting = queue.format("waiting", waiting);
    queue.format("after", after);
    cancelWaiting();
    expect(workers[0]?.terminated).toBe(false);
    cancelRunning();
    expect(workers[0]?.terminated).toBe(true);
    await burstEnd();
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["after"]);
    workers[0]?.answer(0);
    workers[0]?.answer(1);
    workers[1]?.answer(0);
    expect(running).not.toHaveBeenCalled();
    expect(waiting).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    expect(text(after.mock.calls[0]?.[0])).toBe("after");
  });

  it("gives a text sent again after a cancel only its own answer, never one for a cancelled text", async () => {
    const queue = createFormatQueue(start);
    const kept = vi.fn<(tree: Root | undefined) => void>();
    const cancel = queue.format("cancelled", vi.fn());
    queue.format("kept", kept);
    cancel();
    // The stopped worker's answers, for either text, land nowhere.
    workers[0]?.answer(0);
    workers[0]?.answer(1);
    expect(kept).not.toHaveBeenCalled();
    await burstEnd();
    workers[1]?.answer(0);
    expect(kept.mock.calls.map(([tree]) => text(tree))).toEqual(["kept"]);
  });

  it("leaves the worker alone when an answered text is cancelled", () => {
    const queue = createFormatQueue(start);
    const cancel = queue.format("answered", vi.fn());
    queue.format("next", vi.fn());
    workers[0]?.answer(0);
    cancel();
    expect(workers[0]?.terminated).toBe(false);
    expect(workers).toHaveLength(1);
  });

  it("answers undefined for the text a crashed worker was on and sends the others to a new one at once", () => {
    const queue = createFormatQueue(start);
    const crashed = vi.fn();
    const second = vi.fn<(tree: Root | undefined) => void>();
    const third = vi.fn<(tree: Root | undefined) => void>();
    queue.format("crashed", crashed);
    queue.format("second", second);
    queue.format("third", third);
    workers[0]?.onerror?.(new Event("error"));
    expect(crashed).toHaveBeenCalledWith(undefined);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["second", "third"]);
    workers[0]?.answer(1);
    expect(second).not.toHaveBeenCalled();
    workers[1]?.answer(0);
    workers[1]?.answer(1);
    expect(text(second.mock.calls[0]?.[0])).toBe("second");
    expect(text(third.mock.calls[0]?.[0])).toBe("third");
  });

  it("answers undefined for every text when the worker fails to start or errors, and goes on", () => {
    let refuse = true;
    const queue = createFormatQueue(() => {
      if (refuse) throw new DOMException("refused", "SecurityError");
      return start();
    });
    const refused = vi.fn();
    queue.format("refused", refused);
    expect(refused).toHaveBeenCalledWith(undefined);
    refuse = false;
    const errored = vi.fn();
    const later = vi.fn();
    queue.format("errored", errored);
    queue.format("later", later);
    workers[0]?.onerror?.(new Event("error"));
    expect(errored).toHaveBeenCalledWith(undefined);
    expect(workers[0]?.terminated).toBe(true);
    workers[1]?.answer(0);
    expect(later).toHaveBeenCalledTimes(1);
  });
});

describe("the format queue's cancels and failures", () => {
  it("keeps the worker and the timeout of the text it is on when a later text is cancelled", () => {
    const queue = createFormatQueue(start);
    const second = vi.fn();
    const third = vi.fn();
    queue.format("first", vi.fn());
    queue.format("second", second);
    const cancelThird = queue.format("third", third);
    workers[0]?.answer(0);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS - 1);
    cancelThird();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(second).toHaveBeenCalledWith(undefined);
    expect(workers[0]?.terminated).toBe(true);
    expect(workers).toHaveLength(1);
    expect(third).not.toHaveBeenCalled();
  });

  it("gives the text a cancel makes first the whole timeout from the new worker", async () => {
    const queue = createFormatQueue(start);
    const second = vi.fn();
    const cancelFirst = queue.format("first", vi.fn());
    queue.format("second", second);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS / 2);
    cancelFirst();
    await burstEnd();
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["second"]);
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS - 1);
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(second).toHaveBeenCalledWith(undefined);
  });

  it("stops the worker when the next text it would format was cancelled, and sends the live texts to a new one", async () => {
    const queue = createFormatQueue(start);
    const first = vi.fn<(tree: Root | undefined) => void>();
    const cancelled = vi.fn();
    const last = vi.fn<(tree: Root | undefined) => void>();
    queue.format("first", first);
    const cancel = queue.format("cancelled", cancelled);
    queue.format("last", last);
    cancel();
    expect(workers[0]?.terminated).toBe(false);
    workers[0]?.answer(0);
    expect(text(first.mock.calls[0]?.[0])).toBe("first");
    expect(workers[0]?.terminated).toBe(true);
    await burstEnd();
    expect(workers).toHaveLength(2);
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["last"]);
    workers[0]?.answer(1);
    workers[1]?.answer(0);
    expect(cancelled).not.toHaveBeenCalled();
    expect(last.mock.calls.map(([tree]) => text(tree))).toEqual(["last"]);
  });

  for (const order of ["in the order asked", "in reverse"] as const) {
    const inOrder = <T>(items: T[]) => (order === "in reverse" ? [...items].reverse() : items);

    it(`stops one worker and posts nothing more when 20 waiting texts are cancelled ${order}`, async () => {
      const queue = createFormatQueue(start);
      const done = vi.fn();
      const cancels = Array.from({ length: 20 }, (_, index) => queue.format(`text ${String(index)}`, done));
      inOrder(cancels).forEach((cancel) => {
        cancel();
      });
      await burstEnd();
      expect(workers).toHaveLength(1);
      expect(workers[0]?.terminated).toBe(true);
      expect(posted()).toHaveLength(20);
      vi.advanceTimersByTime(FORMAT_TIMEOUT_MS);
      expect(done).not.toHaveBeenCalled();
    });

    it(`restarts once and posts each live text once when half of 16 waiting texts are cancelled ${order}`, async () => {
      const queue = createFormatQueue(start);
      const texts = Array.from({ length: 16 }, (_, index) => `text ${String(index)}`);
      const done = vi.fn<(value: string | undefined) => void>();
      const cancels = texts.map((value) => queue.format(value, (tree) => done(text(tree))));
      inOrder(cancels.filter((_, index) => index % 2 === 0)).forEach((cancel) => {
        cancel();
      });
      await burstEnd();
      const live = texts.filter((_, index) => index % 2 === 1);
      expect(workers).toHaveLength(2);
      expect(workers[1]?.requests.map((request) => request.text)).toEqual(live);
      expect(posted()).toHaveLength(16 + 8);
      live.forEach((_, index) => workers[1]?.answer(index));
      expect(done.mock.calls.map(([value]) => value)).toEqual(live);
    });
  }

  it("posts each text at most twice when 20 views mount, unmount and mount again, then unmount, as under StrictMode", async () => {
    const queue = createFormatQueue(start);
    const texts = Array.from({ length: 20 }, (_, index) => `text ${String(index)}`);
    const done = vi.fn();
    const mount = () => texts.map((value) => queue.format(value, done));
    const unmount = (cancels: (() => void)[]) => {
      cancels.forEach((cancel) => {
        cancel();
      });
    };
    unmount(mount());
    const second = mount();
    await burstEnd();
    unmount(second);
    await burstEnd();
    expect(posted()).toHaveLength(40);
    expect(workers).toHaveLength(2);
    expect(workers.every((worker) => worker.terminated)).toBe(true);
    expect(done).not.toHaveBeenCalled();
  });

  it("never calls back a text cancelled from another text's callback after a crash, when no new worker starts", () => {
    const queue = firstWorkerOnly();
    const calls: string[] = [];
    let cancelThird = () => {};
    queue.format("first", () => calls.push("first"));
    queue.format("second", () => {
      calls.push("second");
      cancelThird();
    });
    cancelThird = queue.format("third", () => calls.push("third"));
    workers[0]?.onerror?.(new Event("error"));
    expect(calls).toEqual(["first", "second"]);
  });

  it("never calls back a text cancelled from the callback of a text that timed out, and restarts once", () => {
    const queue = createFormatQueue(start);
    const second = vi.fn();
    let cancelSecond = () => {};
    queue.format("first", () => {
      cancelSecond();
    });
    cancelSecond = queue.format("second", second);
    queue.format("third", vi.fn());
    vi.advanceTimersByTime(FORMAT_TIMEOUT_MS);
    expect(workers).toHaveLength(2);
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["third"]);
    workers[0]?.answer(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("never calls back a text cancelled from the callback of the text before it, and restarts once", async () => {
    const queue = createFormatQueue(start);
    const second = vi.fn();
    let cancelSecond = () => {};
    queue.format("first", () => {
      cancelSecond();
    });
    cancelSecond = queue.format("second", second);
    queue.format("third", vi.fn());
    workers[0]?.answer(0);
    await burstEnd();
    expect(workers).toHaveLength(2);
    expect(workers[1]?.requests.map((request) => request.text)).toEqual(["third"]);
    workers[0]?.answer(1);
    expect(second).not.toHaveBeenCalled();
  });

  for (const [name, fail] of [
    ["crashes", () => workers[0]?.onerror?.(new Event("error"))],
    ["runs past the timeout", () => vi.advanceTimersByTime(FORMAT_TIMEOUT_MS)],
  ] as const)
    it(`calls back in the order asked when the worker ${name} and no new one starts`, () => {
      const queue = firstWorkerOnly();
      const calls: [string, Root | undefined][] = [];
      for (const value of ["first", "second", "third"]) queue.format(value, (tree) => calls.push([value, tree]));
      fail();
      expect(calls).toEqual([
        ["first", undefined],
        ["second", undefined],
        ["third", undefined],
      ]);
    });

  it("calls back a text asked from a fallback after the texts asked before it, when no new worker starts", () => {
    const queue = firstWorkerOnly();
    const calls: string[] = [];
    queue.format("first", () => {
      calls.push("first");
      queue.format("asked in the callback", () => calls.push("asked in the callback"));
    });
    queue.format("second", () => calls.push("second"));
    workers[0]?.onerror?.(new Event("error"));
    expect(calls).toEqual(["first", "second", "asked in the callback"]);
  });
});
