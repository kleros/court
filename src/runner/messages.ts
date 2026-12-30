import type { ScriptParameters, ScriptRun, ScriptRunResult } from "../core/index.ts";

// The messages between the app and the runner page (public/__runner/index.html), each checked by hand where it arrives.

/** App to page, once, with the one port that carries every reply. */
export interface RunMessage extends Omit<ScriptRun, "signal"> {
  readonly type: "run";
}

/** Page to app: `accepted` before the script is evaluated, then `done` at most once. */
export type PageReply = { readonly type: "accepted" } | ({ readonly type: "done" } & ScriptRunResult);

export function readRunMessage(data: unknown): RunMessage | undefined {
  const { type, text, parameters, guardJson } = fields(data);
  if (type !== "run" || typeof text !== "string" || typeof guardJson !== "boolean") return undefined;
  if (typeof parameters !== "object" || parameters === null) return undefined;
  return { type, text, parameters: parameters as ScriptParameters, guardJson };
}

export function readPageReply(data: unknown): "accepted" | ScriptRunResult | undefined {
  const { type, ok, value, duplicateKeys } = fields(data);
  if (type === "accepted") return type;
  if (type !== "done" || typeof duplicateKeys !== "boolean") return undefined;
  if (ok === true) return { ok, value, duplicateKeys };
  return ok === false ? { ok, duplicateKeys } : undefined;
}

/** `data` as an object to read fields from: null, a text or a number becomes one without them. */
const fields = (data: unknown) => Object(data) as Partial<Record<string, unknown>>;
