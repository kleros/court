// @vitest-environment node
import type { Hex, Transport } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REFUSE_LABEL } from "./answer-format.ts";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";
import * as core from "./index.ts";
import {
  JUSTIFICATION_TIMEOUT_MS,
  MIN_JUSTIFICATION_LENGTH,
  derivedAccount,
  justificationRule,
  readRoundJustifications,
  type JustificationError,
} from "./justification.ts";
import { classifyLookAlikes, lookAlikes, needsNumber, parseConfusables } from "./look-alike.ts";
import { justificationOracle as oracle } from "./testing/justification-oracle.ts";
import { fixtureConfig } from "./testing/rpc-fixture.ts";
import {
  castCommitData,
  castVoteData,
  fakeClock,
  memoryStorage,
  recordingWallet,
  rejection,
  voteChain,
  type SeatSpec,
} from "./testing/vote-fixture.ts";
import { voteOracle } from "./testing/vote-oracle.ts";
import * as voteFlowModule from "./vote-flow.ts";
import { prepareVote, submitVote } from "./vote-flow.ts";
import {
  DERIVED_KEY_MESSAGE,
  SALT_MESSAGE,
  clearJustificationDraft,
  commitHash,
  readJustificationDraft,
  voteSalt,
  writeJustificationDraft,
} from "./vote-secrets.ts";
import { readVoteState } from "./vote-state.ts";
import * as voteModule from "./vote.ts";
import {
  createVoteSession,
  voteInFlight,
  type UnsavedText,
  type VoteAnswer,
  type VoteInFlight,
  type VotePlan,
  type VoteWallet,
} from "./vote.ts";

const juror = oracle.account as Hex;
const other = "0x0000000000000000000000000000000000000b0b" as Hex;
const saltSecret = voteOracle.saltSignature as Hex;
const SALT_KEY = `${juror}-${SALT_MESSAGE}`;
const DERIVED_KEY = oracle.derivedKeyStorageKey;
const HASH = `0x${"11".repeat(32)}` as Hex;
const DISPUTE = 1678n;
const DRAFT_KEY = `@kleros/court/100/${juror}/${DISPUTE}/justification-draft`;
const SINGLE = { type: "single-select", titles: ["Yes", "No", "Maybe"] };
const TEXT = oracle.rows[0]!.justification;
const salt0 = (() => {
  const salt = voteSalt(saltSecret, DISPUTE, 0n);
  if (!salt.ok) throw new Error("salt");
  return salt.salt;
})();
const commitOf = (ruling: bigint) => {
  const hash = commitHash(ruling, salt0);
  if (!hash.ok) throw new Error("hash");
  return hash.commit;
};

type Answer = Response | "hang" | "network error";

function setup(
  options: {
    period?: number;
    hiddenVotes?: boolean;
    numberOfChoices?: bigint;
    seats?: SeatSpec[];
    votesLengths?: bigint[];
    stored?: Record<string, string>;
    service?: boolean;
    /** Every transaction's receipt; none when left out. */
    receipt?: unknown;
  } = {},
) {
  const fixture = voteChain({
    chainId: 100,
    disputeId: DISPUTE,
    period: options.period ?? Period.vote,
    subcourtID: 19n,
    hiddenVotes: options.hiddenVotes ?? false,
    numberOfChoices: options.numberOfChoices ?? 3n,
    votesLengths: options.votesLengths ?? [3n],
    seats: options.seats ?? [
      { voteID: 0, account: juror },
      { voteID: 2, account: juror },
    ],
    other,
  });
  const { config: base } = fixtureConfig(fixture.answers, {
    handle: ({ method }) => (method === "eth_getTransactionReceipt" ? (options.receipt ?? null) : undefined),
  });
  const config = options.service === false ? base : { ...base, justificationsUrl: oracle.meta.justificationsUrl };
  const storage = memoryStorage(options.stored ?? {});
  const clock = fakeClock(1_000_000, JUSTIFICATION_TIMEOUT_MS);
  const session = createVoteSession({ storage, clock, pause: async () => {} });
  /** Wallet requests and justification POSTs, in order. */
  const events: string[] = [];
  const bodies: string[] = [];
  let answer: (n: number) => Answer = () => new Response("{}", { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input) !== `${oracle.meta.justificationsUrl}/put-justification`)
        throw new Error(`unexpected ${String(input)}`);
      const body = String(init?.body);
      bodies.push(body);
      const parsed = JSON.parse(body) as { justification: { voteIDs: string[] }; derived?: string };
      events.push(`${parsed.derived === undefined ? "post" : "register"}:${parsed.justification.voteIDs.join(",")}`);
      const next = answer(bodies.length - 1);
      if (next === "network error") throw new TypeError("Failed to fetch");
      if (next === "hang") return new Promise<Response>(() => {});
      return next;
    }),
  );
  const serve = (next: (n: number) => Answer) => {
    answer = next;
  };
  return { fixture, config, storage, clock, session, events, bodies, serve };
}

type Setup = ReturnType<typeof setup>;

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const NOT_REGISTERED = json.bind(null, 400, { error: oracle.registration.notRegistered });

/** A wallet whose requests land in `s.events` (sign:salt / sign:derived / sign:registration, chain, send). */
function wallet(
  s: Setup,
  answers: {
    sign?: (message: string) => Promise<unknown>;
    chainId?: () => Promise<unknown>;
    send?: (data: Hex) => Promise<unknown>;
  } = {},
  account: string = juror,
) {
  const recorded = recordingWallet(account, { chainId: async () => 100, ...answers });
  const kind = (message: string) =>
    message === SALT_MESSAGE ? "salt" : message === DERIVED_KEY_MESSAGE ? "derived" : "registration";
  const flow: VoteWallet = {
    account,
    signMessage: (request) => {
      s.events.push(`sign:${kind(request.message)}`);
      return recorded.wallet.signMessage(request);
    },
    getChainId: () => {
      s.events.push("chain");
      return recorded.wallet.getChainId();
    },
    sendTransaction: (request) => {
      s.events.push("send");
      return recorded.wallet.sendTransaction(request);
    },
  };
  return { wallet: flow, log: recorded.log };
}

/** Signs with the oracle's stand-ins: the salt and derived secrets, the oracle's registration signature. */
const signs = async (message: string) =>
  message === SALT_MESSAGE
    ? saltSecret
    : message === DERIVED_KEY_MESSAGE
      ? oracle.derivedSecret
      : oracle.registration.confirmSignature;

/** A signature the wallet never answers: the wallet's time limit passes. */
const unanswered = (s: Setup) => {
  setTimeout(() => s.clock.fireLong(), 0);
  return new Promise<never>(() => {});
};

function mine(s: Setup, voteIDs: readonly number[], patch: Partial<SeatSpec>) {
  for (const voteID of voteIDs) s.fixture.seat(voteID, patch);
}

async function check(s: Setup, answer: VoteAnswer, text: unknown = TEXT, rulingOptions: unknown = SINGLE) {
  const read = await readVoteState(s.config, 100, DISPUTE, juror);
  if (!read.ok) throw new Error(`state: ${read.error}`);
  return prepareVote(s.session, s.config, { state: read.state, answer, rulingOptions, text });
}

async function planned(s: Setup, answer: VoteAnswer, text: unknown = TEXT) {
  const checked = await check(s, answer, text, SINGLE);
  if (!checked.ok) throw new Error(`check: ${checked.error}`);
  return checked.plan;
}

const sends = (log: ReturnType<typeof wallet>["log"]) =>
  log.flatMap((entry) => (entry.method === "sendTransaction" ? [entry.data] : []));

describe("open court: checks, (derived-key signature), POST, castVote", () => {
  it("posts the oracle's body for exactly the seats of the castVote that follows, then casts (key stored)", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret, [DRAFT_KEY]: TEXT } });
    const { wallet: w, log } = wallet(s, {
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const plan = await planned(s, { kind: "option", position: 1 });
    const sent = await submitVote(s.session, s.config, w, plan, TEXT);
    expect(sent).toMatchObject({ ok: true, action: "vote", groups: [{ voteIDs: [0n, 2n], outcome: "done" }] });
    expect(sent.justifications).toEqual([{ voteIDs: [0n, 2n], result: { ok: true, registered: false } }]);
    expect(s.events).toEqual(["chain", "post:0,2", "chain", "send"]);
    expect(s.bodies).toEqual([oracle.rows[0]!.body]);
    expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n, 2n], 2n, 0n)]);
    expect(s.storage.items.has(DRAFT_KEY)).toBe(false);
  });

  it("posts the EIP-55 account when the wallet reports it in lower case (the oracle's body)", async () => {
    const s = setup({ stored: { [DERIVED_KEY.toLowerCase()]: oracle.derivedSecret } });
    const { wallet: w } = wallet(
      s,
      {
        send: async () => {
          mine(s, [0, 2], { voted: true, choice: 2n });
          return HASH;
        },
      },
      juror.toLowerCase(),
    );
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 1 }), TEXT);
    expect(sent).toMatchObject({ ok: true });
    expect(s.bodies).toEqual([oracle.rows[0]!.body]);
  });

  it("returns a failed derived-key write as a warning and still justifies and casts (C19)", async () => {
    const s = setup();
    const failing = createVoteSession({
      storage: memoryStorage({}, { failWrites: true }),
      clock: s.clock,
      pause: async () => {},
    });
    const { wallet: w } = wallet(s, {
      sign: signs,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const sent = await submitVote(failing, s.config, w, await planned(s, { kind: "option", position: 1 }), TEXT);
    expect(sent).toMatchObject({ ok: true, warnings: [{ kind: "storage-write-failed", item: "derived-key" }] });
    expect(s.events).toEqual(["chain", "sign:derived", "post:0,2", "chain", "send"]);
  });

  it("asks the derived key in a fresh browser, reads the seats again, and justifies and casts the fresh list", async () => {
    const s = setup();
    const { wallet: w, log } = wallet(s, {
      sign: async (message) => {
        // A seat drawn while the wallet prompt is open (D-15).
        s.fixture.spec.seats.push({ voteID: 1, account: juror });
        s.fixture.refresh();
        return signs(message);
      },
      send: async () => {
        mine(s, [0, 1, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 1 }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n, 1n, 2n], outcome: "done" }] });
    expect(s.events).toEqual(["chain", "sign:derived", "post:0,1,2", "chain", "send"]);
    expect(s.storage.items.get(DERIVED_KEY)).toBe(oracle.derivedSecret);
    expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n, 1n, 2n], 2n, 0n)]);
  });

  it("registers once when the service asks (C10): the oracle's two bodies, then the castVote", async () => {
    const s = setup();
    s.serve((n) => (n === 0 ? NOT_REGISTERED() : json(200, {})));
    const { wallet: w } = wallet(s, {
      sign: signs,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const plan = await planned(s, { kind: "option", position: 0 }, oracle.registration.object.justification);
    const sent = await submitVote(s.session, s.config, w, plan, oracle.registration.object.justification);
    expect(sent).toMatchObject({ ok: true });
    expect(sent.justifications).toEqual([{ voteIDs: [0n, 2n], result: { ok: true, registered: true } }]);
    expect(s.events).toEqual([
      "chain",
      "sign:derived",
      "post:0,2",
      "sign:registration",
      "register:0,2",
      "chain",
      "send",
    ]);
    expect(s.bodies).toEqual([oracle.registration.firstBody, oracle.registration.secondBody]);
  });

  it("justifies again a list that changed during the registration signature, and casts that list", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    s.serve((n) => (n === 0 ? NOT_REGISTERED() : json(200, {})));
    const { wallet: w, log } = wallet(s, {
      sign: async (message) => {
        s.fixture.spec.seats.push({ voteID: 1, account: juror });
        s.fixture.refresh();
        return signs(message);
      },
      send: async () => {
        mine(s, [0, 1, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n, 1n, 2n], outcome: "done" }] });
    expect(sent.justifications).toEqual([
      { voteIDs: [0n, 2n], result: { ok: true, registered: true } },
      { voteIDs: [0n, 1n, 2n], result: { ok: true, registered: false } },
    ]);
    expect(s.events).toEqual(["chain", "post:0,2", "sign:registration", "register:0,2", "post:0,1,2", "chain", "send"]);
    expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n, 1n, 2n], 1n, 0n)]);
  });

  it("reads the period again after a POST that took its whole time: the period moved, no castVote (D-15)", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    s.serve(() => {
      // The vote period ends while the request is out; the request runs to its timeout.
      s.fixture.spec.period = Period.appeal;
      s.fixture.refresh();
      return "hang";
    });
    const { wallet: w, log } = wallet(s, { send: async () => HASH });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({
      ok: false,
      error: "state-changed",
      groups: [{ voteIDs: [0n, 2n], outcome: "not-sent" }],
      state: { period: Period.appeal },
    });
    expect(sent.justifications).toEqual([{ voteIDs: [0n, 2n], result: { ok: false, step: "post", error: "timeout" } }]);
    expect(s.clock.elapsed()).toBeGreaterThanOrEqual(JUSTIFICATION_TIMEOUT_MS);
    expect(s.events).toEqual(["chain", "post:0,2"]);
    expect(sends(log)).toEqual([]);
  });

  it("reads the period again after a signature for the text that is never answered: the period moved, no castVote (D-15)", async () => {
    for (const [stored, events, justifications] of [
      [{}, ["chain", "sign:derived"], []],
      [
        { [DERIVED_KEY]: oracle.derivedSecret },
        ["chain", "post:0,2", "sign:registration"],
        [{ voteIDs: [0n, 2n], result: { ok: false, step: "registration-signature", error: "wallet-timeout" } }],
      ],
    ] as [Record<string, string>, string[], unknown[]][]) {
      const s = setup({ stored });
      s.serve(() => NOT_REGISTERED());
      const { wallet: w } = wallet(s, {
        sign: () => {
          s.fixture.spec.period = Period.appeal;
          s.fixture.refresh();
          return unanswered(s);
        },
        send: async () => HASH,
      });
      const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
      expect(sent).toMatchObject({
        ok: false,
        error: "state-changed",
        groups: [{ voteIDs: [0n, 2n], outcome: "not-sent" }],
        state: { period: Period.appeal },
      });
      expect(sent.justifications).toEqual(justifications);
      expect(s.events).toEqual(events);
    }
  });

  it("casts the seats still open after a POST during which a seat was voted elsewhere, justified again (D-15, C18)", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    s.serve((n) => {
      if (n === 0) mine(s, [2], { voted: true, choice: 1n });
      return json(200, {});
    });
    const { wallet: w, log } = wallet(s, {
      send: async () => {
        mine(s, [0], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n], outcome: "done" }] });
    expect(sent.justifications).toEqual([
      { voteIDs: [0n, 2n], result: { ok: true, registered: false } },
      { voteIDs: [0n], result: { ok: true, registered: false } },
    ]);
    expect(s.events).toEqual(["chain", "post:0,2", "post:0", "chain", "send"]);
    expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n], 1n, 0n)]);
  });

  it("sends no castVote when every seat was voted during the POST: the group is done with no hash", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    s.serve(() => {
      mine(s, [0, 2], { voted: true, choice: 1n });
      return json(200, {});
    });
    const { wallet: w, log } = wallet(s, { send: async () => HASH });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n, 2n], outcome: "done" }] });
    if (!sent.ok) throw new Error("sent");
    expect(sent.groups[0]).not.toHaveProperty("hash");
    expect(s.events).toEqual(["chain", "post:0,2"]);
    expect(sends(log)).toEqual([]);
  });

  it("sends no castVote when the seats change again during the repeated POST: state-changed with the fresh state (C18)", async () => {
    const s = setup({
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror },
        { voteID: 2, account: juror },
        { voteID: 3, account: juror },
      ],
      stored: { [DERIVED_KEY]: oracle.derivedSecret, [DRAFT_KEY]: TEXT },
    });
    s.serve((n) => {
      if (n === 0) mine(s, [2], { voted: true, choice: 1n });
      if (n === 1) mine(s, [3], { voted: true, choice: 1n });
      return json(200, {});
    });
    const { wallet: w, log } = wallet(s, {
      send: async () => {
        mine(s, [0], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({
      ok: false,
      error: "state-changed",
      groups: [{ voteIDs: [0n, 2n, 3n], outcome: "not-sent" }],
      state: {
        period: Period.vote,
        seats: [
          { voteID: 0n, voted: false },
          { voteID: 2n, voted: true },
          { voteID: 3n, voted: true },
        ],
      },
    });
    expect(sent.justifications.map((attempt) => attempt.voteIDs)).toEqual([
      [0n, 2n, 3n],
      [0n, 3n],
    ]);
    expect(s.events).toEqual(["chain", "post:0,2,3", "post:0,3"]);
    expect(sends(log)).toEqual([]);
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
    expect(s.storage.items.get(DRAFT_KEY)).toBe(TEXT);

    // Sent again from the fresh state: one POST and the castVote of exactly that list.
    if (sent.ok || sent.error !== "state-changed" || sent.state === undefined) throw new Error("state");
    const again = await prepareVote(s.session, s.config, {
      state: sent.state,
      answer: { kind: "option", position: 0 },
      rulingOptions: SINGLE,
      text: TEXT,
    });
    if (!again.ok) throw new Error(`check: ${again.error}`);
    const second = await submitVote(s.session, s.config, w, again.plan, TEXT);
    expect(second).toMatchObject({ ok: true, groups: [{ voteIDs: [0n], outcome: "done" }] });
    expect(second.justifications.map((attempt) => attempt.voteIDs)).toEqual([[0n]]);
    expect(s.events).toEqual(["chain", "post:0,2,3", "post:0,3", "chain", "post:0", "chain", "send"]);
    expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n], 1n, 0n)]);
    expect(s.storage.items.has(DRAFT_KEY)).toBe(false);
  });

  it("sends no castVote when every seat left was voted during the repeated POST: the group is done with no hash", async () => {
    const s = setup({
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror },
        { voteID: 2, account: juror },
        { voteID: 3, account: juror },
      ],
      stored: { [DERIVED_KEY]: oracle.derivedSecret },
    });
    s.serve((n) => {
      if (n === 0) mine(s, [2], { voted: true, choice: 1n });
      if (n === 1) mine(s, [0, 3], { voted: true, choice: 1n });
      return json(200, {});
    });
    const { wallet: w, log } = wallet(s, { send: async () => HASH });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n, 2n, 3n], outcome: "done" }] });
    if (!sent.ok) throw new Error("sent");
    expect(sent.groups[0]).not.toHaveProperty("hash");
    expect(s.events).toEqual(["chain", "post:0,2,3", "post:0,3"]);
    expect(sends(log)).toEqual([]);
  });

  const failures: [string, Partial<Parameters<typeof setup>[0]>, (n: number) => Answer, unknown, string[]][] = [
    ["a request that never answers (C9)", {}, () => "hang", { step: "post", error: "timeout" }, ["post:0,2"]],
    ["a 500", {}, () => json(500, {}), { step: "post", error: "refused", status: 500 }, ["post:0,2"]],
    ["a network failure", {}, () => "network error", { step: "post", error: "network-error" }, ["post:0,2"]],
    ["no service configured", { service: false }, () => json(200, {}), { step: "service", error: "unavailable" }, []],
  ];
  for (const [name, options, answer, error, posts] of failures)
    it(`casts the vote after ${name}, and returns the justification's failure as a value`, async () => {
      const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret }, ...options });
      s.serve(answer);
      const { wallet: w, log } = wallet(s, {
        send: async () => {
          mine(s, [0, 2], { voted: true, choice: 1n });
          return HASH;
        },
      });
      const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
      expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }] });
      expect(sent.justifications).toEqual([{ voteIDs: [0n, 2n], result: { ok: false, ...(error as object) } }]);
      expect(s.events).toEqual(["chain", ...posts, "chain", "send"]);
      expect(sends(log)).toHaveLength(1);
    });

  it("casts the vote when the derived-key signature is rejected, with no POST", async () => {
    const s = setup();
    const { wallet: w } = wallet(s, {
      sign: async () => {
        throw rejection();
      },
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({ ok: true });
    expect(sent.justifications).toEqual([{ voteIDs: [0n, 2n], result: { ok: false, step: "key", error: "rejected" } }]);
    expect(s.events).toEqual(["chain", "sign:derived", "chain", "send"]);
  });

  it("casts the vote when the registration signature is rejected", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    s.serve(() => NOT_REGISTERED());
    const { wallet: w } = wallet(s, {
      sign: async () => {
        throw rejection();
      },
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    expect(sent).toMatchObject({ ok: true });
    expect(sent.justifications).toEqual([
      { voteIDs: [0n, 2n], result: { ok: false, step: "registration-signature", error: "rejected" } },
    ]);
    expect(s.events).toEqual(["chain", "post:0,2", "sign:registration", "chain", "send"]);
  });

  it("refuses Vote and Refuse without text before any wallet request or POST (D-51, C17, M-G1)", async () => {
    const s = setup();
    const { wallet: w } = wallet(s, { sign: signs, send: async () => HASH });
    for (const text of ["", "  \n\t", null]) {
      expect(await check(s, { kind: "option", position: 0 }, text)).toEqual({
        ok: false,
        error: "justification-required",
      });
      expect(await check(s, { kind: "refuse" }, text)).toEqual({ ok: false, error: "justification-required" });
    }
    const plan = await planned(s, { kind: "refuse" }, "Refusing: the case file is broken.");
    expect(await submitVote(s.session, s.config, w, plan, " ")).toEqual({
      ok: false,
      error: "justification-required",
      groups: [],
      warnings: [],
      justifications: [],
    });
    expect(s.events).toEqual([]);
  });

  it("refuses a plan whose value fails the final guard with no wallet request and no POST (M-G1, M-G3)", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    const { wallet: w } = wallet(s, { sign: signs, send: async () => HASH });
    const plan = await planned(s, { kind: "option", position: 0 });
    const edited: VotePlan = { ...plan, groups: [{ ...plan.groups[0]!, ruling: 9n }] };
    expect(await submitVote(s.session, s.config, w, edited, TEXT)).toMatchObject({
      ok: false,
      error: "check-failed",
      justifications: [],
    });
    expect(s.events).toEqual([]);
  });
});

describe("hidden commit: salt, castCommit, no text", () => {
  it("commits with no POST and no derived-key signature; the draft stays a draft", async () => {
    const s = setup({ period: Period.commit, hiddenVotes: true, stored: { [DRAFT_KEY]: "draft" } });
    const { wallet: w, log } = wallet(s, {
      sign: signs,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(2n) });
        return HASH;
      },
    });
    const checked = await check(s, { kind: "option", position: 1 }, "");
    expect(checked).toMatchObject({ ok: true, justification: { rule: { required: false }, derivedKey: "none" } });
    if (!checked.ok) throw new Error("check");
    const sent = await submitVote(s.session, s.config, w, checked.plan, "draft");
    expect(sent).toMatchObject({ ok: true, action: "commit", justifications: [] });
    expect(s.events).toEqual(["chain", "sign:salt", "chain", "send"]);
    expect(sends(log)).toEqual([castCommitData(DISPUTE, [0n, 2n], commitOf(2n))]);
    expect(s.storage.items.get(DRAFT_KEY)).toBe("draft");
  });
});

describe("hidden reveal: (salt), (derived-key signature), then per group: POST, castVote", () => {
  it("posts each group's seats right before its castVote (P11, C18)", async () => {
    const s = setup({
      hiddenVotes: true,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
        { voteID: 3, account: juror, commit: commitOf(1n) },
      ],
      stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret },
    });
    const { wallet: w, log } = wallet(s, {
      send: async (data) => {
        if (data === castVoteData(DISPUTE, [0n, 3n], 1n, BigInt(salt0))) mine(s, [0, 3], { voted: true, choice: 1n });
        if (data === castVoteData(DISPUTE, [1n], 3n, BigInt(salt0))) mine(s, [1], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "committed" }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }, { outcome: "done" }] });
    expect(s.events).toEqual(["chain", "post:0,3", "chain", "send", "post:1", "chain", "send"]);
    expect(sent.justifications.map((attempt) => attempt.voteIDs)).toEqual([[0n, 3n], [1n]]);
    expect(sends(log)).toEqual([
      castVoteData(DISPUTE, [0n, 3n], 1n, BigInt(salt0)),
      castVoteData(DISPUTE, [1n], 3n, BigInt(salt0)),
    ]);
  });

  it("reveals no group when the first group's seats change again during its repeated POST (C18, P11)", async () => {
    const s = setup({
      hiddenVotes: true,
      votesLengths: [5n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 2, account: juror, commit: commitOf(1n) },
        { voteID: 3, account: juror, commit: commitOf(1n) },
        { voteID: 4, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret, [DRAFT_KEY]: TEXT },
    });
    s.serve((n) => {
      if (n === 0) mine(s, [2], { voted: true, choice: 1n });
      if (n === 1) mine(s, [3], { voted: true, choice: 1n });
      return json(200, {});
    });
    const { wallet: w, log } = wallet(s, { send: async () => HASH });
    const plan = await planned(s, { kind: "committed" });
    expect(plan.groups.map((group) => [group.voteIDs, group.ruling])).toEqual([
      [[0n, 2n, 3n], 1n],
      [[4n], 3n],
    ]);
    const sent = await submitVote(s.session, s.config, w, plan, TEXT);
    expect(sent).toMatchObject({
      ok: false,
      error: "state-changed",
      groups: [
        { voteIDs: [0n, 2n, 3n], outcome: "not-sent" },
        { voteIDs: [4n], outcome: "not-sent" },
      ],
      state: {
        seats: [
          { voteID: 0n, voted: false },
          { voteID: 2n, voted: true },
          { voteID: 3n, voted: true },
          { voteID: 4n, voted: false },
        ],
      },
    });
    expect(sent.justifications.map((attempt) => attempt.voteIDs)).toEqual([
      [0n, 2n, 3n],
      [0n, 3n],
    ]);
    expect(s.events).toEqual(["chain", "post:0,2,3", "post:0,3"]);
    expect(sends(log)).toEqual([]);
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
    expect(s.storage.items.get(DRAFT_KEY)).toBe(TEXT);
  });

  it("asks the salt first when none is stored, then the derived key, then posts and reveals (REVEAL ORDER)", async () => {
    const s = setup({
      hiddenVotes: true,
      seats: [
        { voteID: 0, account: juror, commit: commitOf(2n) },
        { voteID: 2, account: juror, commit: commitOf(2n) },
      ],
      stored: { [`@kleros/court/${juror}/${DISPUTE}/vote`]: '"2"' },
    });
    const { wallet: w } = wallet(s, {
      sign: signs,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const checked = await check(s, { kind: "committed" });
    expect(checked).toMatchObject({ ok: true, plan: { salt: "sign" }, justification: { derivedKey: "sign" } });
    if (!checked.ok) throw new Error("check");
    expect(await submitVote(s.session, s.config, w, checked.plan, TEXT)).toMatchObject({ ok: true });
    expect(s.events).toEqual(["chain", "sign:salt", "sign:derived", "post:0,2", "chain", "send"]);
  });

  it("asks the registration signature at most once per send, across groups (C10)", async () => {
    const s = setup({
      hiddenVotes: true,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret },
    });
    s.serve((n) => (n === 1 ? json(400, { error: "stand-in refusal of the registration" }) : NOT_REGISTERED()));
    const { wallet: w } = wallet(s, {
      sign: signs,
      send: async (data) => {
        if (data === castVoteData(DISPUTE, [0n], 1n, BigInt(salt0))) mine(s, [0], { voted: true, choice: 1n });
        if (data === castVoteData(DISPUTE, [1n], 3n, BigInt(salt0))) mine(s, [1], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "committed" }), TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }, { outcome: "done" }] });
    expect(s.events).toEqual([
      "chain",
      "post:0",
      "sign:registration",
      "register:0",
      "chain",
      "send",
      "post:1",
      "chain",
      "send",
    ]);
    expect(sent.justifications).toEqual([
      {
        voteIDs: [0n],
        result: {
          ok: false,
          step: "registration",
          error: "refused",
          status: 400,
          message: "stand-in refusal of the registration",
        },
      },
      {
        voteIDs: [1n],
        result: { ok: false, step: "post", error: "refused", status: 400, message: oracle.registration.notRegistered },
      },
    ]);
  });

  it("numbers a look-alike value found after the salt signature in the plan to confirm again (D-12, C15)", async () => {
    const s = setup({
      hiddenVotes: true,
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 2, account: juror, commit: commitOf(1n) },
      ],
      stored: { [DERIVED_KEY]: oracle.derivedSecret },
    });
    const { wallet: w, log } = wallet(s, {
      sign: signs,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const options = { type: "single-select", titles: ["Reveal", "Different"] };
    const checked = await check(s, { kind: "committed" }, TEXT, options);
    expect(checked).toMatchObject({ ok: true, plan: { salt: "sign", checked: false, groups: [], lookAlike: [] } });
    if (!checked.ok) throw new Error("check");
    const again = await submitVote(s.session, s.config, w, checked.plan, TEXT);
    expect(again).toMatchObject({
      ok: false,
      error: "confirm-again",
      plan: { lookAlike: [1n], groups: [{ voteIDs: [0n, 2n], ruling: 1n, decoded: { label: "Reveal" } }] },
      lookAlike: { every: false, rulings: [1n] },
      justifications: [],
    });
    expect(s.events).toEqual(["chain", "sign:salt"]);
    expect(s.bodies).toEqual([]);
    expect(sends(log)).toEqual([]);
    if (again.ok || again.error !== "confirm-again" || again.plan === undefined) throw new Error("confirm-again");
    expect(await submitVote(s.session, s.config, w, again.plan, TEXT)).toMatchObject({
      ok: true,
      groups: [{ outcome: "done" }],
    });
    expect(s.events).toEqual(["chain", "sign:salt", "chain", "post:0,2", "chain", "send"]);
    expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n, 2n], 1n, BigInt(salt0))]);
  });

  it("numbers every ruling of the plan to confirm again when the table does not load", async () => {
    const s = setup({
      hiddenVotes: true,
      seats: [{ voteID: 0, account: juror, commit: commitOf(2n) }],
      stored: { [DERIVED_KEY]: oracle.derivedSecret },
    });
    const { wallet: w } = wallet(s, { sign: signs });
    const checked = await check(s, { kind: "committed" });
    if (!checked.ok) throw new Error("check");
    const offline = { lookAlike: { load: () => Promise.reject(new Error("offline")) } };
    expect(await submitVote(s.session, s.config, w, checked.plan, TEXT, offline)).toMatchObject({
      ok: false,
      error: "confirm-again",
      plan: { lookAlike: [2n], groups: [{ ruling: 2n }] },
      lookAlike: { every: true },
    });
  });

  it("confirms a found Refuse to Arbitrate again without the look-alike table", async () => {
    const s = setup({
      hiddenVotes: true,
      seats: [{ voteID: 0, account: juror, commit: commitOf(0n) }],
      stored: { [DERIVED_KEY]: oracle.derivedSecret },
    });
    const { wallet: w } = wallet(s, { sign: signs });
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    expect(
      await submitVote(s.session, s.config, w, await planned(s, { kind: "committed" }), TEXT, { lookAlike: { load } }),
    ).toMatchObject({
      ok: false,
      error: "confirm-again",
      plan: { lookAlike: [], groups: [{ ruling: 0n }] },
      lookAlike: { every: false, rulings: [], positions: [] },
    });
    expect(load).not.toHaveBeenCalled();
  });

  it("keeps the draft when a reveal leaves a commit group unsent (its reveal needs the text too)", async () => {
    const s = setup({
      hiddenVotes: true,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret, [DRAFT_KEY]: TEXT },
    });
    const { wallet: w } = wallet(s, {
      send: async () => {
        mine(s, [0], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const plan = await planned(s, { kind: "option", position: 0 });
    expect(plan.notSent).toMatchObject([{ voteIDs: [1n], reason: "other-value" }]);
    expect(await submitVote(s.session, s.config, w, plan, TEXT)).toMatchObject({ ok: true });
    expect(s.storage.items.get(DRAFT_KEY)).toBe(TEXT);
  });

  it("refuses Reveal without text before any wallet request (D-51)", async () => {
    const s = setup({
      hiddenVotes: true,
      seats: [{ voteID: 0, account: juror, commit: commitOf(2n) }],
      stored: { [SALT_KEY]: saltSecret },
    });
    expect(await check(s, { kind: "committed" }, " ")).toEqual({ ok: false, error: "justification-required" });
  });
});

describe("recovery range above the bound (D-13, D-05): the options' answers, then every ruling up to the bound", () => {
  it("reveals from a fresh browser, with numberOfChoices above the bound, a committed ruling the current file no longer lists: found, confirm-again, castVote", async () => {
    for (const numberOfChoices of [65_537n, (1n << 256n) - 2n])
      for (const [rulingOptions, ruling] of [
        [{ type: "single-select", titles: ["Yes"] }, 3n],
        [{ type: "multiple-select", titles: ["A", "B"] }, 9n],
      ] as const) {
        const s = setup({
          hiddenVotes: true,
          numberOfChoices,
          service: false,
          seats: [
            { voteID: 0, account: juror, commit: commitOf(ruling) },
            { voteID: 2, account: juror, commit: commitOf(ruling) },
          ],
        });
        const { wallet: w, log } = wallet(s, {
          sign: signs,
          send: async () => {
            mine(s, [0, 2], { voted: true, choice: ruling });
            return HASH;
          },
        });
        const checked = await check(s, { kind: "committed" }, TEXT, rulingOptions);
        expect(checked).toMatchObject({ ok: true, plan: { salt: "sign", checked: false, groups: [] } });
        if (!checked.ok) throw new Error("check");
        const again = await submitVote(s.session, s.config, w, checked.plan, TEXT);
        expect(again).toMatchObject({
          ok: false,
          error: "confirm-again",
          plan: { checked: true, groups: [{ voteIDs: [0n, 2n], ruling, commit: commitOf(ruling) }] },
        });
        expect(sends(log)).toEqual([]);
        if (again.ok || again.error !== "confirm-again" || again.plan === undefined) throw new Error("confirm-again");
        expect(await submitVote(s.session, s.config, w, again.plan, TEXT)).toMatchObject({
          ok: true,
          action: "reveal",
          groups: [{ voteIDs: [0n, 2n], ruling, outcome: "done" }],
        });
        expect(sends(log)).toEqual([castVoteData(DISPUTE, [0n, 2n], ruling, BigInt(salt0))]);
        expect(log.filter((entry) => entry.method === "signMessage")).toHaveLength(1);
      }
  });
});

describe("D-32: the box's text at vote time, sent again on every attempt; the draft", () => {
  it("sends the new text after a rejected castVote, then clears the draft once the vote lands", async () => {
    const s = setup({
      stored: { [DERIVED_KEY]: oracle.derivedSecret, [DRAFT_KEY]: "Second text of the justification." },
    });
    let reject = true;
    const { wallet: w } = wallet(s, {
      send: async () => {
        if (reject) throw rejection();
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const plan = await planned(s, { kind: "option", position: 0 });
    const first = await submitVote(s.session, s.config, w, plan, "First text of the justification.");
    expect(first).toMatchObject({ ok: false, error: "rejected" });
    expect(s.storage.items.get(DRAFT_KEY)).toBe("Second text of the justification.");
    reject = false;
    expect(await submitVote(s.session, s.config, w, plan, "Second text of the justification.")).toMatchObject({
      ok: true,
    });
    expect(s.bodies.map((body) => JSON.parse(body).justification)).toEqual([
      { appeal: 0, disputeID: "1678", justification: "First text of the justification.", voteIDs: ["0", "2"] },
      { appeal: 0, disputeID: "1678", justification: "Second text of the justification.", voteIDs: ["0", "2"] },
    ]);
    expect(s.storage.items.has(DRAFT_KEY)).toBe(false);
  });
});

describe("D-51 minimum: the text counted at the check and again at the send, posted as typed", () => {
  const SHORT = "x".repeat(MIN_JUSTIFICATION_LENGTH - 1);
  const ENOUGH = "x".repeat(MIN_JUSTIFICATION_LENGTH);
  const refused = { ok: false, error: "justification-required", groups: [], warnings: [], justifications: [] };

  it("refuses Vote and Refuse under the minimum before any wallet request or POST, at the check and at the send", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    const { wallet: w } = wallet(s, { sign: signs, send: async () => HASH });
    for (const text of [".", "hello", SHORT, `  \u200B${SHORT}\u2060\uFEFF \n`]) {
      expect(await check(s, { kind: "option", position: 0 }, text)).toEqual({
        ok: false,
        error: "justification-required",
      });
      expect(await check(s, { kind: "refuse" }, text)).toEqual({ ok: false, error: "justification-required" });
    }
    for (const answer of [{ kind: "option", position: 0 }, { kind: "refuse" }] as const) {
      const plan = await planned(s, answer, ENOUGH);
      expect(await submitVote(s.session, s.config, w, plan, SHORT)).toEqual(refused);
    }
    expect(s.events).toEqual([]);
    expect(s.bodies).toEqual([]);
  });

  it("refuses Reveal under the minimum before any wallet request or POST, at the check and at the send", async () => {
    const s = setup({
      hiddenVotes: true,
      seats: [{ voteID: 0, account: juror, commit: commitOf(2n) }],
      stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret },
    });
    const { wallet: w } = wallet(s, { sign: signs, send: async () => HASH });
    expect(await check(s, { kind: "committed" }, SHORT)).toEqual({ ok: false, error: "justification-required" });
    const plan = await planned(s, { kind: "committed" }, ENOUGH);
    expect(await submitVote(s.session, s.config, w, plan, SHORT)).toEqual(refused);
    expect(s.events).toEqual([]);
    expect(s.bodies).toEqual([]);
  });

  it("sends Vote, Refuse and Reveal with the minimum, and names the counted characters in the check", async () => {
    for (const answer of [{ kind: "option", position: 1 }, { kind: "refuse" }] as const) {
      const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
      const { wallet: w } = wallet(s, {
        send: async () => {
          mine(s, [0, 2], { voted: true, choice: answer.kind === "refuse" ? 0n : 2n });
          return HASH;
        },
      });
      const checked = await check(s, answer, ENOUGH);
      expect(checked).toMatchObject({
        ok: true,
        justification: { rule: { required: true, canSend: true, count: MIN_JUSTIFICATION_LENGTH, minimum: 20 } },
      });
      if (!checked.ok) throw new Error("check");
      expect(await submitVote(s.session, s.config, w, checked.plan, ENOUGH)).toMatchObject({ ok: true });
      expect(s.events).toEqual(["chain", "post:0,2", "chain", "send"]);
      expect(s.bodies.map((body) => JSON.parse(body).justification.justification)).toEqual([ENOUGH]);
    }
    const s = setup({
      hiddenVotes: true,
      seats: [{ voteID: 0, account: juror, commit: commitOf(2n) }],
      stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret },
    });
    const { wallet: w } = wallet(s, {
      send: async () => {
        mine(s, [0], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const plan = await planned(s, { kind: "committed" }, ENOUGH);
    expect(await submitVote(s.session, s.config, w, plan, ENOUGH)).toMatchObject({ ok: true, action: "reveal" });
    expect(s.events).toEqual(["chain", "post:0", "chain", "send"]);
  });

  it("posts a padded text as typed: the signed JSON and the body byte for byte (M-CUT)", async () => {
    const typed =
      "\u200B  \n Evidence is e\u0301 \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u{1F1F5}\u{1F1F9} \u2067\u05D6\u05D5\u2069\u2060\uFEFF \u00AD\t";
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    const { wallet: w } = wallet(s, {
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const checked = await check(s, { kind: "option", position: 1 }, typed);
    expect(checked).toMatchObject({ ok: true, justification: { rule: { canSend: true, count: 20, minimum: 20 } } });
    if (!checked.ok) throw new Error("check");
    expect(await submitVote(s.session, s.config, w, checked.plan, typed)).toMatchObject({ ok: true });
    const json = JSON.stringify({ appeal: 0, disputeID: "1678", justification: typed, voteIDs: ["0", "2"] });
    const key = derivedAccount(oracle.derivedSecret);
    if (key === undefined) throw new Error("key");
    const signature = await key.signMessage({ message: json });
    expect(s.bodies).toEqual([
      `{"account":"${juror}","chainId":100,"justification":${json},"signature":"${signature}"}`,
    ]);
    expect(JSON.parse(s.bodies[0]!).justification.justification).toBe(typed);
  });
});

describe("core/index.ts: one public vote entry, the D-51 rule before any wallet request", () => {
  const SHORT = "x".repeat(MIN_JUSTIFICATION_LENGTH - 1);
  const ENOUGH = "x".repeat(MIN_JUSTIFICATION_LENGTH);
  const fromVoteModules = new Set<unknown>([...Object.values(voteModule), ...Object.values(voteFlowModule)]);

  it("every vote entry core/index.ts exports refuses a Vote, Refuse or Reveal text under the minimum before any wallet request (D-51, M-G1)", async () => {
    // Every function core/index.ts exports from core/vote.ts and core/vote-flow.ts, called the way the check dialog's
    // confirm button calls submitVote: (session, config, wallet, plan, text), with a plan checked with enough text.
    const entries = (Object.entries(core) as [string, unknown][]).filter(
      ([, value]) => typeof value === "function" && fromVoteModules.has(value),
    ) as [string, (...args: unknown[]) => unknown][];
    expect(entries.map(([name]) => name)).toEqual(
      expect.arrayContaining(["prepareVote", "submitVote", "readVoteReceipt"]),
    );
    const votes = [
      { answer: { kind: "option", position: 0 }, seats: [0, 2], choice: 1n },
      { answer: { kind: "refuse" }, seats: [0, 2], choice: 0n },
      { answer: { kind: "committed" }, seats: [0], choice: 2n },
    ] as const;
    const asked: { name: string; action: string; text: string; result: unknown; events: string[] }[] = [];
    for (const [name, entry] of entries)
      for (const { answer, seats, choice } of votes)
        for (const text of ["", " \n\t", SHORT]) {
          const s =
            answer.kind === "committed"
              ? setup({
                  hiddenVotes: true,
                  seats: [{ voteID: 0, account: juror, commit: commitOf(2n) }],
                  stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret },
                })
              : setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
          const { wallet: w } = wallet(s, {
            sign: signs,
            send: async () => {
              mine(s, seats, { voted: true, choice });
              return HASH;
            },
          });
          const plan = await planned(s, answer, ENOUGH);
          const result = (await entry(s.session, s.config, w, plan, text)) as { ok?: unknown; error?: unknown };
          if (result?.ok === true || s.events.length > 0)
            asked.push({
              name,
              action: plan.action,
              text,
              result: result?.ok === true ? "ok" : result?.error,
              events: s.events,
            });
        }
    expect(asked).toEqual([]);
  });
});

describe("prepareVote: the D-12 vote check's data", () => {
  it("numbers the look-alike rulings of the dialog and names the derived-key signature still needed (D-11, D-50)", async () => {
    const s = setup();
    const options = { type: "single-select", titles: ["Yes", "YES", "No"] };
    const checked = await check(s, { kind: "option", position: 1 }, TEXT, options);
    expect(checked).toMatchObject({
      ok: true,
      plan: { lookAlike: [2n], groups: [{ ruling: 2n, decoded: { label: "YES" } }] },
      lookAlike: { every: false, rulings: [1n, 2n] },
      justification: { rule: { required: true, present: true, send: true }, service: "available", derivedKey: "sign" },
    });
    const plain = await check(s, { kind: "option", position: 2 }, TEXT, options);
    expect(plain).toMatchObject({ ok: true, plan: { lookAlike: [] } });
    const stored = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    expect(await check(stored, { kind: "option", position: 0 })).toMatchObject({
      justification: { derivedKey: "stored" },
    });
  });

  it("numbers every ruling of the dialog when the table does not load", async () => {
    const s = setup();
    const read = await readVoteState(s.config, 100, DISPUTE, juror);
    if (!read.ok) throw new Error("state");
    const checked = await prepareVote(
      s.session,
      s.config,
      { state: read.state, answer: { kind: "option", position: 0 }, rulingOptions: SINGLE, text: TEXT },
      { lookAlike: { load: () => Promise.reject(new Error("offline")) } },
    );
    expect(checked).toMatchObject({ ok: true, plan: { lookAlike: [1n] }, lookAlike: { every: true } });
  });

  it("does not wait for the look-alike table for Refuse to Arbitrate, and does for any other answer", async () => {
    const s = setup();
    const read = await readVoteState(s.config, 100, DISPUTE, juror);
    if (!read.ok) throw new Error("state");
    const { state } = read;
    const ready: string[] = [];
    let stopWaiting = () => {};
    const lookAlike = {
      load: () => new Promise<never>(() => {}),
      sleep: () => new Promise<void>((resolve) => (stopWaiting = resolve)),
    };
    const ask = async (answer: VoteAnswer) => {
      const checked = await prepareVote(
        s.session,
        s.config,
        { state, answer, rulingOptions: { titles: ["Yes", REFUSE_LABEL] }, text: TEXT },
        { lookAlike },
      );
      ready.push(answer.kind);
      return checked;
    };
    const answer = ask({ kind: "option", position: 1 });
    const refusal = ask({ kind: "refuse" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ready).toEqual(["refuse"]);
    expect(await refusal).toMatchObject({
      ok: true,
      plan: { lookAlike: [], groups: [{ ruling: 0n }] },
      lookAlike: { every: false, rulings: [], positions: [] },
    });
    stopWaiting();
    expect(await answer).toMatchObject({ ok: true, plan: { lookAlike: [2n] }, lookAlike: { every: true } });
  });

  it("says the service is unavailable and still plans the vote", async () => {
    const s = setup({ service: false });
    expect(await check(s, { kind: "option", position: 0 })).toMatchObject({
      ok: true,
      justification: { service: "unavailable", derivedKey: "none" },
    });
  });

  it("returns values for requests and plans that are not ones, and never throws", async () => {
    const s = setup();
    const { wallet: w } = wallet(s, {});
    expect(await prepareVote(s.session, s.config, null as never)).toEqual({ ok: false, error: "invalid-request" });
    expect(await submitVote(s.session, s.config, w, null as never, TEXT)).toMatchObject({
      ok: false,
      error: "invalid-plan",
      justifications: [],
    });
    expect(s.events).toEqual([]);
  });
});

describe("the plan's account for the justification key (M-G3: the wallet's account checked right before each request)", () => {
  it("asks the derived-key signature of the plan's account only: a wallet showing another account then gets no prompt, no POST, no castVote", async () => {
    const s = setup({ stored: { [DRAFT_KEY]: TEXT } });
    const recorded = recordingWallet(juror, { sign: signs, chainId: async () => 100, send: async () => HASH });
    let account: string = juror;
    const flow: VoteWallet = {
      get account() {
        return account;
      },
      signMessage: (request) => {
        s.events.push(request.message === DERIVED_KEY_MESSAGE ? "sign:derived" : "sign:other");
        return recorded.wallet.signMessage(request);
      },
      getChainId: async () => {
        s.events.push("chain");
        const answer = await recorded.wallet.getChainId();
        account = other;
        return answer;
      },
      sendTransaction: (request) => {
        s.events.push("send");
        return recorded.wallet.sendTransaction(request);
      },
    };
    const plan = await planned(s, { kind: "option", position: 1 });
    const sent = await submitVote(s.session, s.config, flow, plan, TEXT);
    expect(sent).toMatchObject({
      ok: false,
      error: "wrong-account",
      groups: [],
      justifications: [{ voteIDs: [0n, 2n], result: { ok: false, step: "key", error: "invalid-wallet" } }],
    });
    expect(s.events).toEqual(["chain", "chain"]);
    expect(s.bodies).toEqual([]);
    expect(s.storage.writes).toEqual([]);
    expect(s.storage.items.get(DRAFT_KEY)).toBe(TEXT);
  });
});

describe("unsavedText: what is known of a text that was not saved", () => {
  it("says not signed only for a refused signature, not confirmed when the service may have the text, else not saved", () => {
    const told: Record<JustificationError, UnsavedText> = {
      rejected: "not-signed",
      timeout: "not-confirmed",
      "network-error": "not-confirmed",
      unavailable: "not-saved",
      refused: "not-saved",
      "invalid-signature": "not-saved",
      "invalid-wallet": "not-saved",
      "wallet-error": "not-saved",
      "wallet-timeout": "not-saved",
      failed: "not-saved",
    };
    for (const [error, expected] of Object.entries(told) as [JustificationError, UnsavedText][])
      expect([error, core.unsavedText({ ok: false, step: "registration", error })]).toEqual([error, expected]);
    for (const registered of [false, true]) expect(core.unsavedText({ ok: true, registered })).toBeUndefined();
  });
});

describe("voteInFlight while a send runs: the text of the group being sent that was not saved", () => {
  const refuse = async () => {
    throw rejection();
  };
  const seen = (s: Setup) => voteInFlight(s.session, 100, juror, DISPUTE);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const reached = async (s: Setup, phase: string) => {
    while (seen(s)?.phase !== phase) await tick();
  };

  /** `wallet`, noting the send's entry each time it is asked for its chain and for the transaction. */
  function noting(s: Setup, answers: Parameters<typeof wallet>[1] = {}) {
    const { wallet: base } = wallet(s, answers);
    const notes: [string, unknown][] = [];
    const flow: VoteWallet = {
      ...base,
      getChainId: () => {
        notes.push(["chain", seen(s)?.unsavedText]);
        return base.getChainId();
      },
      sendTransaction: (request) => {
        notes.push(["send", seen(s)?.unsavedText]);
        return base.sendTransaction(request);
      },
    };
    return { wallet: flow, notes };
  }

  /** The config, whose reads of the latest block (one before every read of the seats) also note the send's entry. */
  function notingReads(s: Setup, notes: [string, unknown][]): CourtConfig {
    const { transport } = s.config;
    if (transport === undefined) throw new Error("no fixture transport");
    return {
      ...s.config,
      transport: (url, chainId) => (params: Parameters<Transport>[0]) => {
        const built = transport(url, chainId)(params);
        const request = ((args: Parameters<typeof built.request>[0]) => {
          if (args.method === "eth_blockNumber") notes.push([`read:${seen(s)?.phase}`, seen(s)?.unsavedText]);
          return built.request(args);
        }) as typeof built.request;
        return { ...built, request };
      },
    };
  }

  const stored = { stored: { [DERIVED_KEY]: oracle.derivedSecret } };
  /** The failure, and the time it takes (0 when left out). */
  const failures: [
    string,
    Partial<Parameters<typeof setup>[0]>,
    { answer?: (n: number) => Answer; sign?: (message: string, s: Setup) => Promise<unknown> },
    UnsavedText,
    number?,
  ][] = [
    ["the juror refuses the signature that saves texts", {}, { sign: refuse }, "not-signed"],
    [
      "the juror refuses the registration signature",
      stored,
      { answer: () => NOT_REGISTERED(), sign: refuse },
      "not-signed",
    ],
    [
      "the service gives no answer in time",
      stored,
      { answer: () => "hang" },
      "not-confirmed",
      JUSTIFICATION_TIMEOUT_MS,
    ],
    ["the request to the service fails", stored, { answer: () => "network error" }, "not-confirmed"],
    [
      "the request with the registration fails",
      stored,
      { answer: (n) => (n === 0 ? NOT_REGISTERED() : "network error"), sign: signs },
      "not-confirmed",
    ],
    ["the service refuses the text", stored, { answer: () => json(500, {}) }, "not-saved"],
    [
      "the service refuses the registration",
      stored,
      { answer: (n) => (n === 0 ? NOT_REGISTERED() : json(400, {})), sign: signs },
      "not-saved",
    ],
    ["no service is configured", { ...stored, service: false }, {}, "not-saved"],
    [
      "the wallet fails at the signature",
      {},
      {
        sign: async () => {
          throw new Error("wallet unavailable");
        },
      },
      "not-saved",
    ],
    [
      "the wallet leaves the signature unanswered",
      {},
      { sign: (_message, s) => unanswered(s) },
      "not-saved",
      voteModule.DEFAULT_VOTE_TIMING.walletTimeoutMs,
    ],
    [
      "the wallet leaves the registration signature unanswered",
      stored,
      { answer: () => NOT_REGISTERED(), sign: (_message, s) => unanswered(s) },
      "not-saved",
      voteModule.DEFAULT_VOTE_TIMING.walletTimeoutMs,
    ],
    ["the wallet answers no signature", {}, { sign: async () => "0x" }, "not-saved"],
  ];
  for (const [name, options, { answer, sign }, told, time = 0] of failures)
    it(`says ${told} at the last chain read and at the transaction request, with no wait before it, when ${name}`, async () => {
      const s = setup(options);
      if (answer !== undefined) s.serve(answer);
      let requested: number | undefined;
      const { wallet: w, notes } = noting(s, {
        sign: sign === undefined ? signs : (message) => sign(message, s),
        send: async () => {
          requested = s.clock.elapsed();
          mine(s, [0, 2], { voted: true, choice: 1n });
          return HASH;
        },
      });
      const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
      expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }] });
      expect(notes).toEqual([
        ["chain", undefined],
        ["chain", told],
        ["send", told],
      ]);
      expect(requested).toBe(time);
      // The attempts of the result say the same.
      expect(sent.justifications.map((attempt) => core.unsavedText(attempt.result))).toEqual([told]);
    });

  it("says not-saved when the wallet shows another account until the last chain read", async () => {
    for (const [options, step] of [
      [{}, "key"],
      [stored, "registration-signature"],
    ] as const) {
      const s = setup(options);
      s.serve(() => NOT_REGISTERED());
      const { wallet: base, notes } = noting(s, {
        send: async () => {
          mine(s, [0, 2], { voted: true, choice: 1n });
          return HASH;
        },
      });
      let account: string = juror;
      const w: VoteWallet = {
        ...base,
        get account() {
          return account;
        },
        getChainId: async () => {
          const chainId = await base.getChainId();
          account = account === juror ? other : juror;
          return chainId;
        },
      };
      const sent = await submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
      expect(sent).toMatchObject({ ok: true, justifications: [{ result: { step, error: "invalid-wallet" } }] });
      expect(notes).toEqual([
        ["chain", undefined],
        ["chain", "not-saved"],
        ["send", "not-saved"],
      ]);
    }
  });

  it("needs no timer between a text that was not saved and the transaction request", async () => {
    for (const [options, answer, told] of [
      [{}, json(200, {}), "not-signed"],
      [stored, "network error", "not-confirmed"],
      [stored, json(500, {}), "not-saved"],
    ] as [object, Answer, UnsavedText][]) {
      const s = setup(options);
      s.serve(() => answer);
      const session = createVoteSession({ storage: s.storage, clock: s.clock });
      const requested: unknown[] = [];
      const { wallet: w } = wallet(s, {
        sign: refuse,
        send: async () => {
          requested.push(voteInFlight(session, 100, juror, DISPUTE)?.unsavedText);
          mine(s, [0, 2], { voted: true, choice: 1n });
          return HASH;
        },
      });
      const plan = await planned(s, { kind: "option", position: 0 });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const sending = submitVote(session, s.config, w, plan, TEXT);
        // All that needs no timer has run by then.
        await new Promise((resolve) => setImmediate(resolve));
        expect(requested).toEqual([told]);
        expect(await sending).toMatchObject({ ok: true });
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("reads the seats no further before the request when the text could not be sent at all", async () => {
    const s = setup({ service: false });
    const { wallet: w, notes } = noting(s, {
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const plan = await planned(s, { kind: "option", position: 0 });
    expect(await submitVote(s.session, notingReads(s, notes), w, plan, TEXT)).toMatchObject({ ok: true });
    expect(notes).toEqual([
      ["read:checking", undefined],
      ["chain", undefined],
      ["chain", "not-saved"],
      ["send", "not-saved"],
      ["read:confirming", "not-saved"],
    ]);
  });

  it("says it while the wallet holds the request open and while the transaction is not confirmed, and nothing once the send ended", async () => {
    for (const [options, answer, told, result] of [
      [{}, json(200, {}), "not-signed", { step: "key", error: "rejected" }],
      [stored, "network error", "not-confirmed", { step: "post", error: "network-error" }],
      [stored, json(500, {}), "not-saved", { step: "post", error: "refused", status: 500 }],
    ] as [object, Answer, UnsavedText, object][]) {
      const s = setup(options);
      s.serve(() => answer);
      let accept: (hash: Hex) => void = () => {};
      const { wallet: w } = noting(s, {
        sign: refuse,
        send: () =>
          new Promise((resolve) => {
            accept = resolve;
          }),
      });
      const plan = await planned(s, { kind: "option", position: 0 });
      const sending = submitVote(s.session, s.config, w, plan, TEXT);
      while (!s.events.includes("send")) await tick();
      await tick();
      expect(seen(s)).toMatchObject({ phase: "sending", hashes: [], unsavedText: told });
      accept(HASH);
      await reached(s, "confirming");
      await tick();
      expect(seen(s)).toMatchObject({ phase: "confirming", hashes: [HASH], unsavedText: told });
      // The transaction is never mined.
      const sent = await sending;
      expect(sent).toMatchObject({ ok: false, error: "pending" });
      expect(sent.justifications).toEqual([{ voteIDs: [0n, 2n], result: { ok: false, ...result } }]);
      expect(seen(s)).toBeUndefined();
    }
  });

  it("returns the text's failure beside the vote's own failure", async () => {
    const unreadable = {
      get: () => {
        throw new Error("unreadable");
      },
    };
    const fails = async () => {
      throw new Error("wallet unavailable");
    };
    const failsUnreadably = async () => {
      throw Object.defineProperty(new Error("wallet unavailable"), "code", unreadable);
    };
    /** The error, the outcomes of its groups, the last request before it, and what happens at that request. */
    const outcomes: [string, string[], string, (s: Setup, plan: VotePlan) => Promise<unknown>, unknown?][] = [
      [
        "read-failed",
        ["not-sent"],
        "post:0,2",
        async (s) => {
          s.fixture.answers.length = 0;
        },
      ],
      ["wallet-error", [], "chain", fails],
      ["wallet-timeout", [], "chain", unanswered],
      ["wrong-chain", [], "chain", async () => 1],
      ["failed", [], "chain", failsUnreadably],
      ["failed", [], "send", failsUnreadably],
      [
        "failed",
        [],
        "send",
        async (_s, plan) => {
          Object.defineProperty(plan, "notSent", unreadable);
          return HASH;
        },
      ],
      ["reverted", ["reverted"], "send", async () => HASH, { status: "0x0", blockNumber: "0x101" }],
      [
        "cast-other-value",
        ["cast-other-value"],
        "send",
        async (s) => {
          mine(s, [0, 2], { voted: true, choice: 2n });
          return HASH;
        },
      ],
      ["wallet-error", ["wallet-error"], "send", fails],
      ["wallet-timeout", ["wallet-timeout"], "send", unanswered],
    ];
    for (const [error, groups, last, happens, receipt] of outcomes) {
      const s = setup({ ...stored, receipt });
      const plan = await planned(s, { kind: "option", position: 0 });
      s.serve(() => {
        if (last === "post:0,2") void happens(s, plan);
        return json(500, {});
      });
      const { wallet: w } = wallet(s, {
        chainId: async () => (last === "chain" && s.bodies.length > 0 ? happens(s, plan) : 100),
        send: () => happens(s, plan),
      });
      const sent = await submitVote(s.session, s.config, w, plan, TEXT);
      expect(sent).toMatchObject({ ok: false, error });
      expect(sent.groups.map((group) => group.outcome)).toEqual(groups);
      expect(s.events.at(-1)).toBe(last);
      expect(sent.justifications).toEqual([
        { voteIDs: [0n, 2n], result: { ok: false, step: "post", error: "refused", status: 500 } },
      ]);
    }
  });

  const attempts: [string, Answer[], UnsavedText | undefined, UnsavedText | undefined][] = [
    ["says nothing once a later attempt saved the text", [json(500, {}), json(200, {})], "not-saved", undefined],
    [
      "says it when the repeated text of a changed list is not saved",
      [json(200, {}), json(500, {})],
      undefined,
      "not-saved",
    ],
    ["says what the last attempt met", ["network error", json(500, {})], "not-confirmed", "not-saved"],
  ];
  for (const [name, answers, first, second] of attempts)
    it(name, async () => {
      const s = setup(stored);
      const { wallet: w, notes } = noting(s, {
        send: async () => {
          mine(s, [0], { voted: true, choice: 1n });
          return HASH;
        },
      });
      s.serve((n) => {
        notes.push([`post:${seen(s)?.phase}`, seen(s)?.unsavedText]);
        // Another seat of the list is voted during the first request, so the text is sent again for the seat left.
        if (n === 0) mine(s, [2], { voted: true, choice: 1n });
        return answers[n]!;
      });
      const plan = await planned(s, { kind: "option", position: 0 });
      const sent = await submitVote(s.session, notingReads(s, notes), w, plan, TEXT);
      expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n], outcome: "done" }] });
      expect(notes).toEqual([
        ["read:checking", undefined],
        ["chain", undefined],
        ["post:justifying", undefined],
        ["read:checking", first],
        ["post:justifying", first],
        ["read:checking", second],
        ["chain", second],
        ["send", second],
        ["read:confirming", second],
      ]);
      expect(sent.justifications.map(({ voteIDs, result }) => [voteIDs, core.unsavedText(result)])).toEqual([
        [[0n, 2n], first],
        [[0n], second],
      ]);
    });

  const reveal = {
    hiddenVotes: true,
    votesLengths: [4n],
    seats: [
      { voteID: 0, account: juror, commit: commitOf(1n) },
      { voteID: 1, account: juror, commit: commitOf(3n) },
    ],
    stored: { [SALT_KEY]: saltSecret, [DERIVED_KEY]: oracle.derivedSecret },
  };
  /** The wallet's answer to a reveal of either group, whose seat then holds the revealed vote. */
  const revealed = (s: Setup) => async (data: Hex) => {
    if (data === castVoteData(DISPUTE, [0n], 1n, BigInt(salt0))) mine(s, [0], { voted: true, choice: 1n });
    else if (data === castVoteData(DISPUTE, [1n], 3n, BigInt(salt0))) mine(s, [1], { voted: true, choice: 3n });
    else throw new Error("not a reveal of either group");
    return HASH;
  };

  it("speaks of the group being sent only: gone when the next group begins, and said again for that group's own text", async () => {
    for (const [answers, first, second, signatures = []] of [
      [[json(500, {}), json(200, {})], "not-saved", undefined],
      [[json(500, {}), "network error"], "not-saved", "not-confirmed"],
      [[json(200, {}), json(500, {})], undefined, "not-saved"],
      // The juror refuses the registration signature, which is asked for once.
      [[NOT_REGISTERED(), NOT_REGISTERED()], "not-signed", "not-saved", ["sign:registration"]],
    ] as [Answer[], unknown, unknown, string[]?][]) {
      const s = setup(reveal);
      const { wallet: w, notes } = noting(s, { sign: refuse, send: revealed(s) });
      s.serve((n) => {
        notes.push(["post", seen(s)?.unsavedText]);
        return answers[n]!;
      });
      const plan = await planned(s, { kind: "committed" });
      const sent = await submitVote(s.session, notingReads(s, notes), w, plan, TEXT);
      expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }, { outcome: "done" }] });
      expect(notes).toEqual([
        ["read:checking", undefined],
        ["chain", undefined],
        ["post", undefined],
        ["read:checking", first],
        ["chain", first],
        ["send", first],
        ["read:checking", undefined],
        ["post", undefined],
        ["read:checking", second],
        ["chain", second],
        ["send", second],
        // The seats, to confirm both groups.
        ["read:confirming", second],
      ]);
      expect(s.events).toEqual(["chain", "post:0", ...signatures, "chain", "send", "post:1", "chain", "send"]);
      expect(sent.justifications.map(({ voteIDs, result }) => [voteIDs, core.unsavedText(result)])).toEqual([
        [[0n], first],
        [[1n], second],
      ]);
    }
  });

  it("says of every group that the juror did not sign, after one refused signature", async () => {
    const s = setup({ ...reveal, stored: { [SALT_KEY]: saltSecret } });
    const { wallet: w, notes } = noting(s, { sign: refuse, send: revealed(s) });
    const plan = await planned(s, { kind: "committed" });
    const sent = await submitVote(s.session, notingReads(s, notes), w, plan, TEXT);
    expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }, { outcome: "done" }] });
    expect(s.events).toEqual(["chain", "sign:derived", "chain", "send", "chain", "send"]);
    expect(notes).toEqual([
      ["read:checking", undefined],
      ["chain", undefined],
      // After the signature.
      ["read:checking", undefined],
      ["chain", "not-signed"],
      ["send", "not-signed"],
      ["read:checking", undefined],
      ["chain", "not-signed"],
      ["send", "not-signed"],
      ["read:confirming", "not-signed"],
    ]);
    const result = { ok: false, step: "key", error: "rejected" };
    expect(sent.justifications).toEqual([
      { voteIDs: [0n], result },
      { voteIDs: [1n], result },
    ]);
  });

  it("keeps it for the group begun last when no transaction of that group goes out, beside the hash of an earlier group", async () => {
    const third = { ...reveal, seats: [...reveal.seats, { voteID: 2, account: juror, commit: commitOf(2n) }] };
    const cases: [string, typeof reveal, (s: Setup) => void, string[]][] = [
      [
        "the period moves",
        third,
        (s) => {
          s.fixture.spec.period = Period.appeal;
          s.fixture.refresh();
        },
        ["done", "not-sent", "not-sent"],
      ],
      ["the juror refuses the request", third, () => {}, ["done", "rejected", "not-sent"]],
      [
        "the group's seat is voted elsewhere",
        reveal,
        (s) => mine(s, [1], { voted: true, choice: 3n }),
        ["done", "done"],
      ],
    ];
    for (const [name, options, during, outcomes] of cases) {
      const s = setup(options);
      let requests = 0;
      const { wallet: w } = noting(s, { send: async () => (requests++ === 0 ? HASH : refuse()) });
      s.serve((n) => {
        if (n === 1) during(s);
        return json(n === 0 ? 200 : 500, {});
      });
      const sending = submitVote(s.session, s.config, w, await planned(s, { kind: "committed" }), TEXT);
      await reached(s, "confirming");
      expect(seen(s), name).toMatchObject({ hashes: [HASH], unsavedText: "not-saved" });
      mine(s, [0], { voted: true, choice: 1n });
      const sent = await sending;
      expect(sent.groups.map((group) => group.outcome)).toEqual(outcomes);
      expect(sent.justifications.map(({ voteIDs, result }) => [voteIDs, core.unsavedText(result)])).toEqual([
        [[0n], undefined],
        [[1n], "not-saved"],
      ]);
    }
  });

  it("says nothing of it for another chain, account or case sent meanwhile in the same page session", async () => {
    const s = setup(stored);
    s.serve((n) => json(n === 0 ? 500 : 200, {}));
    let accept: (hash: Hex) => void = () => {};
    const { wallet: w } = noting(s, {
      send: () =>
        new Promise((resolve) => {
          accept = resolve;
        }),
    });
    const sending = submitVote(s.session, s.config, w, await planned(s, { kind: "option", position: 0 }), TEXT);
    while (!s.events.includes("send")) await tick();
    for (const [chainId, account, disputeId] of [
      [1, juror, DISPUTE],
      [100, other, DISPUTE],
      [100, juror, DISPUTE + 1n],
    ] as const) {
      const chain = voteChain({
        chainId,
        disputeId,
        period: Period.vote,
        subcourtID: 19n,
        hiddenVotes: false,
        numberOfChoices: 3n,
        votesLengths: [1n],
        seats: [{ voteID: 0, account }],
        other: juror,
      });
      const { config: base } = fixtureConfig(chain.answers, {
        handle: ({ method }) => (method === "eth_getTransactionReceipt" ? null : undefined),
      });
      const config = { ...base, justificationsUrl: oracle.meta.justificationsUrl };
      const read = await readVoteState(config, chainId, disputeId, account);
      if (!read.ok) throw new Error(`state: ${read.error}`);
      const checked = await prepareVote(s.session, config, {
        state: read.state,
        answer: { kind: "option", position: 0 },
        rulingOptions: SINGLE,
        text: TEXT,
      });
      if (!checked.ok) throw new Error(`check: ${checked.error}`);
      const entries: unknown[] = [];
      const note = () => entries.push(voteInFlight(s.session, chainId, account, disputeId));
      const { wallet: another } = recordingWallet(account, {
        sign: signs,
        chainId: async () => {
          note();
          return chainId;
        },
        send: async () => {
          note();
          chain.seat(0, { voted: true, choice: 1n });
          return HASH;
        },
      });
      expect(await submitVote(s.session, config, another, checked.plan, TEXT)).toMatchObject({
        ok: true,
        justifications: [{ result: { ok: true } }],
      });
      expect(entries).toHaveLength(3);
      for (const entry of entries) {
        expect(entry).toMatchObject({ action: "vote" });
        expect(entry).not.toHaveProperty("unsavedText");
      }
    }
    accept(HASH);
    await reached(s, "confirming");
    expect(seen(s)).toMatchObject({ hashes: [HASH], unsavedText: "not-saved" });
    mine(s, [0, 2], { voted: true, choice: 1n });
    expect(await sending).toMatchObject({ ok: true });
  });

  it("begins every press anew: nothing is left of a text the press before could not save", async () => {
    const s = setup(stored);
    let reject = true;
    const { wallet: w, notes } = noting(s, {
      send: async () => {
        if (reject) throw rejection();
        mine(s, [0, 2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    s.serve((n) => {
      notes.push(["post", seen(s)?.unsavedText]);
      return json(n === 0 ? 500 : 200, {});
    });
    const plan = await planned(s, { kind: "option", position: 0 });
    expect(await submitVote(s.session, s.config, w, plan, TEXT)).toMatchObject({
      ok: false,
      error: "rejected",
      justifications: [{ voteIDs: [0n, 2n], result: { ok: false, step: "post", error: "refused" } }],
    });
    expect(seen(s)).toBeUndefined();
    reject = false;
    expect(await submitVote(s.session, s.config, w, plan, TEXT)).toMatchObject({
      ok: true,
      justifications: [{ voteIDs: [0n, 2n], result: { ok: true } }],
    });
    expect(notes).toEqual([
      ["chain", undefined],
      ["post", undefined],
      ["chain", "not-saved"],
      ["send", "not-saved"],
      ["chain", undefined],
      ["post", undefined],
      ["chain", undefined],
      ["send", undefined],
    ]);
  });

  it("holds nothing about a text that was saved, or when no text goes with a commit", async () => {
    const commits = { period: Period.commit, hiddenVotes: true, stored: { [SALT_KEY]: saltSecret }, service: false };
    for (const [options, patch] of [
      [stored, { voted: true, choice: 1n }],
      [commits, { commit: commitOf(1n) }],
    ] as const) {
      const s = setup(options);
      const entries: unknown[] = [];
      const { wallet: base } = wallet(s, {
        send: async () => {
          entries.push(seen(s));
          mine(s, [0, 2], patch);
          return HASH;
        },
      });
      const w: VoteWallet = {
        ...base,
        getChainId: () => {
          entries.push(seen(s));
          return base.getChainId();
        },
      };
      const plan = await planned(s, { kind: "option", position: 0 });
      expect(await submitVote(s.session, s.config, w, plan, TEXT)).toMatchObject({ ok: true });
      expect(entries).toHaveLength(3);
      for (const entry of entries) {
        expect(entry).toMatchObject({ action: plan.action });
        expect(entry).not.toHaveProperty("unsavedText");
      }
    }
  });

  it("holds nothing when a vote goes out with no text, with rules that need none", async () => {
    vi.resetModules();
    vi.doMock("./justification.ts", async (importOriginal) => {
      const original = await importOriginal<typeof import("./justification.ts")>();
      const rules = { requireJustification: false, requireTextForRefuse: false, minJustificationLength: 0 };
      const justificationRule = (input: Parameters<typeof original.justificationRule>[0]) =>
        original.justificationRule(input, rules);
      return { ...original, justificationRule };
    });
    try {
      const flow = await import("./vote-flow.ts");
      const s = setup();
      const { wallet: w, notes } = noting(s, {
        send: async () => {
          mine(s, [0, 2], { voted: true, choice: 1n });
          return HASH;
        },
      });
      const plan = await planned(s, { kind: "option", position: 0 });
      const sent = await flow.submitVote(s.session, s.config, w, plan, "");
      expect(sent).toMatchObject({ ok: true, justifications: [] });
      expect(notes).toEqual([
        ["chain", undefined],
        ["chain", undefined],
        ["send", undefined],
      ]);
      expect(s.events).toEqual(["chain", "chain", "send"]);
    } finally {
      vi.doUnmock("./justification.ts");
      vi.resetModules();
    }
  });

  it("sends the same with readers that throw, never finish, or write into what they read", async () => {
    const run = async (read: (entry: VoteInFlight) => unknown) => {
      const s = setup(stored);
      s.serve(() => json(500, {}));
      const { wallet: base, log } = wallet(s, { send: async () => HASH });
      const reader = async () => read(seen(s)!);
      const w: VoteWallet = {
        ...base,
        getChainId: () => {
          reader().catch(() => {});
          return base.getChainId();
        },
        sendTransaction: (request) => {
          reader().catch(() => {});
          return base.sendTransaction(request);
        },
      };
      const plan = await planned(s, { kind: "option", position: 0 });
      const sending = submitVote(s.session, s.config, w, plan, TEXT);
      await reached(s, "confirming");
      const confirming = seen(s);
      mine(s, [0, 2], { voted: true, choice: 1n });
      const sent = await sending;
      return { sent, confirming, events: s.events, bodies: s.bodies, log, writes: s.storage.writes };
    };
    const alone = await run(() => undefined);
    expect(alone.confirming).toMatchObject({ hashes: [HASH], unsavedText: "not-saved" });
    expect(alone.sent).toMatchObject({ ok: true, justifications: [{ result: { ok: false, step: "post" } }] });
    const readers: ((entry: VoteInFlight) => unknown)[] = [
      () => {
        throw new Error("reader");
      },
      () => new Promise(() => {}),
      (entry) => {
        (entry.hashes as string[]).push("0x");
        Object.assign(entry, { action: "commit", phase: "signing", unsavedText: "not-signed" });
      },
    ];
    for (const read of readers) expect(await run(read)).toEqual(alone);
  });
});

describe("errors as values: the vote, justification and look-alike exports, for objects whose fields cannot be read", () => {
  const x = () =>
    new Proxy(
      {},
      {
        get() {
          throw new Error("unreadable");
        },
      },
    ) as never;

  it("returns a value and never throws", async () => {
    const s = setup({ stored: { [DERIVED_KEY]: oracle.derivedSecret } });
    const { wallet: w } = wallet(s, { sign: signs, send: async () => HASH });
    const read = await readVoteState(s.config, 100, DISPUTE, juror);
    if (!read.ok) throw new Error("state");
    const request = {
      state: read.state,
      answer: { kind: "option", position: 0 } as const,
      rulingOptions: SINGLE,
      text: TEXT,
    };
    const plan = await planned(s, { kind: "option", position: 0 });
    expect(await prepareVote(x(), s.config, request)).toMatchObject({ ok: false, error: "invalid-request" });
    expect(await prepareVote(s.session, x(), request)).toMatchObject({
      ok: true,
      justification: { service: "unavailable" },
    });
    expect(await prepareVote(s.session, s.config, x())).toMatchObject({ ok: false, error: "invalid-request" });
    expect(await prepareVote(s.session, s.config, request, x())).toMatchObject({ ok: true });
    expect(await submitVote(x(), s.config, w, plan, TEXT)).toMatchObject({ ok: false });
    expect(await submitVote(s.session, s.config, x(), plan, TEXT)).toMatchObject({ ok: false, error: "wrong-account" });
    expect(await submitVote(s.session, s.config, w, x(), TEXT)).toMatchObject({ ok: false });
    expect(await submitVote(s.session, s.config, w, plan, x())).toMatchObject({
      ok: false,
      error: "justification-required",
    });
    expect(justificationRule(x())).toMatchObject({ canSend: false });
    expect(
      await readRoundJustifications(x(), {
        chainId: 100,
        disputeId: DISPUTE,
        round: 0n,
        votesLengths: [3n],
        period: Period.appeal,
      }),
    ).toEqual({ ok: false, error: "unavailable" });
    expect(await readRoundJustifications(s.config, x())).toEqual({ ok: false, error: "invalid-request" });
    expect(await classifyLookAlikes(x())).toMatchObject({ every: true });
    expect(lookAlikes(x(), x())).toMatchObject({ every: true });
    expect(needsNumber(x(), 1n)).toBe(true);
    expect(parseConfusables(x())).toBeUndefined();
    expect(readJustificationDraft(x(), 100, juror, DISPUTE)).toBe("");
    expect(writeJustificationDraft(x(), 100, juror, DISPUTE, "text")).toMatchObject({ kind: "storage-write-failed" });
    expect(clearJustificationDraft(x(), 100, juror, DISPUTE)).toMatchObject({ kind: "storage-write-failed" });
    expect(s.session.inFlight.size).toBe(0);
  });
});
