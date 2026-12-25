import { readRunMessage, type PageReply, type RunMessage } from "../messages.ts";
import { evaluate } from "./evaluate.ts";
import { guardJsonParse } from "./jsonGuard.ts";
import { redirectLegacyRpc } from "./legacyRpc.ts";

/**
 * The run and the port `event` brings; undefined unless it comes from the page that frames this one, on the court's
 * origin (which location still names in this page of no origin), with one port and a well-formed run.
 */
export function acceptRun(event: MessageEvent<unknown>): { message: RunMessage; port: MessagePort } | undefined {
  if (event.source !== window.parent || event.origin !== location.origin) return undefined;
  const [port, ...others] = event.ports;
  if (port === undefined || others.length > 0) return undefined;
  const message = readRunMessage(event.data);
  return message && { message, port };
}

/**
 * Runs a script and replies on `port`: `accepted`, then `done` with the first answer or failure. A failure's own text is
 * not sent, because it can hold an RPC address. Not every failure is seen: a script whose timer throws, or that returns
 * without an answer, sends nothing more, and the app's time limit ends the run.
 */
export function run({ text, parameters, guardJson }: RunMessage, port: Pick<MessagePort, "postMessage">): void {
  const reply = (message: PageReply) => {
    port.postMessage(message);
  };
  let duplicateKeys = false;
  if (guardJson)
    guardJsonParse(() => {
      duplicateKeys = true;
    });
  redirectLegacyRpc(parameters.arbitrableJsonRpcUrl);
  reply({ type: "accepted" });
  new Promise<unknown>((resolve, reject) => {
    Object.assign(globalThis, { scriptParameters: parameters, resolveScript: resolve, rejectScript: reject });
    // Most scripts tell a failure only by the promise their entry point returns. What it resolves with is no answer.
    Promise.resolve(evaluate(text)).catch(reject);
  })
    .then((value) => reply({ type: "done", ok: true, value, duplicateKeys }))
    // The value may also be one that postMessage cannot copy.
    .catch(() => reply({ type: "done", ok: false, duplicateKeys }));
}
