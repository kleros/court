import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import type { CaseFileStorage } from "./binding.ts";
import type { CourtConfig } from "./config.ts";
import { AXIOS_ACCEPT, parseJsonLikeAxios, readCapped } from "./ipfs.ts";
import {
  callWallet,
  chainNumber,
  createVoteSession,
  isPlainObject,
  walletAccount,
  type VoteClock,
  type VoteTiming,
  type VoteWallet,
  type WalletError,
} from "./vote.ts";

/**
 * The email notification settings client: the Atlas sign-in, the settings popover's reads and writes (spec 04.9) and
 * the email confirmation screen (spec 04.10). Every request is one of the seven GraphQL documents below, sent byte for
 * byte as the previous app sends them. Every function returns a value and never throws.
 *
 * Sign-in state lives only in storage, under the previous app's two keys and value format, and is derived again on
 * every use (token, stored account, the token's `sub`, its `exp`), never kept per tab: two tabs that write over each
 * other can only end signed out, never signed in as another account. A clear removes only the token it was decided for
 * (the token Atlas refused, or another account's sign-in a re-check read), so a sign-in another tab wrote after that
 * decision stays; a sign-out and an unsubscribe remove the account's sign-in as storage holds it then.
 */

/** Every Atlas request is aborted after this long and answers `timeout`; nothing is retried. */
const ATLAS_TIMEOUT_MS = 30_000;

/** Atlas answers are a few hundred bytes; a longer body is not read past this and counts as `invalid-reply`. */
const ATLAS_REPLY_MAX_BYTES = 1024 * 1024;

/** The documents as the previous app sends them, whitespace included. */
const QUERIES = {
  nonce: "mutation GetNonce($address: Address!) { nonce(address: $address) }",
  login:
    "mutation Login($message: String!, $signature: String!) {\n      login(message: $message, signature: $signature)\n    }",
  user: "query GetUser {\n        user {\n          address\n          email\n          isEmailVerified\n          lastEmailUpdatedAt\n          emailUpdateableAt\n        }\n      }",
  addUser: "mutation AddUser($settings: AddUserSettingsDto!) {\n      addUser(addUserSettings: $settings)\n    }",
  deleteUser: "mutation deleteUser {\n      deleteUser\n    }",
  updateEmail: "mutation UpdateEmail($newEmail: String!) {\n      updateEmail(newEmail: $newEmail)\n    }",
  confirmEmail:
    "mutation ConfirmEmail($confirmEmailInput: ConfirmEmailInput!) {\n      confirmEmail(confirmEmailInput: $confirmEmailInput) {\n        isConfirmed\n        isTokenInvalid\n        isTokenExpired\n      }\n    }",
} as const;

/** The previous app's storage keys: a sign-in it made on the same origin carries over. */
const TOKEN_KEY = "atlas_auth_token";
const ACCOUNT_KEY = "atlas_auth_account";

/** The guard's refusals of a token (Atlas sends the error's class name as `extensions.code`). */
const AUTH_CODES: ReadonlySet<unknown> = new Set(["InvalidTokenError", "ExpiredTokenError", "NoTokenProvidedError"]);

/** The SIWE statement, Version and validity of the message the wallet signs. */
const SIWE_STATEMENT = "Sign In to Kleros with Ethereum.";
const SIWE_VALIDITY_MS = 10 * 60 * 1000;

/** The POST behind every request (default: the global fetch). Only `status` and the body stream are read. */
export type AtlasFetch = (
  url: string,
  init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

/** The connected wallet as the page passes it (the same adapter as VoteWallet); `account` is read when used. */
export type AtlasWallet = Pick<VoteWallet, "account" | "signMessage" | "getChainId">;

export interface AtlasSession {
  /** Absent, or throwing on every call: never signed in. */
  readonly storage?: CaseFileStorage;
  readonly fetch: AtlasFetch;
  /** Issued At of the sign-in message, token expiry and the request timeout. */
  readonly clock: VoteClock;
  /** Its walletTimeoutMs bounds each wallet request of the sign-in. */
  readonly timing: VoteTiming;
  /** Internal: accounts (lowercase) with a sign-in, save, resend or unsubscribe in flight. */
  readonly inFlight: Set<string>;
}

type AtlasSessionOptions = {
  readonly storage?: CaseFileStorage;
  readonly fetch?: AtlasFetch;
  readonly clock?: VoteClock;
};

/** One per page session; the clock and wallet timeout as createVoteSession makes them. Options whose fields cannot be
 * read (storage the browser denies) give the defaults and no storage. */
export function createAtlasSession(options: AtlasSessionOptions = {}): AtlasSession {
  let read: AtlasSessionOptions;
  try {
    read = { storage: options.storage, fetch: options.fetch, clock: options.clock };
  } catch {
    read = {};
  }
  const { clock, timing } = createVoteSession({ clock: read.clock });
  return {
    storage: read.storage,
    // Called through a wrapper: the browser's fetch refuses to run as a method of another object.
    fetch: read.fetch ?? ((url, init) => fetch(url, init)),
    clock,
    timing,
    inFlight: new Set(),
  };
}

/** Whether the build names an Atlas API; without one the popover and the confirmation screen have nothing to call. */
export function atlasConfigured(config: CourtConfig): boolean {
  return atlasUrl(config) !== undefined;
}

function atlasUrl(config: CourtConfig): string | undefined {
  try {
    const url: unknown = config.atlasUrl;
    return typeof url === "string" && url !== "" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** A connected account in EIP-55, or undefined for anything else, the zero address included (no request then). */
function connectedAccount(value: unknown): Address | undefined {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) return undefined;
  const account = getAddress(value);
  return account === zeroAddress ? undefined : account;
}

// ---------------------------------------------------------------------------------------------------------------
// Sign-in state

export type AtlasSignIn =
  | {
      readonly signedIn: true;
      readonly account: Address;
      /** When the token expires (its `exp`, in ms); absent when it carries no number there. */
      readonly expiresAt?: number;
    }
  | {
      readonly signedIn: false;
      /** `none` also covers storage that is missing or throws, and a token stored without its account. */
      readonly reason: "not-configured" | "no-account" | "none" | "other-account" | "expired";
    };

interface StoredSignIn {
  readonly token: string;
  /** As stored (the previous app's value is the account in lowercase); null when the key is missing. */
  readonly account: string | null;
  readonly sub: string;
  readonly exp: unknown;
}

/** The token's payload, decoded as the previous app does (base64url of the second segment, no signature check), with
 * `sub` an address; undefined when it does not decode to that. */
function tokenPayload(token: string): { readonly sub: string; readonly exp: unknown } | undefined {
  try {
    const base64Url = token.split(".")[1] as string;
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "===".slice((base64.length + 3) % 4);
    const payload: unknown = JSON.parse(atob(padded));
    if (!isPlainObject(payload)) return undefined;
    const { sub, exp } = payload;
    return typeof sub === "string" && isAddress(sub, { strict: false }) ? { sub, exp } : undefined;
  } catch {
    return undefined;
  }
}

/** Removes both keys, but only while storage still holds `token` (no await between the check and the removal). */
function clearIfStored(storage: CaseFileStorage | undefined, token: string): void {
  try {
    if (storage === undefined || storage.getItem(TOKEN_KEY) !== token) return;
    storage.removeItem(TOKEN_KEY);
    storage.removeItem(ACCOUNT_KEY);
  } catch {
    // Storage that throws holds no sign-in this module can use.
  }
}

/** The stored sign-in. A token that does not decode, or a stored account that is not an address, is removed and
 * counts as none; storage errors count as none. */
function readStored(storage: CaseFileStorage | undefined): StoredSignIn | undefined {
  if (storage === undefined) return undefined;
  try {
    const token = storage.getItem(TOKEN_KEY);
    if (typeof token !== "string") return undefined;
    const account = storage.getItem(ACCOUNT_KEY);
    const payload = tokenPayload(token);
    if (payload === undefined || (account !== null && !isAddress(account, { strict: false }))) {
      clearIfStored(storage, token);
      return undefined;
    }
    return { token, account, sub: payload.sub, exp: payload.exp };
  } catch {
    return undefined;
  }
}

/** Removes the stored sign-in when its account or its token's `sub` is `account` (any letter case); another
 * account's sign-in stays. */
function removeSignInOf(storage: CaseFileStorage | undefined, account: string): void {
  const stored = readStored(storage);
  const wanted = account.toLowerCase();
  if (stored !== undefined && (stored.account?.toLowerCase() === wanted || stored.sub.toLowerCase() === wanted))
    clearIfStored(storage, stored.token);
}

type SignInState =
  | { readonly signedIn: true; readonly token: string; readonly expiresAt?: number }
  | { readonly signedIn: false; readonly reason: "none" | "expired" | "other-account" };

/** A sign-in is for `account` when its stored account and the token's `sub` are both `account` (any letter case),
 * and holds while its `exp` is not past at `now` (the previous app's rule: a token without `exp` does not expire). */
function judge(signIn: StoredSignIn & { readonly account: string }, account: Address, now: number): SignInState {
  const wanted = account.toLowerCase();
  if (signIn.account.toLowerCase() !== wanted || signIn.sub.toLowerCase() !== wanted)
    return { signedIn: false, reason: "other-account" };
  const { exp } = signIn;
  if (exp && (exp as number) < now / 1000) return { signedIn: false, reason: "expired" };
  return typeof exp === "number" && Number.isFinite(exp)
    ? { signedIn: true, token: signIn.token, expiresAt: exp * 1000 }
    : { signedIn: true, token: signIn.token };
}

/** The stored sign-in with its account. A token without its account is a sign-in another tab is still writing, or
 * one cut short: undefined (not signed in), and kept. */
function storedWithAccount(session: AtlasSession): (StoredSignIn & { readonly account: string }) | undefined {
  const stored = readStored(session.storage);
  return stored === undefined || stored.account === null ? undefined : { ...stored, account: stored.account };
}

function signInState(session: AtlasSession, account: Address): SignInState {
  const stored = storedWithAccount(session);
  return stored === undefined ? { signedIn: false, reason: "none" } : judge(stored, account, session.clock.now());
}

function publicState(state: SignInState, account: Address): AtlasSignIn {
  if (!state.signedIn) return { signedIn: false, reason: state.reason };
  return state.expiresAt === undefined
    ? { signedIn: true, account }
    : { signedIn: true, account, expiresAt: state.expiresAt };
}

/** Whether this browser is signed in to Atlas for `account` (the popover's Sign In or settings, spec 04.9). Reads
 * storage only; changes nothing but a malformed stored value, which it removes. */
export function readAtlasSignIn(session: AtlasSession, config: CourtConfig, account: string): AtlasSignIn {
  try {
    if (!atlasConfigured(config)) return { signedIn: false, reason: "not-configured" };
    const connected = connectedAccount(account);
    if (connected === undefined) return { signedIn: false, reason: "no-account" };
    return publicState(signInState(session, connected), connected);
  } catch {
    return { signedIn: false, reason: "none" };
  }
}

/**
 * readAtlasSignIn, which the page calls when the connected account changes, on focus and on every storage event,
 * whatever the event carries: the answer comes from storage alone, and no request is sent. A sign-in stored for
 * another account (any letter case) is removed, at the first re-check of a page too, so an account change always
 * signs out. The removal takes only the token this re-check read: a sign-in written after that read stays. Without a
 * connected account nothing is removed (a wallet still reconnecting after a reload has none yet).
 */
export function recheckAtlasSignIn(session: AtlasSession, config: CourtConfig, account: string): AtlasSignIn {
  try {
    if (!atlasConfigured(config)) return { signedIn: false, reason: "not-configured" };
    const connected = connectedAccount(account);
    if (connected === undefined) return { signedIn: false, reason: "no-account" };
    const stored = storedWithAccount(session);
    if (stored === undefined) return { signedIn: false, reason: "none" };
    if (stored.account.toLowerCase() !== connected.toLowerCase()) clearIfStored(session.storage, stored.token);
    return publicState(judge(stored, connected, session.clock.now()), connected);
  } catch {
    return { signedIn: false, reason: "none" };
  }
}

/** Signs `account` out in this browser (the wallet's Disconnect): its sign-in is removed, another account's stays.
 * Answers `account`'s state after it. */
export function clearAtlasSignIn(session: AtlasSession, config: CourtConfig, account: string): AtlasSignIn {
  try {
    if (!atlasConfigured(config)) return { signedIn: false, reason: "not-configured" };
    const connected = connectedAccount(account);
    if (connected === undefined) return { signedIn: false, reason: "no-account" };
    removeSignInOf(session.storage, connected);
    return publicState(signInState(session, connected), connected);
  } catch {
    return { signedIn: false, reason: "none" };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Transport

/** Why an Atlas request gave no answer this module can use. */
export type AtlasRequestError =
  /** Atlas answered with errors: `message` is its first text, as Atlas wrote it. */
  | "refused"
  /** A status outside 200-299: `status`. */
  | "http-error"
  /** No answer within ATLAS_TIMEOUT_MS; the request was aborted. */
  | "timeout"
  | "network-error"
  /** A 2xx answer that is not the JSON this request expects. */
  | "invalid-reply";

type Reply =
  | { readonly kind: "data"; readonly data: unknown }
  | { readonly kind: "refused"; readonly message?: string; readonly authRefused: boolean }
  | { readonly kind: "http-error"; readonly status: number; readonly authRefused: boolean }
  | { readonly kind: "timeout" | "network-error" | "invalid-reply" };

/** A body as the previous app reads a 2xx one: any `errors` is a refusal; `data` otherwise. */
function readReply(text: string): Reply {
  const parsed = parseJsonLikeAxios(text);
  if (parsed === undefined || !isPlainObject(parsed.json)) return { kind: "invalid-reply" };
  const { errors, data } = parsed.json;
  if (!errors) return { kind: "data", data };
  const list: unknown[] = Array.isArray(errors) ? errors : [];
  const first = list[0];
  const message = isPlainObject(first) && typeof first.message === "string" ? first.message : undefined;
  const authRefused = list.some(
    (error) => isPlainObject(error) && isPlainObject(error.extensions) && AUTH_CODES.has(error.extensions.code),
  );
  return message === undefined ? { kind: "refused", authRefused } : { kind: "refused", message, authRefused };
}

/** A status outside 200-299 is the answer by itself. Its body is read (bounded like any body) only for an auth error
 * code, and one that cannot be read carries none; HTTP 401 refuses the token without it. */
async function statusReply(response: Response, status: number): Promise<Reply> {
  if (status === 401) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "http-error", status, authRefused: true };
  }
  const bytes = await readCapped(response, ATLAS_REPLY_MAX_BYTES).catch(() => undefined);
  const reply = bytes === undefined ? undefined : readReply(new TextDecoder().decode(bytes));
  return { kind: "http-error", status, authRefused: reply?.kind === "refused" && reply.authRefused };
}

/** One POST of `{query, variables}` (that key order) with the previous app's headers, the bearer token only when given;
 * bounded by ATLAS_TIMEOUT_MS on the session clock, body read included. Never rejects. */
async function post(
  session: AtlasSession,
  url: string,
  query: string,
  variables: Record<string, unknown>,
  token?: string,
): Promise<Reply> {
  const abort = new AbortController();
  const stop = new AbortController();
  const headers: Record<string, string> = { Accept: AXIOS_ACCEPT, "Content-Type": "application/json" };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  const body = JSON.stringify({ query, variables });
  const attempt = (async (): Promise<Reply> => {
    try {
      const response = await session.fetch(url, { method: "POST", headers, body, signal: abort.signal });
      const status = response.status;
      if (!(status >= 200 && status < 300)) return await statusReply(response, status);
      const bytes = await readCapped(response, ATLAS_REPLY_MAX_BYTES);
      return bytes === undefined ? { kind: "invalid-reply" } : readReply(new TextDecoder().decode(bytes));
    } catch {
      return { kind: "network-error" };
    }
  })();
  const timeout = session.clock.sleep(ATLAS_TIMEOUT_MS, stop.signal).then((): Reply => {
    if (!stop.signal.aborted) abort.abort();
    return { kind: "timeout" };
  });
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    stop.abort();
  }
}

type RequestFailure = {
  readonly error: AtlasRequestError;
  readonly message?: string;
  readonly status?: number;
};

function requestFailure(reply: Exclude<Reply, { kind: "data" }>): RequestFailure {
  if (reply.kind === "refused")
    return reply.message === undefined ? { error: "refused" } : { error: "refused", message: reply.message };
  if (reply.kind === "http-error") return { error: "http-error", status: reply.status };
  return { error: reply.kind };
}

/** Whether Atlas refused the token of an authenticated request (an auth error code, whatever the status, or HTTP
 * 401); the sign-in is then removed if storage still holds that token. */
function tokenRefused(session: AtlasSession, reply: Reply, token: string): boolean {
  const refused = (reply.kind === "refused" || reply.kind === "http-error") && reply.authRefused;
  if (refused) clearIfStored(session.storage, token);
  return refused;
}

/** Runs `body` while no other sign-in, save, resend or unsubscribe of `account` runs in this session; else `busy()`
 * with nothing sent. Released on every outcome. */
async function oneAtATime<T>(
  session: AtlasSession,
  account: Address,
  body: () => Promise<T>,
  busy: () => T,
): Promise<T> {
  const key = account.toLowerCase();
  if (session.inFlight.has(key)) return busy();
  session.inFlight.add(key);
  try {
    return await body();
  } finally {
    session.inFlight.delete(key);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Sign-in

export type AtlasSignInError =
  | "not-configured"
  | "no-account"
  | "in-flight"
  /** `site` is not a host and an origin. */
  | "invalid-request"
  | AtlasRequestError
  /** The nonce answer holds no nonce. */
  | "no-nonce"
  | WalletError
  /** The wallet answered its chain with something that is not a chain id. */
  | "invalid-chain"
  /** The wallet shows another account than the one the sign-in started for: nothing is signed or stored. */
  | "wrong-account"
  /** The wallet answered the signature with something that is not text. */
  | "invalid-signature"
  /** The login answer holds no `accessToken` text: nothing is stored. */
  | "no-token"
  /** The token does not sign in this account now (it does not decode, names another account, or is already past
   * its `exp` by this device's clock): nothing is stored. */
  | "unusable-token"
  /** The sign-in could not be written to storage. */
  | "storage-unavailable"
  | "failed";

export type AtlasSignInResult =
  | { readonly ok: true; readonly account: Address }
  | { readonly ok: false; readonly error: AtlasSignInError; readonly message?: string; readonly status?: number };

/** The sign-in message, line for line as the previous app's (EIP-4361 without Not Before, Request ID or Resources; no
 * trailing newline). */
function siweMessage(fields: {
  readonly host: string;
  readonly origin: string;
  readonly account: Address;
  readonly chainId: number;
  readonly nonce: unknown;
  readonly now: number;
}): string {
  const issuedAt = new Date(fields.now);
  const expirationTime = new Date(fields.now + SIWE_VALIDITY_MS);
  return [
    `${fields.host} wants you to sign in with your Ethereum account:`,
    fields.account,
    "",
    SIWE_STATEMENT,
    "",
    `URI: ${fields.origin}`,
    "Version: 1",
    `Chain ID: ${fields.chainId}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${issuedAt.toISOString()}`,
    `Expiration Time: ${expirationTime.toISOString()}`,
  ].join("\n");
}

/** The login answer's `accessToken` text: `login` as an object, or as JSON text of one (the previous app reads
 * both). */
function accessToken(data: unknown): string | undefined {
  const login = isPlainObject(data) ? data.login : undefined;
  let parsed: unknown = login;
  if (typeof login === "string") {
    try {
      parsed = JSON.parse(login);
    } catch {
      return undefined;
    }
  }
  const token = isPlainObject(parsed) ? parsed.accessToken : undefined;
  return typeof token === "string" && token !== "" ? token : undefined;
}

/** Writes the sign-in in the previous app's format (the token as is, then the account in lowercase) and reads it
 * back. */
function storeSignIn(session: AtlasSession, token: string, account: Address): boolean {
  const { storage } = session;
  if (storage === undefined) return false;
  try {
    storage.setItem(TOKEN_KEY, token);
    storage.setItem(ACCOUNT_KEY, account.toLowerCase());
    if (storage.getItem(TOKEN_KEY) === token && storage.getItem(ACCOUNT_KEY) === account.toLowerCase()) return true;
  } catch {
    // Reported below.
  }
  clearIfStored(storage, token);
  return false;
}

/**
 * Signs the connected account in to Atlas (the popover's Sign In, spec 04.9): a nonce for the account in EIP-55, the
 * wallet's chain, the sign-in message for `site` (the page passes window.location's host and origin) signed by the
 * wallet with personal_sign, then the login; the token is stored only when the answer holds one for this account and
 * the wallet still shows that account. A wallet or token Atlas refuses (a contract wallet included) is an error
 * value, with Atlas's text in `message` when Atlas sent one.
 */
export async function signInToAtlas(
  session: AtlasSession,
  config: CourtConfig,
  wallet: AtlasWallet,
  site: { readonly host: string; readonly origin: string },
): Promise<AtlasSignInResult> {
  const fail = (error: AtlasSignInError): AtlasSignInResult => ({ ok: false, error });
  try {
    const url = atlasUrl(config);
    if (url === undefined) return fail("not-configured");
    const account = connectedAccount(walletAccount(wallet));
    if (account === undefined) return fail("no-account");
    // The signature is asked and the login sent only while the wallet shows the account the message names; a token
    // answered after the wallet moved on is dropped.
    const shown = () => walletAccount(wallet) === account;
    return await oneAtATime(
      session,
      account,
      async (): Promise<AtlasSignInResult> => {
        const { host, origin } = site;
        if (typeof host !== "string" || typeof origin !== "string" || host === "" || origin === "")
          return fail("invalid-request");
        const nonceReply = await post(session, url, QUERIES.nonce, { address: account });
        if (nonceReply.kind !== "data") return { ok: false, ...requestFailure(nonceReply) };
        const nonce = isPlainObject(nonceReply.data) ? nonceReply.data.nonce : undefined;
        if (!nonce) return fail("no-nonce");
        // The message's times are read before the chain lookup, as in the previous app.
        const now = session.clock.now();
        const chain = await callWallet(session, () => wallet.getChainId());
        if (!chain.ok) return fail(chain.error);
        const chainId = chainNumber(chain.value);
        if (chainId === undefined) return fail("invalid-chain");
        const message = siweMessage({ host, origin, account, chainId, nonce, now });
        if (!shown()) return fail("wrong-account");
        const signed = await callWallet(session, () => wallet.signMessage({ account, message }));
        if (!signed.ok) return fail(signed.error);
        if (typeof signed.value !== "string") return fail("invalid-signature");
        if (!shown()) return fail("wrong-account");
        const login = await post(session, url, QUERIES.login, { message, signature: signed.value });
        if (login.kind !== "data") return { ok: false, ...requestFailure(login) };
        const token = accessToken(login.data);
        if (token === undefined) return fail("no-token");
        if (!shown()) return fail("wrong-account");
        const payload = tokenPayload(token);
        const usable =
          payload !== undefined &&
          judge({ token, account: account.toLowerCase(), ...payload }, account, session.clock.now()).signedIn;
        if (!usable) return fail("unusable-token");
        return storeSignIn(session, token, account) ? { ok: true, account } : fail("storage-unavailable");
      },
      () => fail("in-flight"),
    );
  } catch {
    return fail("failed");
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Email settings

export interface EmailSettings {
  /** The account they were read for (EIP-55). */
  readonly account: Address;
  /** null when Atlas holds no email for the account. */
  readonly email: string | null;
  readonly isEmailVerified: boolean;
  /** When the email may be changed or the verification sent again (ms); null = now. */
  readonly emailUpdateableAt: number | null;
}

export type EmailSettingsError = "not-configured" | "no-account" | "signed-out" | AtlasRequestError | "failed";

export type EmailSettingsResult =
  | { readonly ok: true; readonly settings: EmailSettings }
  | { readonly ok: false; readonly error: EmailSettingsError; readonly message?: string; readonly status?: number };

/** The user answer's fields the popover reads, as the previous app reads them; undefined when `email` or
 * `isEmailVerified` is missing (the query asks for both, so Atlas always sends them) or one is not of its type. */
function readSettings(data: unknown, account: Address): EmailSettings | undefined {
  const user = isPlainObject(data) ? data.user : undefined;
  if (!isPlainObject(user)) return undefined;
  const { email, isEmailVerified, emailUpdateableAt } = user;
  if (email !== null && typeof email !== "string") return undefined;
  if (isEmailVerified !== null && typeof isEmailVerified !== "boolean") return undefined;
  let updateableAt: number | null = null;
  if (emailUpdateableAt) {
    if (typeof emailUpdateableAt !== "string" && typeof emailUpdateableAt !== "number") return undefined;
    updateableAt = new Date(emailUpdateableAt).getTime();
    if (!Number.isFinite(updateableAt)) return undefined;
  }
  return { account, email, isEmailVerified: isEmailVerified === true, emailUpdateableAt: updateableAt };
}

/** The signed-in account's email settings (spec 04.9). Not signed in = `signed-out` with no request; an answer that
 * cannot be read is an error, never settings without an email. */
export async function readEmailSettings(
  session: AtlasSession,
  config: CourtConfig,
  account: string,
): Promise<EmailSettingsResult> {
  try {
    const url = atlasUrl(config);
    if (url === undefined) return { ok: false, error: "not-configured" };
    const connected = connectedAccount(account);
    if (connected === undefined) return { ok: false, error: "no-account" };
    const state = signInState(session, connected);
    if (!state.signedIn) return { ok: false, error: "signed-out" };
    const reply = await post(session, url, QUERIES.user, {}, state.token);
    if (tokenRefused(session, reply, state.token)) return { ok: false, error: "signed-out" };
    if (reply.kind !== "data") return { ok: false, ...requestFailure(reply) };
    const settings = readSettings(reply.data, connected);
    return settings === undefined ? { ok: false, error: "invalid-reply" } : { ok: true, settings };
  } catch {
    return { ok: false, error: "failed" };
  }
}

export type EmailSaveError =
  | "not-configured"
  | "no-account"
  | "in-flight"
  | "signed-out"
  /** The settings passed are not a successful read for this account. */
  | "settings-not-loaded"
  /** validateEmail refuses the email. */
  | "invalid-email"
  /** Resend: the settings hold no email. */
  | "no-email"
  | AtlasRequestError
  /** Atlas answered without `true`. */
  | "not-confirmed"
  | "failed";

export type EmailSaveResult =
  | { readonly ok: true; readonly outcome: "added" | "updated" | "verification-sent" }
  | {
      readonly ok: false;
      readonly error: EmailSaveError;
      readonly message?: string;
      readonly status?: number;
      /** `unchanged`: refused before any request. `unknown`: the request was sent, and Atlas may have changed the
       * stored email even though the answer is an error. */
      readonly state: "unchanged" | "unknown";
    };

/** The settings of a successful read for `account`, or undefined. */
function loadedFor(loaded: unknown, account: Address): EmailSettings | undefined {
  if (!isPlainObject(loaded) || loaded.ok !== true || !isPlainObject(loaded.settings)) return undefined;
  const settings = loaded.settings as unknown as EmailSettings;
  return typeof settings.account === "string" && settings.account.toLowerCase() === account.toLowerCase()
    ? settings
    : undefined;
}

/** One email write, the save's or the resend's (both refuse the same way). */
async function writeEmail(
  session: AtlasSession,
  config: CourtConfig,
  account: string,
  loaded: unknown,
  plan: (settings: EmailSettings) =>
    | { readonly error: "invalid-email" | "no-email" }
    | {
        readonly query: string;
        readonly variables: Record<string, unknown>;
        readonly field: "addUser" | "updateEmail";
        readonly outcome: "added" | "updated" | "verification-sent";
      },
): Promise<EmailSaveResult> {
  const before = (error: EmailSaveError): EmailSaveResult => ({ ok: false, error, state: "unchanged" });
  try {
    const url = atlasUrl(config);
    if (url === undefined) return before("not-configured");
    const connected = connectedAccount(account);
    if (connected === undefined) return before("no-account");
    return await oneAtATime(
      session,
      connected,
      async (): Promise<EmailSaveResult> => {
        const settings = loadedFor(loaded, connected);
        if (settings === undefined) return before("settings-not-loaded");
        const write = plan(settings);
        if ("error" in write) return before(write.error);
        const state = signInState(session, connected);
        if (!state.signedIn) return before("signed-out");
        const reply = await post(session, url, write.query, write.variables, state.token);
        if (tokenRefused(session, reply, state.token)) return { ok: false, error: "signed-out", state: "unknown" };
        if (reply.kind !== "data") return { ok: false, ...requestFailure(reply), state: "unknown" };
        return isPlainObject(reply.data) && reply.data[write.field] === true
          ? { ok: true, outcome: write.outcome }
          : { ok: false, error: "not-confirmed", state: "unknown" };
      },
      () => before("in-flight"),
    );
  } catch {
    return { ok: false, error: "failed", state: "unknown" };
  }
}

/**
 * Saves `email` (the popover's Save, spec 04.9): AddUser when `loaded` (readEmailSettings' result) holds no email,
 * else UpdateEmail. Refused with nothing sent unless `loaded` is a successful read for this account and validateEmail
 * accepts `email`. Atlas's own text of a refusal is in `message`. After a failed request nothing more is sent.
 */
export function saveEmail(
  session: AtlasSession,
  config: CourtConfig,
  account: string,
  email: string,
  loaded: EmailSettingsResult,
): Promise<EmailSaveResult> {
  return writeEmail(session, config, account, loaded, (settings) => {
    if (!validateEmail(email).ok) return { error: "invalid-email" };
    return settings.email != null
      ? { query: QUERIES.updateEmail, variables: { newEmail: email }, field: "updateEmail", outcome: "updated" }
      : { query: QUERIES.addUser, variables: { settings: { email } }, field: "addUser", outcome: "added" };
  });
}

/** Sends the verification email again (the popover's Resend, spec 04.9): UpdateEmail with the email `loaded` holds,
 * as the previous app does. Its success is `verification-sent`, never a save's outcome. */
export function resendVerificationEmail(
  session: AtlasSession,
  config: CourtConfig,
  account: string,
  loaded: EmailSettingsResult,
): Promise<EmailSaveResult> {
  return writeEmail(session, config, account, loaded, (settings) =>
    settings.email
      ? {
          query: QUERIES.updateEmail,
          variables: { newEmail: settings.email },
          field: "updateEmail",
          outcome: "verification-sent",
        }
      : { error: "no-email" },
  );
}

export type UnsubscribeError =
  | "not-configured"
  | "no-account"
  | "in-flight"
  | "signed-out"
  /** The settings passed are not a successful read for this account. */
  | "settings-not-loaded"
  /** The settings hold no email. */
  | "no-email"
  | AtlasRequestError
  | "not-confirmed"
  | "failed";

export type UnsubscribeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: UnsubscribeError; readonly message?: string; readonly status?: number };

/** Deletes the account's Atlas user (the popover's Confirm unsubscribe, spec 04.9). Sends nothing unless `loaded`
 * (readEmailSettings' result) is a successful read for this account holding an email, because deleteUser cannot be
 * undone. On Atlas's `true` the account's sign-in is removed, as in the previous app, whichever token storage holds for
 * it by then: the next action needs a new sign-in. */
export async function unsubscribeFromEmails(
  session: AtlasSession,
  config: CourtConfig,
  account: string,
  loaded: EmailSettingsResult,
): Promise<UnsubscribeResult> {
  try {
    const url = atlasUrl(config);
    if (url === undefined) return { ok: false, error: "not-configured" };
    const connected = connectedAccount(account);
    if (connected === undefined) return { ok: false, error: "no-account" };
    return await oneAtATime(
      session,
      connected,
      async (): Promise<UnsubscribeResult> => {
        const settings = loadedFor(loaded, connected);
        if (settings === undefined) return { ok: false, error: "settings-not-loaded" };
        if (typeof settings.email !== "string" || settings.email === "") return { ok: false, error: "no-email" };
        const state = signInState(session, connected);
        if (!state.signedIn) return { ok: false, error: "signed-out" };
        const reply = await post(session, url, QUERIES.deleteUser, {}, state.token);
        if (tokenRefused(session, reply, state.token)) return { ok: false, error: "signed-out" };
        if (reply.kind !== "data") return { ok: false, ...requestFailure(reply) };
        if (!isPlainObject(reply.data) || reply.data.deleteUser !== true) return { ok: false, error: "not-confirmed" };
        removeSignInOf(session.storage, connected);
        return { ok: true };
      },
      () => ({ ok: false, error: "in-flight" }),
    );
  } catch {
    return { ok: false, error: "failed" };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Pure rules of the popover

/** async-validator 1.11.5's email pattern, the one the previous app's form uses (its `\[` inside the two classes
 * written `[`, the same character). */
const EMAIL_PATTERN =
  /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;

export type EmailCheck = { readonly ok: true } | { readonly ok: false; readonly error: "required" | "invalid" };

/** The email field's rule, as the previous app's form checks it: `required` for an empty value (the form's first
 * message), then `invalid` unless it matches the pattern and is shorter than 255 characters. Nothing is trimmed. */
export function validateEmail(value: unknown): EmailCheck {
  if (typeof value !== "string" || value === "") return { ok: false, error: "required" };
  // The length is checked first so the pattern never runs over a long text; the result is the same.
  return value.length < 255 && EMAIL_PATTERN.test(value) ? { ok: true } : { ok: false, error: "invalid" };
}

/** Whether Save and Resend may be used at `now` (ms): no wait, or the wait is over. */
export function canUpdateEmail(settings: EmailSettings, now: number): boolean {
  try {
    const at = settings.emailUpdateableAt;
    return at === null || now >= at;
  } catch {
    return false;
  }
}

/** The popover's "can be updated again in N minutes": the wait left at `now`, rounded to the nearest minute (0 once
 * it is over, and with less than 30 seconds left). */
export function minutesUntilEmailUpdate(settings: EmailSettings, now: number): number {
  try {
    const at = settings.emailUpdateableAt;
    return at !== null && !(now >= at) ? Math.round((at - now) / 60000) : 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Email confirmation (spec 04.10)

export type EmailConfirmationParams =
  { readonly ok: true; readonly address: string; readonly token: string } | { readonly ok: false };

/** The link's `address` and `token`, as the previous app reads them: from the search when it is not empty, else from
 * the hash after its first `?`. Either missing or empty = not ok. Values are not checked here. */
export function parseEmailConfirmation(location: {
  readonly search: string;
  readonly hash: string;
}): EmailConfirmationParams {
  try {
    const search: unknown = location.search;
    const hash: unknown = location.hash;
    let query = typeof search === "string" ? search : "";
    if (!query && typeof hash === "string" && hash) {
      const index = hash.indexOf("?");
      if (index !== -1) query = hash.substring(index);
    }
    const params = new URLSearchParams(query);
    const address = params.get("address");
    const token = params.get("token");
    return address && token ? { ok: true, address, token } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Every failure is one of these fixed values; no text from Atlas or from the link reaches the screen. */
export type EmailConfirmationOutcome =
  | {
      readonly outcome: "confirmed";
      /** The address the link names and Atlas confirmed (EIP-55), for the screen to name. */
      readonly address: Address;
    }
  | { readonly outcome: "expired" | "invalid" | "failed" | "missing-params" | "not-configured" };

/**
 * Confirms the email of a confirmation link (spec 04.10): ConfirmEmail with the link's values as they are, once per
 * call, with no sign-in or wallet. Atlas's flags are read as the previous app reads them (confirmed, then expired, then
 * invalid), a flag counting only when it is `true`; any other answer, an error included, is `failed`. A confirmed
 * answer for a value that is not an address is `failed` too, so the screen never names anything else.
 */
export async function confirmEmail(
  session: AtlasSession,
  config: CourtConfig,
  params: EmailConfirmationParams,
): Promise<EmailConfirmationOutcome> {
  try {
    const url = atlasUrl(config);
    if (url === undefined) return { outcome: "not-configured" };
    if (!params.ok) return { outcome: "missing-params" };
    const { address, token } = params;
    if (typeof address !== "string" || typeof token !== "string" || !address || !token)
      return { outcome: "missing-params" };
    const reply = await post(session, url, QUERIES.confirmEmail, { confirmEmailInput: { address, token } });
    if (reply.kind !== "data" || !isPlainObject(reply.data)) return { outcome: "failed" };
    const result = reply.data.confirmEmail;
    if (!isPlainObject(result)) return { outcome: "failed" };
    if (result.isConfirmed === true)
      return isAddress(address, { strict: false })
        ? { outcome: "confirmed", address: getAddress(address) }
        : { outcome: "failed" };
    if (result.isTokenExpired === true) return { outcome: "expired" };
    if (result.isTokenInvalid === true) return { outcome: "invalid" };
    return { outcome: "failed" };
  } catch {
    return { outcome: "failed" };
  }
}
