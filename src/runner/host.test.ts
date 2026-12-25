import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { ScriptRunResult } from "../core/index.ts";
import { newestRunnerFrame, runnerFrames } from "../test/runner/runnerFrame.ts";
import { runScript } from "./index.ts";

const RUN = {
  text: "let First;",
  parameters: {
    disputeID: "7",
    arbitrableContractAddress: "0x00000000000000000000000000000000000Ab1e0",
    arbitratorChainID: 1,
    arbitrableChainID: "100",
    arbitratorJsonRpcUrl: "https://rpc-1.invalid",
    arbitrableJsonRpcUrl: null,
  },
  guardJson: true,
} as const;

const FAILED = { ok: false, duplicateKeys: false };

/** Starts a run: its frame, and its result once it has one. */
function start(text: string = RUN.text) {
  const controller = new AbortController();
  const outcome: { result?: ScriptRunResult } = {};
  const run = runScript({ ...RUN, text, signal: controller.signal });
  run.then((result) => {
    outcome.result = result;
  });
  return { ...newestRunnerFrame(), run, outcome, controller };
}

/** Calls `look` as soon as a run has appended its frame, before the run does anything else. */
function onAppend(look: () => void) {
  const append = document.body.append.bind(document.body);
  vi.spyOn(document.body, "append").mockImplementation((frame) => {
    append(frame);
    look();
  });
}

let listen: MockInstance<typeof window.addEventListener>;

beforeEach(() => {
  listen = vi.spyOn(window, "addEventListener");
});

afterEach(() => {
  // Answers come through a run's own port alone, in every case here: any frame can post to the window.
  expect(listen.mock.calls.map(([type]) => type)).not.toContain("message");
  expect(window.onmessage).toBeNull();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the runner frame", () => {
  it("is appended hidden, sandboxed before it has an address, with scripts as its one permission", () => {
    const appended: string[] = [];
    onAppend(() => appended.push(...runnerFrames().map((frame) => frame.outerHTML)));
    start();
    // Attributes stand in the order they were set.
    expect(appended).toEqual([
      '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" hidden="" src="/__runner/index.html"></iframe>',
    ]);
  });

  it("gets the run once, on its first load, with one port", () => {
    // Watched from the append on, so that a message before the load counts.
    onAppend(newestRunnerFrame);
    const { posts, load } = start();
    expect(posts).not.toHaveBeenCalled();
    load();
    expect(posts).toHaveBeenCalledExactlyOnceWith({ type: "run", ...RUN }, "*", [expect.any(MessagePort)]);
    load();
    expect(posts).toHaveBeenCalledOnce();
  });
});

describe("an answer", () => {
  it("settles the run with the value and the flag, closes the port and removes the frame", async () => {
    const { receiveRun, frame, run } = start();
    const { port } = receiveRun();
    const closed = vi.fn();
    port.addEventListener("close", closed);
    port.postMessage({ type: "accepted" });
    port.postMessage({ type: "done", ok: true, value: { title: "A" }, duplicateKeys: true });
    expect(await run).toEqual({ ok: true, value: { title: "A" }, duplicateKeys: true });
    expect(frame.isConnected).toBe(false);
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it("counts once: a later one changes nothing", async () => {
    const { receiveRun, frame, run } = start();
    const cleanup = vi.spyOn(frame, "remove");
    const { port } = receiveRun();
    port.postMessage({ type: "done", ok: true, value: 1, duplicateKeys: false });
    port.postMessage({ type: "done", ok: true, value: 2, duplicateKeys: false });
    expect(await run).toEqual({ ok: true, value: 1, duplicateKeys: false });
    // The later one is already on its way when the port closes.
    await new Promise((resolve) => setTimeout(resolve));
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("of a failed run keeps its flag", async () => {
    const { receiveRun, frame, run } = start();
    receiveRun().port.postMessage({ type: "done", ok: false, duplicateKeys: true });
    expect(await run).toEqual({ ok: false, duplicateKeys: true });
    expect(frame.isConnected).toBe(false);
  });

  for (const [name, reply] of [
    ["null", null],
    ["a text", "done"],
    ["an unknown type", { type: "finished", ok: true, value: 1, duplicateKeys: false }],
    ["an ok that is no boolean", { type: "done", ok: "yes", value: 1, duplicateKeys: false }],
    ["no flag", { type: "done", ok: true, value: 1 }],
    ["a flag that is no boolean", { type: "done", ok: false, duplicateKeys: "yes" }],
  ] as const) {
    it(`of the wrong form fails the run: ${name}`, async () => {
      const { receiveRun, frame, run } = start();
      receiveRun().port.postMessage(reply);
      expect(await run).toEqual(FAILED);
      expect(frame.isConnected).toBe(false);
    });
  }

  it("the browser cannot read fails the run", async () => {
    const channels: MessageChannel[] = [];
    vi.stubGlobal(
      "MessageChannel",
      class extends MessageChannel {
        constructor() {
          super();
          channels.push(this);
        }
      },
    );
    const { load, run } = start();
    vi.unstubAllGlobals();
    load();
    channels[0]?.port1.onmessageerror?.(new MessageEvent("messageerror"));
    expect(await run).toEqual(FAILED);
    expect(channels[0]?.port1.onmessageerror).toBeNull();
  });

  it("goes to its own run when two run at once", async () => {
    const first = start();
    const firstPage = first.receiveRun();
    const second = start("second");
    const secondPage = second.receiveRun();
    expect(runnerFrames()).toHaveLength(2);
    expect([firstPage.message.text, secondPage.message.text]).toEqual([RUN.text, "second"]);
    secondPage.port.postMessage({ type: "done", ok: true, value: "of the second", duplicateKeys: false });
    expect(await second.run).toMatchObject({ value: "of the second" });
    expect(runnerFrames()).toEqual([first.frame]);
    firstPage.port.postMessage({ type: "done", ok: true, value: "of the first", duplicateKeys: false });
    expect(await first.run).toMatchObject({ value: "of the first" });
    expect(runnerFrames()).toEqual([]);
  });
});

describe("the start window", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  it("fails a run whose page has not accepted it 20 seconds after the append", async () => {
    const { frame, outcome } = start();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(outcome.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.result).toEqual(FAILED);
    expect(frame.isConnected).toBe(false);
  });

  it("ends when the page accepts the run, and no other limit follows", async () => {
    const { receiveRun, frame, outcome } = start();
    const { port } = receiveRun();
    await vi.advanceTimersByTimeAsync(19_999);
    port.postMessage({ type: "accepted" });
    // Each try moves the fake clock by the interval, so 0: the window has one millisecond left.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0), { interval: 0 });
    await vi.advanceTimersByTimeAsync(180_001);
    expect(outcome.result).toBeUndefined();
    expect(frame.isConnected).toBe(true);
  });

  it("leaves no timer behind an answer or an abort", async () => {
    const answered = start();
    answered.receiveRun().port.postMessage({ type: "done", ok: true, value: 1, duplicateKeys: false });
    await answered.run;
    const aborted = start();
    aborted.controller.abort();
    await aborted.run;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the signal", () => {
  it("aborted before the call: the run fails without a frame", async () => {
    expect(await runScript({ ...RUN, signal: AbortSignal.abort() })).toEqual(FAILED);
    expect(runnerFrames()).toEqual([]);
  });

  it("aborted during the run: the run fails, the port closes and the frame goes", async () => {
    const { receiveRun, run, controller } = start();
    const { port } = receiveRun();
    const closed = vi.fn();
    port.addEventListener("close", closed);
    port.postMessage({ type: "accepted" });
    controller.abort();
    expect(runnerFrames()).toEqual([]);
    expect(await run).toEqual(FAILED);
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it("aborted after the end: nothing changes, and no listener is left on it", async () => {
    const { receiveRun, frame, run, controller } = start();
    receiveRun().port.postMessage({ type: "done", ok: true, value: 1, duplicateKeys: false });
    await run;
    const cleanup = vi.spyOn(frame, "remove");
    controller.abort();
    expect(cleanup).not.toHaveBeenCalled();
  });
});
