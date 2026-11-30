// @vitest-environment node
import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import {
  canUpdateEmail,
  confirmEmail,
  createAtlasSession,
  minutesUntilEmailUpdate,
  parseEmailConfirmation,
  readAtlasSignIn,
  readEmailSettings,
  saveEmail,
  signInToAtlas,
  unsubscribeFromEmails,
  validateEmail,
  type EmailSettings,
} from "./atlas.ts";
import {
  ATLAS_CONFIG,
  data,
  scriptedAtlas,
  token,
  type AtlasAnswer,
  type SentRequest,
} from "./testing/atlas-fixture.ts";
import { atlasOracle as oracle } from "./testing/atlas-oracle.ts";
import { fakeClock, memoryStorage, recordingWallet } from "./testing/vote-fixture.ts";

// Master's own code (testing/atlas-oracle.ts: atlas-api.js run as it is under axios 1.5.1, the popover's and the
// confirmation screen's rules) and ours on the same inputs: on every row, ours agrees with master's value on what the
// test compares.

const { meta } = oracle;
const ACCOUNT = meta.account as Address;
const TOKEN = token(meta.validPayload);
const TOKEN_KEY = "atlas_auth_token";
const ACCOUNT_KEY = "atlas_auth_account";
const withToken = (text: string) => text.replace("<accessToken>", TOKEN);

/** Our request as the oracle lists it: url, method, the body text and the headers, the token as a marker. */
function asRecorded(request: SentRequest) {
  const headers: Record<string, string> = { ...request.headers };
  if (headers.Authorization !== undefined) {
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    headers.Authorization = "Bearer <token>";
  }
  return { url: request.url, method: request.method.toLowerCase(), body: request.body, headers };
}

function signedIn(items: Map<string, string>) {
  items.set(TOKEN_KEY, TOKEN);
  items.set(ACCOUNT_KEY, ACCOUNT.toLowerCase());
}

function setup(answers: AtlasAnswer[] = [], now = meta.now) {
  const storage = memoryStorage();
  const atlas = scriptedAtlas(answers);
  const session = createAtlasSession({ storage, fetch: atlas.fetch, clock: fakeClock(now) });
  return { storage, atlas, session };
}

const loaded = (email: string | null) =>
  ({ ok: true, settings: { account: ACCOUNT, email, isEmailVerified: false, emailUpdateableAt: null } }) as const;

const SITE = { host: "court.example", origin: "https://court.example" };

describe("oracle fixture", () => {
  it("was generated from master 6df637a with master's library versions", () => {
    expect(meta.master).toBe("6df637a");
    expect(meta.libraries).toEqual({ axios: "1.5.1", "async-validator": "1.11.5" });
  });
});

describe("requests", () => {
  it.each(oracle.signIns)(
    "the sign-in's nonce and login requests and its message equal master's ($name)",
    async (vector) => {
      const { atlas, session, storage } = setup(
        [data({ nonce: meta.nonce }), data({ login: { accessToken: TOKEN } })],
        vector.now,
      );
      const { wallet, log } = recordingWallet(ACCOUNT.toLowerCase(), {
        sign: async () => meta.signature,
        chainId: async () => vector.chainId,
      });
      const result = await signInToAtlas(session, ATLAS_CONFIG, wallet, { host: vector.host, origin: vector.origin });
      expect(result).toEqual({ ok: true, account: ACCOUNT });
      expect(atlas.sent.map(asRecorded)).toEqual(
        vector.requests.map(({ url, method, body, headers }) => ({ url, method, body, headers })),
      );
      const signature = log.find((entry) => entry.method === "signMessage");
      expect(signature).toEqual({ method: "signMessage", account: vector.signedBy, message: vector.message });
      expect(storage.items.get(TOKEN_KEY)).toBe(withToken(vector.stored.token));
      expect(storage.items.get(ACCOUNT_KEY)).toBe(vector.stored.account);
    },
  );

  it("GetUser, AddUser, UpdateEmail, deleteUser and ConfirmEmail are sent with master's bytes and headers", async () => {
    const byOp = Object.fromEntries(oracle.requests.map((request) => [request.op, request]));
    const ops = ["GetUser", "AddUser", "UpdateEmail", "deleteUser", "ConfirmEmail"];
    const { atlas, session, storage } = setup(ops.map((op) => ({ body: byOp[op]?.answer })));
    signedIn(storage.items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toMatchObject({ ok: true });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, meta.email, loaded(null))).toMatchObject({ ok: true });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, meta.email, loaded("old@example.org"))).toMatchObject({
      ok: true,
    });
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, loaded(meta.email))).toEqual({ ok: true });
    const params = parseEmailConfirmation({
      search: "",
      hash: `#/settings/email-confirmation?address=${ACCOUNT.toLowerCase()}&token=${meta.code}`,
    });
    expect(await confirmEmail(session, ATLAS_CONFIG, params)).toEqual({ outcome: "confirmed", address: ACCOUNT });
    expect(atlas.sent.map(asRecorded)).toEqual(
      ops.map((op) => {
        const { url, method, body, headers } = byOp[op] as (typeof oracle.requests)[number];
        return { url, method, body, headers };
      }),
    );
  });

  it("every query sent is one of the seven, byte for byte, in a body of query then variables", async () => {
    const all = Object.values(meta.queries);
    const { atlas, session } = setup([
      data({ nonce: meta.nonce }),
      data({ login: { accessToken: TOKEN } }),
      data({ user: { email: null, isEmailVerified: false, emailUpdateableAt: null } }),
    ]);
    const { wallet } = recordingWallet(ACCOUNT, { sign: async () => meta.signature });
    await signInToAtlas(session, ATLAS_CONFIG, wallet, SITE);
    await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
    expect(atlas.sent).toHaveLength(3);
    for (const request of atlas.sent) {
      expect(all).toContain(request.query);
      expect(Object.keys(JSON.parse(request.body))).toEqual(["query", "variables"]);
    }
  });
});

describe("the login answer", () => {
  it.each(oracle.loginReplies)("a login answer of $name: signed in is $signedIn, as on master", async (vector) => {
    const login =
      typeof vector.login === "string"
        ? withToken(vector.login)
        : vector.login !== null && "accessToken" in vector.login && vector.login.accessToken === "<accessToken>"
          ? { accessToken: TOKEN }
          : vector.login;
    const { session, storage } = setup([data({ nonce: meta.nonce }), data({ login })]);
    const { wallet } = recordingWallet(ACCOUNT, { sign: async () => meta.signature, chainId: async () => 100 });
    const result = await signInToAtlas(session, ATLAS_CONFIG, wallet, SITE);
    expect(result.ok).toBe(vector.signedIn);
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(vector.signedIn);
    if (vector.stored !== undefined) {
      expect(storage.items.get(TOKEN_KEY)).toBe(withToken(vector.stored.token));
      expect(storage.items.get(ACCOUNT_KEY)).toBe(vector.stored.account);
    }
  });
});

describe("the stored sign-in", () => {
  it.each(oracle.tokenCases)("the stored sign-in ($name): signed in is $signedIn, as on master", (vector) => {
    const { session, storage } = setup([], vector.now);
    storage.items.set(TOKEN_KEY, "payload" in vector ? token(vector.payload) : vector.raw);
    if (vector.account !== null) storage.items.set(ACCOUNT_KEY, vector.account);
    expect(readAtlasSignIn(session, ATLAS_CONFIG, vector.connected).signedIn).toBe(vector.signedIn);
  });
});

describe("answers to an authenticated request", () => {
  it.each(oracle.authErrorReplies)(
    "a save answered with $name: signed out is $cleared, as on master",
    async (vector) => {
      const answer: AtlasAnswer = vector.reply.network
        ? "network error"
        : { status: vector.reply.status, body: vector.reply.body };
      const { session, storage } = setup([answer]);
      signedIn(storage.items);
      const result = await saveEmail(session, ATLAS_CONFIG, ACCOUNT, meta.email, loaded("old@example.org"));
      expect(!storage.items.has(TOKEN_KEY) && !storage.items.has(ACCOUNT_KEY)).toBe(vector.cleared);
      if (vector.cleared) expect(result).toEqual({ ok: false, error: "signed-out", state: "unknown" });
      else if ("message" in vector)
        expect(result).toEqual({ ok: false, error: "refused", message: vector.message, state: "unknown" });
      else expect(result).toMatchObject({ ok: false, state: "unknown" });
    },
  );

  it("an auth error on the confirmation clears nothing, and the confirmation sends no token", async () => {
    const { atlas, session, storage } = setup([
      { body: { errors: [{ message: "Invalid Token", extensions: { code: "InvalidTokenError" } }] } },
    ]);
    signedIn(storage.items);
    await confirmEmail(session, ATLAS_CONFIG, { ok: true, address: ACCOUNT, token: meta.code });
    expect(!storage.items.has(TOKEN_KEY)).toBe(oracle.confirmAuthError.cleared);
    expect(atlas.sent[0]?.headers.Authorization ?? null).toBe(oracle.confirmAuthError.authorization);
  });
});

describe("mutation answers", () => {
  it.each(oracle.mutationReplies)("$op answering $name: success is $returned, as on master", async (vector) => {
    const { session, storage } = setup([data(vector.data)]);
    signedIn(storage.items);
    const result =
      vector.op === "deleteUser"
        ? await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, loaded(meta.email))
        : await saveEmail(
            session,
            ATLAS_CONFIG,
            ACCOUNT,
            meta.email,
            loaded(vector.op === "AddUser" ? null : "old@example.org"),
          );
    expect(result.ok).toBe(vector.returned);
  });
});

describe("the settings read", () => {
  it.each(oracle.userReads.map((vector) => ({ ...vector, read: vector.returned !== null })))(
    "the settings read ($name): settings read is $read, with master's values",
    async (vector) => {
      const answers: AtlasAnswer[] =
        vector.reply === undefined ? [] : [{ status: vector.reply.status, body: vector.reply.body }];
      const { atlas, session, storage } = setup(answers);
      if (vector.requests > 0) signedIn(storage.items);
      const result = await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
      expect(atlas.sent).toHaveLength(vector.requests);
      const user = vector.returned as {
        email: string | null;
        isEmailVerified: boolean;
        emailUpdateableAt: string | null;
      } | null;
      // No settings: ours is an error value.
      if (user === null) expect(result.ok).toBe(false);
      else
        expect(result).toEqual({
          ok: true,
          settings: {
            account: ACCOUNT,
            email: user.email,
            isEmailVerified: user.isEmailVerified,
            emailUpdateableAt: user.emailUpdateableAt === null ? null : Date.parse(user.emailUpdateableAt),
          },
        });
    },
  );
});

describe("the popover's rules", () => {
  const validation = oracle.validation.map((vector) => ({
    ...vector,
    answer: vector.message === null ? "ok" : vector.message === "Please enter your email." ? "required" : "invalid",
  }));
  it.each(validation)(
    "the email field answers $answer for a value of length $length, as master's form does",
    (vector) => {
      const value = vector.undefinedValue ? undefined : vector.value;
      expect(validateEmail(value)).toEqual(vector.answer === "ok" ? { ok: true } : { ok: false, error: vector.answer });
    },
  );

  it.each(oracle.cooldown)(
    "the wait ($name): Save allowed is $canUpdateEmail, $minutesUntilUpdateable minutes left, as on master",
    (vector) => {
      const settings: EmailSettings = {
        account: ACCOUNT,
        email: meta.email,
        isEmailVerified: false,
        emailUpdateableAt: vector.emailUpdateableAt === null ? null : Date.parse(vector.emailUpdateableAt),
      };
      expect(canUpdateEmail(settings, vector.now)).toBe(vector.canUpdateEmail);
      expect(minutesUntilEmailUpdate(settings, vector.now)).toBe(vector.minutesUntilUpdateable);
    },
  );

  it.each(oracle.addOrUpdate)("Save with $name sends $sends", async (vector) => {
    const { atlas, session, storage } = setup([data({ addUser: true, updateEmail: true })]);
    signedIn(storage.items);
    const email = (vector.userData as { email?: string | null }).email ?? null;
    await saveEmail(session, ATLAS_CONFIG, ACCOUNT, meta.email, loaded(email));
    expect(atlas.sent.map((request) => request.query)).toEqual([
      meta.queries[vector.sends as "AddUser" | "UpdateEmail"],
    ]);
  });
});

describe("the confirmation link", () => {
  it.each(oracle.confirmationParams)(
    "the confirmation link ($name): missing is $missing, as master reads it",
    (vector) => {
      const params = parseEmailConfirmation({ search: vector.search, hash: vector.hash });
      expect(params).toEqual(
        vector.missing ? { ok: false } : { ok: true, address: vector.address, token: vector.token },
      );
    },
  );

  const outcomes = oracle.confirmationOutcomes.map((vector) => {
    const status = vector.status as { success?: boolean; error?: string };
    const outcome = status.success
      ? "confirmed"
      : status.error === "Confirmation link has expired."
        ? "expired"
        : status.error === "Invalid confirmation link."
          ? "invalid"
          : "failed";
    return { ...vector, outcome };
  });
  it.each(outcomes)("a confirmation answer ($name) is $outcome, as master's screen shows it", async (vector) => {
    const answer: AtlasAnswer =
      "thrown" in vector ? { body: { errors: [{ message: vector.thrown }] } } : data({ confirmEmail: vector.result });
    const { session } = setup([answer]);
    const outcome = await confirmEmail(session, ATLAS_CONFIG, {
      ok: true,
      address: ACCOUNT.toLowerCase(),
      token: meta.code,
    });
    expect(outcome).toEqual(
      vector.outcome === "confirmed" ? { outcome: "confirmed", address: ACCOUNT } : { outcome: vector.outcome },
    );
  });
});
