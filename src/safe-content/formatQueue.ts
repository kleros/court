import type { Root } from "hast";
import type { FormatAnswer, FormatRequest } from "./formatProtocol.ts";

/**
 * How long one text may run in the worker before the worker counts as stuck, is stopped and a new one starts for the
 * next text (that text then stays unformatted). The slowest crafted text known (64 KB of emphasis marks, parsing time
 * growing with the square of its length) took 9 s in Node 22 in one measurement and 25.5 s in another, so 30 s stays
 * above both; real policies format in milliseconds.
 */
export const FORMAT_TIMEOUT_MS = 30_000;

/**
 * Formats texts in a worker, one at a time, in the order asked. Every text is sent to the worker as soon as it is asked,
 * so a text does not wait for the page to take the answer before it (the page may be busy for tens of milliseconds).
 */
export interface FormatQueue {
  /**
   * Queues `text`. `done` gets its tree, or undefined when the text could not be formatted (the worker failed, would not
   * start, or ran past FORMAT_TIMEOUT_MS on it); callbacks come in the order the texts were asked. Returns the cancel:
   * after it `done` is never called. The worker is stopped when it is on the cancelled text, or would go on to it, and
   * the live texts go to a new one; cancelling another text changes nothing for the texts before it.
   */
  format(text: string, done: (tree: Root | undefined) => void): () => void;
  /** Starts the worker now when there is none, so the first text does not wait for the worker's file to load. */
  prepare(): void;
}

interface Job {
  readonly id: number;
  readonly text: string;
  readonly done: (tree: Root | undefined) => void;
  cancelled: boolean;
}

/**
 * A queue over workers that `start` makes, one at a time: a worker is made by `prepare` or for the first text, and after
 * each stop for the live texts. A worker answers in the order it was sent texts, so the first text sent and not answered
 * is the one it is formatting; FORMAT_TIMEOUT_MS runs for that text from when the text before it was answered or dropped
 * (or from when its worker started).
 */
export function createFormatQueue(start: () => Worker): FormatQueue {
  /**
   * Texts asked and not called back yet, in the order asked. With a worker, all were sent to it and the first is never
   * cancelled; without one, none was sent.
   */
  let jobs: Job[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let worker: Worker | undefined;
  let nextId = 1;

  /** Starts the time of the text the worker is now on, if any. */
  const timeFirst = () => {
    clearTimeout(timer);
    timer = jobs.length === 0 ? undefined : setTimeout(drop, FORMAT_TIMEOUT_MS);
  };

  /**
   * Stops the worker. Its live texts go to a new worker with the next text asked, or after the code running now: the
   * views of one page unmount in one go, so a burst of cancels stops one worker and sends each live text once.
   */
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    worker?.terminate();
    worker = undefined;
    queueMicrotask(resume);
  };

  /** Without a worker, sends the live texts to a new one, if any is left. */
  const resume = () => {
    if (worker === undefined && jobs.some((job) => !job.cancelled)) open();
  };

  /** The worker failed on its first text or ran past the timeout: that text gets undefined, the others a new worker. */
  const drop = () => {
    const first = jobs.shift();
    stop();
    first?.done(undefined);
    // The others go to the new worker at once; the stop's own resume still sends them when this callback throws.
    resume();
  };

  /**
   * Starts a worker and sends it the live texts; when it cannot start, each gets undefined in order. A callback may ask a
   * text, which starts a worker for the texts still waiting, or cancel one, which is then never called.
   */
  const open = () => {
    jobs = jobs.filter((job) => !job.cancelled);
    let started: Worker;
    try {
      started = start();
    } catch {
      while (worker === undefined) {
        const job = jobs.shift();
        if (job === undefined) return;
        if (!job.cancelled) job.done(undefined);
      }
      return;
    }
    // A stopped worker's late events are dropped: its texts went to the next worker or were answered.
    const failed = () => {
      if (worker === started) drop();
    };
    started.onmessage = (event: MessageEvent<FormatAnswer>) => {
      const first = jobs[0];
      if (worker !== started || first === undefined || event.data.id !== first.id) return;
      jobs.shift();
      if (jobs[0]?.cancelled === true) stop();
      else timeFirst();
      first.done("tree" in event.data ? event.data.tree : undefined);
    };
    started.onerror = failed;
    started.onmessageerror = failed;
    worker = started;
    for (const job of jobs) send(started, job);
    timeFirst();
  };

  const send = (target: Worker, job: Job) => {
    const request: FormatRequest = { id: job.id, text: job.text };
    target.postMessage(request);
  };

  return {
    prepare() {
      if (worker === undefined) open();
    },
    format(text, done) {
      const job: Job = { id: nextId++, text, done, cancelled: false };
      jobs.push(job);
      if (worker === undefined) open();
      else {
        send(worker, job);
        if (jobs.length === 1) timeFirst();
      }
      return () => {
        job.cancelled = true;
        if (worker !== undefined && jobs[0] === job) stop();
      };
    },
  };
}

let shared: FormatQueue | undefined;

/** The document's one queue, over the module worker built from markdown.worker.ts (a same-origin file). */
export function sharedFormatQueue(): FormatQueue {
  shared ??= createFormatQueue(() => new Worker(new URL("./markdown.worker.ts", import.meta.url), { type: "module" }));
  return shared;
}
