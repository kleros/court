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
import { reviewedScript, type ReviewedScript } from "./dynamic-script-manifest.ts";
import {
  noRulingOptions,
  runScriptStep,
  type ScriptOutcome,
  type ScriptParameters,
  type ScriptRunner,
} from "./dynamic-script.ts";
import { fetchConfirmedFile, fetchFile, isContentAddressed, isFileTooLarge, toHttpUrl, toIpfsPath } from "./ipfs.ts";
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
 * A dispute's case file: the previous app's load (spec 02.3) with the on-chain binding of S-B-bind (core/binding.ts),
 * the boundary schema of T01#0 and a cache of bound files of ruled disputes (T10#0, T16#5). What a screen shows for
 * each status is the page's decision: core returns the file and the status.
 *
 * Status and the file loaded:
 * - verified: the binding read, and the service's pointer names the creation-time file (toIpfsPath on both; an
 *   http(s) URL whose path starts with /ipfs/<CID>, as written and as the URL standard parses it, counts as that path,
 *   for this comparison only).
 * - mismatch: the binding read, and the pointer names another file. Both URIs are returned.
 * - no-pointer: the binding read, and the service answered no pointer or failed.
 *   These three load the creation-time file (the MetaEvidence log the binding names), never the pointer's file.
 * - unverifiable: the binding facts could not be read (`reason`); the previous app's flow: the pointer's file, the
 *   5 s / 120 s loop, the tamper notice.
 * The service GET is the previous app's request (D-14). A load the cache does not serve sends it at the start in every
 * status; the loop repeats it only while unverifiable. The loop repeats a failed file GET in every status and never
 * repeats a binding read. The window starts once the binding read and the first service answer are in. A 2xx file above
 * the per-file byte cap (T22#2, core/ipfs.ts isFileTooLarge) is never repeated: the tamper notice at once.
 *
 * Time limits: a service GET is ended after SERVICE_TIMEOUT_MS and counts as failed, so a file the chain names loads
 * without the service. Every GET sent inside the window is ended at the window's end at the latest.
 *
 * D-58: a body the load steps or the schema flag (`schema`, `script-uri-not-content-addressed`,
 * `script-not-allowlisted`) is downloaded once more in the same attempt, with cache mode 'reload', ended after
 * CONFIRM_TIMEOUT_MS or at the window's end (T01#8; core/ipfs.ts fetchConfirmedFile): a body that passes is used; bytes
 * fetchConfirmedFile confirms as equal give the second body's fallback at once; any other outcome but an over-cap file
 * (above) is a failed GET for the loop. A broken verdict reached once the window is spent gets no second download: a
 * failed GET. The load has one Reality step: the first body that reaches it starts it, a second download's included,
 * and later bodies reuse it.
 *
 * Load steps (02.3.3, 02.3.4 row 1), as in the previous app: the content-address check (core/ipfs.ts, T33#1 included;
 * not content-addressed = the tamper notice at once), the gateway GET (any 2xx body), the legacy key moves, the
 * rulingOptions.type default, then a dynamicScriptURI that is content-addressed and on the reviewed list of the
 * dispute's chain (T13#1: never of a chain the file names), or the tamper notice. Then finishCaseFile:
 * sanitizeRulingOptions on a valid file, then the schema; a file that fails the schema gives the tamper notice and
 * `fallback: "schema"`.
 *
 * A file with a dynamic script passes finishCaseFile without its ruling options, which the script may replace. When the
 * request has a runner, the file with the result of runScriptStep (core/dynamic-script.ts, DR-4) over it then passes
 * finishCaseFile whole (T13#3). A failed script download, an over-cap one included, is a failed GET for the loop and is
 * cut at the window's end; the run, at most one per load, has its own time limit and may go past the window. A run that
 * fails gives the file without ruling options, not the tamper notice: a refused chain read fails it too, and says
 * nothing about the case (duplicate keys do: `script-duplicate-keys`).
 *
 * Registry Reality disputes (getRealityProxy(chainId, arbitrated), core/reality-proxies.ts): the file's script link is
 * ignored (P12: never fetched or run, never a script step, content-addressed or not). A case page load of a valid file
 * then reads the dispute's Reality question from the chain (core/reality-question.ts) and derives the ruling options,
 * `realityQuestion` and the question line from it (core/reality-ruling-options.ts; a file's own `realityQuestion` is
 * replaced, T15#2), and finishCaseFile runs on the derived file (T13#3). A lookup that fails for a transport reason (an
 * attempt's spent 90 s deadline included) is tried again every 5 s inside the same 120 s window, with one request
 * budget for the load: only the lookup, after the service GET while unverifiable; never the binding read or the file
 * GET. A failure a retry cannot change (`invalid`), a missing read RPC or a spent budget ends it at once; then
 * `reality` says why and the file keeps no ruling options (never the tamper notice; the display is the page's). Card
 * loads read no question (cards show title and category only) and drop the file's own `realityQuestion`. Every other
 * dispute's file loses its own `realityQuestion` too, cached copies included: the Reality notice inputs come only from
 * the derivation and the script step (T15#2).
 *
 * Cache (storage passed in through the session; key prefix `@@kleros/court/case-file/v1`, never the previous app's
 * `@@kleros/court/metaevidence/v2`): written only for a ruled dispute whose status is verified, mismatch or no-pointer
 * and whose file passed finishCaseFile with no script left to run, with its status, pointer and binding facts; never
 * for unverifiable, throttled, failed or fallback results. A merged file's entry holds the digest of the script that
 * ran, and is accepted only while this dispute would run that same script. A registry Reality file is written only by a
 * case page load, once derived (T01#7: never after a failed lookup), with a mark on the entry, outside the file
 * (T15#2); a cached one is accepted only with that mark and a derived `realityQuestion` status, and costs no request at
 * all. Read only for ruled disputes. A cached copy is accepted when its stored facts name the same chain, KlerosLiquid,
 * dispute id and the caller's fresh `disputes(id).arbitrated`, its stored status agrees with its stored pointer, and
 * its file passes the same steps, sanitize and schema as a fresh one (finishCaseFile: M-B3 for fresh, cached and merged
 * files alike). The logs themselves are not read again: the stored facts are what this code wrote after reading them;
 * the read checks them against the dispute, it does not prove them.
 */

/** The loop's wait and window: the previous app's, so the service gets the same requests (D-14). */
const RETRY_WAIT_MS = 5000;
const RETRY_WINDOW_MS = 120000;

/** The longest one service GET may take, its body included. */
const SERVICE_TIMEOUT_MS = 20_000;

/** The longest a case file's second download (D-58) may take, its body included; the window's end comes first. */
const CONFIRM_TIMEOUT_MS = 20_000;

/** Old case file keys, moved to their current names as the previous app does. */
const LEGACY_KEYS = [
  ["evidenceDisplayInterfaceURL", "evidenceDisplayInterfaceURI"],
  ["evidenceDisplayInterfaceURLHash", "evidenceDisplayInterfaceHash"],
] as const;

export type CaseFileStatus = BoundStatus | "unverifiable";

/**
 * Why `caseFile` is the tamper notice: `schema` (T01#0, the flagged fallback; a `rulingOptions` that is truthy and not
 * an object gives it at once, before any later step), `uri-not-content-addressed` (the file is not downloaded),
 * `script-uri-not-content-addressed` and `script-not-allowlisted` (the script's link is not content-addressed, or not
 * on the reviewed list of the dispute's chain; the script is not downloaded), `script-mismatch` (its bytes are not the
 * reviewed ones, the same again on a second download; it is not run), `script-duplicate-keys` (it failed on a Reality
 * question whose JSON names a key twice), `file-too-large` (the gateway sent a 2xx body above the per-file byte cap,
 * T22#2; stopped at once, as the same address gives the same bytes), `retry-window` (the 120 s window ran out).
 */
export type CaseFileFallback =
  | "schema"
  | "uri-not-content-addressed"
  | "script-uri-not-content-addressed"
  | "script-not-allowlisted"
  | "script-mismatch"
  | "script-duplicate-keys"
  | "file-too-large"
  | "retry-window";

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

/**
 * What happened to a file's dynamic script (absent for a file without one and for fallback results):
 * - `merged`: it ran, now or before the file was cached, and `caseFile` carries its result.
 * - `failed`: its run failed, or it could not be downloaded inside the window. A new load tries again.
 * - `not-run`: the request has no runner.
 * After the last two, `caseFile` is the file with no ruling options.
 */
export type ScriptStep = "merged" | "failed" | "not-run";

export interface CaseFileRequest {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  /** disputes(id) as readDispute (core/dispute.ts) read it. */
  readonly dispute: Pick<Dispute, "arbitrated" | "ruled">;
  readonly context: ReadContext;
  /** Runs the file's dynamic script. Absent (cards, which show title and category only): the script is not run. */
  readonly runScript?: ScriptRunner;
}

export interface CaseFileLoad {
  readonly status: CaseFileStatus;
  /** Why the binding gave no facts (unverifiable only). */
  readonly reason?: UnverifiableReason;
  /** The file after the load steps and finishCaseFile; the tamper notice when `fallback` is set. */
  readonly caseFile: unknown;
  readonly fallback?: CaseFileFallback;
  /** Schema problems (set with `fallback: "schema"`). */
  readonly problems: readonly CaseFileProblem[];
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

/** A load's fields beside the ones every result sets. */
type LoadFields = Pick<CaseFileLoad, "caseFile"> & Partial<CaseFileLoad>;

/** A file that names a listed script: that script, and the file with its own ruling options. */
interface ScriptedFile {
  readonly script: ReviewedScript;
  readonly file: Record<string, unknown>;
}

/** The load's fields drawn from one downloaded body; `scripted` is set when the file's script is still to run. */
type JudgedFile = LoadFields & { readonly scripted?: ScriptedFile };

/** The previous app's tamper notice title; the case page compares it exactly. */
export const TAMPER_NOTICE_TITLE = "Invalid or tampered case data, refuse to arbitrate.";

/** The previous app's tamper notice, a new object per call. */
function tamperNotice() {
  return {
    description:
      "In case you have an AdBlock enabled, please disable it and refresh the page. It may be preventing the correct working of the page. If that's not the case, the data for this case is not formatted correctly or has been tampered since the time of its submission. Please refresh the page and refuse to arbitrate if the problem persists.",
    title: TAMPER_NOTICE_TITLE,
    rulingOptions: noRulingOptions(),
  };
}

/**
 * The case file of a dispute. The dispute id (a non-negative bigint), the service URL, the gateway, the KlerosLiquid
 * address and the read RPC are checked before the first request; one that is invalid or missing throws.
 */
export async function loadCaseFile(
  config: CourtConfig,
  session: CaseFileSession,
  request: CaseFileRequest,
): Promise<CaseFileLoad> {
  const { chainId, disputeId, dispute, context, runScript } = request;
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
    readPointer(serviceUrl, chainId, disputeId, SERVICE_TIMEOUT_MS),
  ]);
  const facts = binding.ok ? binding.facts : undefined;
  let answer = firstAnswer;
  const result = (fields: LoadFields): CaseFileLoad => ({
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
  const windowLeft = () => start + RETRY_WINDOW_MS - clock.now();
  const repeatService = async (): Promise<void> => {
    if (facts === undefined)
      answer = await readPointer(serviceUrl, chainId, disputeId, Math.min(SERVICE_TIMEOUT_MS, windowLeft()));
  };
  // Between two Reality lookups; false once the window is spent, by the wait or by the service GET.
  const beforeNextLookup = async (): Promise<boolean> => {
    await clock.sleep(RETRY_WAIT_MS);
    if (windowLeft() > 0) await repeatService();
    return windowLeft() > 0;
  };
  // D-58: a GET of a file URL this load already requested is a retry of that download and uses cache mode 'reload';
  // a URL's first GET in the load keeps the browser's default mode.
  const requested = new Set<string>();
  const cacheMode = (url: string): { cache?: "reload" } => {
    const retry = requested.has(url);
    requested.add(url);
    return retry ? { cache: "reload" } : {};
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // T01#8: aborts after `limit` ms or at the window's end, whichever comes first; throws once the window is spent.
  // For the file and script GETs, which never overlap: a new one ends the timer of the one before it, and the caller
  // clears the last.
  const windowSignal = (limit: number): AbortSignal => {
    const left = windowLeft();
    if (left <= 0) throw new Error("The retry window ended before the download could start");
    clearTimeout(timer);
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), Math.min(limit, left));
    return controller.signal;
  };
  // The load's one Reality step, started by the first downloaded body that reaches it; a later body reuses its outcome.
  let step: ReturnType<typeof realityStep> | undefined;
  // The load steps and the schema on one downloaded body; invalid = a fallback drawn from its bytes (D-58).
  const judgeFile = async ({ data }: { readonly data: unknown }): Promise<{ value: JudgedFile; invalid: boolean }> => {
    const prepared = prepareCaseFile(data, chainId, disputeId, entry !== undefined);
    if (prepared.fallback !== undefined)
      return {
        invalid: true,
        value: {
          caseFile: tamperNotice(),
          fallback: prepared.fallback,
          ...(prepared.problems ? { problems: prepared.problems } : {}),
        },
      };
    const { scripted } = prepared;
    if (scripted !== undefined) {
      // Replaced, not removed: a file with neither a title nor options is valid here, as its script may set them.
      const checked = finishCaseFile({ ...scripted.file, rulingOptions: noRulingOptions() });
      if (checked.fallback !== undefined) return { invalid: true, value: checked };
      return { invalid: false, value: { ...checked, script: "not-run", scripted } };
    }
    let finished: ReturnType<typeof finishCaseFile>;
    let reality: RealityStep | undefined;
    if (entry !== undefined && context === "card") {
      finished = finishCaseFile(withoutRealityQuestion(prepared.file));
      reality = { outcome: "not-looked-up" };
    } else if (entry !== undefined && isValidCaseFile(prepared.file)) {
      step ??= realityStep(config, session, { chainId, disputeId, entry }, createLookupBudget(), beforeNextLookup);
      const settled = await step;
      finished = finishCaseFile({ ...prepared.file, ...settled.fields });
      reality = settled.reality;
    } else finished = finishCaseFile(prepared.file);
    return {
      invalid: finished.fallback !== undefined,
      value: { ...finished, ...(finished.fallback || reality === undefined ? {} : { reality }) },
    };
  };
  // What a failed script gives, also when the window ends after an attempt that reached the script step.
  let scriptFailed: LoadFields | undefined;
  for (let attempt = 0; attempt === 0 || clock.now() - start < RETRY_WINDOW_MS; attempt++) {
    try {
      if (attempt > 0) await repeatService();
      const uri: unknown = facts === undefined ? pointerUri(answer, chainId, disputeId) : facts.metaEvidence.uri;
      const text = typeof uri === "string" ? uri : undefined;
      if (!isContentAddressed(uri) || text === undefined)
        return result({ caseFile: tamperNotice(), fallback: "uri-not-content-addressed", uri: text });
      const url = toHttpUrl(config, text) as string;
      let judged: JudgedFile;
      try {
        judged = await fetchConfirmedFile(
          url,
          {
            ...cacheMode(url),
            signal: windowSignal(RETRY_WINDOW_MS),
            confirmSignal: () => windowSignal(CONFIRM_TIMEOUT_MS),
          },
          judgeFile,
        );
      } catch (error) {
        // Only the file GET: an over-cap service answer is a failed service GET and stays in the loop.
        if (isFileTooLarge(error)) return result({ caseFile: tamperNotice(), fallback: "file-too-large", uri: text });
        throw error;
      } finally {
        clearTimeout(timer);
      }
      const { scripted, ...checked } = judged;
      let fields: LoadFields = { ...checked, uri: text };
      if (scripted !== undefined && runScript !== undefined) {
        scriptFailed = { ...fields, script: "failed" };
        const { path, sha256 } = scripted.script;
        const script = {
          url: toHttpUrl(config, path) as string,
          sha256,
          parameters: scriptParameters(config, request, scripted.file),
        };
        try {
          const download = { ...cacheMode(script.url), signal: windowSignal(RETRY_WINDOW_MS) };
          const run = await runScriptStep(runScript, script, download);
          fields = run.outcome === "failed" ? scriptFailed : { ...afterScript(scripted.file, run), uri: text };
        } finally {
          clearTimeout(timer);
        }
      }
      const loaded = result(fields);
      if (
        dispute.ruled &&
        facts !== undefined &&
        loaded.status !== "unverifiable" &&
        loaded.fallback === undefined &&
        (loaded.script === undefined || loaded.script === "merged") &&
        (entry === undefined || loaded.reality?.outcome === "derived")
      )
        writeCachedEntry(session, chainId, disputeId, {
          status: loaded.status,
          pointer: answer.uri,
          facts,
          file: loaded.caseFile,
          ...(entry === undefined ? {} : { realityDerived: true }),
          scriptSha256: scripted?.script.sha256,
        });
      return loaded;
    } catch (error) {
      await clock.sleep(RETRY_WAIT_MS);
      console.warn("Failed to get the evidence:", error);
    }
  }
  return result(scriptFailed ?? { caseFile: tamperNotice(), fallback: "retry-window" });
}

/**
 * What a script receives: the dispute's id and contract, and per chain the id the checked file writes (else the
 * dispute's chain; 0 counts as absent) with our read RPC for it. The file's own RPC and contract fields are not used.
 */
function scriptParameters(
  config: CourtConfig,
  { chainId, disputeId, dispute }: CaseFileRequest,
  file: Record<string, unknown>,
): ScriptParameters {
  const arbitratorChainID = (file.arbitratorChainID || chainId) as number | string;
  const arbitrableChainID = (file.arbitrableChainID || chainId) as number | string;
  // Not readRpcUrl, which throws: a script may need nothing from a chain we have no RPC for.
  const rpcUrl = (id: number | string) => config.rpcUrls[id as number] || null;
  return {
    disputeID: disputeId.toString(),
    arbitrableContractAddress: dispute.arbitrated,
    arbitratorChainID,
    arbitrableChainID,
    arbitratorJsonRpcUrl: rpcUrl(arbitratorChainID),
    arbitrableJsonRpcUrl: rpcUrl(arbitrableChainID),
  };
}

function afterScript(
  file: Record<string, unknown>,
  run: Exclude<ScriptOutcome, { readonly outcome: "failed" }>,
): LoadFields {
  if (run.outcome === "mismatch") return { caseFile: tamperNotice(), fallback: "script-mismatch" };
  if (run.outcome === "duplicate-keys") return { caseFile: tamperNotice(), fallback: "script-duplicate-keys" };
  const finished = finishCaseFile({ ...file, ...run.fields });
  return finished.fallback === undefined ? { ...finished, script: "merged" } : finished;
}

/**
 * A cached copy that passes every check a fresh file passes (for a registry Reality dispute: the entry's derivation
 * mark and a derived `realityQuestion` status too; for a file with a script: the digest of the script this dispute
 * would run now, and a `realityQuestion` only the script step sets); otherwise the entry is removed and undefined.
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
  // Read first: prepareCaseFile drops it from every file but a registry dispute's.
  const realityQuestion = isPlainObject(entry.file) ? entry.file.realityQuestion : undefined;
  const prepared = prepareCaseFile(entry.file, chainId, disputeId, registry);
  const { scripted } = prepared;
  const file = scripted && realityQuestion !== undefined ? { ...scripted.file, realityQuestion } : prepared.file;
  const finished = prepared.fallback === undefined ? finishCaseFile(file) : undefined;
  if (
    finished === undefined ||
    finished.fallback !== undefined ||
    entry.scriptSha256 !== scripted?.script.sha256 ||
    (scripted && realityQuestion !== undefined && !isScriptQuestion(realityQuestion)) ||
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
    ...(scripted ? { script: "merged" } : {}),
  };
}

/** Exactly what the script step sets as `realityQuestion` (core/dynamic-script.ts): a status and nothing else. */
function isScriptQuestion(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === 1 &&
    (value.status === "unverified" || value.status === "unresolvable")
  );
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
 * The Reality step of a case page load: the lookup (core/reality-question.ts), tried again after a transport failure
 * for as long as `beforeNext` gives true; then the derivation. `fields` are what it sets on the file. Never throws.
 */
async function realityStep(
  config: CourtConfig,
  session: CaseFileSession,
  request: RealityRequest,
  budget: LookupBudget,
  beforeNext: () => Promise<boolean>,
): Promise<{ fields: Record<string, unknown>; reality: RealityStep }> {
  for (;;) {
    const lookup = await fetchRealityQuestion(config, session, request, budget);
    if (lookup.ok) {
      const { templateText, questionText, questionId, templateId, invalidText } = lookup.question;
      const derived = deriveRealityRulingOptions(
        { templateText, questionText, questionId, templateId, invalidText },
        request.entry,
      );
      return {
        fields: {
          rulingOptions: derived.rulingOptions,
          realityQuestion: derived.realityQuestion,
          ...(derived.question ? { question: derived.question } : {}),
        },
        reality: { outcome: "derived" },
      };
    }
    if (lookup.failure === "invalid" || !lookup.retry || !(await beforeNext())) {
      const reality: RealityStep =
        lookup.failure === "invalid"
          ? { outcome: "invalid", reason: lookup.reason }
          : { outcome: "unavailable", reason: lookup.reason };
      return {
        fields: {
          rulingOptions: noRulingOptions(),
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
 * An http(s) URL whose path starts with /ipfs/<CID> becomes that path (with its query and fragment); then toIpfsPath.
 * Comparison only. The path counts only when it is, character for character, the path, query and fragment the URL
 * standard parses from the URL (what a browser requests); otherwise the URL is compared as written.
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

/** The service GET, ended after `limit` ms: never rejects; a failed request comes back as `error`. */
async function readPointer(
  serviceUrl: string,
  chainId: CourtChainId,
  disputeId: bigint,
  limit: number,
): Promise<PointerAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit);
  try {
    const { data } = await fetchFile(`${serviceUrl}?chainId=${chainId}&disputeId=${disputeId}`, controller.signal);
    const uri: unknown =
      typeof data === "object" && data !== null ? (data as Record<string, unknown>).metaEvidenceUri : undefined;
    return { uri: uri || undefined };
  } catch (error) {
    return { error };
  } finally {
    clearTimeout(timer);
  }
}

/** The unverifiable path: a failed GET or a missing pointer throws into the loop. */
function pointerUri(answer: PointerAnswer, chainId: CourtChainId, disputeId: bigint): unknown {
  if ("error" in answer) throw answer.error;
  if (!answer.uri) throw new Error(`No MetaEvidence log for disputeId ${disputeId} on chainID ${chainId}`);
  return answer.uri;
}

/**
 * The steps after the gateway GET: the legacy key moves, the rulingOptions.type default and the dynamicScriptURI
 * checks, content-addressed and on the reviewed list of the dispute's chain (not for a registry Reality dispute, P12),
 * on the parsed body in place; for any other dispute the file's own `realityQuestion` is removed first (T15#2). A
 * `rulingOptions` that is truthy, has no `type` and is not an object cannot take the type default: `fallback: "schema"`
 * with the schema's problems at once (the same file gives the same result on every try), before the script checks.
 * `scripted` is set for a file with a listed script, a cached file whose script already ran included. Never throws on
 * data that JSON produces.
 */
function prepareCaseFile(
  data: unknown,
  chainId: CourtChainId,
  disputeId: bigint,
  registry: boolean,
): {
  file: unknown;
  fallback?: "schema" | "script-uri-not-content-addressed" | "script-not-allowlisted";
  problems?: CaseFileProblem[];
  scripted?: ScriptedFile;
} {
  // A null, string, number or boolean body has no keys to move: it passes these steps unchanged, and finishCaseFile
  // flags it like any other bad body.
  if (data === null || typeof data !== "object") return { file: data };
  const file = data as Record<string, unknown>;
  for (const [legacyKey, updatedKey] of LEGACY_KEYS) {
    if (!file[legacyKey]) continue;
    const value = file[legacyKey];
    delete file[legacyKey];
    file[updatedKey] = value;
  }
  // T15#2: the file's own realityQuestion is dropped (fresh, cached and scripted files alike): only the Reality
  // derivation of a registry dispute and the script step set one.
  if (!registry) delete file.realityQuestion;
  const rulingOptions = file.rulingOptions;
  if (rulingOptions && !(rulingOptions as { type?: unknown }).type) {
    if (typeof rulingOptions !== "object") return { file, fallback: "schema", problems: caseFileProblems(file) };
    (rulingOptions as Record<string, unknown>).type = "single-select";
  }
  if (file.dynamicScriptURI && !registry) {
    if (!isContentAddressed(file.dynamicScriptURI)) return { file, fallback: "script-uri-not-content-addressed" };
    const script = reviewedScript(chainId, disputeId, file.dynamicScriptURI);
    return script === undefined ? { file, fallback: "script-not-allowlisted" } : { file, scripted: { script, file } };
  }
  return { file };
}

/**
 * The last step every case file passes, fresh, cached, or merged by the script step or the Reality step (T01#0,
 * T13#3): sanitizeRulingOptions on a valid file, then the schema. Returns the file (a copy with sanitized ruling
 * options) and no problems, or the tamper notice with `fallback: "schema"` and the problems. A ruling option title or
 * reserved label that is a list or has no text form gives the tamper notice and the schema's problems for the file as
 * given. Never throws on data that JSON or structured clone produces.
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

/** The previous app's validity rule: a truthy object with a truthy title or rulingOptions. */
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
 * The previous app's sanitizeRulingOptions, not Reality-specific, with two rules on top. A title or reserved label that
 * is a list throws, so it gives the tamper notice at every depth (T01#0). A stated precision is kept as stated:
 * answerOptions judges it, and offers only Refuse for one it cannot read (M-A3, D-07). A number JSON cannot write back
 * (beyond number range) is kept as its text, so the cached copy stays unreadable too.
 */
function sanitizeRulingOptions(rulingOptions: unknown): Record<string, unknown> {
  if (!isPlainObject(rulingOptions)) return noRulingOptions();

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

/** A title or reserved label as text (String(title)); a list throws. */
function optionText(value: unknown): string {
  if (Array.isArray(value)) throw new TypeError("A ruling option title or reserved label is a list");
  return String(value);
}

/**
 * Fields rendered as text: title, category, description, question, fileURI, fileTypeExtension,
 * evidenceDisplayInterfaceURI and arbitrableInterfaceURI, both turned into URLs.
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

/** Chain ids that scripts and evidence displays get, with our RPC for each. They never choose a reviewed list. */
const CHAIN_ID_FIELDS = ["arbitratorChainID", "arbitrableChainID"] as const;

/**
 * The boundary schema (T01#0): only the fields the previous app's consumers read, each as the type they use it as.
 * Absent and null are fine for every field; fields no consumer reads, and `_v` (any value works), are not checked.
 * - The file: an object with a truthy title or rulingOptions (the validity rule).
 * - TEXT_FIELDS: strings. CHAIN_ID_FIELDS: a non-negative integer or a string of decimal digits.
 * - aliases (an address-to-name map rendered as text): an object of strings (or null).
 * - rulingOptions: an object; type a string; titles a list of strings; reserved an object of strings; precision any
 *   value (answerOptions judges it: M-A3). Always true after sanitizeRulingOptions; checked for callers that merge
 *   after it.
 * - realityQuestion: an object whose title is text.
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
  return typeof value === "string" && /^\d+$/.test(value);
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
