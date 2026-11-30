import { getAddress, keccak256, type Address, type LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import { isRoundTallyFinal } from "./dispute.ts";
import { isDerivedSecretShape, isSecretShape } from "./vote-secrets.ts";
import {
  callWallet,
  walletAccount,
  type VoteClock,
  type VoteSession,
  type VoteWallet,
  type WalletError,
} from "./vote.ts";

/**
 * Justifications: the text a juror sends with a vote or a reveal, and a round's justifications read back. The vote
 * never waits on any of this beyond the bounds below, and no failure here stops a vote (C9, C10, D-50).
 *
 * - Rule (D-51, C17), in one place: REQUIRE_JUSTIFICATION, REQUIRE_TEXT_FOR_REFUSE and MIN_JUSTIFICATION_LENGTH
 *   (justificationRule). A vote or a reveal needs text while REQUIRE_JUSTIFICATION holds; Refuse to Arbitrate needs it
 *   only while REQUIRE_TEXT_FOR_REFUSE holds too; a commit never does (its box is a draft). Text that is needed must
 *   have at least MIN_JUSTIFICATION_LENGTH counted characters; with 0, text other than whitespace (what
 *   String.prototype.trim removes). Text that is not needed is never refused for its length.
 * - Counted characters (the vote panel's counter): the graphemes (Intl.Segmenter) of a cleaned copy of the text: the
 *   characters read as no text removed (as core/look-alike.ts: Default_Ignorable_Code_Point, Bidi_Control, format
 *   characters (Cf), control characters (Cc) other than tab, line feed, vertical tab, form feed and carriage return, and
 *   U+FFFC), but U+200D between a pictograph (with the marks after it) and a pictograph, which joins an emoji sequence
 *   into one grapheme; every run of blank characters (White_Space, U+2800) one space; none at either end. Where no
 *   grapheme segmenter is available: each character of that copy with what joins it by UAX #29 (marks: Extend and
 *   SpacingMark; the pictograph after a U+200D; the second regional indicator of a pair), never fewer than its
 *   graphemes (conjoining jamo, a prepended letter and a conjunct count as more). Only the count uses this copy: text
 *   other than whitespace goes with a vote or reveal as typed, whether needed or not, and the round read shows rows of
 *   any length.
 * - Derived key (D-50, M-CUT; master src/temp/web3-derive-account.js): privateKeyToAccount(keccak256(secret)), the secret
 *   being the stored or new signature of DERIVED_KEY_MESSAGE (core/vote.ts obtainDerivedSecret).
 * - POST (master src/bootstrap/api.js): `<justificationsUrl>/put-justification` with the JSON body
 *   {account (EIP-55), chainId, justification, signature}; justification = {appeal: the round as a number, disputeID:
 *   decimal text, justification: the text as typed, voteIDs: decimal texts ascending}, and signature = the derived key's
 *   signMessage of exactly that object's JSON text, which the body carries byte for byte (C18: voteIDs = the seats of
 *   the castVote that follows; D-32: the text is the box at vote time, sent again on every attempt).
 * - Registration (C10): only when the POST answers 400 with an error text that contains 'derived' (with the single
 *   quotes: no key registered for the account) or equals SENDER_MISMATCH (another key registered), the account signs
 *   registrationMessage(derived address) and the POST is sent again with {account, chainId, derived, derivedSignature,
 *   justification, signature}, at most once per send; the signature is asked only while the wallet shows that account
 *   (M-G3: else `invalid-wallet`, nothing asked). Any other answer, a 5xx, a timeout or a failure: no second
 *   signature, a value.
 * - Timeout (C9): every request is bounded by JUSTIFICATION_TIMEOUT_MS on the session clock; the request is aborted then.
 * - Round read (C13, D-35): `<justificationsUrl>/get-justifications?chainId=&disputeId=&round=`, only for a round
 *   whose tally is final (core/dispute.ts isRoundTallyFinal; else nothing is requested); rows checked one by one, at
 *   most one per seat (the latest by created_at, every digit of its fraction); an error is a value distinct from an
 *   empty round.
 *
 * Exports and the screens that use them (spec):
 * - REQUIRE_JUSTIFICATION, REQUIRE_TEXT_FOR_REFUSE, MIN_JUSTIFICATION_LENGTH, justificationRule, JustificationRule,
 *   JustificationRules: the vote panel's Vote, Reveal and Refuse buttons (disabled with a reason while the text is
 *   missing or short), its counter (counted characters and the minimum) and core/vote-flow.ts.
 * - JUSTIFICATION_TIMEOUT_MS, JustificationResult, JustificationStep, JustificationError: the panel's warning after a
 *   vote whose justification was not sent (07.2, 07.3).
 * - readRoundJustifications, RoundJustification, RoundJustificationsRead: round history's justifications, filed by the
 *   page under each seat's on-chain choice (core/dispute.ts readVote) (06.10.5).
 * - Internal to core (core/vote-flow.ts, not re-exported by core/index.ts): derivedAccount, justificationJson,
 *   postJustification, registrationMessage, SENDER_MISMATCH.
 */

/** D-51: a vote or reveal needs a justification. One-line switch. */
export const REQUIRE_JUSTIFICATION = true;

/** C17 (decided 2026-11-17): Refuse to Arbitrate needs one too (only while REQUIRE_JUSTIFICATION). One-line switch. */
export const REQUIRE_TEXT_FOR_REFUSE = true;

/** D-51: counted characters a needed justification must have (see the module comment); 0 = off. One-line switch. */
export const MIN_JUSTIFICATION_LENGTH = 20;

/** C9: every justification request. */
export const JUSTIFICATION_TIMEOUT_MS = 20_000;

/** The service's answer when the payload's account has another derived key registered (C10). */
export const SENDER_MISMATCH = "The sender address does not match the address in the payload";

export interface JustificationRules {
  readonly requireJustification: boolean;
  readonly requireTextForRefuse: boolean;
  /** Counted characters needed text must have; 0 (or less) = off: text other than whitespace. */
  readonly minJustificationLength: number;
}

const RULES: JustificationRules = {
  requireJustification: REQUIRE_JUSTIFICATION,
  requireTextForRefuse: REQUIRE_TEXT_FOR_REFUSE,
  minJustificationLength: MIN_JUSTIFICATION_LENGTH,
};

export interface JustificationRule {
  /** This vote needs text (see the module comment). */
  readonly required: boolean;
  /** The text holds something other than whitespace (String.prototype.trim). */
  readonly present: boolean;
  /** The text goes with this vote, as typed: a vote or reveal with text present. */
  readonly send: boolean;
  /** Not required, or long enough: at least `minimum` counted characters (present, while `minimum` is 0). False for a
   * value that is not a vote action. */
  readonly canSend: boolean;
  /** Counted characters of the text (see the module comment); 0 for a value that is not text. */
  readonly count: number;
  /** Counted characters this vote needs: the minimum while text is required, else 0. */
  readonly minimum: number;
  /** Why a vote action cannot be sent: `empty` (no counted character), `too-short` (fewer than `minimum`). */
  readonly reason?: "empty" | "too-short";
}

/** Read as no text (as core/look-alike.ts): Default_Ignorable_Code_Point, Bidi_Control, Cf, Cc but tab, line feed,
 * vertical tab, form feed and carriage return, and U+FFFC. */
const NO_TEXT = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Cf}\uFFFC]|[^\P{Cc}\t\n\v\f\r]/u;
/** Blank (as core/look-alike.ts): White_Space and U+2800. */
const BLANKS = /[\p{White_Space}\u2800]+/gu;
const EDGE_SPACE = /^ | $/g;
const JOINER = "\u200D";
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
/** UAX #29 Extend: what may stand between a pictograph and the U+200D that joins it to the next one. */
const EXTEND = /[\p{Grapheme_Extend}\p{Emoji_Modifier}]/u;
/** UAX #29 Extend and SpacingMark (but NOT_SPACING_MARK): joins the character before it. */
const MARK = /[\p{Grapheme_Extend}\p{Emoji_Modifier}\p{Spacing_Mark}\u0E33\u0EB3]/u;
/** The Spacing_Mark characters that UAX #29 leaves out of SpacingMark. */
const NOT_SPACING_MARK =
  /[\u102B\u102C\u1038\u1062-\u1064\u1067-\u106D\u1083\u1087-\u108C\u108F\u109A-\u109C\u1A61\u1A63\u1A64\uAA7B\uAA7D\u{11720}\u{11721}]/u;
const REGIONAL = /\p{Regional_Indicator}/u;

/** The cleaned copy the count reads (see the module comment). */
function cleanedText(text: string): string {
  const characters = Array.from(text);
  let cleaned = "";
  /** The last character other than an Extend one is a pictograph. */
  let afterPictograph = false;
  characters.forEach((character, index) => {
    if (character === JOINER) {
      if (afterPictograph && PICTOGRAPH.test(characters[index + 1] ?? "")) cleaned += character;
      afterPictograph = false;
      return;
    }
    if (!EXTEND.test(character)) afterPictograph = PICTOGRAPH.test(character);
    if (!NO_TEXT.test(character)) cleaned += character;
  });
  return cleaned.replace(BLANKS, " ").replace(EDGE_SPACE, "");
}

/** Where no grapheme segmenter is available: the cleaned copy's characters but those UAX #29 joins to the one before
 * (see the module comment). */
function joinedCharacters(cleaned: string): number {
  let count = 0;
  let previous: string | undefined;
  /** The previous character is a regional indicator that opens a pair. */
  let pairOpen = false;
  for (const character of cleaned) {
    const regional = REGIONAL.test(character);
    const joins =
      previous !== undefined &&
      (character === JOINER ||
        (MARK.test(character) && !NOT_SPACING_MARK.test(character)) ||
        (previous === JOINER && PICTOGRAPH.test(character)) ||
        (pairOpen && regional));
    if (!joins) count++;
    pairOpen = regional && !pairOpen;
    previous = character;
  }
  return count;
}

/** Counted characters (see the module comment). */
function countedCharacters(text: string): number {
  const cleaned = cleanedText(text);
  let segmenter: Intl.Segmenter | undefined;
  try {
    segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  } catch {
    segmenter = undefined;
  }
  return segmenter === undefined ? joinedCharacters(cleaned) : Array.from(segmenter.segment(cleaned)).length;
}

/**
 * The can-send rule (D-51, C17). `action`: commit, vote (open court) or reveal (hidden court); `refuse`: the vote sends
 * ruling 0 (Refuse to Arbitrate) for every seat; `text`: the justification box. `rules` defaults to the three
 * constants.
 */
export function justificationRule(
  input: { readonly action: unknown; readonly refuse: unknown; readonly text: unknown },
  rules: JustificationRules = RULES,
): JustificationRule {
  try {
    const { action, refuse, text } = input;
    const present = typeof text === "string" && text.trim().length > 0;
    const count = typeof text === "string" ? countedCharacters(text) : 0;
    if (action !== "commit" && action !== "vote" && action !== "reveal")
      return { required: false, present, send: false, canSend: false, count, minimum: 0 };
    const voting = action !== "commit";
    const required =
      voting && rules.requireJustification === true && (refuse !== true || rules.requireTextForRefuse === true);
    const least = rules.minJustificationLength;
    const minimum = required && typeof least === "number" && least > 0 ? least : 0;
    const canSend = !required || (minimum > 0 ? count >= minimum : present);
    return {
      required,
      present,
      send: voting && present,
      canSend,
      count,
      minimum,
      ...(canSend ? {} : { reason: count === 0 ? "empty" : "too-short" }),
    };
  } catch {
    return { required: false, present: false, send: false, canSend: false, count: 0, minimum: 0 };
  }
}

/** The derived key of a secret: privateKeyToAccount(keccak256(secret)); undefined for a secret that is not one. */
export function derivedAccount(secret: unknown): LocalAccount | undefined {
  if (!isDerivedSecretShape(secret)) return undefined;
  try {
    return privateKeyToAccount(keccak256(secret));
  } catch {
    return undefined;
  }
}

/** The registration message the account signs (master src/bootstrap/api.js:22), verbatim. */
export function registrationMessage(derived: Address): string {
  return `Sign this to confirm derived account address ${derived}. This will be used to provide justifications.`;
}

const ascending = (ids: readonly bigint[]) => [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The justification object's JSON text, keys in this order: appeal, disputeID, justification, voteIDs (M-CUT). */
export function justificationJson(request: {
  readonly round: bigint;
  readonly disputeId: bigint;
  readonly text: string;
  readonly voteIDs: readonly bigint[];
}): string {
  return JSON.stringify({
    appeal: Number(request.round),
    disputeID: request.disputeId.toString(),
    justification: request.text,
    voteIDs: ascending(request.voteIDs).map(String),
  });
}

export type JustificationStep =
  /** No justification service configured. */
  | "service"
  /** The derived-key signature. */
  | "key"
  | "post"
  /** The account's registration signature (C10). */
  | "registration-signature"
  /** The POST with the registration. */
  | "registration";

export type JustificationError =
  | "unavailable"
  | "timeout"
  | "network-error"
  /** The service answered with another status than 200 (`status`, and its error text as `message`). */
  | "refused"
  | "invalid-signature"
  | "invalid-wallet"
  | "failed"
  | WalletError;

export type JustificationResult =
  /** Sent (200); `registered`: after the registration. */
  | { readonly ok: true; readonly registered: boolean }
  | {
      readonly ok: false;
      readonly step: JustificationStep;
      readonly error: JustificationError;
      readonly status?: number;
      readonly message?: string;
    };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The service base URL, or undefined when none is configured. */
export function justificationsUrl(config: CourtConfig): string | undefined {
  try {
    const url: unknown = config.justificationsUrl;
    return typeof url === "string" && url !== "" ? url : undefined;
  } catch {
    return undefined;
  }
}

type HttpAnswer =
  | { readonly ok: true; readonly status: number; readonly body: string }
  | { readonly ok: false; readonly error: "timeout" | "network-error" };

const systemSleep: VoteClock["sleep"] = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** One request bounded by JUSTIFICATION_TIMEOUT_MS on `sleep` (C9): aborted then, and the answer is `timeout`. */
async function httpRequest(sleep: VoteClock["sleep"], url: string, init: RequestInit): Promise<HttpAnswer> {
  const abort = new AbortController();
  const stop = new AbortController();
  const attempt = (async (): Promise<HttpAnswer> => {
    try {
      const response = await fetch(url, { ...init, signal: abort.signal });
      return { ok: true, status: response.status, body: await response.text() };
    } catch {
      return { ok: false, error: "network-error" };
    }
  })();
  const timeout = sleep(JUSTIFICATION_TIMEOUT_MS, stop.signal).then((): HttpAnswer => {
    if (!stop.signal.aborted) abort.abort();
    return { ok: false, error: "timeout" };
  });
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    stop.abort();
  }
}

/** The service's `{error}` text of a refusal, if the body has one. */
function errorText(body: string): string | undefined {
  try {
    const value: unknown = JSON.parse(body);
    return isPlainObject(value) && typeof value.error === "string" ? value.error : undefined;
  } catch {
    return undefined;
  }
}

/** C10: the service's answers that call for the registration. */
const needsRegistration = (status: number, message: string | undefined) =>
  status === 400 && message !== undefined && (message.includes("'derived'") || message === SENDER_MISMATCH);

export interface JustificationPost {
  readonly result: JustificationResult;
  /** The account was asked for the registration signature (the caller allows it once per send). */
  readonly asked: boolean;
}

/**
 * Sends one justification (see the module comment): the POST, and the registration when the service asks for it and
 * `mayRegister`. Never rejects.
 */
export async function postJustification(
  session: VoteSession,
  config: CourtConfig,
  wallet: VoteWallet,
  request: {
    readonly chainId: CourtChainId;
    readonly disputeId: bigint;
    readonly round: bigint;
    readonly account: Address;
    readonly voteIDs: readonly bigint[];
    readonly text: string;
    readonly key: LocalAccount;
    readonly mayRegister: boolean;
  },
): Promise<JustificationPost> {
  let asked = false;
  try {
    const url = justificationsUrl(config);
    if (url === undefined) return { result: { ok: false, step: "service", error: "unavailable" }, asked };
    const { chainId, disputeId, round, voteIDs, text, key } = request;
    if (!isCourtChainId(chainId)) return { result: { ok: false, step: "post", error: "failed" }, asked };
    const account = getAddress(request.account);
    const json = justificationJson({ round, disputeId, text, voteIDs });
    const signature = await key.signMessage({ message: json });
    const head = `{"account":${JSON.stringify(account)},"chainId":${chainId},`;
    const tail = `"justification":${json},"signature":${JSON.stringify(signature)}}`;
    const post = (body: string) =>
      httpRequest(session.clock.sleep, `${url}/put-justification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    const first = await post(head + tail);
    if (!first.ok) return { result: { ok: false, step: "post", error: first.error }, asked };
    if (first.status === 200) return { result: { ok: true, registered: false }, asked };
    const message = errorText(first.body);
    const refused = {
      ok: false,
      step: "post",
      error: "refused",
      status: first.status,
      ...(message === undefined ? {} : { message }),
    } as const;
    if (!needsRegistration(first.status, message) || !request.mayRegister) return { result: refused, asked };

    // M-G3: asked only while the wallet shows the payload's account (no await between the check and the request).
    if (walletAccount(wallet) !== account)
      return { result: { ok: false, step: "registration-signature", error: "invalid-wallet" }, asked };
    asked = true;
    const derived = getAddress(key.address);
    const confirmed = await callWallet(session, () =>
      wallet.signMessage({ account, message: registrationMessage(derived) }),
    );
    if (!confirmed.ok) return { result: { ok: false, step: "registration-signature", error: confirmed.error }, asked };
    if (!isSecretShape(confirmed.value))
      return { result: { ok: false, step: "registration-signature", error: "invalid-signature" }, asked };
    const registration = `"derived":${JSON.stringify(derived)},"derivedSignature":${JSON.stringify(confirmed.value)},`;
    const second = await post(head + registration + tail);
    if (!second.ok) return { result: { ok: false, step: "registration", error: second.error }, asked };
    if (second.status === 200) return { result: { ok: true, registered: true }, asked };
    const secondMessage = errorText(second.body);
    return {
      result: {
        ok: false,
        step: "registration",
        error: "refused",
        status: second.status,
        ...(secondMessage === undefined ? {} : { message: secondMessage }),
      },
      asked,
    };
  } catch {
    return { result: { ok: false, step: "post", error: "failed" }, asked };
  }
}

export interface RoundJustification {
  readonly voteID: bigint;
  readonly text: string;
  /** The row's created_at as the service wrote it. */
  readonly createdAt?: string;
}

export type RoundJustificationsRead =
  | {
      readonly ok: true;
      /** At most one per seat (the latest), by vote ID. */
      readonly justifications: readonly RoundJustification[];
      /** Rows left out: not a justification row, another dispute or round, a seat the round does not have, or an
       * earlier row of a seat. */
      readonly skipped: number;
    }
  | {
      readonly ok: false;
      readonly error:
        | "invalid-request"
        /** The round's tally is not final (D-35): nothing was requested. */
        | "round-not-final"
        | "unavailable"
        | "timeout"
        | "network-error"
        /** Another status than 200 (`status`). */
        | "service-error"
        /** A body that is not {payload: {justifications: [...]}}. */
        | "invalid-response";
      readonly status?: number;
    };

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** A row's voteID: a safe non-negative integer number or its decimal text. */
function rowVoteID(value: unknown): bigint | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : undefined;
  if (typeof value === "string" && /^[0-9]{1,15}$/.test(value)) {
    const id = BigInt(value);
    return id <= MAX_SAFE ? id : undefined;
  }
  return undefined;
}

/** A row's created_at: the second it falls in (Date.parse of the text without its fraction) and the fraction's digits
 * without trailing zeros; undefined when it does not parse. Every digit counts (the service writes microseconds). */
interface RowTime {
  readonly second: number;
  readonly fraction: string;
}

function rowTime(createdAt: unknown): RowTime | undefined {
  if (typeof createdAt !== "string") return undefined;
  const match = /(\d{2}:\d{2}:\d{2})\.(\d+)/.exec(createdAt);
  const whole =
    match === null
      ? createdAt
      : `${createdAt.slice(0, match.index)}${match[1]}${createdAt.slice(match.index + match[0].length)}`;
  const second = Date.parse(whole);
  if (Number.isNaN(second)) return undefined;
  const digits = match?.[2] ?? "";
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return { second, fraction: digits.slice(0, end) };
}

/** `a` is at or after `b`; a time that does not parse is before every time that does. */
function notBefore(a: RowTime | undefined, b: RowTime | undefined): boolean {
  if (b === undefined) return true;
  if (a === undefined) return false;
  // Fractions without trailing zeros compare digit by digit as text.
  return a.second !== b.second ? a.second > b.second : a.fraction >= b.fraction;
}

/**
 * A round's justifications (C13). `votesLengths` and `period` are the dispute's (readDisputeRounds, readDispute): the
 * round must be final by isRoundTallyFinal, else `round-not-final` with no request. Never rejects.
 */
export async function readRoundJustifications(
  config: CourtConfig,
  request: {
    readonly chainId: unknown;
    readonly disputeId: unknown;
    readonly round: unknown;
    readonly votesLengths: readonly unknown[];
    readonly period: unknown;
  },
  options: { readonly sleep?: VoteClock["sleep"] } = {},
): Promise<RoundJustificationsRead> {
  try {
    const { chainId, disputeId, round, votesLengths, period } = request;
    if (
      typeof chainId !== "number" ||
      !isCourtChainId(chainId) ||
      typeof disputeId !== "bigint" ||
      disputeId < 0n ||
      typeof round !== "bigint" ||
      round < 0n ||
      !Array.isArray(votesLengths) ||
      votesLengths.length === 0 ||
      !votesLengths.every((length) => typeof length === "bigint") ||
      typeof period !== "number" ||
      round >= BigInt(votesLengths.length)
    )
      return { ok: false, error: "invalid-request" };
    const currentRound = BigInt(votesLengths.length - 1);
    if (!isRoundTallyFinal(round, currentRound, period)) return { ok: false, error: "round-not-final" };
    const roundSize = votesLengths[Number(round)] as bigint;
    const url = justificationsUrl(config);
    if (url === undefined) return { ok: false, error: "unavailable" };
    const answer = await httpRequest(
      options.sleep ?? systemSleep,
      `${url}/get-justifications?chainId=${chainId}&disputeId=${disputeId}&round=${round}`,
      { method: "GET" },
    );
    if (!answer.ok) return { ok: false, error: answer.error };
    if (answer.status !== 200) return { ok: false, error: "service-error", status: answer.status };
    let body: unknown;
    try {
      body = JSON.parse(answer.body);
    } catch {
      return { ok: false, error: "invalid-response" };
    }
    const payload = isPlainObject(body) ? body.payload : undefined;
    const rows = isPlainObject(payload) ? payload.justifications : undefined;
    if (!Array.isArray(rows)) return { ok: false, error: "invalid-response" };

    const group = `${disputeId}-${round}`;
    const latest = new Map<bigint, { row: RoundJustification; time: RowTime | undefined }>();
    let skipped = 0;
    for (const row of rows as unknown[]) {
      const fields = isPlainObject(row) ? row : undefined;
      const voteID = fields === undefined ? undefined : rowVoteID(fields.voteID);
      const text = fields?.justification;
      const createdAt = fields?.created_at;
      const named = fields?.disputeIDAndAppeal;
      if (
        voteID === undefined ||
        voteID >= roundSize ||
        typeof text !== "string" ||
        (named !== undefined && named !== null && named !== group) ||
        (createdAt !== undefined && createdAt !== null && typeof createdAt !== "string")
      ) {
        skipped++;
        continue;
      }
      const time = rowTime(createdAt);
      const entry = {
        row: { voteID, text, ...(typeof createdAt === "string" ? { createdAt } : {}) },
        time,
      };
      const earlier = latest.get(voteID);
      if (earlier !== undefined) skipped++;
      // The latest row of a seat; between equal times, the later row of the answer.
      if (earlier === undefined || notBefore(time, earlier.time)) latest.set(voteID, entry);
    }
    const justifications = [...latest.values()]
      .map((entry) => entry.row)
      .sort((a, b) => (a.voteID < b.voteID ? -1 : a.voteID > b.voteID ? 1 : 0));
    return { ok: true, justifications, skipped };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}
