// @vitest-environment node
import { getAddress, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  atlasConfigured,
  canUpdateEmail,
  clearAtlasSignIn,
  confirmEmail,
  createAtlasSession,
  minutesUntilEmailUpdate,
  parseEmailConfirmation,
  readAtlasSignIn,
  readEmailSettings,
  recheckAtlasSignIn,
  resendVerificationEmail,
  saveEmail,
  signInToAtlas,
  unsubscribeFromEmails,
  validateEmail,
  type EmailSettingsResult,
} from "./atlas.ts";
import type { CaseFileStorage } from "./binding.ts";
import type { CourtConfig } from "./config.ts";
import {
  ATLAS_CONFIG,
  data,
  refusal,
  scriptedAtlas,
  secondTab,
  token,
  type AtlasAnswer,
  type PlannedAnswer,
} from "./testing/atlas-fixture.ts";
import { fakeClock, memoryStorage, recordingWallet, rejection } from "./testing/vote-fixture.ts";

const NOW = 1_782_000_000_123;
const NOW_S = Math.floor(NOW / 1000);
const ACCOUNT = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const OTHER = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";
const TOKEN_KEY = "atlas_auth_token";
const ACCOUNT_KEY = "atlas_auth_account";
const SITE = { host: "court.example", origin: "https://court.example" };
const SIGNATURE = `0x${"22".repeat(65)}`;
const NONCE = "0123456789abcdef".repeat(6);
const EMAIL = "juror@example.org";
const CODE = "0123456789abcdef0123456789abcdef";
const payloadFor = (sub: string, exp: number = NOW_S + 3600) => ({ sub, roles: [], iat: NOW_S - 10, exp });
const TOKEN = token(payloadFor(ACCOUNT));
const OTHER_TOKEN = token(payloadFor(OTHER));
const QUERY = {
  nonce: "mutation GetNonce($address: Address!) { nonce(address: $address) }",
  addUser: "mutation AddUser($settings: AddUserSettingsDto!) {\n      addUser(addUserSettings: $settings)\n    }",
  updateEmail: "mutation UpdateEmail($newEmail: String!) {\n      updateEmail(newEmail: $newEmail)\n    }",
  deleteUser: "mutation deleteUser {\n      deleteUser\n    }",
};
const signInAnswers = (accessToken: unknown = TOKEN): AtlasAnswer[] => [
  data({ nonce: NONCE }),
  data({ login: { accessToken } }),
];

function setup(answers: PlannedAnswer[] = [], options: { storage?: CaseFileStorage | null; now?: number } = {}) {
  const storage = memoryStorage();
  const atlas = scriptedAtlas(answers);
  const clock = fakeClock(options.now ?? NOW);
  const session = createAtlasSession({
    storage: options.storage === null ? undefined : (options.storage ?? storage),
    fetch: atlas.fetch,
    clock,
  });
  return { storage, items: storage.items, atlas, clock, session };
}

function signIn(items: Map<string, string>, value = TOKEN, account = ACCOUNT.toLowerCase()) {
  items.set(TOKEN_KEY, value);
  items.set(ACCOUNT_KEY, account);
}

const wallet = (account = ACCOUNT, sign: (message: string) => Promise<unknown> = async () => SIGNATURE) =>
  recordingWallet(account, { sign, chainId: async () => 100 });

const settings = (email: string | null, account = ACCOUNT): EmailSettingsResult => ({
  ok: true,
  settings: { account: getAddress(account), email, isEmailVerified: false, emailUpdateableAt: null },
});

/** Lets pending promise callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Settles until `check` holds (at most 50 macrotasks). */
async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++) await settle();
}

const link = (address: string) => ({
  search: "",
  hash: `#/settings/email-confirmation?address=${address}&token=${CODE}`,
});

const throwingStorage: CaseFileStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

describe("without an Atlas URL", () => {
  it("every function that reaches Atlas or the sign-in answers not-configured and sends nothing", async () => {
    const config: CourtConfig = { rpcUrls: {}, contracts: {} };
    const { atlas, session, items } = setup();
    signIn(items);
    expect(atlasConfigured(config)).toBe(false);
    expect(atlasConfigured({ ...config, atlasUrl: "" })).toBe(false);
    expect(atlasConfigured(ATLAS_CONFIG)).toBe(true);
    expect(readAtlasSignIn(session, config, ACCOUNT)).toEqual({ signedIn: false, reason: "not-configured" });
    expect(recheckAtlasSignIn(session, config, OTHER)).toEqual({ signedIn: false, reason: "not-configured" });
    expect(await signInToAtlas(session, config, wallet().wallet, SITE)).toEqual({ ok: false, error: "not-configured" });
    expect(await readEmailSettings(session, config, ACCOUNT)).toEqual({ ok: false, error: "not-configured" });
    expect(await saveEmail(session, config, ACCOUNT, EMAIL, settings(null))).toEqual({
      ok: false,
      error: "not-configured",
      state: "unchanged",
    });
    expect(await resendVerificationEmail(session, config, ACCOUNT, settings(EMAIL))).toMatchObject({
      error: "not-configured",
    });
    expect(await unsubscribeFromEmails(session, config, ACCOUNT, settings(EMAIL))).toEqual({
      ok: false,
      error: "not-configured",
    });
    expect(await confirmEmail(session, config, { ok: true, address: ACCOUNT, token: CODE })).toEqual({
      outcome: "not-configured",
    });
    expect(clearAtlasSignIn(session, config, ACCOUNT)).toEqual({ signedIn: false, reason: "not-configured" });
    expect(atlas.fetch).not.toHaveBeenCalled();
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });
});

describe("requests", () => {
  it("are POSTs to the configured URL as is, with Accept and Content-Type, and no product or operation name", async () => {
    const { atlas, session } = setup(signInAnswers());
    await signInToAtlas(session, { ...ATLAS_CONFIG, atlasUrl: "atlas/graphql?x=1" }, wallet().wallet, SITE);
    expect(atlas.sent).toHaveLength(2);
    for (const request of atlas.sent) {
      expect(request.url).toBe("atlas/graphql?x=1");
      expect(request.method).toBe("POST");
      expect(request.headers).toEqual({
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
      });
      expect(request.body).not.toMatch(/product|operationName/);
    }
  });

  it("carry the bearer token on the settings read, save, resend and unsubscribe only", async () => {
    const { atlas, session, items } = setup([
      data({ user: { email: EMAIL, isEmailVerified: false, emailUpdateableAt: null } }),
      data({ updateEmail: true }),
      data({ updateEmail: true }),
      data({ deleteUser: true }),
      data({ confirmEmail: { isConfirmed: true } }),
    ]);
    signIn(items);
    await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
    await saveEmail(session, ATLAS_CONFIG, ACCOUNT, "new@example.org", settings(EMAIL));
    await resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL));
    await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL));
    await confirmEmail(session, ATLAS_CONFIG, { ok: true, address: ACCOUNT, token: CODE });
    expect(atlas.sent.map((request) => request.headers.Authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
      undefined,
    ]);
  });

  it("without a connected account, or with the zero address, send nothing", async () => {
    const { atlas, session, items } = setup();
    signIn(items);
    for (const account of ["", "0x1234", zeroAddress]) {
      expect(readAtlasSignIn(session, ATLAS_CONFIG, account)).toEqual({ signedIn: false, reason: "no-account" });
      expect(await readEmailSettings(session, ATLAS_CONFIG, account)).toEqual({ ok: false, error: "no-account" });
      expect(await saveEmail(session, ATLAS_CONFIG, account, EMAIL, settings(null))).toMatchObject({
        error: "no-account",
      });
      expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, account, settings(EMAIL))).toEqual({
        ok: false,
        error: "no-account",
      });
      expect(await signInToAtlas(session, ATLAS_CONFIG, recordingWallet(account, {}).wallet, SITE)).toEqual({
        ok: false,
        error: "no-account",
      });
    }
    expect(atlas.fetch).not.toHaveBeenCalled();
  });
});

describe("sign-in", () => {
  it("names the account in EIP-55 in the nonce request and the message, whatever case the wallet gives", async () => {
    const { atlas, session } = setup(signInAnswers());
    const { wallet: lower, log } = wallet(ACCOUNT.toLowerCase());
    expect(await signInToAtlas(session, ATLAS_CONFIG, lower, SITE)).toEqual({ ok: true, account: ACCOUNT });
    expect(atlas.sent[0]?.query).toBe(QUERY.nonce);
    expect(atlas.sent[0]?.variables).toEqual({ address: ACCOUNT });
    const message = (log.find((entry) => entry.method === "signMessage") as { message: string }).message;
    expect(message.split("\n")[1]).toBe(ACCOUNT);
  });

  it("signs a message for the page's host and origin, the wallet's chain and the session clock, valid 10 minutes", async () => {
    const { session } = setup(signInAnswers());
    const { wallet: hexChain, log } = recordingWallet(ACCOUNT, {
      sign: async () => SIGNATURE,
      chainId: async () => "0x64",
    });
    await signInToAtlas(session, ATLAS_CONFIG, hexChain, {
      host: "court.example:8443",
      origin: "https://court.example:8443",
    });
    const message = (log.find((entry) => entry.method === "signMessage") as { message: string }).message;
    expect(message).toBe(
      [
        "court.example:8443 wants you to sign in with your Ethereum account:",
        ACCOUNT,
        "",
        "Sign In to Kleros with Ethereum.",
        "",
        "URI: https://court.example:8443",
        "Version: 1",
        "Chain ID: 100",
        `Nonce: ${NONCE}`,
        `Issued At: ${new Date(NOW).toISOString()}`,
        `Expiration Time: ${new Date(NOW + 600_000).toISOString()}`,
      ].join("\n"),
    );
  });

  it("reads the message's times before the wallet's chain lookup", async () => {
    const { atlas, clock } = setup(signInAnswers());
    let lookup = 0;
    const session = createAtlasSession({
      storage: memoryStorage(),
      fetch: atlas.fetch,
      clock: { ...clock, now: () => clock.now() + lookup },
    });
    const { wallet: slow, log } = recordingWallet(ACCOUNT, {
      sign: async () => SIGNATURE,
      chainId: async () => {
        lookup = 5_000;
        return 100;
      },
    });
    await signInToAtlas(session, ATLAS_CONFIG, slow, SITE);
    const message = (log.find((entry) => entry.method === "signMessage") as { message: string }).message;
    expect(message.split("\n").slice(-2)).toEqual([
      `Issued At: ${new Date(NOW).toISOString()}`,
      `Expiration Time: ${new Date(NOW + 600_000).toISOString()}`,
    ]);
  });

  it("sends the signature as the wallet returns it, with the message signed", async () => {
    const contractSignature = `0x${"ab".repeat(400)}`;
    const { atlas, session } = setup(signInAnswers());
    const { wallet: contract, log } = wallet(ACCOUNT, async () => contractSignature);
    await signInToAtlas(session, ATLAS_CONFIG, contract, SITE);
    const message = (log.find((entry) => entry.method === "signMessage") as { message: string }).message;
    expect(atlas.sent[1]?.variables).toEqual({ message, signature: contractSignature });
  });

  it("stores the token as is and the account in lowercase under today's keys", async () => {
    const { session, items } = setup(signInAnswers());
    await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE);
    expect(Object.fromEntries(items)).toEqual({ [TOKEN_KEY]: TOKEN, [ACCOUNT_KEY]: ACCOUNT.toLowerCase() });
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({
      signedIn: true,
      account: ACCOUNT,
      expiresAt: (NOW_S + 3600) * 1000,
    });
  });

  it.each([
    ["no login", { nonceAnswer: data({ nonce: NONCE }), login: data({}) }],
    ["a login of null", { nonceAnswer: data({ nonce: NONCE }), login: data({ login: null }) }],
    ["an object without accessToken", { nonceAnswer: data({ nonce: NONCE }), login: data({ login: { other: 1 } }) }],
    ["an empty accessToken", { nonceAnswer: data({ nonce: NONCE }), login: data({ login: { accessToken: "" } }) }],
    [
      "an accessToken that is not text",
      { nonceAnswer: data({ nonce: NONCE }), login: data({ login: { accessToken: 5 } }) },
    ],
    ["text that is not JSON", { nonceAnswer: data({ nonce: NONCE }), login: data({ login: TOKEN }) }],
  ])("a login answer without an accessToken text (%s) is a sign-in error and stores nothing", async (_, answers) => {
    const { session, items } = setup([answers.nonceAnswer, answers.login]);
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE)).toEqual({ ok: false, error: "no-token" });
    expect(items.size).toBe(0);
  });

  it("reads the accessToken of a login given as JSON text", async () => {
    const { session, items } = setup([data({ nonce: NONCE }), data({ login: JSON.stringify({ accessToken: TOKEN }) })]);
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE)).toEqual({ ok: true, account: ACCOUNT });
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });

  it.each([
    ["names another account", OTHER_TOKEN],
    ["is already past its exp", token(payloadFor(ACCOUNT, NOW_S - 1))],
    ["does not decode", "header.%%%.signature"],
  ])("a token that %s is unusable and stores nothing", async (_, value) => {
    const { session, items } = setup(signInAnswers(value));
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE)).toEqual({
      ok: false,
      error: "unusable-token",
    });
    expect(items.size).toBe(0);
  });

  it("a nonce answer without a nonce asks no signature", async () => {
    const { atlas, session } = setup([data({ nonce: "" })]);
    const { wallet: w, log } = wallet();
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "no-nonce" });
    expect(log).toEqual([]);
    expect(atlas.sent).toHaveLength(1);
  });

  it("Atlas's refusal of the login is an error with its text", async () => {
    const { session, items } = setup([
      data({ nonce: NONCE }),
      refusal("Origin is not allowed", "OriginNotAllowedError"),
    ]);
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE)).toEqual({
      ok: false,
      error: "refused",
      message: "Origin is not allowed",
    });
    expect(items.size).toBe(0);
  });

  it("a rejected signature is an error and nothing is sent after it", async () => {
    const { atlas, session } = setup(signInAnswers());
    const { wallet: w } = wallet(ACCOUNT, async () => {
      throw rejection();
    });
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "rejected" });
    expect(atlas.sent).toHaveLength(1);
  });

  it("a signature that is not text sends no login", async () => {
    const { atlas, session } = setup(signInAnswers());
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet(ACCOUNT, async () => ({ r: 1 })).wallet, SITE)).toEqual({
      ok: false,
      error: "invalid-signature",
    });
    expect(atlas.sent).toHaveLength(1);
  });

  it("a chain the wallet cannot name asks no signature", async () => {
    const { session } = setup(signInAnswers());
    const { wallet: w, log } = recordingWallet(ACCOUNT, {
      sign: async () => SIGNATURE,
      chainId: async () => "mainnet",
    });
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "invalid-chain" });
    expect(log.some((entry) => entry.method === "signMessage")).toBe(false);
  });

  it("a wallet that shows another account before the signature signs nothing", async () => {
    const { wallet: w, log } = wallet();
    const { session } = setup([
      () => {
        (w as { account: string }).account = OTHER;
        return data({ nonce: NONCE });
      },
    ]);
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "wrong-account" });
    expect(log.some((entry) => entry.method === "signMessage")).toBe(false);
  });

  it.each([
    ["another account", OTHER],
    ["no account", ""],
  ])("a wallet that shows %s once the signature is answered sends no login", async (_, after) => {
    const { wallet: w } = wallet(ACCOUNT, async () => {
      (w as { account: string }).account = after;
      return SIGNATURE;
    });
    const { atlas, session, items } = setup(signInAnswers());
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "wrong-account" });
    expect(atlas.sent).toHaveLength(1);
    expect(items.size).toBe(0);
  });

  it("a login answered after the wallet moved to another account is dropped", async () => {
    const { wallet: w } = wallet();
    const { session, items } = setup([
      data({ nonce: NONCE }),
      () => {
        (w as { account: string }).account = OTHER;
        return data({ login: { accessToken: TOKEN } });
      },
    ]);
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "wrong-account" });
    expect(items.size).toBe(0);
  });

  it("storage that throws is reported and the browser stays signed out", async () => {
    const { session } = setup(signInAnswers(), { storage: throwingStorage });
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE)).toEqual({
      ok: false,
      error: "storage-unavailable",
    });
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
  });

  it("a session whose options cannot be read has no storage and never throws", () => {
    const denied = {
      get storage(): CaseFileStorage {
        throw new Error("SecurityError");
      },
    };
    const session = createAtlasSession(denied);
    expect(session.storage).toBeUndefined();
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
  });

  it("a site that is not a host and an origin sends nothing", async () => {
    const { atlas, session } = setup();
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, { host: "", origin: SITE.origin })).toEqual({
      ok: false,
      error: "invalid-request",
    });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });
});

describe("the sign-in state", () => {
  it.each([
    ["the stored account in another letter case", TOKEN, ACCOUNT, true],
    ["a stored account of another account", TOKEN, OTHER.toLowerCase(), false],
    ["a token whose sub is another account", OTHER_TOKEN, ACCOUNT.toLowerCase(), false],
  ])(
    "is signed in only when the stored account and the token's sub are the connected account: %s",
    (_, value, account, expected) => {
      const { session, items } = setup();
      signIn(items, value, account);
      expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT.toUpperCase().replace("0X", "0x")).signedIn).toBe(expected);
    },
  );

  it("a past exp is signed out, and the token stays stored", () => {
    const { session, items } = setup();
    const expired = token(payloadFor(ACCOUNT, NOW_S - 1));
    signIn(items, expired);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "expired" });
    expect(items.get(TOKEN_KEY)).toBe(expired);
  });

  it("a token without exp is signed in with no expiry", () => {
    const { session, items } = setup();
    signIn(items, token({ sub: ACCOUNT }));
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: true, account: ACCOUNT });
  });

  it.each([
    ["a token that does not decode", "header.%%%.signature", ACCOUNT.toLowerCase()],
    ["a token without sub", token({ exp: NOW_S + 60 }), ACCOUNT.toLowerCase()],
    ["a payload that is not an object", `header.${btoa("5")}.signature`, ACCOUNT.toLowerCase()],
    ["a stored account that is not an address", TOKEN, "[object Object]"],
  ])("a malformed stored value (%s) is removed and reads as signed out", (_, value, account) => {
    const { session, items } = setup();
    signIn(items, value, account);
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
    expect(items.size).toBe(0);
  });

  it("a token stored without its account reads as signed out and is kept", () => {
    const { session, items } = setup();
    items.set(TOKEN_KEY, TOKEN);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });

  it("storage that throws, or no storage, reads as signed out and every request answers signed-out", async () => {
    for (const storage of [throwingStorage, null]) {
      const { atlas, session } = setup([], { storage });
      expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
      expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
      expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "signed-out" });
      expect(clearAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
      expect(atlas.fetch).not.toHaveBeenCalled();
    }
  });

  it("the re-check removes a sign-in stored for another account and sends nothing", () => {
    const { atlas, session, items } = setup();
    signIn(items, OTHER_TOKEN, OTHER.toLowerCase());
    items.set("unrelated", "kept");
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "other-account" });
    expect(Object.fromEntries(items)).toEqual({ unrelated: "kept" });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });

  it("an account change signs the previous account out at the next re-check, with no request", () => {
    const { atlas, session, items } = setup();
    signIn(items);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toMatchObject({ signedIn: true, account: ACCOUNT });
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, OTHER)).toEqual({ signedIn: false, reason: "other-account" });
    expect(items.size).toBe(0);
    expect(atlas.fetch).not.toHaveBeenCalled();
  });

  it("the first re-check of a page under another account removes the stored sign-in, so it needs a new signature", async () => {
    const { atlas, session, items } = setup();
    signIn(items);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, OTHER)).toEqual({ signedIn: false, reason: "other-account" });
    expect(items.size).toBe(0);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "none" });
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "signed-out" });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });

  it("the re-check's removal keeps a sign-in another tab wrote after the re-check read storage", () => {
    const { session, items } = setup();
    signIn(items);
    const other = secondTab(items);
    let accountRead = false;
    let written = false;
    // The other tab signs in right after this tab's re-check has read both keys, before its next storage call.
    const interleave = () => {
      if (!accountRead || written) return;
      other.setItem(TOKEN_KEY, OTHER_TOKEN);
      other.setItem(ACCOUNT_KEY, OTHER.toLowerCase());
      written = true;
    };
    const storage: CaseFileStorage = {
      getItem: (key) => {
        interleave();
        if (key === ACCOUNT_KEY) accountRead = true;
        return other.getItem(key);
      },
      setItem: (key, value) => {
        interleave();
        other.setItem(key, value);
      },
      removeItem: (key) => {
        interleave();
        other.removeItem(key);
      },
    };
    const tab = createAtlasSession({ storage, fetch: session.fetch, clock: session.clock });
    expect(recheckAtlasSignIn(tab, ATLAS_CONFIG, OTHER).signedIn).toBe(false);
    expect(written).toBe(true);
    expect(Object.fromEntries(items)).toEqual({ [TOKEN_KEY]: OTHER_TOKEN, [ACCOUNT_KEY]: OTHER.toLowerCase() });
    expect(recheckAtlasSignIn(tab, ATLAS_CONFIG, OTHER)).toMatchObject({ signedIn: true, account: OTHER });
  });

  it("the re-check without a connected account, or with the zero address, leaves storage as it is", () => {
    const { session, items } = setup();
    signIn(items, OTHER_TOKEN, OTHER.toLowerCase());
    for (const account of ["", zeroAddress, "not an address"])
      expect(recheckAtlasSignIn(session, ATLAS_CONFIG, account)).toEqual({ signedIn: false, reason: "no-account" });
    expect(Object.fromEntries(items)).toEqual({ [TOKEN_KEY]: OTHER_TOKEN, [ACCOUNT_KEY]: OTHER.toLowerCase() });
  });

  it("the re-check without a connected account removes nothing and is no account change", () => {
    const { session, items } = setup();
    signIn(items);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(true);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, "")).toEqual({ signedIn: false, reason: "no-account" });
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(true);
  });

  it("the disconnect's clear removes that account's sign-in only", () => {
    const { atlas, session, items } = setup();
    signIn(items, OTHER_TOKEN, OTHER.toLowerCase());
    items.set("unrelated", "kept");
    expect(clearAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "other-account" });
    expect(items.get(TOKEN_KEY)).toBe(OTHER_TOKEN);
    expect(clearAtlasSignIn(session, ATLAS_CONFIG, OTHER)).toEqual({ signedIn: false, reason: "none" });
    expect(clearAtlasSignIn(session, ATLAS_CONFIG, "")).toEqual({ signedIn: false, reason: "no-account" });
    expect(Object.fromEntries(items)).toEqual({ unrelated: "kept" });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });
});

describe("two tabs: two stores on one Map", () => {
  function tabs(answers: PlannedAnswer[] = []) {
    const first = setup(answers);
    const second = createAtlasSession({
      storage: secondTab(first.items),
      fetch: first.atlas.fetch,
      clock: first.clock,
    });
    return { ...first, second };
  }

  it("a sign-in or a clear in one tab is seen by the other at once", async () => {
    const { session, second, items } = tabs(signInAnswers());
    expect(readAtlasSignIn(second, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(false);
    await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE);
    expect(readAtlasSignIn(second, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(true);
    clearAtlasSignIn(second, ATLAS_CONFIG, ACCOUNT);
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(false);
    expect(items.size).toBe(0);
  });

  it("a re-check in one tab under another account signs the other tab out, never in as that account", async () => {
    const { atlas, session, second, items } = tabs(signInAnswers(OTHER_TOKEN));
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(false);
    expect(await signInToAtlas(second, ATLAS_CONFIG, wallet(OTHER).wallet, SITE)).toEqual({ ok: true, account: OTHER });
    // The first tab's storage event.
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ signedIn: false, reason: "other-account" });
    expect(items.size).toBe(0);
    expect(recheckAtlasSignIn(second, ATLAS_CONFIG, OTHER)).toEqual({ signedIn: false, reason: "none" });
    expect(atlas.sent).toHaveLength(2);
  });

  it("a request sends the token storage holds now, not the one its tab read before", async () => {
    const { atlas, session, second, items } = tabs([data({ updateEmail: true })]);
    signIn(items);
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(true);
    const renewed = token({ ...payloadFor(ACCOUNT), iat: NOW_S - 5 });
    secondTab(items).setItem(TOKEN_KEY, renewed);
    await resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL));
    expect(atlas.sent[0]?.headers.Authorization).toBe(`Bearer ${renewed}`);
    expect(readAtlasSignIn(second, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(true);
  });

  it("a refused token never removes the sign-in another tab wrote while the request was open", async () => {
    const { session, items } = tabs([
      () => {
        signIn(items, OTHER_TOKEN, OTHER.toLowerCase());
        return refusal("Invalid Token", "InvalidTokenError");
      },
    ]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "signed-out" });
    expect(items.get(TOKEN_KEY)).toBe(OTHER_TOKEN);
  });

  it("an unsubscribe signs its account out, even with a token another tab renewed while it was open", async () => {
    const renewed = token({ ...payloadFor(ACCOUNT), iat: NOW_S - 5 });
    const { session, items } = tabs([
      () => {
        items.set(TOKEN_KEY, renewed);
        return data({ deleteUser: true });
      },
    ]);
    signIn(items);
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual({ ok: true });
    expect(items.size).toBe(0);
  });

  it("an unsubscribe keeps the sign-in another tab wrote for another account while it was open", async () => {
    const { session, items } = tabs([
      () => {
        signIn(items, OTHER_TOKEN, OTHER.toLowerCase());
        return data({ deleteUser: true });
      },
    ]);
    signIn(items);
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual({ ok: true });
    expect(Object.fromEntries(items)).toEqual({ [TOKEN_KEY]: OTHER_TOKEN, [ACCOUNT_KEY]: OTHER.toLowerCase() });
  });

  it("a crossed write (one tab's token, the other tab's account) is signed in for neither account", () => {
    const { session, second, items } = tabs();
    signIn(items, TOKEN, OTHER.toLowerCase());
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(false);
    expect(readAtlasSignIn(second, ATLAS_CONFIG, OTHER).signedIn).toBe(false);
  });

  it("the re-check after a storage change answers from storage alone, with no request", () => {
    const { atlas, session, items } = tabs();
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, OTHER).signedIn).toBe(false);
    signIn(items, OTHER_TOKEN, OTHER.toLowerCase()); // the other tab signs in; this tab gets a storage event
    expect(recheckAtlasSignIn(session, ATLAS_CONFIG, OTHER)).toMatchObject({ signedIn: true, account: OTHER });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });
});

describe("refusals of the token", () => {
  it.each([
    ["InvalidTokenError", refusal("Invalid Token", "InvalidTokenError")],
    ["ExpiredTokenError", refusal("Expired Token", "ExpiredTokenError")],
    ["NoTokenProvidedError", refusal("An Auth token must be provided", "NoTokenProvidedError")],
    ["HTTP 401", { status: 401, body: {} }],
  ])("%s signs the browser out", async (_, answer) => {
    const { session, items } = setup([answer]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "signed-out" });
    expect(items.size).toBe(0);
  });

  const authenticated: Record<string, (session: ReturnType<typeof setup>["session"]) => Promise<unknown>> = {
    "the settings read": (session) => readEmailSettings(session, ATLAS_CONFIG, ACCOUNT),
    Save: (session) => saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings("old@example.org")),
    Resend: (session) => resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL)),
    Unsubscribe: (session) => unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL)),
  };
  it.each(
    Object.keys(authenticated).flatMap((call) => [
      [call, "an auth error code", refusal("Expired Token", "ExpiredTokenError")],
      [call, "HTTP 401", { status: 401, body: {} } as AtlasAnswer],
    ]),
  )("%s answered with %s signs the browser out", async (call, _, answer) => {
    const { session, items } = setup([answer as AtlasAnswer]);
    signIn(items);
    expect(await authenticated[call as string]?.(session)).toMatchObject({ ok: false, error: "signed-out" });
    expect(items.size).toBe(0);
  });

  it("Atlas's other errors keep the sign-in, even a text containing token, and carry Atlas's text", async () => {
    const { session, items } = setup([refusal("Unexpected token < in JSON", "InternalServerError")]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({
      ok: false,
      error: "refused",
      message: "Unexpected token < in JSON",
    });
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });

  it("HTTP 401 signs the browser out without waiting for its body", async () => {
    const { session, items, clock } = setup([{ status: 401, endless: true }]);
    signIn(items);
    const pending = readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
    await settle();
    clock.fireLong();
    expect(await pending).toEqual({ ok: false, error: "signed-out" });
    expect(items.size).toBe(0);
  });

  it.each([
    [403, { ok: false, error: "http-error", status: 403 }, 2],
    [401, { ok: false, error: "signed-out" }, 0],
  ])("an HTTP %i answer whose body cannot be read is decided by its status", async (status, expected, kept) => {
    const broken = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new TypeError("network error"));
          },
        }),
        { status },
      );
    const { items, clock } = setup();
    const session = createAtlasSession({ storage: secondTab(items), fetch: async () => broken(), clock });
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual(expected);
    expect(items.size).toBe(kept);
  });

  it.each([403, 502])("an auth error code in the body of an HTTP %i answer signs the browser out", async (status) => {
    const { session, items } = setup([
      { status, body: { errors: [{ message: "Invalid Token", extensions: { code: "InvalidTokenError" } }] } },
    ]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "signed-out" });
    expect(items.size).toBe(0);
  });

  it("not signed in: the read, save and unsubscribe send nothing", async () => {
    const { atlas, session } = setup();
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "signed-out" });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings(null))).toEqual({
      ok: false,
      error: "signed-out",
      state: "unchanged",
    });
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual({
      ok: false,
      error: "signed-out",
    });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });
});

describe("timeouts and failures", () => {
  /** A settings answer padded with spaces to `bytes` bytes. */
  const padded = (bytes: number) => {
    const head = '{"data":{"user":{"email":null,"isEmailVerified":false,"emailUpdateableAt":null}}';
    return `${head}${" ".repeat(bytes - head.length - 1)}}`;
  };

  it("an answer of exactly 1 MiB is read", async () => {
    const { session, items } = setup([{ text: padded(1024 * 1024) }]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toMatchObject({ ok: true });
  });

  it("a request with no answer is aborted after 30 s: an error value, sent once, the sign-in kept", async () => {
    const { atlas, session, items, clock } = setup(["hang"]);
    signIn(items);
    const pending = readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
    await settle();
    expect(clock.elapsed()).toBe(0);
    clock.fireLong();
    expect(await pending).toEqual({ ok: false, error: "timeout" });
    expect(clock.elapsed()).toBe(30_000);
    expect(atlas.sent).toHaveLength(1);
    expect(atlas.sent[0]?.signal.aborted).toBe(true);
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });

  it.each([200, 403])("the body read of an HTTP %i answer is inside the timeout", async (status) => {
    const { atlas, session, items, clock } = setup([{ status, endless: true }]);
    signIn(items);
    const pending = readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
    await settle();
    clock.fireLong();
    expect(await pending).toEqual({ ok: false, error: "timeout" });
    expect(atlas.sent[0]?.signal.aborted).toBe(true);
  });

  it("a save that times out says the state is unknown; an unsubscribe that times out keeps the sign-in", async () => {
    const { session, items, clock } = setup(["hang", "hang"]);
    signIn(items);
    const save = saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings(EMAIL));
    await settle();
    clock.fireLong();
    expect(await save).toEqual({ ok: false, error: "timeout", state: "unknown" });
    const unsubscribe = unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL));
    await settle();
    clock.fireLong();
    expect(await unsubscribe).toEqual({ ok: false, error: "timeout" });
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });

  it.each([
    ["a network failure", "network error" as AtlasAnswer, { ok: false, error: "network-error" }],
    [
      "a 5xx",
      { status: 503, text: "<html>busy</html>" } as AtlasAnswer,
      { ok: false, error: "http-error", status: 503 },
    ],
    ["a body that is not JSON", { text: "<html>ok</html>" } as AtlasAnswer, { ok: false, error: "invalid-reply" }],
    ["a JSON body that is not an object", { text: "null" } as AtlasAnswer, { ok: false, error: "invalid-reply" }],
    [
      "a body one byte over 1 MiB",
      { text: padded(1024 * 1024 + 1) } as AtlasAnswer,
      { ok: false, error: "invalid-reply" },
    ],
    [
      "a 4xx whose body is one byte over 1 MiB",
      { status: 403, text: padded(1024 * 1024 + 1) } as AtlasAnswer,
      { ok: false, error: "http-error", status: 403 },
    ],
  ])("%s is an error value and nothing is retried", async (_, answer, expected) => {
    const { atlas, session, items } = setup([answer]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual(expected);
    expect(atlas.sent).toHaveLength(1);
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });
});

describe("one Atlas action at a time per account", () => {
  it("a second sign-in, save, resend or unsubscribe while one runs answers in-flight and sends nothing", async () => {
    const { atlas, session, items, clock } = setup(["hang"]);
    signIn(items);
    const first = saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings(null));
    await settle();
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet(ACCOUNT.toLowerCase()).wallet, SITE)).toEqual({
      ok: false,
      error: "in-flight",
    });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings(null))).toEqual({
      ok: false,
      error: "in-flight",
      state: "unchanged",
    });
    expect(await resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toMatchObject({
      error: "in-flight",
    });
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual({
      ok: false,
      error: "in-flight",
    });
    expect(atlas.sent).toHaveLength(1);
    clock.fireLong();
    await first;
  });

  it("a second action answers in-flight before its own input is checked", async () => {
    const { atlas, session, items, clock } = setup(["hang"]);
    signIn(items);
    const first = resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL));
    await settle();
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, "", settings(EMAIL))).toEqual({
      ok: false,
      error: "in-flight",
      state: "unchanged",
    });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, undefined as unknown as EmailSettingsResult)).toEqual(
      {
        ok: false,
        error: "in-flight",
        state: "unchanged",
      },
    );
    expect(await resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(null))).toMatchObject({
      error: "in-flight",
    });
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, { host: "", origin: "" })).toEqual({
      ok: false,
      error: "in-flight",
    });
    expect(atlas.sent).toHaveLength(1);
    clock.fireLong();
    await first;
  });

  it("the lock covers the wallet prompt and is released on every outcome", async () => {
    let answer: ((value: unknown) => void) | undefined;
    const { wallet: w } = wallet(ACCOUNT, () => new Promise((resolve) => (answer = resolve)));
    const { session } = setup([
      data({ nonce: NONCE }),
      refusal("SIWE signature is not valid", "SIWESignatureInvalidError"),
      ...signInAnswers(),
    ]);
    const first = signInToAtlas(session, ATLAS_CONFIG, w, SITE);
    await until(() => answer !== undefined);
    expect(await signInToAtlas(session, ATLAS_CONFIG, w, SITE)).toEqual({ ok: false, error: "in-flight" });
    answer?.(SIGNATURE);
    expect(await first).toMatchObject({ ok: false, error: "refused" });
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE)).toEqual({ ok: true, account: ACCOUNT });
  });

  it("another account is not held up, and neither are the settings read and the confirmation", async () => {
    const { atlas, session, items, clock } = setup([
      "hang",
      ...signInAnswers(OTHER_TOKEN),
      data({ user: { email: null, isEmailVerified: false, emailUpdateableAt: null } }),
      data({ confirmEmail: { isConfirmed: true } }),
    ]);
    signIn(items);
    const first = unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL));
    await settle();
    expect(await signInToAtlas(session, ATLAS_CONFIG, wallet(OTHER).wallet, SITE)).toEqual({
      ok: true,
      account: OTHER,
    });
    expect(await readEmailSettings(session, ATLAS_CONFIG, OTHER)).toMatchObject({ ok: true });
    expect(await confirmEmail(session, ATLAS_CONFIG, { ok: true, address: ACCOUNT, token: CODE })).toEqual({
      outcome: "confirmed",
      address: ACCOUNT,
    });
    expect(atlas.sent).toHaveLength(5);
    clock.fireLong();
    await first;
  });
});

describe("email settings", () => {
  it("reads the email, its verification and the update time", async () => {
    const at = "2026-06-21T01:00:00.000Z";
    const { session, items } = setup([
      data({
        user: {
          address: ACCOUNT.toLowerCase(),
          email: EMAIL,
          isEmailVerified: true,
          lastEmailUpdatedAt: null,
          emailUpdateableAt: at,
        },
      }),
    ]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT.toLowerCase())).toEqual({
      ok: true,
      settings: { account: ACCOUNT, email: EMAIL, isEmailVerified: true, emailUpdateableAt: Date.parse(at) },
    });
  });

  it.each([
    ["no user", data({ user: null })],
    ["an email that is not text", data({ user: { email: 5, isEmailVerified: false } })],
    ["an update time that is not a date", data({ user: { email: EMAIL, emailUpdateableAt: "soon" } })],
    ["an update time of another type", data({ user: { email: EMAIL, emailUpdateableAt: { at: 1 } } })],
    ["no data", { body: {} }],
    ["a user without its email field", data({ user: { isEmailVerified: false, emailUpdateableAt: null } })],
    ["a user without its verification flag", data({ user: { email: EMAIL, emailUpdateableAt: null } })],
    ["a verification flag that is not a boolean", data({ user: { email: EMAIL, isEmailVerified: "false" } })],
  ])("an answer that cannot be read (%s) is an error, never settings without an email", async (_, answer) => {
    const { session, items } = setup([answer]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toEqual({ ok: false, error: "invalid-reply" });
  });

  it("a verification flag of null reads as not verified", async () => {
    const { session, items } = setup([
      data({ user: { email: EMAIL, isEmailVerified: null, emailUpdateableAt: null } }),
    ]);
    signIn(items);
    expect(await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT)).toMatchObject({
      ok: true,
      settings: { email: EMAIL, isEmailVerified: false },
    });
  });

  it("Save after a user answer without its email field sends nothing more", async () => {
    const { atlas, session, items } = setup([data({ user: {} })]);
    signIn(items);
    const loaded = await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT);
    expect(loaded).toEqual({ ok: false, error: "invalid-reply" });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, loaded)).toMatchObject({
      error: "settings-not-loaded",
    });
    expect(atlas.sent).toHaveLength(1);
  });

  it("Save adds a user when the read holds no email, and updates the email otherwise", async () => {
    const { atlas, session, items } = setup([data({ addUser: true }), data({ updateEmail: true })]);
    signIn(items);
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings(null))).toEqual({
      ok: true,
      outcome: "added",
    });
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, "new@example.org", settings(EMAIL))).toEqual({
      ok: true,
      outcome: "updated",
    });
    expect(atlas.sent.map((request) => [request.query, request.variables])).toEqual([
      [QUERY.addUser, { settings: { email: EMAIL } }],
      [QUERY.updateEmail, { newEmail: "new@example.org" }],
    ]);
  });

  it.each([
    ["a failed read", { ok: false, error: "network-error" } as EmailSettingsResult],
    ["settings read for another account", settings(null, OTHER)],
    ["no read at all", undefined as unknown as EmailSettingsResult],
  ])("Save after %s is refused and sends nothing", async (_, loaded) => {
    const { atlas, session, items } = setup();
    signIn(items);
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, loaded)).toEqual({
      ok: false,
      error: "settings-not-loaded",
      state: "unchanged",
    });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });

  it.each(["", "not an email", ` ${EMAIL}`])("Save of an email the field refuses (%j) sends nothing", async (email) => {
    const { atlas, session, items } = setup();
    signIn(items);
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, email, settings(EMAIL))).toEqual({
      ok: false,
      error: "invalid-email",
      state: "unchanged",
    });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });

  it("an answer other than true is a failure whose state is unknown", async () => {
    const { session, items } = setup([data({ updateEmail: false })]);
    signIn(items);
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings("old@example.org"))).toEqual({
      ok: false,
      error: "not-confirmed",
      state: "unknown",
    });
  });

  it("Atlas's refusal text is returned as Atlas wrote it, and nothing more is sent", async () => {
    const { atlas, session, items } = setup([
      refusal("Email can only be updated once every 3600 seconds", "TooFrequentEmailUpdateError"),
    ]);
    signIn(items);
    expect(await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings("old@example.org"))).toEqual({
      ok: false,
      error: "refused",
      message: "Email can only be updated once every 3600 seconds",
      state: "unknown",
    });
    expect(atlas.sent).toHaveLength(1);
  });

  it("Resend sends the stored email again and answers verification-sent, never a save's outcome", async () => {
    const { atlas, session, items } = setup([data({ updateEmail: true })]);
    signIn(items);
    expect(await resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual({
      ok: true,
      outcome: "verification-sent",
    });
    expect(atlas.sent.map((request) => [request.query, request.variables])).toEqual([
      [QUERY.updateEmail, { newEmail: EMAIL }],
    ]);
  });

  it.each([null, ""])("Resend with no stored email (%j) sends nothing", async (email) => {
    const { atlas, session, items } = setup();
    signIn(items);
    expect(await resendVerificationEmail(session, ATLAS_CONFIG, ACCOUNT, settings(email))).toEqual({
      ok: false,
      error: "no-email",
      state: "unchanged",
    });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });
});

describe("unsubscribe", () => {
  it("Atlas's true signs the browser out", async () => {
    const { session, items } = setup([data({ deleteUser: true })]);
    signIn(items);
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual({ ok: true });
    expect(items.size).toBe(0);
    expect(readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT).signedIn).toBe(false);
  });

  it.each([
    ["false", data({ deleteUser: false }), { ok: false, error: "not-confirmed" }],
    [
      "User not found",
      refusal("User not found", "UserNotFoundError"),
      { ok: false, error: "refused", message: "User not found" },
    ],
  ])("an answer of %s is a failure and the sign-in stays", async (_, answer, expected) => {
    const { session, items } = setup([answer]);
    signIn(items);
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(EMAIL))).toEqual(expected);
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });

  it("Unsubscribe with an email loaded for the account, in any letter case, sends one deleteUser", async () => {
    const { atlas, session, items } = setup([data({ deleteUser: true })]);
    signIn(items);
    const loaded: EmailSettingsResult = {
      ok: true,
      settings: {
        account: ACCOUNT.toLowerCase() as `0x${string}`,
        email: EMAIL,
        isEmailVerified: false,
        emailUpdateableAt: null,
      },
    };
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, loaded)).toEqual({ ok: true });
    expect(atlas.sent.map((request) => request.query)).toEqual([QUERY.deleteUser]);
  });

  it.each([null, ""])(
    "Unsubscribe when the loaded settings hold no email (%j) is refused, sends nothing and keeps the sign-in",
    async (email) => {
      const { atlas, session, items } = setup();
      signIn(items);
      expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, settings(email))).toEqual({
        ok: false,
        error: "no-email",
      });
      expect(atlas.sent.map((request) => request.query)).toEqual([]);
      expect(items.get(TOKEN_KEY)).toBe(TOKEN);
    },
  );

  it.each([
    ["settings read for another account", settings(EMAIL, OTHER)],
    ["a failed read", { ok: false, error: "network-error" } as EmailSettingsResult],
    ["an unreadable read", { ok: false, error: "invalid-reply" } as EmailSettingsResult],
    ["no read at all", undefined as unknown as EmailSettingsResult],
  ])("Unsubscribe after %s is refused, sends nothing and keeps the sign-in", async (_, loaded) => {
    const { atlas, session, items } = setup();
    signIn(items);
    expect(await unsubscribeFromEmails(session, ATLAS_CONFIG, ACCOUNT, loaded)).toEqual({
      ok: false,
      error: "settings-not-loaded",
    });
    expect(atlas.sent.map((request) => request.query)).toEqual([]);
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
  });
});

describe("the popover's pure rules", () => {
  it("the email field trims nothing and takes at most 254 characters", () => {
    expect(validateEmail(EMAIL)).toEqual({ ok: true });
    expect(validateEmail(`${EMAIL} `)).toEqual({ ok: false, error: "invalid" });
    expect(validateEmail(`${"a".repeat(242)}@example.org`)).toEqual({ ok: true });
    expect(validateEmail(`${"a".repeat(243)}@example.org`)).toEqual({ ok: false, error: "invalid" });
    expect(validateEmail("")).toEqual({ ok: false, error: "required" });
    expect(validateEmail(undefined)).toEqual({ ok: false, error: "required" });
  });

  it("the wait rounds to the nearest minute, and Save stays blocked in its last 30 seconds", () => {
    const at = (ms: number) =>
      ({ account: ACCOUNT, email: EMAIL, isEmailVerified: false, emailUpdateableAt: ms }) as const;
    expect([canUpdateEmail(at(NOW + 29_999), NOW), minutesUntilEmailUpdate(at(NOW + 29_999), NOW)]).toEqual([false, 0]);
    expect([canUpdateEmail(at(NOW), NOW), minutesUntilEmailUpdate(at(NOW), NOW)]).toEqual([true, 0]);
    expect(minutesUntilEmailUpdate(at(NOW + 150_000), NOW)).toBe(3);
    expect(canUpdateEmail({ ...at(0), emailUpdateableAt: null }, NOW)).toBe(true);
  });
});

describe("email confirmation", () => {
  it("confirms with no sign-in and no wallet, and names the confirmed address in EIP-55", async () => {
    const { atlas, session, items } = setup([
      data({ confirmEmail: { isConfirmed: true, isTokenInvalid: false, isTokenExpired: false } }),
    ]);
    const outcome = await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link(ACCOUNT.toLowerCase())));
    expect(outcome).toEqual({ outcome: "confirmed", address: ACCOUNT });
    expect(atlas.sent[0]?.variables).toEqual({ confirmEmailInput: { address: ACCOUNT.toLowerCase(), token: CODE } });
    expect(items.size).toBe(0);
  });

  it("a link without both values sends nothing", async () => {
    const { atlas, session } = setup();
    expect(
      await confirmEmail(
        session,
        ATLAS_CONFIG,
        parseEmailConfirmation({ search: "", hash: "#/settings/email-confirmation" }),
      ),
    ).toEqual({
      outcome: "missing-params",
    });
    expect(atlas.fetch).not.toHaveBeenCalled();
  });

  it("a malformed address is sent as it is, and Atlas's refusal is the fixed failure value", async () => {
    const { atlas, session } = setup([
      refusal('Variable "$confirmEmailInput" got invalid value "0x1234"', "BAD_USER_INPUT"),
    ]);
    const outcome = await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link("0x1234")));
    expect(outcome).toEqual({ outcome: "failed" });
    expect(atlas.sent[0]?.variables).toEqual({ confirmEmailInput: { address: "0x1234", token: CODE } });
  });

  it.each([
    ["a refusal", refusal("Something unexpected happened", "InternalServerError")],
    ["a network failure", "network error" as AtlasAnswer],
    ["a 5xx", { status: 500, body: {} } as AtlasAnswer],
    ["an answer without flags", data({ confirmEmail: null })],
    ["a body that is not JSON", { text: "busy" } as AtlasAnswer],
  ])("%s is the fixed failure value, with no text", async (_, answer) => {
    const { session } = setup([answer]);
    expect(await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link(ACCOUNT)))).toEqual({
      outcome: "failed",
    });
  });

  it.each([
    ["confirmed as text, invalid as true", { isConfirmed: "false", isTokenInvalid: true }, { outcome: "invalid" }],
    ["confirmed as a number", { isConfirmed: 1 }, { outcome: "failed" }],
    ["confirmed as text", { isConfirmed: "true" }, { outcome: "failed" }],
    ["expired as text", { isTokenExpired: "true" }, { outcome: "failed" }],
    ["invalid as text", { isTokenInvalid: "true" }, { outcome: "failed" }],
  ])("a flag that is not true (%s) never counts as set", async (_, flags, expected) => {
    const { session } = setup([data({ confirmEmail: flags })]);
    expect(await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link(ACCOUNT)))).toEqual(expected);
  });

  it("no answer within 30 s is the fixed failure value", async () => {
    const { session, clock } = setup(["hang"]);
    const pending = confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link(ACCOUNT)));
    await settle();
    clock.fireLong();
    expect(await pending).toEqual({ outcome: "failed" });
  });

  it("a confirmed answer for a value that is not an address names nothing", async () => {
    const { session } = setup([data({ confirmEmail: { isConfirmed: true } })]);
    expect(await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link("not-an-address")))).toEqual({
      outcome: "failed",
    });
  });

  it("the signed-in browser's token is neither sent nor touched", async () => {
    const { atlas, session, items } = setup([data({ confirmEmail: { isTokenExpired: true } })]);
    signIn(items);
    expect(await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link(ACCOUNT)))).toEqual({
      outcome: "expired",
    });
    expect(atlas.sent[0]?.headers.Authorization).toBeUndefined();
    expect(Object.fromEntries(items)).toEqual({ [TOKEN_KEY]: TOKEN, [ACCOUNT_KEY]: ACCOUNT.toLowerCase() });
  });
});

describe("results", () => {
  it("never carry the token or the confirmation code", async () => {
    const { session, items } = setup([
      ...signInAnswers(),
      data({ user: { email: EMAIL, isEmailVerified: false, emailUpdateableAt: null } }),
      refusal("User not found", "UserNotFoundError"),
      data({ confirmEmail: { isConfirmed: true } }),
    ]);
    const results = [
      await signInToAtlas(session, ATLAS_CONFIG, wallet().wallet, SITE),
      readAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT),
      recheckAtlasSignIn(session, ATLAS_CONFIG, ACCOUNT),
      await readEmailSettings(session, ATLAS_CONFIG, ACCOUNT),
      await saveEmail(session, ATLAS_CONFIG, ACCOUNT, EMAIL, settings(EMAIL)),
      await confirmEmail(session, ATLAS_CONFIG, parseEmailConfirmation(link(ACCOUNT))),
    ];
    expect(items.get(TOKEN_KEY)).toBe(TOKEN);
    for (const result of results) {
      const text = JSON.stringify(result);
      expect(text).not.toContain(TOKEN.split(".")[1]);
      expect(text).not.toContain(CODE);
    }
  });
});
