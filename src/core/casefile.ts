import type { Address } from "viem";
import {
  cachedEntry,
  readBinding,
  removeCachedEntry,
  writeCachedEntry,
  type BindingFacts,
  type BoundStatus,
  type CaseFileSession,
  type ReadContext,
  type UnverifiableReason,
} from "./binding.ts";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, readRpcUrl, type CourtConfig } from "./config.ts";
import type { Dispute } from "./dispute.ts";
import { fetchFile, isContentAddressed, isFileTooLarge, toHttpUrl, toIpfsPath } from "./ipfs.ts";
import { getRealityProxy } from "./reality-proxies.ts";
import {
  createLookupBudget,
  fetchRealityQuestion,
  type InvalidReason,
  type LookupBudget,
  type RealityRequest,
  type UnavailableReason,
} from "./reality-question.ts";
import { deriveRealityRulingOptions } from "./reality-ruling-options.ts";

/**
 * A dispute's case file: master's getMetaEvidence (src/bootstrap/dataloader.js:200-347, spec 02.3) with the on-chain
 * binding of S-B-bind (core/binding.ts), the boundary schema of T01#0 and a cache of bound files of ruled disputes
 * (T10#0, T16#5). What a screen shows for each status is the page's decision: core returns the file and the status.
 *
 * Status and the file loaded (binding rules 5-6):
 * - verified: the binding read, and the service's pointer names the creation-time file (master's toIpfsPath on both;
 *   an http(s) URL whose path starts with /ipfs/<CID>, as written and as the URL standard parses it, counts as that
 *   path, for this comparison only).
 * - mismatch: the binding read, and the pointer names another file. Both URIs are returned.
 * - no-pointer: the binding read, and the service answered no pointer or failed.
 *   These three load the creation-time file (the MetaEvidence log the binding names), never the pointer's file.
 * - unverifiable: the binding facts could not be read (`reason`); master's flow as today: the pointer's file, the
 *   5 s / 120 s loop, the tamper notice.
 * The service GET is master's request (D-14), sent once per load in every status; the loop repeats it only while
 * unverifiable (SERVICE_GET_IN_EVERY_STATUS below). The loop repeats a failed file GET in every status and never
 * repeats a binding read. The window starts once the binding read and the first service answer are in. A 2xx file
 * above the per-file byte cap (T22#2, core/ipfs.ts isFileTooLarge) is never repeated: the tamper notice at once.
 *
 * Load steps (02.3.3, 02.3.4 row 1), as master: the content-address check (core/ipfs.ts, T33#1 included; not
 * content-addressed = the tamper notice at once), the gateway GET (any 2xx body), the legacy key moves, the
 * rulingOptions.type default, then a content-addressed dynamicScriptURI or the tamper notice. A file with a dynamic
 * script is returned as is with `script` set: running the script and finishCaseFile on the merged result are the
 * runner's steps; such a file is not cached here. Otherwise finishCaseFile: sanitizeRulingOptions on a valid file, then
 * the schema; a file that fails the schema gives the tamper notice and `fallback: "schema"`.
 *
 * Registry Reality disputes (getRealityProxy(chainId, arbitrated), core/reality-proxies.ts; master's
 * dataloader.js:237-243, :313-326): the file's script link is ignored (P12: never fetched or run, never a script step,
 * content-addressed or not). A case page load of a valid file (master's validity rule) then reads the dispute's
 * Reality question from the chain (core/reality-question.ts) and derives the ruling options, `realityQuestion` and the
 * question line from it (core/reality-ruling-options.ts; a file's own `realityQuestion` is replaced, T15#2), and
 * finishCaseFile runs on the derived file (T13#3). A lookup that fails for a transport reason (an attempt's spent 90 s
 * deadline included) is tried again every 5 s inside the same 120 s window, with one request budget for the load: only
 * the lookup, after the service GET while unverifiable (as L3c's loop); never the binding read or the file GET. A
 * failure a retry cannot change (`invalid`), a missing read RPC or a spent budget ends it at once; then `reality` says
 * why and the file keeps no ruling options (never the tamper notice; the display is the page's). Card loads read no
 * question (cards show title and category only) and drop the file's own `realityQuestion`. Every other dispute's
 * file loses its own `realityQuestion` too, cached copies included: the Reality notice inputs come only from the
 * derivation (T15#2).
 *
 * Cache (storage passed in through the session; key prefix `@@kleros/court/case-file/v1`, never the old app's
 * `@@kleros/court/metaevidence/v2`): written only for a ruled dispute whose status is verified, mismatch or no-pointer
 * and whose file passed finishCaseFile with no script pending, with its status, pointer and binding facts; never for
 * unverifiable, throttled, failed or fallback results. A registry Reality file is written only by a case page load,
 * once derived (T01#7: never after a failed lookup), with a mark on the entry, outside the file (T15#2); a cached one
 * is accepted only with that mark and a derived `realityQuestion` status, and costs no request at all, as on master.
 * Read only for ruled disputes. A cached copy is accepted when its
 * stored facts name the same chain, KlerosLiquid, dispute id and the caller's fresh `disputes(id).arbitrated`, its
 * stored status agrees with its stored pointer, and its file passes the same steps, sanitize and schema as a fresh one
 * (finishCaseFile, where L5 adds M-B3 for fresh, cached and merged files alike). The logs themselves are not read
 * again: the stored facts are what this code wrote after reading them; the read checks them against the dispute, it
 * does not prove them.
 *
 * Exports and the screens that use them (spec):
 * - loadCaseFile, CaseFileRequest, CaseFileLoad, CaseFileStatus, CaseFileFallback, ScriptStep, RealityStep: the case
 *   page title, question, description, attachment, ruling options, Reality notice inputs, evidence display and
 *   arbitrable link (06.5, 06.6, 06.11, 03.7), case cards (06.2), the Ongoing Cases card (04.7), round history option
 *   labels (06.10).
 * - finishCaseFile, CaseFileProblem: here, and the dynamic-script runner and the Reality step on their merged result
 *   (T01#0, T13#3).
 * - TAMPER_NOTICE_TITLE: the case page's tamper-notice check (02.3.7, case-details-card.jsx:532).
 * - isWithinTextCap: the description (S-A6; the limit is open decision D7, so no default here) and, later, policy
 *   text.
 */

/** D-14 "Service requests unchanged." The loop below repeats the service GET only while unverifiable; true = in every
 * status, as master's loop does. */
const SERVICE_GET_IN_EVERY_STATUS = false;

/** Master's waitTime and maxTime (dataloader.js:206-208). */
const RETRY_WAIT_MS = 5000;
const RETRY_WINDOW_MS = 120000;

/** Master's dispute 1621 script (dataloader.js:252-255, quirk DATA-Q9), recorded for the runner. */
const DISPUTE_1621_SCRIPT = "/ipfs/Qmf1k727vP7qZv21MDB8vwL6tfVEKPCUQAiw8CTfHStkjf";

/** Master's legacy keys (dataloader.js:221-224). */
const LEGACY_KEYS = [
  ["evidenceDisplayInterfaceURL", "evidenceDisplayInterfaceURI"],
  ["evidenceDisplayInterfaceURLHash", "evidenceDisplayInterfaceHash"],
] as const;

export type CaseFileStatus = BoundStatus | "unverifiable";

/**
 * Why `caseFile` is the tamper notice: `schema` (T01#0, the flagged fallback; a `rulingOptions` that is truthy and
 * not an object gives it at once, before any later step), `uri-not-content-addressed` and
 * `script-uri-not-content-addressed` (master's immediate stop), `file-too-large` (the gateway sent a 2xx body above
 * the per-file byte cap, T22#2; stopped at once, as the same address gives the same bytes), `retry-window` (master's
 * 120 s window ran out).
 */
export type CaseFileFallback =
  "schema" | "uri-not-content-addressed" | "script-uri-not-content-addressed" | "file-too-large" | "retry-window";

/**
 * What happened to a registry Reality dispute's options (absent for other disputes):
 * - `derived`: `caseFile` carries the options, `realityQuestion` and question line derived from the chain (fresh or
 *   from the cache).
 * - `unavailable` (transport after the window, no read RPC or a spent budget) or `invalid` (chain data failed a check
 *   a retry cannot change): `caseFile` is the file with no ruling options and `realityQuestion`
 *   `{status: <outcome>, reason, divergent: false}`.
 * - `not-looked-up`: a card load; `caseFile` is the file as loaded, its own `realityQuestion` dropped.
 */
export type RealityStep =
  | { readonly outcome: "derived" }
  | { readonly outcome: "unavailable"; readonly reason: UnavailableReason }
  | { readonly outcome: "invalid"; readonly reason: InvalidReason }
  | { readonly outcome: "not-looked-up" };

/** One schema problem; no `field` = the file itself. */
export interface CaseFileProblem {
  readonly field?: string;
  readonly problem:
    "not an object" | "no title or ruling options" | "not a string" | "not a chain id" | "not a list of strings";
}

/** What the dynamic-script runner needs (02.3.4); the allowlist check (row 3) runs on dynamicScriptURI. */
export interface ScriptStep {
  /** The file's dynamicScriptURI, content-addressed (row 1 passed). */
  readonly dynamicScriptURI: string;
  /** The script master fetches: dynamicScriptURI, except Mainnet dispute 1621 (row 4). */
  readonly fetchURI: string;
  /** The chain ids master passes to the script: the file's own value, else the page chain (dataloader.js:263-265). */
  readonly arbitratorChainID: unknown;
  readonly arbitrableChainID: unknown;
}

export interface CaseFileRequest {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  /** disputes(id) as readDispute (core/dispute.ts) read it. */
  readonly dispute: Pick<Dispute, "arbitrated" | "ruled">;
  readonly context: ReadContext;
}

export interface CaseFileLoad {
  readonly status: CaseFileStatus;
  /** Why the binding gave no facts (unverifiable only). */
  readonly reason?: UnverifiableReason;
  /**
   * Master's value: the file after the load steps and finishCaseFile; the tamper notice when `fallback` is set; the
   * file before the script and Reality steps when `script` is set.
   */
  readonly caseFile: unknown;
  readonly fallback?: CaseFileFallback;
  /** Schema problems (set with `fallback: "schema"`). */
  readonly problems: readonly CaseFileProblem[];
  /** Set when the file has a content-addressed dynamicScriptURI: the later steps still have to run. */
  readonly script?: ScriptStep;
  /** The binding facts (verified, mismatch, no-pointer). */
  readonly binding?: BindingFacts;
  /** The service's last metaEvidenceUri answer as given (undefined when it gave none or failed). */
  readonly pointer?: unknown;
  /** The URI the file was loaded from: the creation-time URI when bound, the pointer when unverifiable. */
  readonly uri?: string;
  readonly fromCache: boolean;
  /** Logs the provider returned that failed the local check (rule 2). */
  readonly ignoredLogs: number;
  /** Dispute logs of `arbitrated` that passed the local check, when that read answered. */
  readonly disputeLogs?: number;
  /** Registry Reality disputes only (fallback results aside). */
  readonly reality?: RealityStep;
}

/** Master's tamper notice title (dataloader.js:344); the case page compares it exactly (case-details-card.jsx:532). */
export const TAMPER_NOTICE_TITLE = "Invalid or tampered case data, refuse to arbitrate.";

/** Master's tamper notice (dataloader.js:341-346), a new object per call. */
function tamperNotice() {
  return {
    description:
      "In case you have an AdBlock enabled, please disable it and refresh the page. It may be preventing the correct working of the page. If that's not the case, the data for this case is not formatted correctly or has been tampered since the time of its submission. Please refresh the page and refuse to arbitrate if the problem persists.",
    title: TAMPER_NOTICE_TITLE,
    rulingOptions: { type: "single-select", titles: [] },
  };
}

/**
 * The case file of a dispute. Rejects only for a configuration that cannot load one (no service URL, gateway,
 * KlerosLiquid address or read RPC), before any request; every other outcome is a result.
 */
export async function loadCaseFile(
  config: CourtConfig,
  session: CaseFileSession,
  request: CaseFileRequest,
): Promise<CaseFileLoad> {
  const { chainId, disputeId, dispute, context } = request;
  if (typeof disputeId !== "bigint" || disputeId < 0n) throw new Error("The dispute id is not a non-negative integer");
  const arbitrator = contractAddress(config, chainId, "klerosLiquid");
  readRpcUrl(config, chainId);
  const serviceUrl = config.metaEvidenceUrl;
  if (!serviceUrl) throw new Error("No case file service configured");
  if (!config.ipfsGateway) throw new Error("No IPFS gateway configured");
  const entry = getRealityProxy(chainId, dispute.arbitrated);

  if (dispute.ruled) {
    const cached = loadCached(session, chainId, arbitrator, disputeId, dispute.arbitrated, entry !== undefined);
    if (cached !== undefined) return cached;
  }

  const [binding, firstAnswer] = await Promise.all([
    readBinding(config, session, chainId, disputeId, dispute.arbitrated, context),
    readPointer(serviceUrl, chainId, disputeId),
  ]);
  const facts = binding.ok ? binding.facts : undefined;
  let answer = firstAnswer;
  const result = (fields: Pick<CaseFileLoad, "caseFile"> & Partial<CaseFileLoad>): CaseFileLoad => ({
    status: facts === undefined ? "unverifiable" : boundStatus(facts, answer.uri),
    ...(binding.ok ? {} : { reason: binding.reason }),
    problems: [],
    binding: facts,
    pointer: answer.uri,
    fromCache: false,
    ignoredLogs: binding.ignoredLogs,
    disputeLogs: binding.ok ? 1 : binding.disputeLogs,
    ...fields,
  });

  const { clock } = session;
  const start = clock.now();
  let budget: LookupBudget | undefined;
  for (let attempt = 0; attempt === 0 || clock.now() - start < RETRY_WINDOW_MS; attempt++) {
    try {
      if (attempt > 0 && (facts === undefined || SERVICE_GET_IN_EVERY_STATUS))
        answer = await readPointer(serviceUrl, chainId, disputeId);
      const uri: unknown = facts === undefined ? pointerUri(answer, chainId, disputeId) : facts.metaEvidence.uri;
      const text = typeof uri === "string" ? uri : undefined;
      if (!isContentAddressed(uri) || text === undefined)
        return result({ caseFile: tamperNotice(), fallback: "uri-not-content-addressed", uri: text });
      let data: unknown;
      try {
        ({ data } = await fetchFile(toHttpUrl(config, text) as string));
      } catch (error) {
        // Only the file GET: an over-cap service answer is a failed service GET and stays in the loop.
        if (isFileTooLarge(error)) return result({ caseFile: tamperNotice(), fallback: "file-too-large", uri: text });
        throw error;
      }
      const prepared = prepareCaseFile(data, chainId, disputeId, entry !== undefined);
      if (prepared.fallback !== undefined)
        return result({
          caseFile: tamperNotice(),
          fallback: prepared.fallback,
          uri: text,
          ...(prepared.problems ? { problems: prepared.problems } : {}),
        });
      if (prepared.script !== undefined) return result({ caseFile: prepared.file, script: prepared.script, uri: text });
      if (entry !== undefined && context === "card") {
        const finished = finishCaseFile(withoutRealityQuestion(prepared.file));
        return result({
          ...finished,
          uri: text,
          ...(finished.fallback ? {} : { reality: { outcome: "not-looked-up" } }),
        });
      }
      if (entry !== undefined && isValidCaseFile(prepared.file)) {
        budget ??= createLookupBudget();
        const step = await realityStep(config, session, { chainId, disputeId, entry }, prepared.file, budget, start, {
          beforeRetry: async () => {
            if (facts === undefined || SERVICE_GET_IN_EVERY_STATUS)
              answer = await readPointer(serviceUrl, chainId, disputeId);
          },
        });
        const finished = finishCaseFile(step.file);
        const loaded = result({ ...finished, uri: text, ...(finished.fallback ? {} : { reality: step.reality }) });
        if (
          dispute.ruled &&
          facts !== undefined &&
          loaded.status !== "unverifiable" &&
          finished.fallback === undefined &&
          step.reality.outcome === "derived"
        )
          writeCachedEntry(session, chainId, disputeId, {
            status: loaded.status,
            pointer: answer.uri,
            facts,
            file: finished.caseFile,
            realityDerived: true,
          });
        return loaded;
      }
      const finished = finishCaseFile(prepared.file);
      const loaded = result({ ...finished, uri: text });
      if (
        entry === undefined &&
        dispute.ruled &&
        facts !== undefined &&
        loaded.status !== "unverifiable" &&
        finished.fallback === undefined
      )
        writeCachedEntry(session, chainId, disputeId, {
          status: loaded.status,
          pointer: answer.uri,
          facts,
          file: finished.caseFile,
        });
      return loaded;
    } catch (error) {
      await clock.sleep(RETRY_WAIT_MS);
      console.warn("Failed to get the evidence:", error);
    }
  }
  return result({ caseFile: tamperNotice(), fallback: "retry-window" });
}

/**
 * A cached copy that passes every check a fresh file passes (for a registry Reality dispute: the entry's derivation
 * mark and a derived `realityQuestion` status too); otherwise the entry is removed and undefined.
 */
function loadCached(
  session: CaseFileSession,
  chainId: CourtChainId,
  arbitrator: Address,
  disputeId: bigint,
  arbitrated: Address,
  registry: boolean,
): CaseFileLoad | undefined {
  const entry = cachedEntry(session, chainId, arbitrator, disputeId, arbitrated);
  if (entry === undefined) return undefined;
  let finished: ReturnType<typeof finishCaseFile> | undefined;
  try {
    const prepared = prepareCaseFile(entry.file, chainId, disputeId, registry);
    if (prepared.fallback === undefined && prepared.script === undefined) finished = finishCaseFile(prepared.file);
  } catch {
    finished = undefined;
  }
  if (
    finished === undefined ||
    finished.fallback !== undefined ||
    (registry && (entry.realityDerived !== true || !isDerivedFile(finished.caseFile))) ||
    !isContentAddressed(entry.facts.metaEvidence.uri) ||
    boundStatus(entry.facts, entry.pointer) !== entry.status
  ) {
    removeCachedEntry(session, chainId, arbitrator, disputeId);
    return undefined;
  }
  return {
    status: entry.status,
    caseFile: finished.caseFile,
    problems: [],
    binding: entry.facts,
    pointer: entry.pointer,
    uri: entry.facts.metaEvidence.uri,
    fromCache: true,
    ignoredLogs: 0,
    disputeLogs: 1,
    ...(registry ? { reality: { outcome: "derived" } } : {}),
  };
}

/** A file whose `realityQuestion` carries a status the derivation sets (core/reality-ruling-options.ts). */
function isDerivedFile(file: unknown): boolean {
  const realityQuestion = isPlainObject(file) ? file.realityQuestion : undefined;
  const status = isPlainObject(realityQuestion) ? realityQuestion.status : undefined;
  return typeof status === "string" && ["verified", "malformed", "unresolvable"].includes(status);
}

/** A card's copy of a registry file: its own `realityQuestion` is never used (T15#2). */
function withoutRealityQuestion(file: unknown): unknown {
  if (!isPlainObject(file) || !("realityQuestion" in file)) return file;
  const copy = { ...file };
  delete copy.realityQuestion;
  return copy;
}

/**
 * The Reality step of a case page load: the lookup (core/reality-question.ts), tried again every 5 s after a transport
 * failure while less than 120 s have passed since `start` (L3c's window), `beforeRetry` running before each new
 * attempt; then the derivation. Never throws.
 */
async function realityStep(
  config: CourtConfig,
  session: CaseFileSession,
  request: RealityRequest,
  file: Record<string, unknown>,
  budget: LookupBudget,
  start: number,
  { beforeRetry }: { readonly beforeRetry: () => Promise<void> },
): Promise<{ file: Record<string, unknown>; reality: RealityStep }> {
  const { clock } = session;
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0) await beforeRetry();
    const lookup = await fetchRealityQuestion(config, session, request, budget);
    if (lookup.ok) {
      const { templateText, questionText, questionId, templateId, invalidText } = lookup.question;
      const derived = deriveRealityRulingOptions(
        { templateText, questionText, questionId, templateId, invalidText },
        request.entry,
      );
      return {
        file: {
          ...file,
          rulingOptions: derived.rulingOptions,
          realityQuestion: derived.realityQuestion,
          ...(derived.question ? { question: derived.question } : {}),
        },
        reality: { outcome: "derived" },
      };
    }
    const done = lookup.failure === "invalid" || !lookup.retry;
    if (!done) await clock.sleep(RETRY_WAIT_MS);
    if (done || clock.now() - start >= RETRY_WINDOW_MS) {
      const reality: RealityStep =
        lookup.failure === "invalid"
          ? { outcome: "invalid", reason: lookup.reason }
          : { outcome: "unavailable", reason: lookup.reason };
      return {
        file: {
          ...file,
          rulingOptions: { type: "single-select", titles: [] },
          realityQuestion: { status: lookup.failure, reason: lookup.reason, divergent: false },
        },
        reality,
      };
    }
  }
}

/** Rule 5: the status of a bound file from the service's pointer. */
function boundStatus(facts: BindingFacts, pointer: unknown): BoundStatus {
  if (!pointer) return "no-pointer";
  return typeof pointer === "string" && comparablePath(pointer) === comparablePath(facts.metaEvidence.uri)
    ? "verified"
    : "mismatch";
}

/**
 * An http(s) URL whose path starts with /ipfs/<CID> becomes that path (with its query and fragment); then master's
 * toIpfsPath. Comparison only. The path counts only when it is, character for character, the path, query and
 * fragment the URL standard parses from the URL (what a browser requests); otherwise the URL is compared as written.
 */
function comparablePath(uri: string): string {
  const text = uri.trim();
  const path = /^https?:\/\/[^/?#]*(\/ipfs\/.*)$/s.exec(text)?.[1];
  const url = path === undefined ? undefined : parseUrl(text);
  const parsed = url && `${url.pathname}${url.search}${url.hash}`;
  return toIpfsPath(path !== undefined && parsed === path && isContentAddressed(path) ? path : uri);
}

function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

interface PointerAnswer {
  /** `data.metaEvidenceUri` when truthy. */
  readonly uri?: unknown;
  readonly error?: unknown;
}

/** Master's service GET (dataloader.js:211-215): never rejects; a failed request comes back as `error`. */
async function readPointer(serviceUrl: string, chainId: CourtChainId, disputeId: bigint): Promise<PointerAnswer> {
  try {
    const { data } = await fetchFile(`${serviceUrl}?chainId=${chainId}&disputeId=${disputeId}`);
    const uri: unknown =
      typeof data === "object" && data !== null ? (data as Record<string, unknown>).metaEvidenceUri : undefined;
    return { uri: uri || undefined };
  } catch (error) {
    return { error };
  }
}

/** Master's unverifiable path (dataloader.js:215-216): a failed GET or a missing pointer throws into the loop. */
function pointerUri(answer: PointerAnswer, chainId: CourtChainId, disputeId: bigint): unknown {
  if ("error" in answer) throw answer.error;
  if (!answer.uri) throw new Error(`No MetaEvidence log for disputeId ${disputeId} on chainID ${chainId}`);
  return answer.uri;
}

/**
 * Master's steps after the gateway GET (dataloader.js:219-239): the legacy key moves, the rulingOptions.type default
 * and the dynamicScriptURI check (not for a registry Reality dispute, P12), on the parsed body in place; for any other
 * dispute the file's own `realityQuestion` is removed first (T15#2). loadCaseFile's
 * loop retries a body that is null or undefined, as it retries a failed GET. A `rulingOptions` that is truthy, has no
 * `type` and is not an object cannot take the type default: `fallback: "schema"` with the schema's problems at once
 * (the same file gives the same result on every try), before the script step.
 */
function prepareCaseFile(
  data: unknown,
  chainId: CourtChainId,
  disputeId: bigint,
  registry: boolean,
): {
  file: unknown;
  fallback?: "schema" | "script-uri-not-content-addressed";
  problems?: CaseFileProblem[];
  script?: ScriptStep;
} {
  if (data === null || data === undefined)
    throw new TypeError(`Cannot read properties of ${data} (reading '${LEGACY_KEYS[0][0]}')`);
  // A string, number or boolean body has no keys to move: it passes these steps unchanged (finishCaseFile checks it).
  if (typeof data !== "object") return { file: data };
  const file = data as Record<string, unknown>;
  for (const [legacyKey, updatedKey] of LEGACY_KEYS) {
    if (!file[legacyKey]) continue;
    const value = file[legacyKey];
    delete file[legacyKey];
    file[updatedKey] = value;
  }
  // T15#2: only the Reality derivation of a registry dispute gives a realityQuestion; any other file's own is dropped
  // (fresh, cached and script-pending files alike).
  if (!registry) delete file.realityQuestion;
  const rulingOptions = file.rulingOptions;
  if (rulingOptions && !(rulingOptions as { type?: unknown }).type) {
    if (typeof rulingOptions !== "object") return { file, fallback: "schema", problems: caseFileProblems(file) };
    (rulingOptions as Record<string, unknown>).type = "single-select";
  }
  if (file.dynamicScriptURI && !registry) {
    if (!isContentAddressed(file.dynamicScriptURI)) return { file, fallback: "script-uri-not-content-addressed" };
    const dynamicScriptURI = file.dynamicScriptURI as string;
    return {
      file,
      script: {
        dynamicScriptURI,
        fetchURI: chainId === 1 && disputeId === 1621n ? DISPUTE_1621_SCRIPT : dynamicScriptURI,
        arbitratorChainID: file.arbitratorChainID || chainId,
        arbitrableChainID: file.arbitrableChainID || chainId,
      },
    };
  }
  return { file };
}

/**
 * The last step every case file passes, fresh, cached, or merged by the script runner or the Reality step (T01#0,
 * T13#3): master's sanitizeRulingOptions on a valid file (validity: dataloader.js:48-52), then the schema. Returns the
 * file (a copy with sanitized ruling options) and no problems, or the tamper notice with `fallback: "schema"` and the
 * problems. A ruling option title or reserved label that is a list or has no text form gives the tamper notice and
 * the schema's problems for the file as given. Never throws on data that JSON or structured clone produces.
 */
export function finishCaseFile(file: unknown): {
  caseFile: unknown;
  problems: CaseFileProblem[];
  fallback?: "schema";
} {
  if (!isValidCaseFile(file)) return { caseFile: tamperNotice(), problems: caseFileProblems(file), fallback: "schema" };
  let rulingOptions: Record<string, unknown>;
  try {
    rulingOptions = sanitizeRulingOptions(file.rulingOptions);
  } catch {
    return { caseFile: tamperNotice(), problems: caseFileProblems(file), fallback: "schema" };
  }
  const sanitized = { ...file, rulingOptions };
  const problems = caseFileProblems(sanitized);
  if (problems.length > 0) return { caseFile: tamperNotice(), problems, fallback: "schema" };
  return { caseFile: sanitized, problems };
}

/** Master's isValidMetaEvidence (dataloader.js:48-52): a truthy object with a truthy title or rulingOptions. */
function isValidCaseFile(file: unknown): file is Record<string, unknown> {
  return (
    Boolean(file) &&
    typeof file === "object" &&
    Boolean((file as Record<string, unknown>).title || (file as Record<string, unknown>).rulingOptions)
  );
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Master's sanitizeRulingOptions (src/temp/reality-ruling-options.js:8-32), not Reality-specific, with two rules on
 * top. A title or reserved label that is a list throws, so it gives the tamper notice at every depth (T01#0). A stated
 * precision is kept as stated: answerOptions judges it, and offers only Refuse for one it cannot read (M-A3, D-07). A
 * number JSON cannot write back (beyond number range) is kept as its text, so the cached copy stays unreadable too.
 */
function sanitizeRulingOptions(rulingOptions: unknown): Record<string, unknown> {
  if (!isPlainObject(rulingOptions)) return { type: "single-select", titles: [] };

  const sanitized: Record<string, unknown> = { ...rulingOptions };
  if (typeof sanitized.type !== "string") sanitized.type = "single-select";
  if ("titles" in sanitized) {
    sanitized.titles = Array.isArray(sanitized.titles) ? sanitized.titles.map(optionText) : [];
  }
  if ("reserved" in sanitized) {
    if (isPlainObject(sanitized.reserved))
      sanitized.reserved = Object.fromEntries(
        Object.entries(sanitized.reserved).map(([answer, title]) => [answer, optionText(title)]),
      );
    else delete sanitized.reserved;
  }
  if (typeof sanitized.precision === "number" && !Number.isFinite(sanitized.precision))
    sanitized.precision = String(sanitized.precision);
  return sanitized;
}

/** A title or reserved label as text (master's String(title)); a list throws. */
function optionText(value: unknown): string {
  if (Array.isArray(value)) throw new TypeError("A ruling option title or reserved label is a list");
  return String(value);
}

/**
 * Fields master's consumers render as text: title (case-card.js:247, case-details-card.jsx:741, case-summary-card.js:53),
 * category (case-card.js:242), description (case-details-card.jsx:754), question (case-details-card.jsx:606), fileURI
 * (case-details-card.jsx:509-512, attachment.js:43 splits it), fileTypeExtension (case-details-card.jsx:514),
 * evidenceDisplayInterfaceURI (case-details-card.jsx:544-549) and arbitrableInterfaceURI (case-details-card.jsx:579-580),
 * both turned into URLs.
 */
const TEXT_FIELDS = [
  "title",
  "category",
  "description",
  "question",
  "fileURI",
  "fileTypeExtension",
  "evidenceDisplayInterfaceURI",
  "arbitrableInterfaceURI",
] as const;

/** Chain ids master reads to pick an RPC and the evidence display allowlist row (case-details-card.jsx:523-524,
 * dataloader.js:264-265). */
const CHAIN_ID_FIELDS = ["arbitratorChainID", "arbitrableChainID"] as const;

/**
 * The boundary schema (T01#0): only the fields master's consumers read, each as the type they use it as. Absent and
 * null are fine for every field (master renders nothing); fields no consumer reads, and `_v` (case-details-card.jsx:551,
 * any value works), are not checked.
 * - The file: an object with a truthy title or rulingOptions (master's validity rule, dataloader.js:48-52; its
 *   rulingOptions.type is read at case-details-card.jsx:686).
 * - TEXT_FIELDS: strings. CHAIN_ID_FIELDS: a non-negative integer or a string of decimal digits.
 * - aliases (evidence-card.js:94, :113, an address-to-name map rendered as text): an object of strings (or null).
 * - rulingOptions (case-details-card.jsx:65-69, :102, :119, :141, :151, :353-354, :441-447, :469-470, :613, :636-637,
 *   :646, :672, :686, :709, :837-838, :868; case-round-history.js:192, :205-212; evidence-timeline.js:54;
 *   appeal-display.js:52; answer-string.js:10-18): an object; type a string; titles a list of strings; reserved an
 *   object of strings; precision any value (answerOptions judges it: M-A3). Always true after sanitizeRulingOptions;
 *   checked for callers that merge after it.
 * - realityQuestion (case-details-card.jsx:753, reality-question-notice.js:33-57): an object whose title is text.
 */
function caseFileProblems(file: unknown): CaseFileProblem[] {
  if (!isPlainObject(file)) return [{ problem: "not an object" }];
  const problems: CaseFileProblem[] = [];
  if (!file.title && !file.rulingOptions) problems.push({ problem: "no title or ruling options" });
  for (const field of TEXT_FIELDS)
    if (present(file[field]) && typeof file[field] !== "string") problems.push({ field, problem: "not a string" });
  for (const field of CHAIN_ID_FIELDS)
    if (present(file[field]) && !isChainId(file[field])) problems.push({ field, problem: "not a chain id" });
  const { aliases, rulingOptions, realityQuestion } = file;
  if (present(aliases)) {
    if (!isPlainObject(aliases)) problems.push({ field: "aliases", problem: "not an object" });
    else if (Object.values(aliases).some((name) => present(name) && typeof name !== "string"))
      problems.push({ field: "aliases", problem: "not a string" });
  }
  if (present(rulingOptions)) {
    if (!isPlainObject(rulingOptions)) problems.push({ field: "rulingOptions", problem: "not an object" });
    else {
      const { type, titles, reserved } = rulingOptions;
      if (typeof type !== "string") problems.push({ field: "rulingOptions.type", problem: "not a string" });
      if (titles !== undefined && (!Array.isArray(titles) || titles.some((title) => typeof title !== "string")))
        problems.push({ field: "rulingOptions.titles", problem: "not a list of strings" });
      if (reserved !== undefined) {
        if (!isPlainObject(reserved)) problems.push({ field: "rulingOptions.reserved", problem: "not an object" });
        else if (Object.values(reserved).some((title) => typeof title !== "string"))
          problems.push({ field: "rulingOptions.reserved", problem: "not a string" });
      }
    }
  }
  if (present(realityQuestion)) {
    if (!isPlainObject(realityQuestion)) problems.push({ field: "realityQuestion", problem: "not an object" });
    else if (present(realityQuestion.title) && typeof realityQuestion.title !== "string")
      problems.push({ field: "realityQuestion.title", problem: "not a string" });
  }
  return problems;
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function isChainId(value: unknown): boolean {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0;
  return typeof value === "string" && /^[0-9]+$/.test(value);
}

/**
 * S-A6, the cap half: whether untrusted text is within `limit` UTF-16 code units (the JavaScript string length). The
 * limit is a parameter: its value is open decision D7. Throws a RangeError for a limit that is not a non-negative
 * integer.
 */
export function isWithinTextCap(text: string, limit: number): boolean {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("The text cap must be a non-negative integer");
  return text.length <= limit;
}
