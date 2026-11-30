import type { CourtConfig } from "./config.ts";
import { fetchFile, isContentAddressed, toHttpUrl } from "./ipfs.ts";

/**
 * Court policies: master's loadPolicy (src/bootstrap/dataloader.js:348-372, spec 02.5, 05.6) for a URI from
 * readPolicyUri (core/courts.ts), plus a schema check of the policy body (C3). The check only reports: the policy
 * value is master's in every case, so a policy master shows today is never hidden here; what a screen does with a
 * problem is the page's decision (and a product decision, where it differs from today). Memoizing per session, as master's
 * Dataloader does (02.4, quirk DATA-QM1: no retry until reload), is the page hook's.
 *
 * Exports and the screens that use them (spec):
 * - loadPolicy: the court name on the court card (05.2), the stake modal title (05.4), the dashboard Courts card
 *   (04.4); Join Court labels, Description, Summary and Required Skills (05.3); Court Details drawer breadcrumbs,
 *   Description and Summary (05.5); the case page court breadcrumbs and Policies drawer (06.5).
 * - PolicyLoad, PolicyProblem, PolicyField: its result.
 */

/** The policy fields master's screens read. */
export type PolicyField = "name" | "description" | "summary" | "requiredSkills";

/** One problem the schema check reports. No `field`: the body itself is not a JSON object. */
export interface PolicyProblem {
  readonly field?: PolicyField;
  readonly problem: "not an object" | "missing" | "empty" | "not a string";
}

export interface PolicyLoad {
  /**
   * Exactly master's loadPolicy value: the gateway's body as it came (any JSON value, or the text itself when it is
   * not JSON); master's `Invalid Court Data` object when the URI is not content-addressed, the GET fails or the status
   * is not 200; undefined for an empty URI.
   */
  readonly policy: unknown;
  /** Schema problems of the gateway's body; empty for the `Invalid Court Data` object and for an empty URI. */
  readonly problems: readonly PolicyProblem[];
  /** Why master's value is `Invalid Court Data` or undefined (master swallows it); absent when the gateway answered. */
  readonly error?: string;
}

/** Master's fallback (dataloader.js:365-370), a new object per call as on master. */
function invalidCourtData() {
  return {
    description: "Please contact the governance team.",
    name: "Invalid Court Data",
    summary:
      "The data for this court is not formatted correctly or has been tampered since the time of its submission.",
  };
}

/**
 * Master's loadPolicy: an empty URI logs `No URI provided` and gives undefined; a URI that is not content-addressed
 * (core/ipfs.ts, T33#1 included), a failed GET or a status other than 200 gives `Invalid Court Data`, no retry;
 * otherwise the body, unvalidated. The gateway is resolved before master's catch, so a config without one rejects
 * instead of showing `Invalid Court Data`.
 */
export async function loadPolicy(config: CourtConfig, uri: string): Promise<PolicyLoad> {
  if (!uri) {
    console.error("No URI provided");
    return { policy: undefined, problems: [], error: "No URI provided" };
  }
  const url = toHttpUrl(config, uri);
  try {
    if (!isContentAddressed(uri) || url === undefined) throw new Error(`Policy URI is not content-addressed: ${uri}`);
    const { status, data } = await fetchFile(url);
    if (status !== 200) throw new Error(`HTTP Error: Unable to fetch file at ${url}. Returned status code ${status}`);
    return { policy: data, problems: policyProblems(data) };
  } catch (error) {
    return { policy: invalidCourtData(), problems: [], error: (error as Error).message };
  }
}

/** The policy text fields that are optional: master renders a missing one as nothing. */
const optionalTextFields = ["description", "summary", "requiredSkills"] as const;

/**
 * The schema check: only the fields master's screens read, all as text (name as the label, the others as Markdown).
 * - name: court-card.js:96, stake-modal.js:60, courts-list-card.js:31, court-cascader-modal.js:55 and :76,
 *   court-drawer.js:102, case-details-card.jsx:284 (pnk-stats-list-card.js:50 has no importer). Reported when missing
 *   (quirk DATA-Q17), not a string, or empty (a blank label).
 * - description: court-cascader-modal.js:54 and :75, court-drawer.js:101; summary: court-cascader-modal.js:56 and :77,
 *   court-drawer.js:103; requiredSkills: court-cascader-modal.js:57. Missing is fine (nothing shown); present and not
 *   a string (null included) is reported.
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
