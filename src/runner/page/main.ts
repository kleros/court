import { acceptRun, run } from "./run.ts";

// Opened in a tab, or framed without its sandbox, the page runs no script. A listener of its own rather than
// window.onmessage, which some scripts replace.
if (self.origin === "null" && window.parent !== window) {
  const onMessage = (event: MessageEvent<unknown>) => {
    const accepted = acceptRun(event);
    if (accepted === undefined) return;
    window.removeEventListener("message", onMessage);
    run(accepted.message, accepted.port);
  };
  window.addEventListener("message", onMessage);
}
