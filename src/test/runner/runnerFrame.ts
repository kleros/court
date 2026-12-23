import { vi } from "vitest";
import type { RunMessage } from "../../runner/messages.ts";

// Frames load no page in jsdom: a test fires a runner frame's `load` itself and plays the page through the port the
// host sent.

export function runnerFrames(): HTMLIFrameElement[] {
  return [...document.querySelectorAll("iframe")];
}

/** The newest runner frame, with every message the host posts to its window. */
export function newestRunnerFrame() {
  const frame = runnerFrames().at(-1);
  if (frame?.contentWindow == null) throw new Error("No runner frame is open.");
  const posts = vi.spyOn(frame.contentWindow, "postMessage").mockImplementation(() => undefined);
  const load = () => frame.dispatchEvent(new Event("load"));
  return {
    frame,
    posts,
    load,
    /** Fires `load`: the message the host posts on it, and the port that came with it. */
    receiveRun() {
      load();
      const [message, , transferred] = posts.mock.calls[0] as unknown as [RunMessage, string, MessagePort[]];
      const [port] = transferred;
      if (port === undefined) throw new Error("The host sent no port.");
      return { message, port };
    },
  };
}
