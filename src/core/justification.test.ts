// @vitest-environment node
import { getAddress, recoverMessageAddress, type Hex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";
import {
  JUSTIFICATION_TIMEOUT_MS,
  REQUIRE_JUSTIFICATION,
  REQUIRE_TEXT_FOR_REFUSE,
  SENDER_MISMATCH,
  derivedAccount,
  justificationJson,
  justificationRule,
  postJustification,
  readRoundJustifications,
  registrationMessage,
  type JustificationRules,
} from "./justification.ts";
import { justificationOracle as oracle } from "./testing/justification-oracle.ts";
import { fakeClock, memoryStorage, recordingWallet, rejection } from "./testing/vote-fixture.ts";
import {
  DERIVED_KEY_MESSAGE,
  clearJustificationDraft,
  derivedKeyStorageKey,
  readJustificationDraft,
  readStoredDerivedSecret,
  writeJustificationDraft,
} from "./vote-secrets.ts";
import { createVoteSession, obtainDerivedSecret } from "./vote.ts";

const URL = oracle.meta.justificationsUrl;
const config: CourtConfig = { rpcUrls: {}, contracts: {}, justificationsUrl: URL };
const account = oracle.account as Hex;
const secret = oracle.derivedSecret as Hex;
const key = derivedAccount(secret);
if (key === undefined) throw new Error("oracle secret");

interface Seen {
  readonly url: string;
  readonly method?: string;
  readonly contentType?: string | null;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

/** fetch answers in order: a Response, "network error", or "hang" (never settles). */
function serve(...answers: (Response | "network error" | "hang" | (() => Response))[]) {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method,
        contentType: new Headers(init?.headers).get("Content-Type"),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        ...(init?.signal ? { signal: init.signal } : {}),
      });
      const answer = answers[seen.length - 1];
      if (answer === undefined) throw new Error(`unexpected request ${String(input)}`);
      if (answer === "network error") throw new TypeError("Failed to fetch");
      if (answer === "hang") return new Promise<Response>(() => {});
      return typeof answer === "function" ? answer() : answer;
    }),
  );
  return seen;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("can-send rule (D-51, C17): one place, two constants", () => {
  const combos: [string, JustificationRules][] = [
    ["both on", { requireJustification: true, requireTextForRefuse: true }],
    ["Refuse exempt", { requireJustification: true, requireTextForRefuse: false }],
    ["not required, Refuse flag on", { requireJustification: false, requireTextForRefuse: true }],
    ["not required", { requireJustification: false, requireTextForRefuse: false }],
  ];
  const texts: [string, unknown, boolean][] = [
    ["text", "Because of the evidence.", true],
    ["only whitespace", " \n\t\u00A0 ", false],
    ["empty", "", false],
    ["missing", undefined, false],
  ];
  for (const [name, rules] of combos)
    it(`${name}: commit never needs text; vote and reveal need it as the constants say; text present is sent`, () => {
      for (const action of ["commit", "vote", "reveal"] as const)
        for (const refuse of [false, true])
          for (const [, text, present] of texts) {
            const required =
              action !== "commit" && rules.requireJustification && (!refuse || rules.requireTextForRefuse);
            expect(justificationRule({ action, refuse, text }, rules)).toEqual({
              required,
              present,
              send: action !== "commit" && present,
              canSend: !required || present,
            });
          }
    });

  it("uses REQUIRE_JUSTIFICATION and REQUIRE_TEXT_FOR_REFUSE by default", () => {
    const rules = { requireJustification: REQUIRE_JUSTIFICATION, requireTextForRefuse: REQUIRE_TEXT_FOR_REFUSE };
    for (const action of ["commit", "vote", "reveal"])
      for (const refuse of [false, true])
        for (const [, text] of texts)
          expect(justificationRule({ action, refuse, text })).toEqual(
            justificationRule({ action, refuse, text }, rules),
          );
  });

  it("as set now: Vote, Reveal and Refuse need text; a commit does not", () => {
    expect(justificationRule({ action: "vote", refuse: false, text: "" }).canSend).toBe(false);
    expect(justificationRule({ action: "reveal", refuse: false, text: " " }).canSend).toBe(false);
    expect(justificationRule({ action: "vote", refuse: true, text: "" }).canSend).toBe(false);
    expect(justificationRule({ action: "commit", refuse: false, text: "" }).canSend).toBe(true);
    expect(justificationRule({ action: "vote", refuse: true, text: "x" }).canSend).toBe(true);
  });

  it("counts invisible characters that trim keeps as text (the send test is String.prototype.trim)", () => {
    expect(justificationRule({ action: "vote", refuse: false, text: "\u200B" }).present).toBe(true);
  });

  it("is never sendable for a value that is not a vote action, and never throws", () => {
    expect(justificationRule({ action: "appeal", refuse: false, text: "x" })).toMatchObject({ canSend: false });
    expect(justificationRule(null as never)).toMatchObject({ canSend: false });
  });
});

describe("derived key (D-50, M-CUT): the oracle's values under web3 1.5.2", () => {
  it("uses the oracle's message and storage key and derives the oracle's account", () => {
    expect(DERIVED_KEY_MESSAGE).toBe(oracle.derivedKeyMessage);
    expect(derivedKeyStorageKey(account)).toBe(oracle.derivedKeyStorageKey);
    expect(derivedKeyStorageKey(account.toLowerCase())).toBe(oracle.derivedKeyStorageKey);
    expect(key.address).toBe(oracle.derivedAddress);
    expect(derivedAccount(oracle.otherDerivedSecret)?.address).toBe(oracle.otherDerivedAddress);
    expect(derivedAccount(`0x${secret.slice(2).toUpperCase()}`)?.address).toBe(oracle.derivedAddress);
  });

  it("reads a stored secret in any key casing; an empty, odd or non-hex secret counts as missing", () => {
    const lower = oracle.derivedKeyStorageKey.replace(account, account.toLowerCase());
    expect(readStoredDerivedSecret(memoryStorage({ [lower]: secret }), account)).toBe(secret);
    for (const bad of ["0x", "0x1", "not hex", `${secret}0`])
      expect(readStoredDerivedSecret(memoryStorage({ [oracle.derivedKeyStorageKey]: bad }), account)).toBeUndefined();
    expect(derivedAccount("0x")).toBeUndefined();
  });

  it("asks one signature when none is stored and stores it as returned; then reads it", async () => {
    const storage = memoryStorage();
    const session = createVoteSession({ storage, clock: fakeClock() });
    const { wallet, log } = recordingWallet(account.toLowerCase(), { sign: async () => secret });
    expect(await obtainDerivedSecret(session, wallet)).toEqual({ ok: true, secret, source: "signed", warnings: [] });
    expect(log).toEqual([{ method: "signMessage", account, message: DERIVED_KEY_MESSAGE }]);
    expect(storage.writes).toEqual([{ key: oracle.derivedKeyStorageKey, value: secret }]);
    expect(await obtainDerivedSecret(session, wallet)).toMatchObject({ ok: true, source: "stored" });
    expect(log).toHaveLength(1);
  });

  it("shares one pending request between concurrent callers for the same account", async () => {
    const session = createVoteSession({ storage: memoryStorage(), clock: fakeClock() });
    let answer: (value: unknown) => void = () => {};
    const { wallet, log } = recordingWallet(account, { sign: () => new Promise((resolve) => (answer = resolve)) });
    const both = Promise.all([obtainDerivedSecret(session, wallet), obtainDerivedSecret(session, wallet)]);
    await Promise.resolve();
    answer(secret);
    expect(await both).toMatchObject([
      { ok: true, secret },
      { ok: true, secret },
    ]);
    expect(log).toHaveLength(1);
  });

  it("returns a rejection as a value and asks again next time; refuses an empty signature (C1)", async () => {
    const storage = memoryStorage();
    const session = createVoteSession({ storage, clock: fakeClock() });
    let answer: () => Promise<unknown> = async () => {
      throw rejection();
    };
    const { wallet, log } = recordingWallet(account, { sign: () => answer() });
    expect(await obtainDerivedSecret(session, wallet)).toEqual({ ok: false, error: "rejected" });
    answer = async () => "0x";
    expect(await obtainDerivedSecret(session, wallet)).toEqual({ ok: false, error: "invalid-signature" });
    expect(storage.writes).toEqual([]);
    answer = async () => oracle.otherDerivedSecret;
    expect(await obtainDerivedSecret(session, wallet)).toMatchObject({
      ok: true,
      warnings: [{ kind: "derived-key-signer-mismatch", recovered: oracle.otherAccount }],
    });
    expect(log).toHaveLength(3);
  });
});

describe("POST (C18, C10): the oracle's bodies under axios 1.5.1", () => {
  const session = () => createVoteSession({ storage: memoryStorage(), clock: fakeClock() });

  it("signs the justification's JSON with the derived key and posts the oracle's body, byte for byte", async () => {
    for (const row of oracle.rows) {
      const voteIDs = [...row.voteIDs].reverse().map(BigInt);
      const request = { round: BigInt(row.appeal), disputeId: BigInt(row.disputeID), text: row.justification, voteIDs };
      expect(justificationJson(request)).toBe(row.json);
      expect(await key.signMessage({ message: row.json })).toBe(row.signature);
      const seen = serve(json(200, JSON.parse(row.json)));
      const { wallet, log } = recordingWallet(account, {});
      const posted = await postJustification(session(), config, wallet, {
        ...request,
        chainId: row.chainId,
        account: account.toLowerCase() as Hex,
        key,
        mayRegister: true,
      });
      expect(posted).toEqual({ result: { ok: true, registered: false }, asked: false });
      expect(seen).toMatchObject([{ url: row.url, method: "POST", contentType: row.contentType, body: row.body }]);
      expect(JSON.parse(seen[0]?.body ?? "").justification).toEqual(JSON.parse(row.json));
      expect(log).toEqual([]);
    }
  });

  const registration = oracle.registration;
  const registrationRequest = {
    chainId: 100 as const,
    disputeId: 1678n,
    round: 0n,
    account,
    voteIDs: [2n, 0n],
    text: registration.object.justification,
    key,
  };

  it("registers when the service answers that no key is registered: the oracle's message and second body (C10)", async () => {
    const seen = serve(json(400, { error: registration.notRegistered }), json(200, registration.object));
    const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted).toEqual({ result: { ok: true, registered: true }, asked: true });
    expect(registrationMessage(key.address)).toBe(registration.confirmMessage);
    expect(log).toEqual([{ method: "signMessage", account, message: registration.confirmMessage }]);
    expect(seen.map((request) => request.body)).toEqual([registration.firstBody, registration.secondBody]);
    expect(
      getAddress(
        await recoverMessageAddress({
          message: registration.confirmMessage,
          signature: registration.confirmSignature as Hex,
        }),
      ),
    ).toBe(account);
  });

  it("registers when the service answers that another key is registered (C10)", async () => {
    serve(json(400, { error: SENDER_MISMATCH }), json(200, {}));
    const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({ ok: true, registered: true });
    expect(log).toHaveLength(1);
  });

  const noRegistration: [string, Response | "network error"][] = [
    ["another 400 text", json(400, { error: "stand-in refusal: the seats are not open" })],
    ["a 400 without an error text", new Response("not json", { status: 400 })],
    ["a 400 that names derived without the quotes", json(400, { error: "stand-in: derived key unknown" })],
    ["a 500", json(500, { error: "stand-in: no 'derived' key registered" })],
    ["a 403", json(403, { error: "derived" })],
  ];
  for (const [name, answer] of noRegistration)
    it(`asks no second signature after ${name}: a value, the vote goes on (C10)`, async () => {
      const seen = serve(answer);
      const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
      const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
      expect(posted).toMatchObject({ result: { ok: false, step: "post", error: "refused" }, asked: false });
      expect(log).toEqual([]);
      expect(seen).toHaveLength(1);
    });

  it("asks no second signature when this send already asked one", async () => {
    serve(json(400, { error: registration.notRegistered }));
    const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: false });
    expect(posted).toEqual({
      result: { ok: false, step: "post", error: "refused", status: 400, message: registration.notRegistered },
      asked: false,
    });
    expect(log).toEqual([]);
  });

  it("returns a rejected registration signature as a value and posts nothing more", async () => {
    const seen = serve(json(400, { error: registration.notRegistered }));
    const { wallet } = recordingWallet(account, {
      sign: async () => {
        throw rejection();
      },
    });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted).toEqual({ result: { ok: false, step: "registration-signature", error: "rejected" }, asked: true });
    expect(seen).toHaveLength(1);
  });

  it("returns a registration the service refuses as a value", async () => {
    serve(
      json(400, { error: registration.notRegistered }),
      json(400, { error: "stand-in refusal of the registration" }),
    );
    const { wallet } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({
      ok: false,
      step: "registration",
      error: "refused",
      status: 400,
      message: "stand-in refusal of the registration",
    });
  });

  it("returns a network failure as a value", async () => {
    serve("network error");
    const { wallet } = recordingWallet(account, {});
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({ ok: false, step: "post", error: "network-error" });
  });

  it(`gives up after ${JUSTIFICATION_TIMEOUT_MS} ms and aborts the request (C9)`, async () => {
    const seen = serve("hang");
    const clock = fakeClock(0, JUSTIFICATION_TIMEOUT_MS);
    const s = createVoteSession({ storage: memoryStorage(), clock });
    const { wallet } = recordingWallet(account, {});
    const posted = await postJustification(s, config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({ ok: false, step: "post", error: "timeout" });
    expect(clock.elapsed()).toBe(JUSTIFICATION_TIMEOUT_MS);
    expect(seen[0]?.signal?.aborted).toBe(true);
  });

  it("returns unavailable with no request when no service is configured", async () => {
    const seen = serve();
    const { wallet } = recordingWallet(account, {});
    const posted = await postJustification(session(), { rpcUrls: {}, contracts: {} }, wallet, {
      ...registrationRequest,
      mayRegister: true,
    });
    expect(posted.result).toEqual({ ok: false, step: "service", error: "unavailable" });
    expect(seen).toEqual([]);
  });
});

describe("justification draft (M-CUT key, cleared once voted)", () => {
  const KEY = `@kleros/court/100/${account}/1678/justification-draft`;

  it("keeps the text as typed under the draft key and reads it in any key casing", () => {
    const storage = memoryStorage();
    expect(writeJustificationDraft(storage, 100, account.toLowerCase(), 1678n, "  draft\n")).toBeUndefined();
    expect(storage.writes).toEqual([{ key: KEY, value: "  draft\n" }]);
    expect(readJustificationDraft(storage, 100, account, 1678n)).toBe("  draft\n");
    const lower = memoryStorage({ [KEY.toLowerCase()]: "old app" });
    expect(readJustificationDraft(lower, 100, account, 1678n)).toBe("old app");
    expect(readJustificationDraft(memoryStorage(), 100, account, 1678n)).toBe("");
  });

  it("removes the key for an empty text and on clear, under every casing", () => {
    const storage = memoryStorage({ [KEY]: "a", [KEY.toLowerCase()]: "b", other: "c" });
    expect(clearJustificationDraft(storage, 100, account, 1678n)).toBeUndefined();
    expect([...storage.items.keys()]).toEqual(["other"]);
    const typed = memoryStorage({ [KEY]: "a" });
    writeJustificationDraft(typed, 100, account, 1678n, "");
    expect(typed.items.size).toBe(0);
  });

  it("returns storage failures as warnings", () => {
    expect(writeJustificationDraft(memoryStorage({}, { failWrites: true }), 100, account, 1678n, "x")).toEqual({
      kind: "storage-write-failed",
      item: "justification-draft",
    });
    expect(clearJustificationDraft(undefined, 100, account, 1678n)).toEqual({
      kind: "storage-unavailable",
      item: "justification-draft",
    });
    expect(readJustificationDraft(memoryStorage(), 5, account, 1678n)).toBe("");
  });
});

describe("round justifications (C13, D-35)", () => {
  const base = { chainId: 100, disputeId: 1678n, votesLengths: [3n, 7n], period: Period.vote };
  const row = (voteID: unknown, justification: unknown, created_at?: unknown, group: unknown = "1678-0") => ({
    id: `x-${String(voteID)}`,
    disputeIDAndAppeal: group,
    voteID,
    justification,
    ...(created_at === undefined ? {} : { created_at }),
  });

  it("reads nothing for a round whose tally is not final", async () => {
    const seen = serve();
    expect(await readRoundJustifications(config, { ...base, round: 1n })).toEqual({
      ok: false,
      error: "round-not-final",
    });
    expect(seen).toEqual([]);
  });

  it("reads a final round: at most one row per seat (the latest), rows checked one by one", async () => {
    const seen = serve(
      json(200, {
        payload: {
          justifications: [
            row(2, "first", "2026-11-01T10:00:00+00:00"),
            row(0, "only"),
            row(2, "second", "2026-11-02T10:00:00+00:00"),
            row(2, "older", "2026-10-30T10:00:00+00:00"),
            row("1", "as text", null),
            row(1, "later in the answer, same time", null),
            row(3, "a seat the round does not have"),
            row(0, 7),
            row(0, "another round", undefined, "1678-1"),
            row(-1, "negative"),
            "not a row",
          ],
        },
      }),
    );
    const read = await readRoundJustifications(config, { ...base, round: 0n });
    expect(seen).toMatchObject([
      { url: `${URL}/get-justifications?chainId=100&disputeId=1678&round=0`, method: "GET" },
    ]);
    expect(read).toEqual({
      ok: true,
      justifications: [
        { voteID: 0n, text: "only" },
        { voteID: 1n, text: "later in the answer, same time" },
        { voteID: 2n, text: "second", createdAt: "2026-11-02T10:00:00+00:00" },
      ],
      skipped: 8,
    });
  });

  it("keeps the latest row of a seat to the last digit of its time, in any order and offset (C13)", async () => {
    serve(
      json(200, {
        payload: {
          justifications: [
            row(0, "latest", "2026-11-18T00:00:00.123999+00:00"),
            row(0, "earlier", "2026-11-18T00:00:00.123001+00:00"),
            row(1, "earlier", "2026-11-18T00:00:00.123001+00:00"),
            row(1, "latest", "2026-11-18T00:00:00.123999+00:00"),
            row(2, "latest", "2026-11-18T00:00:00.5+00:00"),
            row(2, "earlier", "2026-11-18T00:00:00.123456+00:00"),
            row(3, "same time", "2026-11-18T00:00:00.120+00:00"),
            row(3, "same time, later in the answer", "2026-11-18T00:00:00.12+00:00"),
            row(4, "same time", "2026-11-18T01:00:00.25+01:00"),
            row(4, "same time, later in the answer", "2026-11-18T00:00:00.250Z"),
            row(5, "latest", "2026-11-18T01:00:00.000002+01:00"),
            row(5, "earlier", "2026-11-18T00:00:00.000001+00:00"),
            row(6, "latest", "2026-11-18T00:00:01+00:00"),
            row(6, "earlier", "2026-11-18T00:00:00.999999+00:00"),
            row(7, "dated", "2026-11-18T00:00:00+00:00"),
            row(7, "no time", null),
            row(8, "earlier", "2026-11-18T00:00:00+00:00"),
            row(8, "latest", "2026-11-18T00:00:00.000001+00:00"),
          ],
        },
      }),
    );
    const read = await readRoundJustifications(config, { ...base, votesLengths: [9n, 7n], round: 0n });
    if (!read.ok) throw new Error(read.error);
    expect(read.justifications.map((justification) => justification.text)).toEqual([
      "latest",
      "latest",
      "latest",
      "same time, later in the answer",
      "same time, later in the answer",
      "latest",
      "latest",
      "dated",
      "latest",
    ]);
    expect(read.justifications.map((justification) => justification.voteID)).toEqual([
      0n,
      1n,
      2n,
      3n,
      4n,
      5n,
      6n,
      7n,
      8n,
    ]);
    expect(read.skipped).toBe(9);
  });

  it("reads the current round once the dispute is in the appeal period", async () => {
    serve(json(200, { payload: { justifications: [] } }));
    expect(await readRoundJustifications(config, { ...base, round: 1n, period: Period.appeal })).toEqual({
      ok: true,
      justifications: [],
      skipped: 0,
    });
  });

  const failures: [string, Response | "network error", unknown][] = [
    ["a 500", json(500, { error: "db" }), { ok: false, error: "service-error", status: 500 }],
    ["a body that is not JSON", new Response("<html>", { status: 200 }), { ok: false, error: "invalid-response" }],
    ["no payload", json(200, { justifications: [] }), { ok: false, error: "invalid-response" }],
    ["a network failure", "network error", { ok: false, error: "network-error" }],
  ];
  for (const [name, answer, expected] of failures)
    it(`returns ${name} as an error, distinct from an empty round`, async () => {
      serve(answer);
      expect(await readRoundJustifications(config, { ...base, round: 0n })).toEqual(expected);
    });

  it(`gives up after ${JUSTIFICATION_TIMEOUT_MS} ms (C9)`, async () => {
    serve("hang");
    const sleep = async (ms: number) => {
      expect(ms).toBe(JUSTIFICATION_TIMEOUT_MS);
    };
    expect(await readRoundJustifications(config, { ...base, round: 0n }, { sleep })).toEqual({
      ok: false,
      error: "timeout",
    });
  });

  it("returns unavailable without a service, and invalid-request for values that are not a dispute's", async () => {
    const seen = serve();
    expect(await readRoundJustifications({ rpcUrls: {}, contracts: {} }, { ...base, round: 0n })).toEqual({
      ok: false,
      error: "unavailable",
    });
    for (const request of [
      { ...base, round: 2n },
      { ...base, round: 0n, chainId: 5 },
      { ...base, round: -1n },
      { ...base, round: 0n, votesLengths: [] },
      { ...base, round: 0n, votesLengths: [1] },
      null,
    ])
      expect(await readRoundJustifications(config, request as never)).toMatchObject({
        ok: false,
        error: "invalid-request",
      });
    expect(seen).toEqual([]);
  });
});
