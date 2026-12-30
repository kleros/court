// @vitest-environment node
import {
  hexToBigInt,
  numberToHex,
  parseSignature,
  recoverMessageAddress,
  serializeSignature,
  type Hex,
  type Transport,
} from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeRuling, type AnswerInput } from "./answer-format.ts";
import type { CourtChainId } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";
import { addresses, fixtureConfig } from "./testing/rpc-fixture.ts";
import {
  castCommitData,
  castVoteData,
  fakeClock,
  memoryStorage,
  recordingWallet,
  rejection,
  voteChain,
  type SeatSpec,
  type WalletLog,
} from "./testing/vote-fixture.ts";
import { voteOracle } from "./testing/vote-oracle.ts";
import { isContractWallet, showSameBrowserLine } from "./contract-wallet.ts";
import {
  commitHash,
  committedCaseFile,
  readCommitRecord,
  readStoredVote,
  saltStorageKey,
  voteSalt,
  writeCommitRecord,
} from "./vote-secrets.ts";
import { readVoteState, voteStateChanges, voteStatus } from "./vote-state.ts";
import {
  createVoteSession,
  obtainSaltSecret,
  planVote,
  readVoteReceipt,
  recoverCommittedVote,
  sendVote,
  sendVoteWith,
  voteInFlight,
  type VoteAnswer,
  type VotePlan,
  type VoteTiming,
  type VoteWallet,
} from "./vote.ts";

const juror = voteOracle.account as Hex;
const other = "0x0000000000000000000000000000000000000b0b" as Hex;
const signature = voteOracle.saltSignature as Hex;
const SALT_KEY = voteOracle.saltStorageKey;
const HASH = `0x${"11".repeat(32)}` as Hex;
const HASH2 = `0x${"22".repeat(32)}` as Hex;
const DISPUTE = 1678n;
const salt0 = (() => {
  const salt = voteSalt(signature, DISPUTE, 0n);
  if (!salt.ok) throw new Error("salt");
  return salt.salt;
})();
const commitOf = (ruling: bigint) => {
  const hash = commitHash(ruling, salt0);
  if (!hash.ok) throw new Error("hash");
  return hash.commit;
};
const SINGLE = { type: "single-select", titles: ["Yes", "No", "Maybe"] };
const RECORD_KEY = `@@kleros/court/commit-record/v1/100/${juror}/${DISPUTE}/0`;
/** No case file loaded. */
const NO_FILE = Symbol("no case file");

function setup(
  options: {
    period?: number;
    hiddenVotes?: boolean;
    numberOfChoices?: bigint;
    seats?: SeatSpec[];
    votesLengths?: bigint[];
    stored?: Record<string, string>;
    failWrites?: boolean;
    timing?: Partial<VoteTiming>;
  } = {},
) {
  const fixture = voteChain({
    chainId: 100,
    disputeId: DISPUTE,
    period: options.period ?? Period.commit,
    subcourtID: 19n,
    hiddenVotes: options.hiddenVotes ?? true,
    numberOfChoices: options.numberOfChoices ?? 3n,
    votesLengths: options.votesLengths ?? [3n],
    seats: options.seats ?? [
      { voteID: 0, account: juror },
      { voteID: 2, account: juror },
    ],
    other,
  });
  /** Receipt answers by hash; a function is called on each request and answers with its result. */
  const receipts = new Map<string, unknown>();
  const { config, calls } = fixtureConfig(fixture.answers, {
    handle: ({ method, params }) => {
      if (method !== "eth_getTransactionReceipt") return undefined;
      const answer = receipts.get(String(params[0]));
      return typeof answer === "function" ? (answer as () => unknown)() : (answer ?? null);
    },
  });
  const storage = memoryStorage(options.stored ?? {}, { failWrites: options.failWrites });
  const clock = fakeClock();
  const session = createVoteSession({ storage, clock, pause: async () => {}, timing: options.timing });
  return { fixture, config, calls, storage, clock, session, receipts };
}

type Setup = ReturnType<typeof setup>;

async function stateOf(s: Setup) {
  const read = await readVoteState(s.config, 100, DISPUTE, juror);
  if (!read.ok) throw new Error(`state: ${read.error}`);
  return read.state;
}

async function planOf(s: Setup, answer: VoteAnswer, rulingOptions: unknown = SINGLE) {
  return planVote(s.session, {
    state: await stateOf(s),
    answer,
    rulingOptions: rulingOptions === NO_FILE ? undefined : rulingOptions,
    caseFile: { uri: "/ipfs/QmCase/file.json", status: "verified" },
  });
}

async function okPlan(s: Setup, answer: VoteAnswer, rulingOptions: unknown = SINGLE): Promise<VotePlan> {
  const planned = await planOf(s, answer, rulingOptions);
  if (!planned.ok) throw new Error(`plan: ${planned.error}`);
  return planned.plan;
}

/** Marks seats as the contract would after a transaction. */
function mine(s: Setup, voteIDs: readonly number[], patch: Partial<SeatSpec>) {
  for (const voteID of voteIDs) s.fixture.seat(voteID, patch);
}

const sends = (log: readonly WalletLog[]) =>
  log.filter((entry): entry is Extract<WalletLog, { method: "sendTransaction" }> => entry.method === "sendTransaction");

/** The promise's value, or "unsettled" when it has not settled within 1 s of real time. */
const settledWithin = <T>(promise: Promise<T>) =>
  Promise.race([promise, new Promise<"unsettled">((resolve) => setTimeout(() => resolve("unsettled"), 1_000))]);

/** The fixture's config, whose RPC requests never answer once `stall.on` is set. */
function stallable(config: CourtConfig, stall: { on: boolean }): CourtConfig {
  const transport = config.transport;
  if (transport === undefined) throw new Error("no fixture transport");
  return {
    ...config,
    transport: (url, chainId) => {
      const inner = transport(url, chainId);
      return ((params: Parameters<Transport>[0]) => {
        const built = inner(params);
        const request = ((args: Parameters<typeof built.request>[0]) =>
          stall.on ? new Promise(() => {}) : built.request(args)) as typeof built.request;
        return { ...built, request };
      }) as Transport;
    },
  };
}

describe("M-G1: every check before the first wallet interaction", () => {
  const cases: [string, unknown, AnswerInput, string][] = [
    ["single-select", SINGLE, { kind: "option", position: 7 }, "unknown-option"],
    [
      "single-select above numberOfChoices",
      { type: "single-select", titles: ["a", "b", "c", "d", "e"] },
      { kind: "option", position: 4 },
      "above-number-of-choices",
    ],
    [
      "multiple-select",
      { type: "multiple-select", titles: ["A", "B"] },
      { kind: "options", positions: [0, 0] },
      "duplicate-option",
    ],
    ["uint", { type: "uint", precision: 0 }, { kind: "number", text: "abc" }, "not-a-number"],
    ["datetime", { type: "datetime" }, { kind: "date", year: 2026, month: 2, day: 30 }, "invalid-date"],
    ["hash", { type: "hash" }, { kind: "hash", text: "0xzz" }, "invalid-hash"],
    ["reserved", { ...SINGLE, reserved: { "9": "Nine" } }, { kind: "reserved", ruling: 8n }, "unknown-reserved"],
  ];

  it("refuses one bad value of each type with zero wallet requests, then sends Refuse", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(0n) });
        return HASH;
      },
    });
    for (const [, rulingOptions, answer, error] of cases)
      expect(await planOf(s, answer, rulingOptions)).toMatchObject({ ok: false, error });
    expect(log).toEqual([]);

    const refuse = await okPlan(s, { kind: "refuse" }, NO_FILE);
    expect(refuse.groups).toMatchObject([{ voteIDs: [0n, 2n], ruling: 0n, decoded: { kind: "refuse" } }]);
    const sent = await sendVote(s.session, s.config, wallet, refuse);
    expect(sent).toMatchObject({ ok: true, action: "commit", groups: [{ outcome: "done", ruling: 0n }] });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage", "getChainId", "sendTransaction"]);
  });

  it("refuses a plan whose value fails the final guard with zero wallet requests (M-G3)", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature, chainId: async () => 100 });
    const planned = await okPlan(s, { kind: "option", position: 1 });
    const edited = { ...planned, groups: [{ ...planned.groups[0]!, ruling: 9n }] };
    expect(await sendVote(s.session, s.config, wallet, edited)).toMatchObject({ ok: false, error: "check-failed" });
    const relabelled = {
      ...planned,
      groups: [{ ...planned.groups[0]!, decoded: { kind: "refuse", ruling: 0n, label: "x" } }],
    };
    expect(await sendVote(s.session, s.config, wallet, relabelled as VotePlan)).toMatchObject({
      error: "check-failed",
    });
    expect(log).toEqual([]);
  });

  it("refuses a plan whose value is another answer than the dialog's, though both read the same (M-G3)", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => HASH,
    });
    const planned = await okPlan(
      s,
      { kind: "option", position: 0 },
      { type: "single-select", titles: ["Same", "Same"] },
    );
    expect(planned.groups).toMatchObject([{ ruling: 1n, decoded: { kind: "option", ruling: 1n, label: "Same" } }]);
    const edited = { ...planned, groups: [{ ...planned.groups[0]!, ruling: 2n }] };
    expect(await sendVote(s.session, s.config, wallet, edited)).toMatchObject({ ok: false, error: "check-failed" });
    expect(log).toEqual([]);
  });
});

describe("commit (hidden court, commit period)", () => {
  it("asks the salt after the checks, stores the vote right before the request, commits every open seat, and records the case file once the seats show the commit", async () => {
    const s = setup();
    let storedAtRequest: string | undefined;
    const { wallet, log } = recordingWallet(juror.toLowerCase(), {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        storedAtRequest = s.storage.items.get(`@kleros/court/${juror}/${DISPUTE}/vote`);
        mine(s, [0, 2], { commit: commitOf(2n) });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "option", position: 1 });
    expect(planned).toMatchObject({ action: "commit", salt: "sign", checked: true, storedShape: "decimal" });
    expect(planned.groups).toMatchObject([{ voteIDs: [0n, 2n], ruling: 2n, decoded: { kind: "option", label: "No" } }]);

    const sent = await sendVote(s.session, s.config, wallet, planned);
    expect(sent).toEqual({
      ok: true,
      action: "commit",
      groups: [{ voteIDs: [0n, 2n], ruling: 2n, outcome: "done", hash: HASH }],
      warnings: [],
    });
    expect(log).toEqual([
      { method: "getChainId" },
      { method: "signMessage", account: juror, message: voteOracle.saltMessage },
      { method: "getChainId" },
      {
        method: "sendTransaction",
        account: juror,
        chainId: 100,
        to: addresses[100].klerosLiquid,
        data: castCommitData(DISPUTE, [0n, 2n], commitOf(2n)),
      },
    ]);
    expect(storedAtRequest).toBe('"2"');
    expect(s.storage.items.get(SALT_KEY)).toBe(signature);
    expect(
      JSON.parse(s.storage.items.get(`@@kleros/court/commit-record/v1/100/${juror}/${DISPUTE}/0`) ?? "null"),
    ).toEqual({
      v: 1,
      caseFileUri: "/ipfs/QmCase/file.json",
      bindingStatus: "verified",
    });
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
  });

  it("stores a multiple-select set as 0x + 64 hex (C16)", async () => {
    const s = setup({ numberOfChoices: 4n });
    const { wallet } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(3n) });
        return HASH;
      },
    });
    const planned = await okPlan(
      s,
      { kind: "options", positions: [1] },
      { type: "multiple-select", titles: ["A", "B"] },
    );
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: true });
    expect(s.storage.items.get(`@kleros/court/${juror}/${DISPUTE}/vote`)).toBe(`"0x${"3".padStart(64, "0")}"`);
  });

  it("re-reads the seats right before sending: a seat drawn after the plan is in the transaction (D-15)", async () => {
    const s = setup({ seats: [{ voteID: 0, account: juror }] });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => HASH,
    });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    s.fixture.spec.seats = [...s.fixture.spec.seats, { voteID: 1, account: juror }];
    s.fixture.refresh();
    await sendVote(s.session, s.config, wallet, { ...planned });
    expect(sends(log)).toMatchObject([{ data: castCommitData(DISPUTE, [0n, 1n], commitOf(1n)) }]);
  });

  it("stops with state-changed before any prompt when the period moved between plan and send", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature, chainId: async () => 100 });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    s.fixture.spec.period = Period.vote;
    s.fixture.refresh();
    const sent = await sendVote(s.session, s.config, wallet, planned);
    expect(sent).toMatchObject({ ok: false, error: "state-changed", state: { period: Period.vote } });
    expect(log).toEqual([]);
  });

  it("reads the period again after the salt prompt: a change during the prompt stops the send", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => {
        s.fixture.spec.period = Period.vote;
        s.fixture.refresh();
        return signature;
      },
      chainId: async () => 100,
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "state-changed" });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage"]);
  });

  it("stops with wrong-chain and no transaction when the wallet is on another chain (T27#2)", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    const { wallet, log } = recordingWallet(juror, { chainId: async () => 1 });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(planned.salt).toBe("stored");
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: false, error: "wrong-chain" });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId"]);
  });

  it("returns a rejected salt signature as a value, stores nothing, and asks again on the next send (T07)", async () => {
    const s = setup();
    let answers = 0;
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => {
        if (answers++ === 0) throw rejection();
        return signature;
      },
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(1n) });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: false, error: "rejected" });
    expect(s.storage.items.has(SALT_KEY)).toBe(false);
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: true });
    expect(log.filter((entry) => entry.method === "signMessage")).toHaveLength(2);
  });

  it("refuses a signature that is not 0x + even hex: nothing stored, nothing sent (C1)", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(juror, { sign: async () => "0x123", chainId: async () => 100 });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "invalid-signature",
    });
    expect(s.storage.writes).toEqual([]);
    expect(sends(log)).toEqual([]);
  });

  it("keeps a signature from another signer, or one that does not recover, with a warning and sends (C1)", async () => {
    for (const [answer, warning] of [
      [voteOracle.otherSaltSignature, { kind: "salt-signer-mismatch", recovered: voteOracle.otherAccount }],
      [signature.slice(0, -2), { kind: "salt-not-recoverable" }],
    ] as const) {
      const s = setup();
      const { wallet } = recordingWallet(juror, {
        sign: async () => answer,
        chainId: async () => 100,
        send: async (data) => {
          const committed = data.slice(10 + 128, 10 + 192);
          mine(s, [0, 2], { commit: `0x${committed}` as Hex });
          return HASH;
        },
      });
      const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
      expect(sent).toMatchObject({ ok: true, warnings: [warning] });
      expect(s.storage.items.get(SALT_KEY)).toBe(answer);
    }
  });

  it("shares one pending salt request between concurrent callers for the same account", async () => {
    const s = setup();
    let release: (value: string) => void = () => {};
    const { wallet, log } = recordingWallet(juror, { sign: () => new Promise((resolve) => (release = resolve)) });
    const first = obtainSaltSecret(s.session, wallet);
    const second = obtainSaltSecret(s.session, wallet);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release(signature);
    expect(await first).toMatchObject({ ok: true, source: "signed" });
    expect(await second).toMatchObject({ ok: true, secret: signature });
    expect(log).toHaveLength(1);
  });

  it("returns a failed storage write as warnings; the commit still goes out (C19)", async () => {
    const s = setup({ failWrites: true });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(1n) });
        return HASH;
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({
      ok: true,
      warnings: [
        { kind: "storage-write-failed", item: "salt" },
        { kind: "storage-write-failed", item: "vote" },
        { kind: "storage-write-failed", item: "commit-record" },
      ],
    });
    expect(sends(log)).toHaveLength(1);
  });
});

describe("send outcomes (M-G4, S-A5 done signal)", () => {
  it("returns a reverted transaction as a value, releases the lock, and Refuse then sends", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    let attempt = 0;
    const { wallet } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        if (attempt++ === 0) {
          s.receipts.set(HASH, { status: "0x0" });
          return HASH;
        }
        mine(s, [0, 2], { commit: commitOf(0n) });
        return HASH2;
      },
    });
    const failed = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(failed).toMatchObject({ ok: false, error: "reverted", groups: [{ outcome: "reverted", hash: HASH }] });
    expect(s.storage.items.has(RECORD_KEY)).toBe(false);
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
    const refused = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "refuse" }));
    expect(refused).toMatchObject({ ok: true, groups: [{ ruling: 0n, outcome: "done" }] });
  });

  it("is done when the seats show the commit, though the wallet's answer is not a transaction hash", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    const { wallet } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(1n) });
        return "safe-transaction-id";
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toEqual({
      ok: true,
      action: "commit",
      groups: [{ voteIDs: [0n, 2n], ruling: 1n, outcome: "done" }],
      warnings: [],
    });
  });

  it("returns pending after confirmTimeoutMs when nothing shows on chain, and never waits on a receipt alone", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    const { wallet } = recordingWallet(juror, { chainId: async () => 100, send: async () => HASH });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "pending", groups: [{ outcome: "pending", hash: HASH }] });
    expect(s.storage.items.has(RECORD_KEY)).toBe(false);
    expect(s.clock.elapsed()).toBeGreaterThanOrEqual(600_000);
    expect(s.clock.elapsed()).toBeLessThan(600_000 + 4_000 + 1);
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
  });

  it("returns pending at confirmTimeoutMs and releases the lock when a receipt request never answers", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature }, timing: { confirmTimeoutMs: 20 } });
    s.receipts.set(HASH, () => new Promise(() => {}));
    const { wallet } = recordingWallet(juror, { chainId: async () => 100, send: async () => HASH });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(await settledWithin(sendVote(s.session, s.config, wallet, planned))).toMatchObject({
      ok: false,
      error: "pending",
      groups: [{ outcome: "pending", hash: HASH }],
    });
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
  });

  it("keeps reading the seats while a receipt request never answers: done once they show the commit", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    s.receipts.set(HASH, () => {
      mine(s, [0, 2], { commit: commitOf(1n) });
      return new Promise(() => {});
    });
    const { wallet } = recordingWallet(juror, { chainId: async () => 100, send: async () => HASH });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(await settledWithin(sendVote(s.session, s.config, wallet, planned))).toMatchObject({
      ok: true,
      groups: [{ outcome: "done", hash: HASH }],
    });
  });

  it("returns pending at confirmTimeoutMs and releases the lock when a seat re-read never answers", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature }, timing: { confirmTimeoutMs: 20 } });
    const stall = { on: false };
    const config = stallable(s.config, stall);
    const { wallet } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        stall.on = true;
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(await settledWithin(sendVote(s.session, config, wallet, planned))).toMatchObject({
      ok: false,
      error: "pending",
      groups: [{ outcome: "pending" }],
    });
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
  });

  it("returns wallet-timeout when the wallet never answers, and releases the lock", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature }, timing: { walletTimeoutMs: 1000 } });
    const { wallet } = recordingWallet(juror, { chainId: async () => 100, send: () => new Promise(() => {}) });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "wallet-timeout", groups: [{ outcome: "wallet-timeout" }] });
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
  });

  it("refuses a second send while one is in flight, and shows the step in flight", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    let release: (value: string) => void = () => {};
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: () =>
        new Promise((resolve) => {
          release = (hash) => {
            mine(s, [0, 2], { commit: commitOf(1n) });
            resolve(hash);
          };
        }),
    });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    const first = sendVote(s.session, s.config, wallet, planned);
    while (sends(log).length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(voteInFlight(s.session, 100, juror.toLowerCase(), DISPUTE)).toMatchObject({
      action: "commit",
      phase: "sending",
    });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: false, error: "in-flight" });
    release(HASH);
    expect(await first).toMatchObject({ ok: true });
  });

  it("returns the wallet's rejection of the transaction as a value", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    const { wallet } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        throw Object.assign(new Error("wrapped"), { cause: rejection() });
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "rejected", groups: [{ outcome: "rejected" }] });
  });

  it("refuses a plan for another account than the wallet's, and anything that is not a plan", async () => {
    const s = setup();
    const { wallet, log } = recordingWallet(other, { sign: async () => signature });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: false, error: "wrong-account" });
    for (const junk of [null, {}, { ...planned, action: "x" }, { ...planned, groups: [{ ruling: 1 }] }])
      expect(await sendVote(s.session, s.config, wallet, junk as VotePlan)).toMatchObject({ error: "invalid-plan" });
    const throwing = Object.defineProperty({}, "state", {
      get() {
        throw new Error("x");
      },
    });
    expect(await planVote(s.session, throwing as never)).toEqual({ ok: false, error: "invalid-request" });
    expect(log).toEqual([]);
  });
});

describe("reveal (hidden court, vote period)", () => {
  const committedSeats = (ruling: bigint, ids: number[] = [0, 2]): SeatSpec[] =>
    ids.map((voteID) => ({ voteID, account: juror, commit: commitOf(ruling) }));

  it("reveals the stored vote with the stored salt: one castVote with the committed value", async () => {
    const s = setup({
      period: Period.vote,
      seats: committedSeats(2n),
      stored: { [SALT_KEY]: signature, [`@kleros/court/${juror}/${DISPUTE}/vote`]: '"2"' },
    });
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "committed" });
    expect(planned).toMatchObject({ action: "reveal", salt: "stored", checked: true });
    expect(planned.groups).toMatchObject([
      { voteIDs: [0n, 2n], ruling: 2n, commit: commitOf(2n), decoded: { label: "No" } },
    ]);
    const sent = await sendVote(s.session, s.config, wallet, planned);
    expect(sent).toMatchObject({ ok: true, action: "reveal", groups: [{ outcome: "done" }] });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "getChainId", "sendTransaction"]);
    expect(sends(log)).toMatchObject([{ data: castVoteData(DISPUTE, [0n, 2n], 2n, BigInt(salt0)) }]);
  });

  it("does not use a stored vote that matches no commit: the search finds the committed value (C4)", async () => {
    const s = setup({
      period: Period.vote,
      seats: committedSeats(3n),
      stored: { [SALT_KEY]: signature, [`@kleros/court/${juror}/${DISPUTE}/vote`]: '"1"' },
    });
    const planned = await okPlan(s, { kind: "committed" });
    expect(planned.groups).toMatchObject([{ ruling: 3n, decoded: { label: "Maybe" } }]);
  });

  it("reveals seats committed with different values by one castVote per group (P11)", async () => {
    const s = setup({
      period: Period.vote,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
        { voteID: 3, account: juror, commit: commitOf(1n) },
      ],
      stored: { [SALT_KEY]: signature },
    });
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async (data) => {
        if (data === castVoteData(DISPUTE, [0n, 3n], 1n, BigInt(salt0))) mine(s, [0, 3], { voted: true, choice: 1n });
        if (data === castVoteData(DISPUTE, [1n], 3n, BigInt(salt0))) mine(s, [1], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "committed" });
    expect(planned.groups.map((group) => [group.voteIDs, group.ruling])).toEqual([
      [[0n, 3n], 1n],
      [[1n], 3n],
    ]);
    const sent = await sendVote(s.session, s.config, wallet, planned);
    expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }, { outcome: "done" }] });
    expect(sends(log).map((entry) => entry.data)).toEqual([
      castVoteData(DISPUTE, [0n, 3n], 1n, BigInt(salt0)),
      castVoteData(DISPUTE, [1n], 3n, BigInt(salt0)),
    ]);
  });

  it("stops at the first group the wallet rejects: the next group is not sent (P11)", async () => {
    const s = setup({
      period: Period.vote,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: signature },
    });
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        throw rejection();
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "committed" }));
    expect(sent).toMatchObject({
      ok: false,
      error: "rejected",
      groups: [
        { voteIDs: [0n], outcome: "rejected" },
        { voteIDs: [1n], outcome: "not-sent" },
      ],
    });
    expect(sends(log)).toHaveLength(1);
  });

  it("does not send the next group when the wallet moved to another chain after the first (P11, T27#2)", async () => {
    const s = setup({
      period: Period.vote,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: signature },
    });
    let chainQueries = 0;
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => (++chainQueries <= 2 ? 100 : 1),
      send: async () => {
        mine(s, [0], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "committed" }));
    expect(sent).toMatchObject({
      ok: false,
      error: "wrong-chain",
      groups: [
        { voteIDs: [0n], outcome: "done" },
        { voteIDs: [1n], outcome: "not-sent" },
      ],
    });
    expect(sends(log)).toHaveLength(1);
  });

  it("reads the period and the seats again before each later group: a period change stops the next group (D-15, P11)", async () => {
    const s = setup({
      period: Period.vote,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: signature },
    });
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(s, [0], { voted: true, choice: 1n });
        s.fixture.spec.period = Period.appeal;
        s.fixture.refresh();
        return HASH;
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "committed" }));
    expect(sent).toMatchObject({
      ok: false,
      error: "state-changed",
      state: { period: Period.appeal },
      groups: [
        { voteIDs: [0n], outcome: "done" },
        { voteIDs: [1n], outcome: "not-sent" },
      ],
    });
    expect(sends(log)).toHaveLength(1);
  });

  it("stops the next group when the read before it never answers, and releases the lock (D-15, P11, M-G4)", async () => {
    const s = setup({
      period: Period.vote,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
      ],
      stored: { [SALT_KEY]: signature },
      timing: { confirmTimeoutMs: 20 },
    });
    const stall = { on: false };
    const config = stallable(s.config, stall);
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        stall.on = true;
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "committed" });
    expect(await settledWithin(sendVote(s.session, config, wallet, planned))).toMatchObject({
      ok: false,
      groups: [
        { voteIDs: [0n], outcome: "pending" },
        { voteIDs: [1n], outcome: "not-sent" },
      ],
    });
    expect(sends(log)).toHaveLength(1);
    expect(voteInFlight(s.session, 100, juror, DISPUTE)).toBeUndefined();
  });

  it("sends a later group only for its seats still open on the fresh read (D-15, P11)", async () => {
    const seats: SeatSpec[] = [
      { voteID: 0, account: juror, commit: commitOf(1n) },
      { voteID: 1, account: juror, commit: commitOf(3n) },
      { voteID: 3, account: juror, commit: commitOf(3n) },
    ];
    const partly = setup({ period: Period.vote, votesLengths: [4n], seats, stored: { [SALT_KEY]: signature } });
    const first = recordingWallet(juror, {
      chainId: async () => 100,
      send: async (data) => {
        if (data === castVoteData(DISPUTE, [0n], 1n, BigInt(salt0))) {
          mine(partly, [0], { voted: true, choice: 1n });
          mine(partly, [3], { voted: true, choice: 3n });
        } else mine(partly, [1], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const sent = await sendVote(
      partly.session,
      partly.config,
      first.wallet,
      await okPlan(partly, { kind: "committed" }),
    );
    expect(sent).toMatchObject({ ok: true, groups: [{ outcome: "done" }, { voteIDs: [1n], outcome: "done" }] });
    expect(sends(first.log).map((entry) => entry.data)).toEqual([
      castVoteData(DISPUTE, [0n], 1n, BigInt(salt0)),
      castVoteData(DISPUTE, [1n], 3n, BigInt(salt0)),
    ]);

    const voted = setup({ period: Period.vote, votesLengths: [4n], seats, stored: { [SALT_KEY]: signature } });
    const second = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(voted, [0], { voted: true, choice: 1n });
        mine(voted, [1, 3], { voted: true, choice: 3n });
        return HASH;
      },
    });
    expect(
      await sendVote(voted.session, voted.config, second.wallet, await okPlan(voted, { kind: "committed" })),
    ).toMatchObject({
      ok: true,
      groups: [
        { voteIDs: [0n], outcome: "done" },
        { voteIDs: [1n, 3n], outcome: "done" },
      ],
    });
    expect(sends(second.log)).toHaveLength(1);
  });

  it("refuses a reveal plan whose value is not the one its dialog value shows, before any wallet request (M-G3)", async () => {
    const s = setup({ period: Period.vote, seats: committedSeats(1n), stored: { [SALT_KEY]: signature } });
    const { wallet, log } = recordingWallet(juror, { chainId: async () => 100, send: async () => HASH });
    const planned = await okPlan(s, { kind: "committed" });
    expect(planned.groups).toMatchObject([{ ruling: 1n, decoded: { label: "Yes" } }]);
    const relabelled = { ...planned, groups: [{ ...planned.groups[0]!, decoded: decodeRuling(planned.options, 2n) }] };
    expect(await sendVote(s.session, s.config, wallet, relabelled)).toMatchObject({ ok: false, error: "check-failed" });
    expect(log).toEqual([]);
  });

  it("checks a reveal against the chain commits before any wallet request when the salt is stored (M-G1)", async () => {
    const s = setup({ period: Period.vote, seats: committedSeats(2n), stored: { [SALT_KEY]: signature } });
    const { wallet, log } = recordingWallet(juror, { chainId: async () => 100, send: async () => HASH });
    const planned = await okPlan(s, { kind: "committed" });
    const otherValue = {
      ...planned,
      groups: [{ ...planned.groups[0]!, ruling: 1n, decoded: decodeRuling(planned.options, 1n) }],
    };
    expect(await sendVote(s.session, s.config, wallet, otherValue)).toMatchObject({
      ok: false,
      error: "commit-mismatch",
    });
    expect(log).toEqual([]);

    // A plan made before the salt was stored (another tab signed meanwhile): confirm-again, still no wallet request.
    const unsalted = setup({ period: Period.vote, seats: committedSeats(3n) });
    const early = await okPlan(unsalted, { kind: "committed" });
    expect(early).toMatchObject({ salt: "sign", checked: false, groups: [] });
    unsalted.storage.setItem(SALT_KEY, signature);
    const again = recordingWallet(juror, { chainId: async () => 100 });
    expect(await sendVote(unsalted.session, unsalted.config, again.wallet, early)).toMatchObject({
      ok: false,
      error: "confirm-again",
      plan: { salt: "stored", checked: true, groups: [{ ruling: 3n }] },
    });
    expect(again.log).toEqual([]);
  });

  it("refuses Refuse when it does not match the commit, before any transaction (C3, C7)", async () => {
    const stored = setup({ period: Period.vote, seats: committedSeats(2n), stored: { [SALT_KEY]: signature } });
    expect(await planOf(stored, { kind: "refuse" })).toEqual({ ok: false, error: "commit-mismatch" });

    const unsalted = setup({ period: Period.vote, seats: committedSeats(2n) });
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature, chainId: async () => 100 });
    const planned = await okPlan(unsalted, { kind: "refuse" });
    expect(planned).toMatchObject({ salt: "sign", checked: false });
    expect(await sendVote(unsalted.session, unsalted.config, wallet, planned)).toMatchObject({
      ok: false,
      error: "commit-mismatch",
    });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage"]);
  });

  it("reveals Refuse when Refuse was committed (also when the case file is not loaded)", async () => {
    const s = setup({ period: Period.vote, seats: committedSeats(0n), stored: { [SALT_KEY]: signature } });
    const planned = await okPlan(s, { kind: "refuse" }, NO_FILE);
    expect(planned.groups).toMatchObject([{ voteIDs: [0n, 2n], ruling: 0n, decoded: { kind: "refuse" } }]);
    const fromButton = await okPlan(s, { kind: "committed" }, NO_FILE);
    expect(fromButton.groups).toMatchObject([{ ruling: 0n }]);
  });

  it("reveals any stored value that matches the chain commit and is <= numberOfChoices, checkRuling aside (C3)", async () => {
    const noon = BigInt(Date.UTC(2026, 0, 1, 12) / 1000) + 1n;
    const bit5 = (1n << 5n) + 1n;
    for (const [ruling, rulingOptions, kind] of [
      [noon, { type: "datetime" }, "date"],
      [bit5, { type: "multiple-select", titles: ["A", "B"] }, "options"],
    ] as const) {
      const s = setup({
        period: Period.vote,
        numberOfChoices: (1n << 256n) - 1n,
        seats: [{ voteID: 0, account: juror, commit: commitOf(ruling) }],
        stored: {
          [SALT_KEY]: signature,
          [`@kleros/court/${juror}/${DISPUTE}/vote`]: JSON.stringify(`0x${ruling.toString(16).padStart(64, "0")}`),
        },
      });
      const planned = await okPlan(s, { kind: "committed" }, rulingOptions);
      expect(planned.groups).toMatchObject([{ voteIDs: [0n], ruling, decoded: { kind } }]);
    }
  });

  it("plans with options whose fields cannot be read as with no options: Refuse still works (C23)", async () => {
    const s = setup({
      period: Period.vote,
      seats: [{ voteID: 0, account: juror, commit: commitOf(0n) }],
      stored: { [SALT_KEY]: signature },
    });
    const unreadable = Object.defineProperty({}, "type", {
      get() {
        throw new Error("x");
      },
    });
    expect((await okPlan(s, { kind: "refuse" }, unreadable)).groups).toMatchObject([{ ruling: 0n }]);
    expect(await planOf(s, { kind: "option", position: 0 }, unreadable)).toEqual({
      ok: false,
      error: "unknown-option",
    });
  });

  it("asks the salt first when none is stored, then checks, then sends (REVEAL ORDER)", async () => {
    const s = setup({
      period: Period.vote,
      seats: committedSeats(2n),
      stored: { [`@kleros/court/${juror}/${DISPUTE}/vote`]: '"2"' },
    });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "committed" });
    expect(planned).toMatchObject({ salt: "sign", checked: false, groups: [{ ruling: 2n, decoded: { label: "No" } }] });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: true });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage", "getChainId", "sendTransaction"]);
  });

  it("returns confirm-again with the found value when the salt finds a value the dialog did not show", async () => {
    const s = setup({ period: Period.vote, seats: committedSeats(3n) });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "committed" });
    expect(planned).toMatchObject({ salt: "sign", checked: false, groups: [] });
    const first = await sendVote(s.session, s.config, wallet, planned);
    expect(first).toMatchObject({ ok: false, error: "confirm-again", plan: { salt: "stored", checked: true } });
    expect(sends(log)).toEqual([]);
    if (first.ok || first.plan === undefined) throw new Error("no plan");
    expect(first.plan.groups).toMatchObject([{ ruling: 3n, decoded: { label: "Maybe" } }]);
    expect(await sendVote(s.session, s.config, wallet, first.plan)).toMatchObject({ ok: true });
    expect(log.filter((entry) => entry.method === "signMessage")).toHaveLength(1);
  });

  it("names the groups it cannot reveal: no-revealable-value with the reason", async () => {
    const s = setup({
      period: Period.vote,
      seats: committedSeats(9n),
      numberOfChoices: 3n,
      stored: { [SALT_KEY]: signature },
    });
    expect(await planOf(s, { kind: "committed" })).toMatchObject({
      ok: false,
      error: "no-revealable-value",
      notSent: [{ voteIDs: [0n, 2n], reason: "not-recoverable" }],
    });
    expect(await planOf(s, { kind: "committed" }, NO_FILE)).toMatchObject({ notSent: [{ reason: "no-case-file" }] });
  });

  it("reveals an M-CUT commit from its stored value and salt with the oracle's calldata", async () => {
    const row = voteOracle.calldata.find((entry) => entry.label === 'castVote, stored value: decimal "2"');
    const s = setup({
      period: Period.vote,
      votesLengths: [11n],
      seats: committedSeats(2n, [0, 2, 10]),
      stored: {
        [voteOracle.saltStorageKey]: signature,
        [`@kleros/court/${juror}/${DISPUTE}/vote`]: voteOracle.persisted[0]?.text ?? "",
      },
    });
    const { wallet, log } = recordingWallet(juror.toLowerCase(), { chainId: async () => 100, send: async () => HASH });
    const planned = await okPlan(s, { kind: "committed" });
    await sendVote(s.session, s.config, wallet, planned);
    expect(sends(log).map((entry) => entry.data)).toEqual([row?.data]);
  });
});

describe("open court (vote period, salt 0)", () => {
  it("casts every seat not voted with salt 0, no signature", async () => {
    const s = setup({
      period: Period.vote,
      hiddenVotes: false,
      seats: [
        { voteID: 0, account: juror, voted: true, choice: 1n },
        { voteID: 1, account: juror },
        { voteID: 2, account: juror },
      ],
    });
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(s, [1, 2], { voted: true, choice: 0n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "refuse" });
    expect(planned).toMatchObject({ action: "vote", salt: "none", groups: [{ voteIDs: [1n, 2n], ruling: 0n }] });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({ ok: true, action: "vote" });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "getChainId", "sendTransaction"]);
    expect(sends(log)).toMatchObject([{ data: castVoteData(DISPUTE, [1n, 2n], 0n, 0n) }]);
  });

  it("reports another value cast meanwhile (another tab) as cast-other-value", async () => {
    const s = setup({ period: Period.vote, hiddenVotes: false });
    const { wallet } = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "cast-other-value" });
  });

  it("refuses the Reveal button outside a reveal, and plans nothing outside the vote periods", async () => {
    const s = setup({ period: Period.vote, hiddenVotes: false });
    expect(await planOf(s, { kind: "committed" })).toEqual({ ok: false, error: "not-offered" });
    const evidence = setup({ period: Period.evidence });
    expect(await planOf(evidence, { kind: "refuse" })).toEqual({ ok: false, error: "not-voting-period" });
    const voted = setup({
      period: Period.vote,
      hiddenVotes: false,
      seats: [{ voteID: 0, account: juror, voted: true }],
    });
    expect(await planOf(voted, { kind: "refuse" })).toEqual({ ok: false, error: "nothing-to-send" });
  });
});

describe("recovery on view (C4, C8)", () => {
  it("asks one signature, finds the committed value and stores it in the previous app's form", async () => {
    const s = setup({ period: Period.commit, seats: [{ voteID: 0, account: juror, commit: commitOf(3n) }] });
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature });
    const recovered = await recoverCommittedVote(s.session, wallet, { state: await stateOf(s), rulingOptions: SINGLE });
    expect(recovered).toMatchObject({ ok: true, stored: 3n, groups: [{ value: { ruling: 3n, source: "search" } }] });
    expect(s.storage.items.get(`@kleros/court/${juror}/${DISPUTE}/vote`)).toBe('"3"');
    expect(log).toHaveLength(1);
  });

  it("returns a rejected signature as a value and does not ask again by itself", async () => {
    const s = setup({ period: Period.vote, seats: [{ voteID: 0, account: juror, commit: commitOf(3n) }] });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => {
        throw rejection();
      },
    });
    expect(await recoverCommittedVote(s.session, wallet, { state: await stateOf(s), rulingOptions: SINGLE })).toEqual({
      ok: false,
      error: "rejected",
    });
    expect(log).toHaveLength(1);
  });

  it("has nothing to recover without a committed, open seat, and asks nothing", async () => {
    const s = setup({ period: Period.commit });
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature });
    expect(await recoverCommittedVote(s.session, wallet, { state: await stateOf(s) })).toEqual({
      ok: false,
      error: "nothing-to-recover",
    });
    expect(log).toEqual([]);
  });
});

/** `recorded`'s wallet, whose account reads as `to` from the request after which `flip` answers true. */
function switching(
  recorded: ReturnType<typeof recordingWallet>,
  to: Hex,
  flip: (method: WalletLog["method"], count: number) => boolean,
): VoteWallet {
  let account = recorded.wallet.account;
  const counts = { signMessage: 0, getChainId: 0, sendTransaction: 0 };
  const after = async <T>(method: WalletLog["method"], answer: Promise<T>): Promise<T> => {
    try {
      return await answer;
    } finally {
      if (flip(method, ++counts[method])) account = to;
    }
  };
  return {
    get account() {
      return account;
    },
    signMessage: (request) => after("signMessage", recorded.wallet.signMessage(request)),
    getChainId: () => after("getChainId", recorded.wallet.getChainId()),
    sendTransaction: (request) => after("sendTransaction", recorded.wallet.sendTransaction(request)),
  };
}

describe("the plan's account in every step (M-G3: the wallet's account checked right before each request)", () => {
  it("asks the salt signature of the plan's account only: a wallet showing another account then gets wrong-account, no prompt, nothing stored", async () => {
    const s = setup();
    const recorded = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => HASH,
    });
    const wallet = switching(recorded, other, (method) => method === "getChainId");
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "wrong-account", groups: [] });
    expect(recorded.log).toEqual([{ method: "getChainId" }]);
    expect(s.storage.writes).toEqual([]);
  });

  it("reads the stored salt of the plan's account only: another account's stored salt never seals a commit", async () => {
    const s = setup({ stored: { [saltStorageKey(other) as string]: voteOracle.otherSaltSignature } });
    const recorded = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => HASH,
    });
    const wallet = switching(recorded, other, (method) => method === "getChainId");
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "wrong-account", groups: [] });
    expect(recorded.log).toEqual([{ method: "getChainId" }]);
    expect(s.storage.writes).toEqual([]);
  });

  it("checks the wallet's account right before the commit request: another account then = wrong-account, no request, no stored vote", async () => {
    const s = setup({ stored: { [SALT_KEY]: signature } });
    const recorded = recordingWallet(juror, { chainId: async () => 100, send: async () => HASH });
    const wallet = switching(recorded, other, (method, count) => method === "getChainId" && count === 2);
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "option", position: 0 }));
    expect(sent).toMatchObject({ ok: false, error: "wrong-account", groups: [] });
    expect(recorded.log.map((entry) => entry.method)).toEqual(["getChainId", "getChainId"]);
    expect(s.storage.writes).toEqual([]);
  });

  it("checks the wallet's account before each reveal group's request: once another account shows, no later group is sent (P11)", async () => {
    const s = setup({
      period: Period.vote,
      votesLengths: [4n],
      seats: [
        { voteID: 0, account: juror, commit: commitOf(1n) },
        { voteID: 1, account: juror, commit: commitOf(3n) },
        { voteID: 3, account: juror, commit: commitOf(1n) },
      ],
      stored: { [SALT_KEY]: signature },
    });
    const recorded = recordingWallet(juror, {
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 3], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const wallet = switching(recorded, other, (method) => method === "sendTransaction");
    const sent = await sendVote(s.session, s.config, wallet, await okPlan(s, { kind: "committed" }));
    expect(sent).toMatchObject({
      ok: false,
      error: "wrong-account",
      groups: [
        { voteIDs: [0n, 3n], outcome: "done" },
        { voteIDs: [1n], outcome: "not-sent" },
      ],
    });
    expect(sends(recorded.log).map((entry) => entry.data)).toEqual([
      castVoteData(DISPUTE, [0n, 3n], 1n, BigInt(salt0)),
    ]);
  });

  it("asks the salt of the state's account only on view: a wallet whose account reads as another one at the prompt gets invalid-wallet, no prompt", async () => {
    const s = setup({ period: Period.vote, seats: [{ voteID: 0, account: juror, commit: commitOf(3n) }] });
    const { wallet: base, log } = recordingWallet(juror, { sign: async () => signature });
    let reads = 0;
    const wallet: VoteWallet = {
      get account() {
        return ++reads === 1 ? juror : other;
      },
      signMessage: base.signMessage,
      getChainId: base.getChainId,
      sendTransaction: base.sendTransaction,
    };
    expect(await recoverCommittedVote(s.session, wallet, { state: await stateOf(s), rulingOptions: SINGLE })).toEqual({
      ok: false,
      error: "invalid-wallet",
    });
    expect(log).toEqual([]);
    expect(s.storage.writes).toEqual([]);
  });
});

describe("a commit needs a salt this browser can make again (C1, C19, T09)", () => {
  /** 64 bytes: no signer recovers from it (a contract wallet's or another non-repeating signer's answer). */
  const unrecoverable = signature.slice(0, -2) as Hex;

  it("sends no commit when the new salt could not be stored and does not recover to the plan's account: salt-not-stored, no request after the signature", async () => {
    for (const [answer, signerWarning] of [
      [unrecoverable, { kind: "salt-not-recoverable" }],
      [voteOracle.otherSaltSignature, { kind: "salt-signer-mismatch", recovered: voteOracle.otherAccount }],
    ] as const)
      for (const storage of ["write fails", "none"] as const) {
        const s = setup({ failWrites: storage === "write fails" });
        const session = storage === "none" ? createVoteSession({ clock: s.clock, pause: async () => {} }) : s.session;
        const { wallet, log } = recordingWallet(juror, {
          sign: async () => answer,
          chainId: async () => 100,
          send: async () => HASH,
        });
        const planned = await planVote(session, {
          state: await stateOf(s),
          answer: { kind: "option", position: 0 },
          rulingOptions: SINGLE,
          caseFile: { uri: "/ipfs/QmCase/file.json", status: "verified" },
        });
        if (!planned.ok) throw new Error(`plan: ${planned.error}`);
        expect(planned.plan.salt).toBe("sign");
        expect(await sendVote(session, s.config, wallet, planned.plan)).toEqual({
          ok: false,
          error: "salt-not-stored",
          groups: [],
          warnings: [
            signerWarning,
            storage === "none"
              ? { kind: "storage-unavailable", item: "salt" }
              : { kind: "storage-write-failed", item: "salt" },
          ],
        });
        expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage"]);
        expect(s.storage.items.size).toBe(0);
        expect(voteInFlight(session, 100, juror, DISPUTE)).toBeUndefined();
      }
  });

  it("reveals after one salt signature, with the storage warnings, when the salt signed for the reveal could not be stored and does not recover", async () => {
    const saltValue = voteSalt(unrecoverable, DISPUTE, 0n);
    const commit = saltValue.ok ? commitHash(2n, saltValue.salt) : undefined;
    if (!saltValue.ok || !commit?.ok) throw new Error("salt");
    const s = setup({
      period: Period.vote,
      failWrites: true,
      seats: [
        { voteID: 0, account: juror, commit: commit.commit },
        { voteID: 2, account: juror, commit: commit.commit },
      ],
    });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => unrecoverable,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 2n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "option", position: 1 });
    expect(planned).toMatchObject({ salt: "sign", checked: false, groups: [{ ruling: 2n }] });
    expect(await sendVote(s.session, s.config, wallet, planned)).toMatchObject({
      ok: true,
      action: "reveal",
      groups: [{ voteIDs: [0n, 2n], ruling: 2n, outcome: "done" }],
      warnings: [{ kind: "salt-not-recoverable" }, { kind: "storage-write-failed", item: "salt" }],
    });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage", "getChainId", "sendTransaction"]);
    expect(sends(log)).toMatchObject([{ data: castVoteData(DISPUTE, [0n, 2n], 2n, BigInt(saltValue.salt)) }]);
  });

  /** secp256k1's group order. */
  const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  /** The oracle's salt signature in its other valid form (s -> ORDER - s, the other y parity): it recovers to the same
   * account in other bytes, as a wallet that signs differently each time answers. */
  const otherForm = (() => {
    const { r, s, yParity } = parseSignature(signature);
    return serializeSignature({ r, s: numberToHex(ORDER - hexToBigInt(s), { size: 32 }), yParity: 1 - yParity });
  })();
  const lost = (storage: "write fails" | "none", item: "salt" | "vote" | "commit-record") =>
    storage === "none" ? { kind: "storage-unavailable", item } : { kind: "storage-write-failed", item };

  /** A session whose storage fails every write, has no storage or works, and the commit plan of option 1 in it. */
  async function commitIn(storage: "write fails" | "none" | "works") {
    const s = setup({ failWrites: storage === "write fails" });
    const session = storage === "none" ? createVoteSession({ clock: s.clock, pause: async () => {} }) : s.session;
    const planned = await planVote(session, {
      state: await stateOf(s),
      answer: { kind: "option", position: 0 },
      rulingOptions: SINGLE,
      caseFile: { uri: "/ipfs/QmCase/file.json", status: "verified" },
    });
    if (!planned.ok) throw new Error(`plan: ${planned.error}`);
    expect(planned.plan.salt).toBe("sign");
    return { s, session, plan: planned.plan };
  }

  it("asks the salt signature a second time when it could not be stored and commits when both are the same bytes; the reveal signs again (D-60)", async () => {
    for (const [storage, second] of [
      ["write fails", signature],
      ["none", signature],
      ["write fails", `0x${signature.slice(2).toUpperCase()}`],
    ] as const) {
      const { s, session, plan } = await commitIn(storage);
      let signed = 0;
      let phase: "commit" | "reveal" = "commit";
      const { wallet, log } = recordingWallet(juror, {
        sign: async () => (signed++ === 1 ? second : signature),
        chainId: async () => 100,
        send: async () => {
          mine(s, [0, 2], phase === "commit" ? { commit: commitOf(1n) } : { voted: true, choice: 1n });
          return HASH;
        },
      });
      const committed = await sendVote(session, s.config, wallet, plan);
      expect(committed).toMatchObject({
        ok: true,
        action: "commit",
        groups: [{ voteIDs: [0n, 2n], ruling: 1n, outcome: "done" }],
      });
      expect(committed.warnings).toEqual([
        lost(storage, "salt"),
        lost(storage, "vote"),
        lost(storage, "commit-record"),
      ]);
      expect(log.map((entry) => entry.method)).toEqual([
        "getChainId",
        "signMessage",
        "signMessage",
        "getChainId",
        "sendTransaction",
      ]);
      expect(log.filter((entry) => entry.method === "signMessage")).toEqual([
        { method: "signMessage", account: juror, message: voteOracle.saltMessage },
        { method: "signMessage", account: juror, message: voteOracle.saltMessage },
      ]);
      expect(sends(log)).toMatchObject([{ data: castCommitData(DISPUTE, [0n, 2n], commitOf(1n)) }]);

      // The reveal period in the same browser, nothing stored: the answer entered again is signed again.
      phase = "reveal";
      s.fixture.spec.period = Period.vote;
      s.fixture.refresh();
      const reveal = await planVote(session, {
        state: await stateOf(s),
        answer: { kind: "option", position: 0 },
        rulingOptions: SINGLE,
      });
      if (!reveal.ok) throw new Error(`plan: ${reveal.error}`);
      expect(await sendVote(session, s.config, wallet, reveal.plan)).toMatchObject({
        ok: true,
        action: "reveal",
        groups: [{ voteIDs: [0n, 2n], ruling: 1n, outcome: "done" }],
      });
      expect(log.filter((entry) => entry.method === "signMessage")).toHaveLength(3);
      expect(sends(log).map((entry) => entry.data)).toEqual([
        castCommitData(DISPUTE, [0n, 2n], commitOf(1n)),
        castVoteData(DISPUTE, [0n, 2n], 1n, BigInt(salt0)),
      ]);
    }
    // Working storage: one salt signature.
    const { s, session, plan } = await commitIn("works");
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { commit: commitOf(1n) });
        return HASH;
      },
    });
    expect(await sendVote(session, s.config, wallet, plan)).toMatchObject({ ok: true, warnings: [] });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage", "getChainId", "sendTransaction"]);
  });

  it("sends no commit when the salt signature asked a second time comes back in other bytes: salt-not-stored, naming the storage failure and the other signature, no request after it (D-60)", async () => {
    expect(otherForm.toLowerCase()).not.toBe(signature.toLowerCase());
    expect(await recoverMessageAddress({ message: voteOracle.saltMessage, signature: otherForm })).toBe(juror);
    for (const storage of ["write fails", "none"] as const) {
      const { s, session, plan } = await commitIn(storage);
      let signed = 0;
      const { wallet, log } = recordingWallet(juror, {
        sign: async () => (signed++ === 0 ? signature : otherForm),
        chainId: async () => 100,
        send: async () => HASH,
      });
      expect(await sendVote(session, s.config, wallet, plan)).toEqual({
        ok: false,
        error: "salt-not-stored",
        groups: [],
        warnings: [lost(storage, "salt"), { kind: "salt-not-repeated", reason: "different" }],
      });
      expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage", "signMessage"]);
      expect(s.storage.items.size).toBe(0);
      expect(voteInFlight(session, 100, juror, DISPUTE)).toBeUndefined();
    }
    // A contract wallet's answer (it recovers to no account): stopped after the first signature.
    const { s, session, plan } = await commitIn("write fails");
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => unrecoverable,
      chainId: async () => 100,
      send: async () => HASH,
    });
    expect(await sendVote(session, s.config, wallet, plan)).toEqual({
      ok: false,
      error: "salt-not-stored",
      groups: [],
      warnings: [{ kind: "salt-not-recoverable" }, { kind: "storage-write-failed", item: "salt" }],
    });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage"]);
  });

  it("sends no commit when the second salt signature request is rejected, fails or answers no signature: salt-not-stored with that reason, no request after it (D-60)", async () => {
    for (const [second, reason] of [
      [() => Promise.reject(rejection()), "rejected"],
      [() => Promise.reject(new Error("wallet unavailable")), "wallet-error"],
      [() => Promise.resolve("0x123"), "invalid-signature"],
    ] as const) {
      const { s, session, plan } = await commitIn("write fails");
      let signed = 0;
      const { wallet, log } = recordingWallet(juror, {
        sign: () => (signed++ === 0 ? Promise.resolve(signature) : second()),
        chainId: async () => 100,
        send: async () => HASH,
      });
      expect(await sendVote(session, s.config, wallet, plan)).toEqual({
        ok: false,
        error: "salt-not-stored",
        groups: [],
        warnings: [
          { kind: "storage-write-failed", item: "salt" },
          { kind: "salt-not-repeated", reason },
        ],
      });
      expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage", "signMessage"]);
      expect(voteInFlight(session, 100, juror, DISPUTE)).toBeUndefined();
    }
  });

  it("checks the wallet's account right before the second salt signature request: another account then gets wrong-account and no second request (M-G3)", async () => {
    const { s, session, plan } = await commitIn("write fails");
    let shown: string = juror;
    const { wallet: base, log } = recordingWallet(juror, {
      sign: async () => {
        shown = other;
        return signature;
      },
      chainId: async () => 100,
      send: async () => HASH,
    });
    const wallet: VoteWallet = {
      get account() {
        return shown;
      },
      signMessage: base.signMessage,
      getChainId: base.getChainId,
      sendTransaction: base.sendTransaction,
    };
    expect(await sendVote(session, s.config, wallet, plan)).toEqual({
      ok: false,
      error: "wrong-account",
      groups: [],
      warnings: [{ kind: "storage-write-failed", item: "salt" }],
    });
    expect(log.map((entry) => entry.method)).toEqual(["getChainId", "signMessage"]);
  });

  /** A dispute's chain on this browser's fixture RPC (seats 0 and 2 of the juror, commit period, unless `spec` says
   * otherwise). A seat keeps its first commit (castCommit is write-once). */
  function chainOf(disputeId: bigint, spec: { period?: number; seats?: SeatSpec[] } = {}) {
    const fixture = voteChain({
      chainId: 100,
      disputeId,
      period: spec.period ?? Period.commit,
      subcourtID: 19n,
      hiddenVotes: true,
      numberOfChoices: 3n,
      votesLengths: [3n],
      seats: spec.seats ?? [
        { voteID: 0, account: juror },
        { voteID: 2, account: juror },
      ],
      other,
    });
    const { config } = fixtureConfig(fixture.answers, {
      handle: ({ method }) => (method === "eth_getTransactionReceipt" ? null : undefined),
    });
    return { fixture, config, disputeId };
  }
  type Chain = ReturnType<typeof chainOf>;
  const stateIn = async (chain: Chain) => {
    const read = await readVoteState(chain.config, 100, chain.disputeId, juror);
    if (!read.ok) throw new Error(`state: ${read.error}`);
    return read.state;
  };
  const sealedWith = (secret: Hex, disputeId: bigint, ruling: bigint) => {
    const saltValue = voteSalt(secret, disputeId, 0n);
    const hash = saltValue.ok ? commitHash(ruling, saltValue.salt) : undefined;
    if (!hash?.ok) throw new Error("hash");
    return hash.commit;
  };
  const saltWrites = (storage: ReturnType<typeof memoryStorage>) =>
    storage.writes.filter((write) => write.key === SALT_KEY);

  /** A page session (a tab) of this browser: its own VoteSession on the browser's storage, and a wallet whose salt
   * prompt answers `answer` once `open()` is called. */
  function pageSession(storage: ReturnType<typeof memoryStorage>, chain: Chain, answer: Hex) {
    const session = createVoteSession({ storage, clock: fakeClock(), pause: async () => {} });
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => {
        await gate;
        return answer;
      },
      chainId: async () => 100,
      send: async (data) => {
        const commit = `0x${data.slice(10 + 128, 10 + 192)}` as Hex;
        for (const seat of chain.fixture.spec.seats)
          if (seat.commit === undefined || /^0x0{64}$/i.test(seat.commit)) chain.fixture.seat(seat.voteID, { commit });
        return HASH;
      },
    });
    return { session, wallet, log, open: () => open() };
  }
  type PageSession = ReturnType<typeof pageSession>;

  /** The commit of `position` from a page session (its own plan and send). */
  async function commitFrom(tab: PageSession, chain: Chain, position: number) {
    const planned = await planVote(tab.session, {
      state: await stateIn(chain),
      answer: { kind: "option", position },
      rulingOptions: SINGLE,
      caseFile: { uri: "/ipfs/QmCase/file.json", status: "verified" },
    });
    if (!planned.ok) throw new Error(`plan: ${planned.error}`);
    expect(planned.plan.salt).toBe("sign");
    return sendVote(tab.session, chain.config, tab.wallet, planned.plan);
  }

  /** Until each wallet shows its salt prompt open (one signature request each, none answered). */
  async function promptsOpen(...logs: readonly (readonly WalletLog[])[]) {
    for (let turn = 0; turn < 1_000; turn++) {
      if (logs.every((log) => log.some((entry) => entry.method === "signMessage"))) break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (const log of logs) expect(log.filter((entry) => entry.method === "signMessage")).toHaveLength(1);
  }

  /** Answers two open prompts: `one` then (once its call ended) `two`, the reverse, or both in the same tick. */
  async function answerIn(
    order: "one first" | "two first" | "same tick",
    one: { readonly open: () => void; readonly done: Promise<unknown> },
    two: { readonly open: () => void; readonly done: Promise<unknown> },
  ): Promise<[unknown, unknown]> {
    if (order === "same tick") {
      one.open();
      two.open();
      return Promise.all([one.done, two.done]);
    }
    if (order === "one first") {
      one.open();
      const a = await one.done;
      two.open();
      return [a, await two.done];
    }
    two.open();
    const b = await two.done;
    one.open();
    return [await one.done, b];
  }

  /** The vote period in this browser later (a new page session on the same storage): the Reveal button's plan and its
   * send; the reveal must find the committed value with the stored salt and ask no signature. */
  async function revealsLater(
    label: string,
    storage: ReturnType<typeof memoryStorage>,
    chain: Chain,
    ruling: bigint,
    secret: Hex,
  ) {
    chain.fixture.spec.period = Period.vote;
    chain.fixture.refresh();
    const session = createVoteSession({ storage, clock: fakeClock(), pause: async () => {} });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async (data) => {
        const choice = BigInt(`0x${data.slice(10 + 128, 10 + 192)}`);
        for (const seat of chain.fixture.spec.seats) chain.fixture.seat(seat.voteID, { voted: true, choice });
        return HASH2;
      },
    });
    const planned = await planVote(session, {
      state: await stateIn(chain),
      answer: { kind: "committed" },
      rulingOptions: SINGLE,
    });
    const shown = planned.ok
      ? {
          salt: planned.plan.salt,
          checked: planned.plan.checked,
          groups: planned.plan.groups.map((group) => ({ voteIDs: group.voteIDs, ruling: group.ruling })),
        }
      : { error: planned.error, notSent: planned.notSent?.map((entry) => entry.reason) };
    expect({ label, shown }).toEqual({
      label,
      shown: { salt: "stored", checked: true, groups: [{ voteIDs: [0n, 2n], ruling }] },
    });
    if (!planned.ok) return;
    expect(await sendVote(session, chain.config, wallet, planned.plan)).toMatchObject({
      ok: true,
      action: "reveal",
      groups: [{ voteIDs: [0n, 2n], ruling, outcome: "done" }],
    });
    const saltValue = voteSalt(secret, chain.disputeId, 0n);
    if (!saltValue.ok) throw new Error("salt");
    expect(log.filter((entry) => entry.method === "signMessage")).toEqual([]);
    expect(sends(log).map((entry) => entry.data)).toEqual([
      castVoteData(chain.disputeId, [0n, 2n], ruling, BigInt(saltValue.salt)),
    ]);
  }

  it("seals the commits of two page sessions whose salt prompts were open at once with the one secret stored, in any answer order; both reveal later in this browser with no signature (M-CUT, C1, D-20)", async () => {
    for (const [signer, second] of [
      ["other bytes each time", otherForm],
      ["the same bytes each time", signature],
    ] as const)
      for (const order of ["one first", "two first", "same tick"] as const) {
        const storage = memoryStorage();
        const first = chainOf(DISPUTE);
        const later = chainOf(1700n);
        const one = pageSession(storage, first, signature);
        const two = pageSession(storage, later, second);
        const doneOne = commitFrom(one, first, 0);
        const doneTwo = commitFrom(two, later, 1);
        await promptsOpen(one.log, two.log);
        const [a, b] = await answerIn(order, { open: one.open, done: doneOne }, { open: two.open, done: doneTwo });
        const stored = storage.items.get(SALT_KEY) as Hex;
        await revealsLater(`${signer}, ${order}: dispute ${DISPUTE}`, storage, first, 1n, stored);
        await revealsLater(`${signer}, ${order}: dispute 1700`, storage, later, 2n, stored);
        expect([signer, order, saltWrites(storage)]).toEqual([signer, order, [{ key: SALT_KEY, value: stored }]]);
        if (order === "one first") expect(stored).toBe(signature);
        if (order === "two first") expect(stored).toBe(second);
        expect(a).toEqual({
          ok: true,
          action: "commit",
          groups: [{ voteIDs: [0n, 2n], ruling: 1n, outcome: "done", hash: HASH }],
          warnings: [],
        });
        expect(b).toEqual({
          ok: true,
          action: "commit",
          groups: [{ voteIDs: [0n, 2n], ruling: 2n, outcome: "done", hash: HASH }],
          warnings: [],
        });
        expect(sends(one.log).map((entry) => entry.data)).toEqual([
          castCommitData(DISPUTE, [0n, 2n], sealedWith(stored, DISPUTE, 1n)),
        ]);
        expect(sends(two.log).map((entry) => entry.data)).toEqual([
          castCommitData(1700n, [0n, 2n], sealedWith(stored, 1700n, 2n)),
        ]);
        for (const log of [one.log, two.log])
          expect(log.filter((entry) => entry.method === "signMessage")).toHaveLength(1);
      }
  });

  it("commits a dispute once from two page sessions whose salt prompts were open at once, with the secret stored first; the other gets nothing-to-send and the commit reveals later in this browser (M-CUT, C1, D-20)", async () => {
    for (const order of ["one first", "two first"] as const) {
      const storage = memoryStorage();
      const chain = chainOf(DISPUTE);
      const one = pageSession(storage, chain, signature);
      const two = pageSession(storage, chain, otherForm);
      const doneOne = commitFrom(one, chain, 0);
      const doneTwo = commitFrom(two, chain, 0);
      await promptsOpen(one.log, two.log);
      const [a, b] = await answerIn(order, { open: one.open, done: doneOne }, { open: two.open, done: doneTwo });
      const stored = order === "one first" ? signature : otherForm;
      await revealsLater(order, storage, chain, 1n, stored);
      expect([order, saltWrites(storage)]).toEqual([order, [{ key: SALT_KEY, value: stored }]]);
      const [sent, idle] = order === "one first" ? [a, b] : [b, a];
      expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [0n, 2n], ruling: 1n, outcome: "done" }] });
      expect(idle).toMatchObject({ ok: false, error: "nothing-to-send" });
      expect(sends([...one.log, ...two.log]).map((entry) => entry.data)).toEqual([
        castCommitData(DISPUTE, [0n, 2n], sealedWith(stored, DISPUTE, 1n)),
      ]);
    }
  });

  it("keeps the secret a commit stored when recovery on view in another page session asks the salt while the commit's prompt is open; the commit reveals later in this browser (M-CUT, C1, D-20)", async () => {
    const elsewhere = `0x${"c3".repeat(32)}` as Hex;
    const storage = memoryStorage();
    const committing = chainOf(DISPUTE);
    const viewed = chainOf(1700n, {
      period: Period.vote,
      seats: [{ voteID: 1, account: juror, commit: elsewhere }],
    });
    const one = pageSession(storage, committing, signature);
    const two = pageSession(storage, viewed, otherForm);
    const doneOne = commitFrom(one, committing, 0);
    const doneTwo = recoverCommittedVote(two.session, two.wallet, {
      state: await stateIn(viewed),
      rulingOptions: SINGLE,
    });
    await promptsOpen(one.log, two.log);
    const [a, b] = await answerIn("one first", { open: one.open, done: doneOne }, { open: two.open, done: doneTwo });
    expect(a).toMatchObject({ ok: true, groups: [{ voteIDs: [0n, 2n], ruling: 1n, outcome: "done" }] });
    expect(b).toEqual({
      ok: true,
      groups: [{ voteIDs: [1n], commit: elsewhere, reason: "not-recoverable" }],
      warnings: [],
    });
    await revealsLater("recovery on view answered second", storage, committing, 1n, signature);
    expect(saltWrites(storage)).toEqual([{ key: SALT_KEY, value: signature }]);
  });
});

describe("recovery range (D-13, D-05): every ruling 0..numberOfChoices within the bound, whatever the current file offers", () => {
  it("reveals from a fresh browser a committed ruling the current file no longer lists: confirm-again, then castVote", async () => {
    const s = setup({
      period: Period.vote,
      seats: [
        { voteID: 0, account: juror, commit: commitOf(3n) },
        { voteID: 2, account: juror, commit: commitOf(3n) },
      ],
    });
    const { wallet, log } = recordingWallet(juror, {
      sign: async () => signature,
      chainId: async () => 100,
      send: async () => {
        mine(s, [0, 2], { voted: true, choice: 3n });
        return HASH;
      },
    });
    const shrunk = { type: "single-select", titles: ["Yes"] };
    const planned = await okPlan(s, { kind: "committed" }, shrunk);
    expect(planned).toMatchObject({ salt: "sign", checked: false, groups: [] });
    const first = await sendVote(s.session, s.config, wallet, planned);
    expect(first).toMatchObject({
      ok: false,
      error: "confirm-again",
      plan: {
        salt: "stored",
        checked: true,
        groups: [{ voteIDs: [0n, 2n], ruling: 3n, decoded: { kind: "unknown", reason: "not-in-list" } }],
      },
    });
    if (first.ok || first.plan === undefined) throw new Error("no plan");
    expect(await sendVote(s.session, s.config, wallet, first.plan)).toMatchObject({
      ok: true,
      groups: [{ voteIDs: [0n, 2n], ruling: 3n, outcome: "done" }],
    });
    expect(sends(log).map((entry) => entry.data)).toEqual([castVoteData(DISPUTE, [0n, 2n], 3n, BigInt(salt0))]);
  });

  it("recovers on view a set past the current titles of a multiple-select and stores it as 0x + 64 hex (C16)", async () => {
    const s = setup({
      period: Period.vote,
      numberOfChoices: 16n,
      seats: [{ voteID: 0, account: juror, commit: commitOf(9n) }],
    });
    const { wallet } = recordingWallet(juror, { sign: async () => signature });
    const recovered = await recoverCommittedVote(s.session, wallet, {
      state: await stateOf(s),
      rulingOptions: { type: "multiple-select", titles: ["A", "B"] },
    });
    expect(recovered).toMatchObject({
      ok: true,
      stored: 9n,
      groups: [{ voteIDs: [0n], value: { ruling: 9n, shape: "hex", source: "search" } }],
    });
    expect(s.storage.items.get(`@kleros/court/${juror}/${DISPUTE}/vote`)).toBe(`"0x${"9".padStart(64, "0")}"`);
  });

  it("recovers on view under the tamper notice's options (no titles) when numberOfChoices is within the bound", async () => {
    const s = setup({ period: Period.vote, seats: [{ voteID: 0, account: juror, commit: commitOf(3n) }] });
    const { wallet } = recordingWallet(juror, { sign: async () => signature });
    const recovered = await recoverCommittedVote(s.session, wallet, {
      state: await stateOf(s),
      rulingOptions: { type: "single-select", titles: [] },
    });
    expect(recovered).toMatchObject({ ok: true, stored: 3n, groups: [{ value: { ruling: 3n, source: "search" } }] });
  });
});

describe("options not loaded: a single-select with no titles and no reserved answer (a failed Reality lookup, the tamper notice)", () => {
  it("answers no-case-file above the bound for a commit past the rulings tried, never not-recoverable, on view and for the Reveal button, and finds a ruling up to the bound; loaded options then name re-entry for it", async () => {
    // Ruling 65,537 is past the bound and not an answer of either options: only re-entry reaches it.
    const past = 65_537n;
    const s = setup({
      period: Period.vote,
      numberOfChoices: (1n << 256n) - 2n,
      seats: [
        { voteID: 0, account: juror, commit: commitOf(2n) },
        { voteID: 1, account: juror, commit: commitOf(past) },
        { voteID: 2, account: juror, commit: commitOf(2n) },
      ],
    });
    const { wallet, log } = recordingWallet(juror, { sign: async () => signature });
    const state = await stateOf(s);
    const unread = { type: "single-select", titles: [] };
    expect(await recoverCommittedVote(s.session, wallet, { state, rulingOptions: unread, reality: true })).toEqual({
      ok: true,
      groups: [
        { commit: commitOf(2n), voteIDs: [0n, 2n], value: { ruling: 2n, shape: "decimal", source: "search" } },
        { commit: commitOf(past), voteIDs: [1n], reason: "no-case-file" },
      ],
      stored: 2n,
      warnings: [],
    });
    expect(
      await planVote(s.session, { state, answer: { kind: "committed" }, rulingOptions: unread, reality: true }),
    ).toMatchObject({
      ok: true,
      plan: { groups: [{ voteIDs: [0n, 2n], ruling: 2n }], notSent: [{ voteIDs: [1n], reason: "no-case-file" }] },
    });
    const derived = { type: "single-select", titles: ["No", "Yes"] };
    expect(
      await recoverCommittedVote(s.session, wallet, { state, rulingOptions: derived, reality: true }),
    ).toMatchObject({
      ok: true,
      groups: [{ value: { ruling: 2n, source: "stored" } }, { voteIDs: [1n], reason: "re-entry-needed" }],
    });
    expect(log).toHaveLength(1);
  });

  it("answers no-case-file, never not-recoverable, when no ruling 0..numberOfChoices opens the commit", async () => {
    // Ruling 9 is above numberOfChoices (3): no value this search may try opens the commit.
    const s = setup({
      period: Period.vote,
      seats: [
        { voteID: 0, account: juror, commit: commitOf(9n) },
        { voteID: 2, account: juror, commit: commitOf(9n) },
      ],
      stored: { [SALT_KEY]: signature },
    });
    const state = await stateOf(s);
    const unread = { type: "single-select", titles: [] };
    expect(await planVote(s.session, { state, answer: { kind: "committed" }, rulingOptions: unread })).toMatchObject({
      ok: false,
      error: "no-revealable-value",
      notSent: [{ voteIDs: [0n, 2n], reason: "no-case-file" }],
    });
    expect(await planVote(s.session, { state, answer: { kind: "committed" }, rulingOptions: SINGLE })).toMatchObject({
      notSent: [{ reason: "not-recoverable" }],
    });
  });
});

describe("a step before the castVote that throws", () => {
  it("counts as having taken time, and leaves the text not confirmed as saved: the seats are read again and the vote goes out", async () => {
    const s = setup({ period: Period.vote, hiddenVotes: false });
    const told: unknown[] = [];
    const { wallet, log } = recordingWallet(juror, {
      chainId: async () => {
        told.push(voteInFlight(s.session, 100, juror, DISPUTE)?.unsavedText);
        return 100;
      },
      send: async () => {
        mine(s, [2], { voted: true, choice: 1n });
        return HASH;
      },
    });
    const planned = await okPlan(s, { kind: "option", position: 0 });
    let steps = 0;
    const sent = await sendVoteWith(s.session, s.config, wallet, planned, {
      prepare: async () => false,
      beforeCast: async () => {
        if (steps++ === 0) mine(s, [0], { voted: true, choice: 1n });
        throw new Error("step");
      },
    });
    expect(sent).toMatchObject({ ok: true, groups: [{ voteIDs: [2n], outcome: "done" }] });
    expect(sends(log)).toMatchObject([{ data: castVoteData(DISPUTE, [2n], 1n, 0n) }]);
    expect(told).toEqual([undefined, "not-confirmed"]);
  });
});

describe("readVoteReceipt: whether a vote's transaction failed, by one receipt request on the vote's chain", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const request = (chainId: number) => ({ chainId, method: "eth_getTransactionReceipt" });

  it("tells a failed transaction, one that did not fail, and one that is not known, and asks the node each time", async () => {
    const s = setup();
    for (const [answer, expected] of [
      // Not mined yet.
      [null, "unknown"],
      [{ status: "0x0", blockNumber: "0x101" }, "reverted"],
      [{ status: "0x1", blockNumber: "0x101" }, "not-reverted"],
      // Answers that say neither.
      [{ status: "0x2", blockNumber: "0x101" }, "unknown"],
      [{ blockNumber: "0x101" }, "unknown"],
      [{ status: null, blockNumber: null }, "unknown"],
      ["0x0", "unknown"],
      [
        () => {
          throw new Error("node");
        },
        "unknown",
      ],
    ] as const) {
      s.receipts.set(HASH, answer);
      expect(await readVoteReceipt(s.config, 100, HASH)).toBe(expected);
      expect(s.calls.splice(0)).toEqual([request(100)]);
    }
  });

  it("answers for the transaction it is asked about", async () => {
    const s = setup();
    s.receipts.set(HASH, { status: "0x0", blockNumber: "0x101" });
    s.receipts.set(HASH2, { status: "0x1", blockNumber: "0x101" });
    expect(await readVoteReceipt(s.config, 100, HASH)).toBe("reverted");
    expect(s.calls.splice(0)).toEqual([request(100)]);
    expect(await readVoteReceipt(s.config, 100, HASH2)).toBe("not-reverted");
    expect(s.calls).toEqual([request(100)]);
  });

  it("asks the vote's chain only: a receipt on another chain says nothing, and a chain the app does not read is not asked", async () => {
    const { config, calls } = fixtureConfig([], {
      handle: ({ chainId }) => (chainId === 1 ? { status: "0x0", blockNumber: "0x101" } : null),
    });
    expect(await readVoteReceipt(config, 100, HASH)).toBe("unknown");
    expect(calls).toEqual([request(100)]);
    expect(await readVoteReceipt(config, 1, HASH)).toBe("reverted");
    expect(calls).toEqual([request(100), request(1)]);
    expect(await readVoteReceipt(config, 10200, HASH)).toBe("unknown");
    // A chain the config has an RPC for, without a court.
    const more = { ...config, rpcUrls: { ...config.rpcUrls, 137: "https://rpc.invalid/137" } };
    expect(await readVoteReceipt(more, 137 as CourtChainId, HASH)).toBe("unknown");
    expect(calls).toHaveLength(2);
  });

  it("sends a request that failed once: asking again is the caller's", async () => {
    for (const answer of [
      () => new Response("", { status: 500 }),
      () => new Response("", { status: 429 }),
      () => {
        throw new TypeError("Failed to fetch");
      },
    ]) {
      const asked = vi.fn(async () => answer());
      vi.stubGlobal("fetch", asked);
      const config: CourtConfig = { rpcUrls: { 100: "https://rpc.invalid/100" }, contracts: addresses };
      expect(await readVoteReceipt(config, 100, HASH)).toBe("unknown");
      expect(asked).toHaveBeenCalledTimes(1);
    }
  });
});

describe("errors as values: every export, for objects whose fields cannot be read", () => {
  const unreadable = () =>
    new Proxy(
      {},
      {
        get() {
          throw new Error("unreadable");
        },
      },
    ) as never;

  it("returns a value and never throws", async () => {
    const s = setup();
    const { wallet } = recordingWallet(juror, { sign: async () => signature, chainId: async () => 100 });
    const state = await stateOf(s);
    const planned = await okPlan(s, { kind: "option", position: 0 });
    const x = unreadable;
    expect(createVoteSession(x()).timing).toEqual({
      walletTimeoutMs: 300_000,
      confirmTimeoutMs: 600_000,
      pollIntervalMs: 4_000,
    });
    expect(await planVote(x(), { state, answer: { kind: "refuse" } })).toEqual({ ok: false, error: "invalid-request" });
    expect(await planVote(s.session, x())).toEqual({ ok: false, error: "invalid-request" });
    expect(await planVote(s.session, { state: x(), answer: { kind: "refuse" } })).toMatchObject({ ok: false });
    expect(await planVote(s.session, { state, answer: x() })).toEqual({ ok: false, error: "invalid-request" });
    expect(await sendVote(x(), s.config, wallet, planned)).toMatchObject({ ok: false });
    expect(await sendVote(s.session, x(), wallet, planned)).toMatchObject({ ok: false });
    expect(await sendVote(s.session, s.config, x(), planned)).toMatchObject({ ok: false, error: "wrong-account" });
    expect(await sendVote(s.session, s.config, wallet, x())).toMatchObject({ ok: false });
    expect(await obtainSaltSecret(x(), wallet)).toMatchObject({ ok: false });
    expect(await obtainSaltSecret(s.session, x())).toEqual({ ok: false, error: "invalid-wallet" });
    expect(await recoverCommittedVote(x(), wallet, { state })).toMatchObject({ ok: false });
    expect(await recoverCommittedVote(s.session, x(), { state })).toMatchObject({ ok: false });
    expect(await recoverCommittedVote(s.session, wallet, x())).toMatchObject({ ok: false });
    expect(voteInFlight(x(), 100, juror, DISPUTE)).toBeUndefined();
    expect(await readVoteReceipt(x(), 100, HASH)).toBe("unknown");
    expect(await readVoteState(x(), 100, DISPUTE, juror)).toMatchObject({ ok: false, error: "not-configured" });
    expect(voteStatus(x())).toMatchObject({ drawn: false, action: null, sendList: [] });
    expect(voteStateChanges(x(), state)).toMatchObject({ any: true });
    expect(await isContractWallet(x(), 100, juror)).toBe(false);
    expect(showSameBrowserLine(x())).toBe(false);
    expect(commitHash(x(), x())).toEqual({ ok: false, error: "invalid-number" });
    expect(voteSalt(x(), x(), x())).toEqual({ ok: false, error: "invalid-secret" });
    expect(readStoredVote(x(), juror, DISPUTE)).toBeUndefined();
    expect(readCommitRecord(x(), 100, juror, DISPUTE, 0n)).toBeUndefined();
    expect(writeCommitRecord(x(), 100, juror, DISPUTE, 0n, x())).toBeUndefined();
    expect(committedCaseFile(x(), x())).toEqual({ source: "current" });
    expect(s.session.inFlight.size).toBe(0);
  });
});
