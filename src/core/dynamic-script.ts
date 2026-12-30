import { sha256, type Address, type Hex } from "viem";
import { fetchConfirmedFile } from "./ipfs.ts";

/**
 * A case file's dynamic script: its download, the check of its digest, its run by the ScriptRunner the caller passes
 * (core never runs one itself), and what the result may set on the file. core/casefile.ts says which script a file
 * gets and what each outcome means for the case.
 */

/** The longest a run may take, counted from the runner's call, so a wait for its turn counts too. */
const RUN_TIMEOUT_MS = 180_000;

/** What a script reads as `scriptParameters`. */
export interface ScriptParameters {
  readonly disputeID: string;
  readonly arbitrableContractAddress: Address;
  /** The case file's chain id as it writes it, else the chain of the dispute. */
  readonly arbitratorChainID: number | string;
  readonly arbitrableChainID: number | string;
  /** Our read RPC for each chain above; null when there is none. */
  readonly arbitratorJsonRpcUrl: string | null;
  readonly arbitrableJsonRpcUrl: string | null;
}

export interface ScriptRun {
  /** The script, whose bytes matched the reviewed digest. */
  readonly text: string;
  readonly parameters: ScriptParameters;
  /** Whether the script must be stopped from reading a JSON text with duplicate keys. */
  readonly guardJson: boolean;
  /** Aborted when the time is up: a run that waits must not start, and one that runs must be stopped. */
  readonly signal: AbortSignal;
}

/**
 * `value` is what the script resolved with, untrusted. `duplicateKeys`: under `guardJson`, the script read a JSON text
 * with duplicate keys. A failed run reports it too, because stopping the script there usually ends the run.
 */
export type ScriptRunResult =
  | { readonly ok: true; readonly value: unknown; readonly duplicateKeys: boolean }
  | { readonly ok: false; readonly duplicateKeys: boolean };

/** Runs a script once. A rejection counts as `ok: false`. */
export type ScriptRunner = (run: ScriptRun) => Promise<ScriptRunResult>;

/**
 * - `merged`: the run answered; `fields` go over the case file.
 * - `mismatch`: the gateway sent the same other bytes twice (D-58); the script did not run.
 * - `duplicate-keys`: the run failed, and a JSON text it read has duplicate keys.
 * - `failed`: the run failed for any other reason, or did not answer in time.
 */
export type ScriptOutcome =
  | { readonly outcome: "merged"; readonly fields: Record<string, unknown> }
  | { readonly outcome: "mismatch" }
  | { readonly outcome: "duplicate-keys" }
  | { readonly outcome: "failed" };

/** Ruling options that offer only Refuse to Arbitrate, a new object per call. */
export const noRulingOptions = () => ({ type: "single-select", titles: [] });

/**
 * Downloads the script at `url`, runs it once when its bytes have the digest `sha256`, and returns what came of it.
 * Rejects only when the download failed, which a later try may change: any status but 200, a body over the byte cap,
 * bytes that change between two downloads, or `signal`, which ends both downloads. After the download nothing rejects.
 */
export async function runScriptStep(
  runScript: ScriptRunner,
  script: { readonly url: string; readonly sha256: Hex; readonly parameters: ScriptParameters },
  download: { readonly cache?: "reload"; readonly signal: AbortSignal },
): Promise<ScriptOutcome> {
  const text = await fetchConfirmedFile(script.url, download, ({ status, bytes }) => {
    if (status !== 200) throw new Error(`Request failed with status code ${status}`);
    if (sha256(bytes) !== script.sha256) return { value: undefined, invalid: true };
    // UTF-8 whatever charset the gateway declares: the digest does not cover that header.
    return { value: new TextDecoder().decode(bytes), invalid: false };
  });
  if (text === undefined) return { outcome: "mismatch" };

  // A script that holds this name builds its question from Reality.eth's JSON text, which the court does not verify.
  const reality = text.includes("populatedJSONForTemplate");
  let duplicateKeys = false;
  try {
    const result = await answerInTime(runScript, { text, parameters: script.parameters, guardJson: reality });
    duplicateKeys = reality && result.duplicateKeys;
    if (result.ok) return { outcome: "merged", fields: scriptFields(result.value, reality, duplicateKeys) };
  } catch {
    // A runner that throws, rejects or gives no answer is a failed run.
  }
  // Fixed text: a script's own message can hold an RPC URL.
  console.warn("The dynamic script failed.");
  return { outcome: duplicateKeys ? "duplicate-keys" : "failed" };
}

/** The runner's answer, or a failed run once RUN_TIMEOUT_MS have passed; an answer after that is ignored. */
async function answerInTime(runScript: ScriptRunner, run: Omit<ScriptRun, "signal">): Promise<ScriptRunResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<ScriptRunResult>((resolve) => {
    timer = setTimeout(() => {
      // In this order, so that what the runner answers to the abort comes too late as well.
      resolve({ ok: false, duplicateKeys: false });
      controller.abort();
    }, RUN_TIMEOUT_MS);
  });
  try {
    return await Promise.race([runScript({ ...run, signal: controller.signal }), timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a result sets on the case file: an object's own fields (nothing for any other value) except `realityQuestion`,
 * which only the court sets (T15#2): after a Reality script, `unresolvable` with no options when it read duplicate keys,
 * else `unverified`. Spreads, never assignments: they copy a `__proto__` key as data.
 */
function scriptFields(value: unknown, reality: boolean, duplicateKeys: boolean): Record<string, unknown> {
  const fields: Record<string, unknown> = isPlainObject(value) ? { ...value } : {};
  delete fields.realityQuestion;
  if (duplicateKeys)
    return { ...fields, rulingOptions: noRulingOptions(), realityQuestion: { status: "unresolvable" } };
  return reality ? { ...fields, realityQuestion: { status: "unverified" } } : fields;
}

/** Not a list, a typed array or a Map: their items are not fields. */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Object.prototype.toString.call(value) === "[object Object]";
