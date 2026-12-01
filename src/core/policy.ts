import type { CourtConfig } from "./config.ts";
import { fetchConfirmedFile, isContentAddressed, toHttpUrl } from "./ipfs.ts";

/**
 * Court policies: the previous app's loadPolicy (spec 02.5, 05.6) for a URI from readPolicyUri (core/courts.ts), plus a
 * schema check of the policy body (C3). The check only reports: it never changes the policy value (the two rules below
 * can); what a screen does with a problem is the page's decision.
 * Memoizing per session (02.4, quirk DATA-QM1: no retry until reload) and any retry are the page hook's: an automatic
 * retry passes `{ cache: "reload" }`.
 *
 * Two rules of this module's own: a body that is not an object, or whose name is present and not a string, is
 * downloaded once more before it counts (D-58, core/ipfs.ts fetchConfirmedFile); and one call, both downloads and
 * their bodies included, ends after POLICY_TIMEOUT_MS (T01#8) with axios's timeout text. Limit: a body cut at the
 * same byte twice with no declared length, or a short one, still reads as that body (D-58).
 *
 * Exports and the screens that use them:
 * - loadPolicy: the court name on the court card (05.2), the stake modal title (05.4), the dashboard Courts card
 *   (04.4); Join Court labels, Description, Summary and Required Skills (05.3); Court Details drawer breadcrumbs,
 *   Description and Summary (05.5); the case page court breadcrumbs and Policies drawer (06.5).
 * - PolicyLoad, PolicyProblem, PolicyField: its result.
 */

/** The longest one loadPolicy call may take, both downloads and their bodies included. */
const POLICY_TIMEOUT_MS = 20_000;

/** The policy fields the previous app's screens read. */
export type PolicyField = "name" | "description" | "summary" | "requiredSkills";

/** One problem the schema check reports. No `field`: the body itself is not a JSON object. */
export interface PolicyProblem {
  readonly field?: PolicyField;
  readonly problem: "not an object" | "missing" | "empty" | "not a string";
}

export interface PolicyLoad {
  /**
   * The gateway's body as it came (any JSON value, or the text itself when it is not JSON): download 2's body when a
   * second download ran (loadPolicy). The `Invalid Court Data` object when the URI is not content-addressed, a GET
   * fails, a status is not 200, the call runs past POLICY_TIMEOUT_MS or the second download fails; undefined for an
   * empty URI.
   */
  readonly policy: unknown;
  /** Schema problems of the gateway's body; empty for the `Invalid Court Data` object and for an empty URI. */
  readonly problems: readonly PolicyProblem[];
  /**
   * Why the value is `Invalid Court Data` or undefined: `No URI provided`, the URI check's text, a failed GET's own
   * text (download 1's or download 2's, a status other than 200 included), axios's timeout text after
   * POLICY_TIMEOUT_MS, or `Network Error` when both bodies are judged broken and their bytes differ or an answer
   * declares more bytes than it delivered; absent when the gateway answered.
   */
  readonly error?: string;
}

/** The previous app's fallback, a new object per call. */
function invalidCourtData() {
  return {
    description: "Please contact the governance team.",
    name: "Invalid Court Data",
    summary:
      "The data for this court is not formatted correctly or has been tampered since the time of its submission.",
  };
}

/**
 * The previous app's loadPolicy: an empty URI logs `No URI provided` and gives undefined; a URI that is not
 * content-addressed (core/ipfs.ts, T33#1 included), a failed GET, a status other than 200 or a call over
 * POLICY_TIMEOUT_MS gives `Invalid Court Data`; otherwise the body, unvalidated. A body judged broken (brokenFromBytes)
 * is downloaded once more with cache mode 'reload': a body that passes is used; the same bytes, when neither answer
 * declares a Content-Length larger than the bytes it delivered, give the second body's value and problems; a broken
 * second body with different bytes, or an answer declaring more bytes than it delivered, is a failed GET
 * (`Network Error`), and a failed second download keeps its own error text (for example `Request failed with status
 * code 404`). Only `options.cache` is read: the first download's cache mode. The gateway is resolved before the catch,
 * so a config without one rejects instead of showing `Invalid Court Data`.
 */
export async function loadPolicy(
  config: CourtConfig,
  uri: string,
  options: { readonly cache?: "reload" } = {},
): Promise<PolicyLoad> {
  if (!uri) {
    console.error("No URI provided");
    return { policy: undefined, problems: [], error: "No URI provided" };
  }
  const url = toHttpUrl(config, uri);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!isContentAddressed(uri) || url === undefined) throw new Error(`Policy URI is not content-addressed: ${uri}`);
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        // axios's text for a timeout (lib/adapters/xhr.js).
        reject(new Error(`timeout of ${POLICY_TIMEOUT_MS}ms exceeded`));
      }, POLICY_TIMEOUT_MS);
    });
    const download = fetchConfirmedFile(
      url,
      { cache: options.cache, signal: controller.signal },
      ({ status, data }) => {
        if (status !== 200)
          throw new Error(`HTTP Error: Unable to fetch file at ${url}. Returned status code ${status}`);
        const problems = policyProblems(data);
        return { value: { policy: data, problems }, invalid: problems.some(brokenFromBytes) };
      },
    );
    return await Promise.race([download, timeout]);
  } catch (error) {
    return { policy: invalidCourtData(), problems: [], error: (error as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The problems a court screen calls broken (Invalid Court Data; the Dashboard Courts card's "malformed"): the body
 * is not an object, or its name is present and not a string. A missing or blank name and a text field that is not a
 * string are not: the screens show "Court #N" or leave the field out.
 */
function brokenFromBytes({ field, problem }: PolicyProblem): boolean {
  return problem === "not an object" || (field === "name" && problem === "not a string");
}

/** The policy text fields that are optional: a missing one is not reported. */
const optionalTextFields = ["description", "summary", "requiredSkills"] as const;

/**
 * The schema check: only the fields the previous app's screens read, all as text (name as the label, the others as
 * Markdown).
 * - name: reported when missing (quirk DATA-Q17), not a string, or empty (a blank label).
 * - description, summary, requiredSkills: missing is fine (nothing shown); present and not a string (null included)
 *   is reported.
 * - The body itself must be a JSON object: a string (body that is not JSON), an array, a number or null is reported as
 *   not an object (it has no name).
 */
function policyProblems(policy: unknown): PolicyProblem[] {
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) return [{ problem: "not an object" }];
  const fields = policy as Record<string, unknown>;
  const problems: PolicyProblem[] = [];
  const name = fields.name;
  if (!Object.hasOwn(fields, "name")) problems.push({ field: "name", problem: "missing" });
  else if (typeof name !== "string") problems.push({ field: "name", problem: "not a string" });
  else if (name.trim() === "") problems.push({ field: "name", problem: "empty" });
  for (const field of optionalTextFields)
    if (Object.hasOwn(fields, field) && typeof fields[field] !== "string")
      problems.push({ field, problem: "not a string" });
  return problems;
}
