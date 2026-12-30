import type { ScriptRunner, ScriptRunResult } from "../core/index.ts";
import { readPageReply, type RunMessage } from "./messages.ts";

const RUNNER_PAGE = "/__runner/index.html";

/**
 * How long the runner page has to accept a run. It is for a page that cannot load (a content blocker, a lost
 * connection), and long because runner frames can share a thread: a page also waits while another run's script works.
 */
const START_WINDOW_MS = 20_000;

const FAILED: ScriptRunResult = { ok: false, duplicateKeys: false };

/**
 * The sandbox grants scripts and nothing else, on every chain: the script has no origin, so it reaches neither the
 * court's page nor its storage, and what it answers comes back through one port that only its frame was given. The
 * caller limits the total run time.
 */
export const runScript: ScriptRunner = ({ signal, ...run }) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve(FAILED);
      return;
    }
    const frame = document.createElement("iframe");
    // Before the address, so the page never loads without it.
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.hidden = true;
    frame.src = RUNNER_PAGE;
    const { port1: port, port2: pagePort } = new MessageChannel();

    const end = (result: ScriptRunResult) => {
      clearTimeout(startWindow);
      signal.removeEventListener("abort", fail);
      port.onmessage = null;
      port.onmessageerror = null;
      port.close();
      frame.remove();
      resolve(result);
    };
    const fail = () => {
      end(FAILED);
    };

    port.onmessage = (event: MessageEvent<unknown>) => {
      const reply = readPageReply(event.data);
      if (reply === "accepted") clearTimeout(startWindow);
      else end(reply ?? FAILED);
    };
    port.onmessageerror = fail;
    signal.addEventListener("abort", fail);
    frame.addEventListener(
      "load",
      () => {
        const message: RunMessage = { type: "run", ...run };
        // "*": a page without an origin gets no message sent to any other target.
        frame.contentWindow?.postMessage(message, "*", [pagePort]);
      },
      { once: true },
    );
    const startWindow = setTimeout(fail, START_WINDOW_MS);
    document.body.append(frame);
  });
