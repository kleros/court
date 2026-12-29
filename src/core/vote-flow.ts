import { getAddress, type LocalAccount } from "viem";
import type { CourtConfig } from "./config.ts";
import {
  derivedAccount,
  justificationRule,
  justificationsUrl,
  postJustification,
  type JustificationResult,
  type JustificationRule,
} from "./justification.ts";
import { classifyLookAlikes, needsNumber, type LookAlikeResult, type LookAlikeSettings } from "./look-alike.ts";
import { clearJustificationDraft, readStoredDerivedSecret, type VoteWarning } from "./vote-secrets.ts";
import {
  obtainDerivedSecret,
  planVote,
  sendVote,
  sendVoteWith,
  type CastHooks,
  type UnsavedText,
  type VotePlan,
  type VotePlanError,
  type VotePlanRequest,
  type VoteSendResult,
  type VoteSession,
  type VoteWallet,
} from "./vote.ts";

/**
 * The full vote flow: the D-12 vote check's data, then the send with the justification steps. Every outcome is a
 * value; a justification never stops a vote (C9, C10, D-50).
 *
 * Order (M-G1, REVEAL ORDER, C18): every check runs before the first wallet interaction (planVote's checks, the
 * can-send rule of core/justification.ts on the text at check time and again on the text at send time, D-32), except a
 * reveal with no salt stored, whose commit check follows the salt signature (core/vote.ts). Then:
 * - open court: (derived-key signature) -> POST -> castVote;
 * - hidden commit: salt (asked twice when this browser cannot store it, core/vote.ts) -> castCommit (no text: the box
 *   is a draft);
 * - hidden reveal: (salt, when none is stored) -> (derived-key signature) -> per commit group: POST -> castVote.
 * Each POST carries the seats of the castVote that follows: the period and the seats are read again after every POST
 * and every signature; a list that changed is posted once more and read again, and when it changed again that group
 * and the later ones are not sent (`state-changed`): a castVote only sends the list of its last POST (core/vote.ts
 * sendVoteWith); the registration signature (C10) is asked at most once per send. A derived-key
 * signature is asked only when text goes with the vote and a justification service is configured. Every signature is
 * asked of the plan's account while the wallet shows it (M-G3: otherwise none is asked, and the castVote stops with
 * `wrong-account`). The draft is cleared once the vote lands, unless a reveal left a commit group unsent (that group's
 * reveal needs the text too).
 */

export interface VoteCheckRequest extends VotePlanRequest {
  /** The justification box now (the D-51 rule). The text sent is the one submitVote gets, as typed (D-32). */
  readonly text?: unknown;
}

export interface JustificationCheck {
  /** D-51 / C17 on this vote and text (with its counted characters and the minimum). */
  readonly rule: JustificationRule;
  /** Whether a justification service is configured (unavailable: the text is not sent; the vote is). */
  readonly service: "available" | "unavailable";
  /** D-50: the derived-key signature: `sign` = the first justification in this browser (announced in the check);
   * `none` = no text goes with this vote, or no service. */
  readonly derivedKey: "stored" | "sign" | "none";
}

export type VoteCheck =
  | {
      readonly ok: true;
      /** planVote's plan, with `lookAlike` = the plan's rulings shown with their number. */
      readonly plan: VotePlan;
      readonly lookAlike: LookAlikeResult;
      readonly justification: JustificationCheck;
    }
  | {
      readonly ok: false;
      /** `justification-required`: D-51, the box's text fails the can-send rule: no text, or fewer counted characters
       * than the minimum (the button's reason: justificationRule's `reason`). */
      readonly error: VotePlanError | "justification-required";
      readonly max?: string;
      readonly notSent?: VotePlan["notSent"];
    };

/** The classifier's settings, or the defaults when they cannot be read. */
function lookAlikeSettings(settings: { readonly lookAlike?: LookAlikeSettings } | undefined) {
  try {
    return settings?.lookAlike;
  } catch {
    return undefined;
  }
}

/** Every seat of the plan gets Refuse to Arbitrate (ruling 0). */
const refuses = (plan: VotePlan) => plan.groups.length > 0 && plan.groups.every((group) => group.ruling === 0n);

/** A plan for the D-12 dialog: the look-alike classification of its options and `lookAlike` = the plan's rulings shown
 * with their number (every one of them when the classification fails). A plan that only refuses comes back at once with
 * nothing to number: that answer's number and label are the court's own, so its dialog never waits for the table. */
async function withLookAlikes(
  plan: VotePlan,
  settings: { readonly lookAlike?: LookAlikeSettings } | undefined,
): Promise<{ readonly plan: VotePlan; readonly lookAlike: LookAlikeResult }> {
  if (refuses(plan))
    return { plan: { ...plan, lookAlike: [] }, lookAlike: { every: false, rulings: [], positions: [] } };
  const lookAlike: LookAlikeResult = await classifyLookAlikes(plan.options, lookAlikeSettings(settings)).catch(
    () => ({ every: true, reason: "failed" }) as const,
  );
  const shown = [...new Set(plan.groups.map((group) => group.ruling))].filter((ruling) =>
    needsNumber(lookAlike, ruling),
  );
  return { plan: { ...plan, lookAlike: shown }, lookAlike };
}

/**
 * The vote check (no wallet): planVote, the can-send rule, the look-alike classification of the options (the dialog
 * numbers the rulings that need it) and the justification signatures still needed.
 */
export async function prepareVote(
  session: VoteSession,
  config: CourtConfig,
  request: VoteCheckRequest,
  settings: { readonly lookAlike?: LookAlikeSettings } = {},
): Promise<VoteCheck> {
  try {
    const planned = await planVote(session, request);
    if (!planned.ok) return planned;
    const { plan } = planned;
    const rule = justificationRule({ action: plan.action, refuse: refuses(plan), text: request.text });
    if (!rule.canSend) return { ok: false, error: "justification-required" };
    const shown = await withLookAlikes(plan, settings);
    const service = justificationsUrl(config) === undefined ? "unavailable" : "available";
    const derivedKey =
      !rule.send || service === "unavailable"
        ? "none"
        : readStoredDerivedSecret(session.storage, plan.account) === undefined
          ? "sign"
          : "stored";
    return { ok: true, plan: shown.plan, lookAlike: shown.lookAlike, justification: { rule, service, derivedKey } };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** What is known of the text after this result; undefined once it was saved. */
export function unsavedText(result: JustificationResult): UnsavedText | undefined {
  if (result.ok) return undefined;
  if (result.error === "rejected") return "not-signed";
  return result.error === "timeout" || result.error === "network-error" ? "not-confirmed" : "not-saved";
}

/** One justification sent (or not) before a castVote: its seats and what came of it. */
export interface JustificationAttempt {
  readonly voteIDs: readonly bigint[];
  readonly result: JustificationResult;
}

export type VoteSubmitResult =
  | (VoteSendResult & {
      readonly justifications: readonly JustificationAttempt[];
      /** `confirm-again`: the classification for the new plan's dialog (its `lookAlike` holds the plan's rulings shown
       * with their number, as prepareVote's plan does). */
      readonly lookAlike?: LookAlikeResult;
    })
  | {
      readonly ok: false;
      /** D-51: the text at send time fails the can-send rule (nothing was asked of the wallet). */
      readonly error: "justification-required";
      readonly groups: readonly [];
      readonly warnings: readonly [];
      readonly justifications: readonly [];
    };

/**
 * Sends a checked plan with the justification `text` as the box holds it now (see the module comment). Never rejects.
 * `justifications` lists every POST attempt in order (a list read again after a signature is posted again). A
 * `confirm-again` plan comes with the look-alike numbers of its dialog (`settings` as prepareVote's).
 */
export async function submitVote(
  session: VoteSession,
  config: CourtConfig,
  wallet: VoteWallet,
  plan: VotePlan,
  text: unknown,
  settings: { readonly lookAlike?: LookAlikeSettings } = {},
): Promise<VoteSubmitResult> {
  const attempts: JustificationAttempt[] = [];
  const warnings: VoteWarning[] = [];
  try {
    const action: unknown = plan?.action;
    const groups: unknown = plan?.groups;
    const refuse =
      Array.isArray(groups) && groups.length > 0 && groups.every((group: { ruling?: unknown }) => group?.ruling === 0n);
    // A commit sends no text; a value that is not a plan is sendVote's `invalid-plan`.
    if (action !== "vote" && action !== "reveal")
      return { ...(await sendVote(session, config, wallet, plan)), justifications: [] };
    const rule = justificationRule({ action, refuse, text });
    if (!rule.canSend)
      return { ok: false, error: "justification-required", groups: [], warnings: [], justifications: [] };

    const url = justificationsUrl(config);
    let key: LocalAccount | undefined;
    let keyFailure: JustificationResult | undefined;
    let registrationAsked = false;
    const hooks: CastHooks = {
      prepare: async () => {
        if (!rule.send) return false;
        if (url === undefined) {
          keyFailure = { ok: false, step: "service", error: "unavailable" };
          return false;
        }
        const obtained = await obtainDerivedSecret(session, wallet, plan.account);
        if (!obtained.ok) {
          keyFailure = { ok: false, step: "key", error: obtained.error };
          return obtained.error !== "invalid-wallet";
        }
        warnings.push(...obtained.warnings);
        key = derivedAccount(obtained.secret);
        if (key === undefined) keyFailure = { ok: false, step: "key", error: "invalid-signature" };
        return obtained.source === "signed";
      },
      beforeCast: async (voteIDs) => {
        if (!rule.send) return { tookTime: false };
        const seats = [...voteIDs];
        if (key === undefined || typeof text !== "string") {
          const result = keyFailure ?? ({ ok: false, step: "key", error: "failed" } as const);
          attempts.push({ voteIDs: seats, result });
          return { tookTime: false, unsavedText: unsavedText(result) };
        }
        const posted = await postJustification(session, config, wallet, {
          chainId: plan.chainId,
          disputeId: plan.disputeId,
          round: plan.round,
          account: getAddress(plan.account),
          voteIDs: seats,
          text,
          key,
          mayRegister: !registrationAsked,
        });
        if (posted.asked) registrationAsked = true;
        attempts.push({ voteIDs: seats, result: posted.result });
        // A POST takes time whatever its outcome (up to JUSTIFICATION_TIMEOUT_MS, twice with the registration).
        return { tookTime: true, unsavedText: unsavedText(posted.result) };
      },
    };
    const result = await sendVoteWith(session, config, wallet, plan, hooks);
    // The salt found values the dialog did not show (nothing was posted or sent): the new plan, ready for its dialog.
    if (!result.ok && result.error === "confirm-again" && result.plan !== undefined) {
      const shown = await withLookAlikes(result.plan, settings);
      return {
        ...result,
        plan: shown.plan,
        lookAlike: shown.lookAlike,
        warnings: [...result.warnings, ...warnings],
        justifications: attempts,
      };
    }
    // The draft goes once the vote lands for every committed seat: a reveal that left a commit group unsent (another
    // value, re-entry needed) keeps it for that group's reveal.
    const notSent: unknown = plan.notSent;
    const committedLeft =
      Array.isArray(notSent) && notSent.some((entry: { commit?: unknown }) => entry?.commit !== undefined);
    if (result.ok && !committedLeft) {
      const cleared = clearJustificationDraft(session.storage, plan.chainId, plan.account, plan.disputeId);
      if (cleared) warnings.push(cleared);
    }
    return { ...result, warnings: [...result.warnings, ...warnings], justifications: attempts };
  } catch {
    return { ok: false, error: "failed", groups: [], warnings, justifications: attempts };
  }
}
