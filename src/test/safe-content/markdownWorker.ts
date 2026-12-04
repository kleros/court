import { vi } from "vitest";
import type { FormatRequest } from "../../safe-content/formatProtocol.ts";
import { formatMarkdown } from "../../safe-content/markdownParse.ts";

// Test support only: jsdom has no workers, so this stands in for `Worker`. Each double formats with the worker's own
// code (markdownParse.ts) on a later turn of the event loop and copies the answer as postMessage does. A test can set
// how the next text sent to a worker is answered, and see every double made.

/**
 * How a text is answered: formatted, formatted after LATE_MS, never, as a failure, or with a tree the page cannot
 * prepare or draw.
 */
type Answer = "formatted" | "late" | "never" | "failed" | "tree without properties" | "tree without children";

/** How long a `late` answer takes: past the page's wait for formatting (SafeMarkdown's PLAIN_AFTER_MS). */
export const LATE_MS = 1_000;

const doubles: MarkdownWorkerDouble[] = [];
const nextAnswers: Answer[] = [];

export class MarkdownWorkerDouble {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  readonly url: string;
  readonly options: WorkerOptions | undefined;
  readonly texts: string[] = [];
  terminated = false;

  constructor(url: URL | string, options?: WorkerOptions) {
    this.url = String(url);
    this.options = options;
    doubles.push(this);
  }

  postMessage({ id, text }: FormatRequest): void {
    this.texts.push(text);
    const answer = nextAnswers.shift() ?? "formatted";
    if (answer === "never") return;
    setTimeout(
      () => {
        if (this.terminated) return;
        const data =
          answer === "failed"
            ? { id, failed: true }
            : answer === "tree without properties"
              ? { id, tree: { type: "root", children: [{ type: "element", tagName: "p", children: [] }] } }
              : answer === "tree without children"
                ? { id, tree: { type: "root", children: [{ type: "element", tagName: "p", properties: {} }] } }
                : structuredClone(formatMarkdown(id, text));
        this.onmessage?.(new MessageEvent("message", { data }));
      },
      answer === "late" ? LATE_MS : 0,
    );
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** Puts the double in place of `Worker` (vi.unstubAllGlobals takes it out). */
export function installMarkdownWorker(): void {
  vi.stubGlobal("Worker", MarkdownWorkerDouble);
}

/** The next text sent to a worker is answered so; later ones are formatted. */
export function nextMarkdownAnswer(answer: Exclude<Answer, "formatted">): void {
  nextAnswers.push(answer);
}

/** Every double made so far, oldest first. */
export function markdownWorkers(): readonly MarkdownWorkerDouble[] {
  return doubles;
}
