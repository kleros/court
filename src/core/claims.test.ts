// @vitest-environment node
import { getAddress, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import bundled from "../assets/snapshots.json" with { type: "json" };
import { planClaim } from "./claim-send.ts";
import {
  CLAIM_CACHE_LIMIT,
  CLAIM_FETCH_CONCURRENCY,
  CLAIM_FETCH_TIMEOUT_MS,
  CLAIM_MINIMUM,
  CLAIM_READ_WEEKS,
  CLAIM_CACHE_KEY,
  createClaimSession,
  readClaims,
  showClaimButton,
  snapshotManifest,
  type ClaimReadResult,
  type ClaimSessionOptions,
  type ClaimStorage,
  type ClaimView,
  type ClaimWeek,
} from "./claims.ts";
import {
  claimsSetup,
  TEST_GATEWAY,
  ZERO_ROOT,
  type ClaimChainSpec,
  type FileAnswer,
} from "./testing/claims-fixture.ts";
import { claimsOracle } from "./testing/claims-oracle.ts";
import { memoryStorage } from "./testing/http-fixture.ts";

const FILES = claimsOracle.files as unknown as Record<string, FileAnswer>;
const ALICE = claimsOracle.accounts.alice as Hex;
const BOB = claimsOracle.accounts.bob as Hex;
const PORTED = claimsOracle.ported;
const E18 = 10n ** 18n;

interface TreeFile {
  merkleTree: { root: Hex; claims: Record<string, { value: { hex: string }; proof: Hex[]; node?: Hex }> };
}
const tree = (entry: string) => FILES[entry] as TreeFile;
const rootOf = (entry: string) => tree(entry).merkleTree.root;
const entryOf = (entry: string, account: string) => tree(entry).merkleTree.claims[account];
const valueOf = (entry: string, account: string) => BigInt(entryOf(entry, account)?.value.hex ?? "0x0");

/** A chain whose roots are the files' own, and `flags` per account (default: nothing claimed). */
const chainFor = (
  chainId: 1 | 100,
  entries: readonly string[],
  status: Record<string, boolean[]> = { [ALICE]: [] },
): ClaimChainSpec => ({
  chainId,
  roots: entries.map((entry) => (FILES[entry] as Partial<TreeFile> | undefined)?.merkleTree?.root ?? ZERO_ROOT),
  status,
});

function setup(
  chainId: 1 | 100,
  entries: readonly string[],
  options: {
    files?: Record<string, FileAnswer>;
    status?: Record<string, boolean[]>;
    roots?: Hex[];
    session?: ClaimSessionOptions;
    otherChain?: ClaimChainSpec;
  } = {},
) {
  const spec = chainFor(chainId, entries, options.status);
  if (options.roots !== undefined) spec.roots = options.roots;
  const t = claimsSetup(options.otherChain ? [spec, options.otherChain] : [spec], options.files ?? FILES);
  const session = createClaimSession({
    fetch: t.served.fetch,
    manifest: { [chainId]: [...entries] },
    ...options.session,
  });
  return { ...t, spec, session };
}

async function view(result: Promise<ClaimReadResult> | ClaimReadResult): Promise<ClaimView> {
  const read = await result;
  if (!read.ok) throw new Error(`read failed: ${read.error}`);
  return read.view;
}

const states = (v: ClaimView) => v.weeks.map(({ state }) => state);
const ethCalls = (calls: ReturnType<typeof setup>["calls"]) => calls.filter((call) => call.method === "eth_call");

/** The claim storage prefix: every key the claim cache uses starts with it. */
const PREFIX = "@@kleros/court/reward-claims/v1/";

/** `count` accounts with letters and digits, none a part of another (0x0101..01, 0x0202..02, ...). */
const accountsFor = (count: number) =>
  Array.from({ length: count }, (_, i) => getAddress(`0x${(i + 1).toString(16).padStart(2, "0").repeat(20)}`));

/** The accounts of `accounts` whose record is anywhere under the claim prefix (in a key or a value). */
const recordsIn = (items: ReadonlyMap<string, string>, accounts: readonly string[]) =>
  accounts.filter((account) =>
    [...items].some(([key, value]) => key.startsWith(PREFIX) && (key.includes(account) || value.includes(account))),
  );

/** Removes every claimStatus answer, so the status and roots read fails; returns them. */
const failStatus = (answers: ReturnType<typeof setup>["answers"]) => {
  const status = answers.filter(({ data }) => data.startsWith("0x47fb23c1"));
  for (const answer of status) answers.splice(answers.indexOf(answer), 1);
  return status;
};

interface StoredText {
  v: number;
  c: number;
  a: string;
  w: Record<string, { r?: string; v?: string; p?: string[] }>;
}
type Items = { readonly items: Map<string, string> };
/** The stored list of claim records, most recently used first. */
const storedList = (storage: Items) => JSON.parse(storage.items.get(CLAIM_CACHE_KEY) ?? "[]") as StoredText[];
/** A chain and account's stored record. */
const storedRecord = (storage: Items, chainId: number, account: string) =>
  storedList(storage).find(({ c, a }) => c === chainId && a === account);
/** Changes a chain and account's stored record in place. */
const editRecord = (storage: Items, chainId: number, account: string, edit: (record: StoredText) => void) => {
  const list = storedList(storage);
  const record = list.find(({ c, a }) => c === chainId && a === account);
  if (record === undefined) throw new Error("no stored record");
  edit(record);
  storage.items.set(CLAIM_CACHE_KEY, JSON.stringify(list));
};
/** JSON text of `depth` nested lists, or of `depth` nested objects. */
const nestedLists = (depth: number) => "[".repeat(depth) + "]".repeat(depth);
const nestedObjects = (depth: number) => '{"a":'.repeat(depth) + "1" + "}".repeat(depth);
/** A storage holding `text` under the claim key (none: no key) that counts the writes reaching it (setItem and
 * removeItem). */
const countingStorage = (text?: string) => {
  const items = new Map<string, string>(text === undefined ? [] : [[CLAIM_CACHE_KEY, text]]);
  const storage = {
    items,
    writes: 0,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.writes++;
      items.set(key, value);
    },
    removeItem: (key: string) => {
      storage.writes++;
      items.delete(key);
    },
  };
  return storage;
};

describe("snapshotManifest", () => {
  it("lists each chain's entries of the bundled manifest in order, the index being the week", () => {
    const mainnet = snapshotManifest(1);
    const gnosis = snapshotManifest(100);
    if (!mainnet.ok || !gnosis.ok) throw new Error("bundled manifest refused");
    expect(mainnet.entries.map(({ entry }) => entry)).toEqual(bundled["1"]);
    expect(gnosis.entries.map(({ entry }) => entry)).toEqual(bundled["100"]);
    expect(mainnet.entries.map(({ week }) => week)).toEqual(bundled["1"].map((_, index) => index));
  });

  it("refuses a list that breaks scripts/emit-snapshots.js's rules, and any chain but 1 and 100", () => {
    const good = "QmA/snapshot-2025-01.json";
    expect(snapshotManifest(1, { 1: [good] }).ok).toBe(true);
    for (const manifest of [
      { 1: ["QmA/snapshot-2025-01.txt"] },
      { 1: ["Qm-A/snapshot-2025-01.json"] },
      { 1: ["QmA/xdai-snapshot-2025-01.json"] },
      { 1: ["QmA/sub/snapshot-2025-01.json"] },
      { 1: [good, 7] },
      { 1: good },
      { 1: [good], 10200: [good] },
      [good],
      null,
    ])
      expect(snapshotManifest(1, manifest)).toEqual({ ok: false, error: "invalid-manifest" });
    expect(snapshotManifest(100, { 100: ["QmA/snapshot-2025-01.json"] })).toEqual({
      ok: false,
      error: "invalid-manifest",
    });
    expect(snapshotManifest(100, { 100: ["QmA/xdai-snapshot-2025-01.json"] }).ok).toBe(true);
    expect(snapshotManifest(11155111)).toEqual({ ok: false, error: "unsupported-chain" });
    expect(snapshotManifest(10200)).toEqual({ ok: false, error: "unsupported-chain" });
  });

  it("accepts an empty list: no week", () => {
    expect(snapshotManifest(1, { 1: [] })).toEqual({ ok: true, chainId: 1, entries: [] });
  });
});

// The snapshot-load cases of claim-snapshots.test.js, on our read. Named differences: the files are real trees with
// roots and proofs (each entry is checked against the on-chain root, C2); a week whose file failed is `unchecked`
// (never 0 or absent, C9); stored weeks are checked again against the fresh roots (C7); a stored value that does not
// parse is removed.
describe("snapshot load (ported cases)", () => {
  const entries = [PORTED.A, PORTED.B, PORTED.C];

  it("keeps one week per manifest entry, in manifest order (the index is the week)", async () => {
    const t = setup(100, entries);
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(v.weeks.map(({ week, entry }) => [week, entry])).toEqual(entries.map((entry, week) => [week, entry]));
    expect(states(v)).toEqual(["unclaimed", "absent", "unclaimed"]);
    expect(v.weeks[0]?.amount).toBe(0x0de0b6b3a7640000n);
    expect(v.weeks[2]?.amount).toBe(0x1bc16d674ec80000n);
    expect(v.weeks[0]?.proof).toEqual(entryOf(PORTED.A, ALICE)?.proof);
  });

  it("serves every week from storage in a later session with no file request (only the chain read)", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    const before = await view(readClaims(first.session, first.config, 100, ALICE));
    expect(first.served.requests).toHaveLength(3);

    const second = setup(100, entries, { session: { storage } });
    const after = await view(readClaims(second.session, second.config, 100, ALICE));
    expect(second.served.requests).toHaveLength(0);
    expect(after).toEqual(before);
    expect(ethCalls(second.calls).length).toBeGreaterThan(0);
  });

  it("requests no file on a second read in the same session, even without storage (C10)", async () => {
    const t = setup(100, entries);
    const first = await view(readClaims(t.session, t.config, 100, ALICE));
    const second = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(t.served.requests).toHaveLength(3);
    expect(second).toEqual(first);
  });

  it("fetches only the weeks missing from storage (a new month appended)", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    await view(readClaims(first.session, first.config, 100, ALICE));

    const longer = [...entries, PORTED.D];
    const second = setup(100, longer, { session: { storage } });
    const v = await view(readClaims(second.session, second.config, 100, ALICE));
    expect(second.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.D}`]);
    expect(states(v)).toEqual(["unclaimed", "absent", "unclaimed", "unclaimed"]);
    expect(v.weeks[3]?.amount).toBe(0x0de0b6b3a7640000n);
  });

  it("leaves a week whose file failed unchecked, stores nothing for it, and fetches it again on the next read", async () => {
    const storage = memoryStorage();
    const files = { ...FILES, [PORTED.B]: "network error" };
    const first = setup(100, entries, { files, session: { storage } });
    const v = await view(readClaims(first.session, first.config, 100, ALICE));
    expect(states(v)).toEqual(["unclaimed", "unchecked", "unclaimed"]);
    expect(v.weeks[1]?.reason).toBe("unavailable");
    expect(v.weeks[1]?.amount).toBeUndefined();
    expect(v.incomplete).toBe(true);
    expect(v.totalRewarded).toBe(3n * E18);

    const retry = setup(100, entries, { session: { storage } });
    const again = await view(readClaims(retry.session, retry.config, 100, ALICE));
    expect(retry.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.B}`]);
    expect(states(again)).toEqual(["unclaimed", "absent", "unclaimed"]);
    expect(again.incomplete).toBe(false);
  });

  it("fetches a failed week again on the next read of the same session", async () => {
    const files: Record<string, FileAnswer> = { ...FILES, [PORTED.B]: "network error" };
    const t = setup(100, entries, { files });
    expect(states(await view(readClaims(t.session, t.config, 100, ALICE)))).toEqual([
      "unclaimed",
      "unchecked",
      "unclaimed",
    ]);
    files[PORTED.B] = FILES[PORTED.B];
    expect(states(await view(readClaims(t.session, t.config, 100, ALICE)))).toEqual([
      "unclaimed",
      "absent",
      "unclaimed",
    ]);
    expect(t.served.count(PORTED.B)).toBe(2);
    expect(t.served.count(PORTED.A)).toBe(1);
  });

  it("treats an answer that is not a snapshot file as unchecked for that week only", async () => {
    const t = setup(100, entries, { files: { ...FILES, [PORTED.B]: { notATree: true } } });
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(states(v)).toEqual(["unclaimed", "unchecked", "unclaimed"]);
    expect(v.weeks[1]?.reason).toBe("invalid-file");
  });

  it("abandons a file that never answers after the time limit, leaves it unchecked, and fetches it again next read", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, {
      files: { ...FILES, [PORTED.B]: "hang" },
      session: { storage, timeoutMs: 25 },
    });
    const v = await view(readClaims(first.session, first.config, 100, ALICE));
    expect(states(v)).toEqual(["unclaimed", "unchecked", "unclaimed"]);
    expect(v.weeks[1]?.reason).toBe("unavailable");
    expect(first.served.signals[1]?.aborted).toBe(true);

    const retry = setup(100, entries, { session: { storage } });
    const again = await view(readClaims(retry.session, retry.config, 100, ALICE));
    expect(retry.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.B}`]);
    expect(states(again)).toEqual(["unclaimed", "absent", "unclaimed"]);
  });

  it("reads no file, no chain and stores nothing for an empty manifest list", async () => {
    const storage = memoryStorage();
    const t = setup(100, [], { session: { storage } });
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(v.weeks).toEqual([]);
    expect([v.totalRewarded, v.unclaimed, v.hasEntries, v.incomplete, v.canClaim]).toEqual([
      0n,
      0n,
      false,
      false,
      false,
    ]);
    expect(t.served.requests).toEqual([]);
    expect(t.calls).toEqual([]);
    expect(storage.items.size).toBe(0);
  });

  it("never has more than `concurrency` files in flight, and never more than 6", async () => {
    const many = Array.from({ length: 20 }, (_, i) => `QmMany${i}/xdai-snapshot-2025-01.json`);
    const files = Object.fromEntries(many.map((entry) => [entry, FILES[PORTED.B]]));
    const roots = many.map(() => rootOf(PORTED.B));
    const four = setup(100, many, { files, roots, session: { concurrency: 4 } });
    await view(readClaims(four.session, four.config, 100, ALICE));
    expect(four.served.requests).toHaveLength(20);
    expect(four.served.maxActive()).toBeLessThanOrEqual(4);

    const fifty = setup(100, many, { files, roots, session: { concurrency: 50 } });
    expect(fifty.session.concurrency).toBe(CLAIM_FETCH_CONCURRENCY);
    await view(readClaims(fifty.session, fifty.config, 100, ALICE));
    expect(fifty.served.maxActive()).toBeLessThanOrEqual(6);
  });

  it("keeps separate records per account and per chain", async () => {
    const storage = memoryStorage();
    const ethereum = [claimsOracle.portedEthereum.A, claimsOracle.portedEthereum.B, claimsOracle.portedEthereum.C];
    const status = { [ALICE]: [], [BOB]: [] };
    const make = () =>
      setup(100, entries, {
        status,
        otherChain: chainFor(1, ethereum, status),
        session: { storage, manifest: { 1: ethereum, 100: entries } },
      });
    const first = make();
    await view(readClaims(first.session, first.config, 100, ALICE));

    const otherAccount = make();
    const bob = await view(readClaims(otherAccount.session, otherAccount.config, 100, BOB));
    expect(otherAccount.served.requests).toHaveLength(3);
    expect(states(bob)).toEqual(["unclaimed", "unclaimed", "absent"]);

    const otherChain = make();
    const mainnet = await view(readClaims(otherChain.session, otherChain.config, 1, ALICE));
    expect(otherChain.served.requests).toHaveLength(3);
    expect(states(mainnet)).toEqual(["unclaimed", "absent", "unclaimed"]);
    expect([...storage.items.keys()]).toEqual([CLAIM_CACHE_KEY]);
    expect(storedList(storage).map(({ c, a }) => [c, a])).toEqual([
      [1, ALICE],
      [100, getAddress(BOB)],
      [100, ALICE],
    ]);
  });

  it("reads every week again when the stored list or its record does not parse, and replaces it", async () => {
    for (const text of [
      '"not-a-list"',
      "{",
      JSON.stringify({ v: 1, c: 100, a: ALICE, w: {} }),
      JSON.stringify([{ v: 2, c: 100, a: ALICE, w: {} }]),
      JSON.stringify([{ v: 1, c: 100, a: ALICE.toLowerCase(), w: {} }]),
      JSON.stringify([{ v: 1, c: "100", a: ALICE, w: {} }]),
      JSON.stringify([{ v: 1, c: 100, a: ALICE, w: [] }]),
      JSON.stringify([null]),
    ]) {
      const storage = memoryStorage({ [CLAIM_CACHE_KEY]: text });
      const t = setup(100, entries, { session: { storage } });
      const v = await view(readClaims(t.session, t.config, 100, ALICE));
      expect(t.served.requests).toHaveLength(3);
      expect(v.weeks[0]?.amount).toBe(0x0de0b6b3a7640000n);
      expect(storedList(storage).map(({ v: version, c, a }) => [version, c, a])).toEqual([[1, 100, ALICE]]);
    }
  });

  it("leaves a stored list or record that does not parse as it was when the chain read fails, and replaces it at the next read with roots", async () => {
    const bob = { v: 1, c: 100, a: getAddress(BOB), w: {} };
    const clean = memoryStorage();
    const cold = setup(100, entries, { session: { storage: clean } });
    await view(readClaims(cold.session, cold.config, 100, ALICE));
    const alice = storedRecord(clean, 100, ALICE);
    for (const [text, left] of [
      ["{", []],
      [JSON.stringify([{ v: 2, c: 100, a: ALICE, w: {} }, bob]), [bob]],
    ] as const) {
      const storage = memoryStorage({ [CLAIM_CACHE_KEY]: text });
      const t = setup(100, entries, { session: { storage } });
      const status = failStatus(t.answers);
      expect(await readClaims(t.session, t.config, 100, ALICE)).toMatchObject({ ok: false, error: "read-failed" });
      expect(storage.items.get(CLAIM_CACHE_KEY)).toBe(text);
      t.answers.push(...status);
      await view(readClaims(t.session, t.config, 100, ALICE));
      expect(storage.items.get(CLAIM_CACHE_KEY)).toBe(JSON.stringify([alice, ...left]));
    }
  });

  it("is incomplete only when a week is unchecked", async () => {
    const good = setup(100, entries);
    expect((await view(readClaims(good.session, good.config, 100, ALICE))).incomplete).toBe(false);
    const failed = setup(100, entries, { files: { ...FILES, [PORTED.C]: { status: 500 } } });
    expect((await view(readClaims(failed.session, failed.config, 100, ALICE))).incomplete).toBe(true);
  });

  it("works when storage throws on every call, reading the files again in each session", async () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    for (let round = 0; round < 2; round++) {
      const t = setup(100, entries, { session: { storage: broken } });
      expect(states(await view(readClaims(t.session, t.config, 100, ALICE)))).toEqual([
        "unclaimed",
        "absent",
        "unclaimed",
      ]);
      expect(t.served.requests).toHaveLength(3);
    }
  });
});

describe("per-week states (C2, C9)", () => {
  const scenario = claimsOracle.scenarios.find(({ name }) => name === "entries");
  if (scenario === undefined || !("cases" in scenario)) throw new Error("no entries scenario");
  const expected: Record<string, [ClaimWeek["state"], ClaimWeek["reason"]?]> = {
    "valid entry": ["unclaimed"],
    "proof from another tree": ["unclaimable", "proof-invalid"],
    "node not the leaf": ["unclaimable", "invalid-entry"],
    "value zero in the tree": ["unclaimable", "invalid-entry"],
    "file root not the on-chain root": ["unclaimable", "root-mismatch"],
    "on-chain root zero": ["unclaimable", "unseeded"],
    "entry without value": ["unclaimable", "invalid-entry"],
    "entry without proof": ["unclaimable", "invalid-entry"],
    "value raised, proof kept": ["unclaimable", "invalid-entry"],
    "value raised, proof kept, no node": ["unclaimable", "proof-invalid"],
    "no entry, file root not the on-chain root": ["unchecked", "root-mismatch"],
    "not a snapshot file": ["unchecked", "invalid-file"],
    "claims is an array": ["unchecked", "invalid-file"],
    "entry under the lowercase account only": ["absent"],
    "proof elements not 32 bytes": ["unclaimable", "invalid-entry"],
    "value over 256 bits": ["unclaimable", "invalid-entry"],
    "claimed week whose proof fails": ["unclaimable", "proof-invalid"],
    "no entry, on-chain root zero": ["absent"],
    "file without a root": ["unchecked", "invalid-file"],
    "entry without node": ["unclaimed"],
  };
  const entries: string[] = [...scenario.entries];
  const run = async (storage = memoryStorage()) => {
    const t = setup(1, entries, {
      roots: [...scenario.roots] as Hex[],
      status: { [ALICE]: [...scenario.status] },
      session: { storage },
    });
    return { t, v: await view(readClaims(t.session, t.config, 1, ALICE)), storage };
  };

  it("gives each file and on-chain root its state and reason", async () => {
    const { v } = await run();
    expect(Object.keys(expected).sort()).toEqual([...scenario.cases].sort());
    scenario.cases.forEach((name, week) => {
      const [state, reason] = expected[name] ?? [];
      expect([name, v.weeks[week]?.state, v.weeks[week]?.reason]).toEqual([name, state, reason]);
    });
  });

  it("is claimed or unclaimed only when the proof reaches the on-chain root and the file root is that root", async () => {
    const { v } = await run();
    v.weeks.forEach((week, index) => {
      const verdict = scenario.verdicts[index] as { proofReachesChainRoot?: boolean; fileRootIsChainRoot: boolean };
      if (week.state === "claimed" || week.state === "unclaimed")
        expect([scenario.cases[index], verdict.proofReachesChainRoot, verdict.fileRootIsChainRoot]).toEqual([
          scenario.cases[index],
          true,
          true,
        ]);
    });
  });

  it("gives an unclaimable week an amount only when its on-chain root is zero, and counts it in Total Rewarded only", async () => {
    const { v } = await run();
    const at = (name: string) => v.weeks[scenario.cases.indexOf(name as (typeof scenario.cases)[number])];
    expect(at("on-chain root zero")?.amount).toBe(2n * E18);
    expect(at("value raised, proof kept")?.amount).toBeUndefined();
    expect(at("value raised, proof kept, no node")?.amount).toBeUndefined();
    expect(at("file root not the on-chain root")?.amount).toBeUndefined();
    expect(at("entry without value")?.amount).toBeUndefined();
    expect(at("claimed week whose proof fails")?.claimed).toBe(true);
    for (const week of v.weeks)
      if (week.state === "unclaimable" && week.reason !== "unseeded")
        expect([scenario.cases[week.week], week.amount]).toEqual([scenario.cases[week.week], undefined]);
    // Weeks with an amount: the two unclaimed (2 PNK each) and the one whose on-chain root is zero (2 PNK).
    expect(v.totalRewarded).toBe(6n * E18);
    expect(v.unclaimed).toBe(4n * E18);
    expect(v.hasEntries).toBe(true);
    expect(v.incomplete).toBe(true);
  });

  it("gives a week whose value does not reach the on-chain root no amount, and counts it in no total", async () => {
    const file = tree(PORTED.A);
    const raised = (value: bigint): FileAnswer => ({
      ...file,
      merkleTree: {
        ...file.merkleTree,
        claims: {
          ...file.merkleTree.claims,
          [ALICE]: { value: { hex: `0x${value.toString(16)}` }, proof: entryOf(PORTED.A, ALICE)?.proof ?? [] },
        },
      },
    });
    const totals = async (answer: FileAnswer) => {
      const t = setup(100, [PORTED.A, PORTED.C], {
        files: { ...FILES, [PORTED.A]: answer },
        roots: [rootOf(PORTED.A), rootOf(PORTED.C)],
      });
      const v = await view(readClaims(t.session, t.config, 100, ALICE));
      return { states: v.weeks.map(({ state, reason }) => [state, reason]), total: v.totalRewarded, v };
    };
    const honest = await totals(FILES[PORTED.A]);
    const inflated = await totals(raised(10n ** 30n));
    expect(honest.states).toEqual([
      ["unclaimed", undefined],
      ["unclaimed", undefined],
    ]);
    expect(inflated.states).toEqual([
      ["unclaimable", "proof-invalid"],
      ["unclaimed", undefined],
    ]);
    expect(honest.total).toBe(valueOf(PORTED.A, ALICE) + valueOf(PORTED.C, ALICE));
    expect(inflated.total).toBe(valueOf(PORTED.C, ALICE));
    expect([inflated.v.unclaimed, inflated.v.weeks[0]?.amount]).toEqual([valueOf(PORTED.C, ALICE), undefined]);
  });

  it("stores only weeks that passed the pre-check, and absent weeks whose file root is the on-chain root", async () => {
    const { storage } = await run();
    const stored = Object.keys(storedRecord(storage, 1, ALICE)?.w ?? {}).map(
      (entry) => scenario.cases[entries.indexOf(entry)],
    );
    expect(stored.sort()).toEqual(["entry under the lowercase account only", "entry without node", "valid entry"]);
  });

  it("gives the same states from storage in a later session, with only the failed weeks fetched again", async () => {
    const storage = memoryStorage();
    const first = await run(storage);
    const second = await run(storage);
    expect(second.v).toEqual(first.v);
    expect(second.t.served.requests).toHaveLength(entries.length - 3);
  });

  it('reads an entry of null, false or "" as absent and an entry of 0 as unchecked: no button, no month named', async () => {
    const file = tree(PORTED.A);
    const values: unknown[] = [null, false, "", 0];
    const names = values.map((_, i) => `QmEntryValue${i}/xdai-snapshot-2026-0${i + 1}.json`);
    const files: Record<string, FileAnswer> = { ...FILES };
    names.forEach((name, i) => {
      files[name] = {
        ...file,
        merkleTree: { ...file.merkleTree, claims: { ...file.merkleTree.claims, [ALICE]: values[i] } },
      };
    });
    const roots = names.map(() => rootOf(PORTED.A));
    const storage = memoryStorage();
    const only = setup(100, names, { files, roots, session: { storage } });
    const result = await readClaims(only.session, only.config, 100, ALICE);
    const v = await view(result);
    expect(v.weeks.map(({ state, reason }) => [state, reason])).toEqual([
      ["absent", undefined],
      ["absent", undefined],
      ["absent", undefined],
      ["unchecked", "invalid-file"],
    ]);
    expect([v.hasEntries, v.incomplete, v.totalRewarded, showClaimButton(result)]).toEqual([false, true, 0n, false]);
    const again = setup(100, names, { files, roots, session: { storage } });
    await view(readClaims(again.session, again.config, 100, ALICE));
    expect(again.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${names[3]}`]);

    const beside = setup(100, [...names, PORTED.C], { files, roots: [...roots, rootOf(PORTED.C)] });
    const plan = planClaim(await view(readClaims(beside.session, beside.config, 100, ALICE)));
    expect(plan.ok && plan.plan.unclaimable).toEqual([]);

    const failed = setup(100, names, { files, roots });
    for (let i = failed.answers.length - 1; i >= 0; i--)
      if (failed.answers[i]?.data.startsWith("0x47fb23c1")) failed.answers.splice(i, 1);
    const read = await readClaims(failed.session, failed.config, 100, ALICE);
    expect(read).toEqual({ ok: false, error: "read-failed", chainId: 100, account: ALICE, hasEntries: false });
    expect(showClaimButton(read)).toBe(false);
  });
});

describe("status and roots read (C6, C2)", () => {
  const many = Array.from({ length: 40 }, (_, i) => `QmWeek${i}/snapshot-2020-01.json`);
  const files = Object.fromEntries(
    many.map((entry, i) => [entry, FILES[i % 3 === 0 ? PORTED.A : PORTED.B] ?? null]),
  ) as Record<string, FileAnswer>;
  const roots = many.map((_, i) => rootOf(i % 3 === 0 ? PORTED.A : PORTED.B));

  it("reads claimStatus and merkleRoots in ranges of at most CLAIM_READ_WEEKS weeks, both ends inclusive, at one block", async () => {
    const t = setup(1, many, { files, roots });
    await view(readClaims(t.session, t.config, 1, ALICE));
    expect(t.calls.filter(({ method }) => method === "eth_blockNumber")).toHaveLength(1);
    const reads = ethCalls(t.calls);
    expect(new Set(reads.map(({ block }) => block))).toEqual(new Set(["0x100"]));
    const ranges = (selector: string, from: number) =>
      reads
        .filter(({ data }) => data?.startsWith(selector))
        .map(({ data }) => [
          Number(BigInt(`0x${data?.slice(from, from + 64)}`)),
          Number(BigInt(`0x${data?.slice(from + 64, from + 128)}`)),
        ])
        .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
    expect(CLAIM_READ_WEEKS).toBe(16);
    // claimStatus(address,uint256,uint256) 0x47fb23c1; merkleRoots(uint256,uint256) 0x39436b00 (MerkleRedeem.sol).
    expect(ranges("0x47fb23c1", 74)).toEqual([
      [0, 15],
      [16, 31],
      [32, 39],
    ]);
    expect(ranges("0x39436b00", 10)).toEqual([
      [0, 15],
      [16, 31],
      [32, 39],
    ]);
  });

  it("fails the whole read when one range fails: no week, no total, the button still follows the files", async () => {
    const t = setup(1, many, { files, roots });
    const missing = t.answers.findIndex(
      ({ data }) =>
        data.startsWith("0x47fb23c1") &&
        data.endsWith(`${(16).toString(16).padStart(64, "0")}${(31).toString(16).padStart(64, "0")}`),
    );
    t.answers.splice(missing, 1);
    const read = await readClaims(t.session, t.config, 1, ALICE);
    expect(read).toEqual({ ok: false, error: "read-failed", chainId: 1, account: ALICE, hasEntries: true });
    expect(showClaimButton(read)).toBe(true);
  });

  it("fails the whole read when a range answers with fewer items than it spans", async () => {
    const t = setup(1, many, { files, roots });
    const at = t.answers.findIndex(
      ({ data }) =>
        data.startsWith("0x39436b00") &&
        data.endsWith(`${(32).toString(16).padStart(64, "0")}${(39).toString(16).padStart(64, "0")}`),
    );
    const answer = t.answers[at];
    if (answer === undefined) throw new Error("no answer");
    t.answers[at] = {
      ...answer,
      result: `0x${(0x20).toString(16).padStart(64, "0")}${(1).toString(16).padStart(64, "0")}${roots[32]?.slice(2)}`,
    };
    expect((await readClaims(t.session, t.config, 1, ALICE)).ok).toBe(false);
  });

  it("stores nothing when the read fails; the next read checks the files it read against the fresh roots and requests none of them", async () => {
    const entries = [PORTED.A, PORTED.B, PORTED.C];
    const storage = memoryStorage();
    const t = setup(100, entries, { session: { storage } });
    const status = failStatus(t.answers);
    const read = await readClaims(t.session, t.config, 100, ALICE);
    expect(read).toMatchObject({ ok: false, error: "read-failed", hasEntries: true });
    expect(storage.items.size).toBe(0);
    t.answers.push(...status);
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(t.served.requests).toHaveLength(3);
    const cold = setup(100, entries);
    expect(v).toEqual(await view(readClaims(cold.session, cold.config, 100, ALICE)));
    expect(recordsIn(storage.items, [ALICE])).toEqual([ALICE]);
  });

  it("drops a file read during a failed read whose root is not the fresh on-chain root, and fetches it again", async () => {
    const entries = [PORTED.A, PORTED.B, PORTED.C];
    const t = setup(100, entries);
    failStatus(t.answers);
    expect(await readClaims(t.session, t.config, 100, ALICE)).toMatchObject({ ok: false, error: "read-failed" });
    const other = rootOf(PORTED.D);
    const roots = [rootOf(PORTED.A), other, other];
    const spec = t.specs[0];
    if (spec === undefined) throw new Error("no chain");
    spec.roots = roots;
    t.refresh();
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(t.served.requests.slice(3).sort()).toEqual(
      [`${TEST_GATEWAY}/ipfs/${PORTED.B}`, `${TEST_GATEWAY}/ipfs/${PORTED.C}`].sort(),
    );
    const cold = setup(100, entries, { roots });
    expect(v).toEqual(await view(readClaims(cold.session, cold.config, 100, ALICE)));
    expect(v.weeks.map(({ state, reason }) => [state, reason])).toEqual([
      ["unclaimed", undefined],
      ["unchecked", "root-mismatch"],
      ["unclaimable", "root-mismatch"],
    ]);
  });

  it("never stores a file read during a failed read, and asks for it again only once a read with roots rejects it", async () => {
    const storage = memoryStorage();
    const first = setup(100, [PORTED.A, PORTED.B, PORTED.C], { session: { storage } });
    await view(readClaims(first.session, first.config, 100, ALICE));
    const before = new Map(storage.items);

    const longer = [PORTED.A, PORTED.B, PORTED.C, PORTED.D];
    const t = setup(100, longer, { session: { storage } });
    failStatus(t.answers);
    for (let round = 0; round < 2; round++)
      expect(await readClaims(t.session, t.config, 100, ALICE)).toEqual({
        ok: false,
        error: "read-failed",
        chainId: 100,
        account: ALICE,
        hasEntries: true,
      });
    expect(t.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.D}`]);
    expect(storage.items).toEqual(before);

    const spec = t.specs[0];
    if (spec === undefined) throw new Error("no chain");
    spec.roots = [...longer.slice(0, 3).map(rootOf), rootOf(PORTED.A)];
    t.refresh();
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(t.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.D}`, `${TEST_GATEWAY}/ipfs/${PORTED.D}`]);
    expect([v.weeks[3]?.state, v.weeks[3]?.reason, v.weeks[3]?.amount]).toEqual([
      "unclaimable",
      "root-mismatch",
      undefined,
    ]);
    expect(storage.items).toEqual(before);
  });

  it("reads the status on every read and never stores it: a week claimed since (by anyone) shows claimed", async () => {
    const storage = memoryStorage();
    const entries = [PORTED.A, PORTED.B, PORTED.C];
    const t = setup(100, entries, { session: { storage } });
    expect(states(await view(readClaims(t.session, t.config, 100, ALICE)))).toEqual([
      "unclaimed",
      "absent",
      "unclaimed",
    ]);
    const record = storage.items.get(CLAIM_CACHE_KEY) ?? "";
    expect(record).toContain(ALICE);
    expect(record).not.toMatch(/true|false|claimed/);
    t.specs[0]?.status[ALICE]?.splice(0, 1, true);
    t.refresh();
    const after = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(states(after)).toEqual(["claimed", "absent", "unclaimed"]);
    expect([after.totalRewarded, after.unclaimed]).toEqual([3n * E18, 2n * E18]);
    expect(after.weeks[0]?.proof).toBeUndefined();
  });
});

describe("cache (C7)", () => {
  const entries = [PORTED.A, PORTED.B, PORTED.C];

  it("never reads another key: entries stored under any other prefix are not used", async () => {
    const storage = memoryStorage({
      [`@@kleros/court/claim-snapshots/v1/100/${ALICE.toLowerCase()}`]: JSON.stringify({
        [PORTED.A]: entryOf(PORTED.C, ALICE),
      }),
    });
    const t = setup(100, entries, { session: { storage } });
    const v = await view(readClaims(t.session, t.config, 100, ALICE));
    expect(t.served.requests).toHaveLength(3);
    expect(v.weeks[0]?.amount).toBe(0x0de0b6b3a7640000n);
    expect(new Set(storage.reads)).toEqual(new Set([CLAIM_CACHE_KEY]));
  });

  it("checks a stored entry again on every read: one whose proof no longer reaches the root is dropped and fetched again", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    await view(readClaims(first.session, first.config, 100, ALICE));
    editRecord(storage, 100, ALICE, (record) => {
      const week = record.w[PORTED.A];
      if (week?.v === undefined) throw new Error("week A not stored");
      week.v = `0x${(BigInt(week.v) * 9n).toString(16)}`;
    });

    const second = setup(100, entries, { session: { storage } });
    const v = await view(readClaims(second.session, second.config, 100, ALICE));
    expect(second.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.A}`]);
    expect(v.weeks[0]?.amount).toBe(0x0de0b6b3a7640000n);
    expect(storedRecord(storage, 100, ALICE)?.w[PORTED.A]?.v).toBe("0xde0b6b3a7640000");
  });

  it("drops a stored week whose file root is no longer the on-chain root, and fetches its file again", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    await view(readClaims(first.session, first.config, 100, ALICE));
    const other = rootOf(PORTED.D);
    const second = setup(100, entries, { session: { storage }, roots: [rootOf(PORTED.A), other, other] });
    const v = await view(readClaims(second.session, second.config, 100, ALICE));
    expect(second.served.requests.sort()).toEqual(
      [`${TEST_GATEWAY}/ipfs/${PORTED.B}`, `${TEST_GATEWAY}/ipfs/${PORTED.C}`].sort(),
    );
    expect(states(v)).toEqual(["unclaimed", "unchecked", "unclaimable"]);
    expect([v.weeks[1]?.reason, v.weeks[2]?.reason]).toEqual(["root-mismatch", "root-mismatch"]);
    expect(Object.keys(storedRecord(storage, 100, ALICE)?.w ?? {})).toEqual([PORTED.A]);
  });

  it("ignores a stored week that does not parse and keeps the others", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    await view(readClaims(first.session, first.config, 100, ALICE));
    editRecord(storage, 100, ALICE, (record) => {
      record.w[PORTED.C] = { r: rootOf(PORTED.C), v: "0x10", p: ["0x12"] };
      record.w["QmElsewhere/xdai-snapshot-2020-01.json"] = { r: rootOf(PORTED.C) };
    });
    const second = setup(100, entries, { session: { storage } });
    const v = await view(readClaims(second.session, second.config, 100, ALICE));
    expect(second.served.requests).toEqual([`${TEST_GATEWAY}/ipfs/${PORTED.C}`]);
    expect(states(v)).toEqual(["unclaimed", "absent", "unclaimed"]);
    expect(Object.keys(storedRecord(storage, 100, ALICE)?.w ?? {}).sort()).toEqual([...entries].sort());
  });

  it(`keeps at most ${CLAIM_CACHE_LIMIT} records in one key, dropping the least recently used first`, async () => {
    const storage = memoryStorage();
    const accounts = Array.from({ length: CLAIM_CACHE_LIMIT + 1 }, (_, i) =>
      getAddress(`0x${(i + 1).toString(16).padStart(40, "0")}`),
    );
    for (const account of accounts) {
      const t = setup(100, entries, { status: { [account]: [] }, session: { storage } });
      expect(states(await view(readClaims(t.session, t.config, 100, account)))).toEqual(["absent", "absent", "absent"]);
    }
    expect(storedList(storage).map(({ a }) => a)).toEqual(accounts.slice(1).reverse());
    expect(storedRecord(storage, 100, accounts[0] as Hex)).toBeUndefined();
    expect([...storage.items.keys()]).toEqual([CLAIM_CACHE_KEY]);
  });

  it("cuts a stored list to its limit at the next read: a second record of one chain and account and records past the limit are dropped", async () => {
    const others = accountsFor(CLAIM_CACHE_LIMIT + 2);
    const records = others.map((account) => ({ v: 1, c: 100, a: account, w: {} }));
    const storage = memoryStorage({ [CLAIM_CACHE_KEY]: JSON.stringify([records[0], ...records]) });
    const t = setup(100, entries, { session: { storage } });
    await view(readClaims(t.session, t.config, 100, ALICE));
    expect(storedList(storage).map(({ a }) => a)).toEqual([ALICE, ...others.slice(0, CLAIM_CACHE_LIMIT - 1)]);
  });

  it("writes nothing when a read leaves the list as it was", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    await view(readClaims(first.session, first.config, 100, ALICE));
    let writes = 0;
    const counted: ClaimStorage = {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        writes++;
        storage.setItem(key, value);
      },
      removeItem: (key) => {
        writes++;
        storage.removeItem(key);
      },
    };
    const second = setup(100, entries, { session: { storage: counted } });
    await view(readClaims(second.session, second.config, 100, ALICE));
    await view(readClaims(second.session, second.config, 100, ALICE));
    expect([second.served.requests.length, writes]).toEqual([0, 0]);
  });

  it("reads as usual when a stored record holds a deeply nested value, its own or another account's, and stores back only what it reads", async () => {
    const clean = memoryStorage();
    const cold = setup(100, entries, { session: { storage: clean } });
    const expected = await view(readClaims(cold.session, cold.config, 100, ALICE));
    const alice = storedRecord(clean, 100, ALICE);
    // The read keeps only the fields it reads, so a stored value of any shape or depth is never written back.
    for (const owner of [getAddress(BOB), ALICE])
      for (const depth of [5_000, 20_000, 100_000])
        for (const w of [
          `{"x":${nestedLists(depth)}}`,
          `{"toJSON":0,"x":${nestedLists(depth)}}`,
          `{"0":${nestedLists(depth)}}`,
          `{"x":${nestedObjects(depth)}}`,
          `{"${PORTED.A}":${nestedLists(depth)}}`,
        ]) {
          const storage = memoryStorage({ [CLAIM_CACHE_KEY]: `[{"v":1,"c":100,"a":"${owner}","w":${w}}]` });
          const t = setup(100, entries, { session: { storage } });
          for (let round = 0; round < 2; round++)
            expect(await view(readClaims(t.session, t.config, 100, ALICE))).toEqual(expected);
          const reload = setup(100, entries, { session: { storage } });
          expect(await view(readClaims(reload.session, reload.config, 100, ALICE))).toEqual(expected);
          expect(reload.served.requests).toEqual([]);
          expect(storedList(storage)).toEqual(owner === ALICE ? [alice] : [alice, { v: 1, c: 100, a: owner, w: {} }]);
        }
  });

  it("drops a stored record with a field it does not read, and a stored week with one, keeping the record's other weeks", async () => {
    const storage = memoryStorage();
    const first = setup(100, entries, { session: { storage } });
    const expected = await view(readClaims(first.session, first.config, 100, ALICE));
    const clean = storage.items.get(CLAIM_CACHE_KEY);
    for (const [edit, fetched] of [
      [(record: StoredText) => Object.assign(record.w[PORTED.A] ?? {}, { x: [1] }), [PORTED.A]],
      [(record: StoredText) => Object.assign(record, { x: [1] }), entries],
    ] as const) {
      editRecord(storage, 100, ALICE, edit);
      const t = setup(100, entries, { session: { storage } });
      expect(await view(readClaims(t.session, t.config, 100, ALICE))).toEqual(expected);
      expect([...t.served.requests].sort()).toEqual(fetched.map((entry) => `${TEST_GATEWAY}/ipfs/${entry}`).sort());
      expect(storage.items.get(CLAIM_CACHE_KEY)).toBe(clean);
    }
  });

  it("keeps a read's result when the cache write fails, whatever the cause (caching is best-effort)", async () => {
    const cold = setup(100, entries);
    const expected = await view(readClaims(cold.session, cold.config, 100, ALICE));
    const stringify = JSON.stringify;
    const isRecordList = (value: unknown) =>
      Array.isArray(value) && value.some((item: unknown) => typeof item === "object" && item !== null && "w" in item);
    // Only the list of claim records fails to serialize; every other call is JSON.stringify itself.
    const spy = vi
      .spyOn(JSON, "stringify")
      .mockImplementation((value: unknown, replacer?: (number | string)[] | null, space?: string | number) => {
        if (isRecordList(value)) throw new Error("not serializable");
        return stringify(value, replacer, space);
      });
    try {
      const storage = memoryStorage();
      const t = setup(100, entries, { session: { storage } });
      expect(await view(readClaims(t.session, t.config, 100, ALICE))).toEqual(expected);
      expect(storage.items.size).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  /** The text of the list our code writes after BOB's read and then ALICE's on empty storage, its two records
   * (ALICE's first), and ALICE's view from a cold read. */
  const ownList = async () => {
    const bob = getAddress(BOB);
    const storage = memoryStorage();
    for (const reader of [bob, ALICE]) {
      const t = setup(100, entries, { status: { [ALICE]: [], [bob]: [] }, session: { storage } });
      await view(readClaims(t.session, t.config, 100, reader));
    }
    const [alice, other] = storedList(storage);
    if (alice?.a !== ALICE || other?.a !== bob) throw new Error("unexpected stored list");
    const cold = setup(100, entries);
    return {
      text: storage.items.get(CLAIM_CACHE_KEY) ?? "",
      alice,
      bob: other,
      expected: await view(readClaims(cold.session, cold.config, 100, ALICE)),
    };
  };

  it("stores the text it writes at the first read with roots, whatever else the stored text holds, and writes nothing at the next reads", async () => {
    const { text: written, alice, bob, expected } = await ownList();
    const json = JSON.stringify;
    /** `record`'s text with `member` (`"key":value`) first in its weeks. */
    const withMember = (record: StoredText, member: string) => json(record).replace('"w":{', `"w":{${member},`);
    /** `record`'s text with every 32-byte word in upper case and every value hex with leading zeros. */
    const padded = (record: StoredText) =>
      json(record)
        .replace(/"0x([0-9a-f]{64})"/g, (_, word: string) => `"0x${word.toUpperCase()}"`)
        .replace(/"v":"0x/g, '"v":"0x000');
    const bobWithoutA = Object.fromEntries(Object.entries(bob.w).filter(([entry]) => entry !== PORTED.A));
    const cases: (readonly [string, string, string])[] = [
      ["a value after the reader's weeks", json([{ ...alice, w: { ...alice.w, x: 1 } }, bob]), written],
      [
        "a nested value beside the reader's weeks",
        `[${withMember(alice, `"x":${nestedLists(100_000)}`)},${json(bob)}]`,
        written,
      ],
      ["a value beside another account's weeks", json([alice, { ...bob, w: { ...bob.w, x: [1] } }]), written],
      [
        "a nested value beside another account's weeks",
        `[${json(alice)},${withMember(bob, `"x":${nestedLists(100_000)}`)}]`,
        written,
      ],
      ["upper-case words and zero-padded values", `[${padded(alice)},${padded(bob)}]`, written],
      ["the same list with spaces", JSON.stringify(JSON.parse(written), null, 2), written],
      [
        "a week with a field it does not read",
        json([alice, { ...bob, w: { ...bob.w, [PORTED.A]: { ...bob.w[PORTED.A], x: [1] } } }]),
        json([alice, { ...bob, w: bobWithoutA }]),
      ],
      ["a record with a field it does not read", json([alice, { ...bob, x: [1] }]), json([alice])],
    ];
    const outcomes: { name: string; stored: string; writes: number; requests: number }[] = [];
    for (const [name, text, stored] of cases) {
      const storage = countingStorage(text);
      const t = setup(100, entries, { session: { storage } });
      const reload = setup(100, entries, { session: { storage } });
      for (const read of [t, t, reload])
        expect(await view(readClaims(read.session, read.config, 100, ALICE))).toEqual(expected);
      const now = storage.items.get(CLAIM_CACHE_KEY);
      outcomes.push({
        name,
        stored: now === stored ? "the text it writes" : `other text (${now?.length ?? 0} chars)`,
        writes: storage.writes,
        requests: t.served.requests.length + reload.served.requests.length,
      });
    }
    expect(outcomes).toEqual(cases.map(([name]) => ({ name, stored: "the text it writes", writes: 1, requests: 0 })));
  });

  it("removes the key at a read with roots that has nothing to store, and writes nothing when there is no key", async () => {
    const files = { ...FILES, ...Object.fromEntries(entries.map((entry) => [entry, "network error"])) };
    const outcomes: { text: string | undefined; writes: number; key: boolean }[] = [];
    for (const text of ["{", "[null]", undefined]) {
      const storage = countingStorage(text);
      const t = setup(100, entries, { files, session: { storage } });
      expect(states(await view(readClaims(t.session, t.config, 100, ALICE)))).toEqual([
        "unchecked",
        "unchecked",
        "unchecked",
      ]);
      outcomes.push({ text, writes: storage.writes, key: storage.items.has(CLAIM_CACHE_KEY) });
    }
    expect(outcomes).toEqual([
      { text: "{", writes: 1, key: false },
      { text: "[null]", writes: 1, key: false },
      { text: undefined, writes: 0, key: false },
    ]);
  });

  it("never writes back a week stored under a key that is not of the manifest entry form", async () => {
    const { text: written, alice, bob, expected } = await ownList();
    const entryWeek = bob.w[PORTED.A];
    const absentWeek = bob.w[PORTED.C];
    expect([Object.keys(entryWeek ?? {}), Object.keys(absentWeek ?? {})]).toEqual([["r", "v", "p"], ["r"]]);
    const weeks = { x: entryWeek, "a/b": entryWeek, 0: absentWeek, toJSON: absentWeek, ...bob.w };
    const storage = countingStorage(JSON.stringify([alice, { ...bob, w: weeks }]));
    const t = setup(100, entries, { session: { storage } });
    expect(await view(readClaims(t.session, t.config, 100, ALICE))).toEqual(expected);
    expect(t.served.requests).toEqual([]);
    expect(storage.items.get(CLAIM_CACHE_KEY)).toBe(written);
  });

  it("writes nothing during a read whose status and roots read fails or that another read stops, whatever the stored list holds; the next read with roots stores the text it writes", async () => {
    const { text: written, alice, bob } = await ownList();
    const json = JSON.stringify;
    // ALICE's record with week A's value changed and its proof kept: it no longer reaches the root.
    const changed = { ...alice, w: { ...alice.w, [PORTED.A]: { ...alice.w[PORTED.A], v: "0x123" } } };
    const others = accountsFor(CLAIM_CACHE_LIMIT + 4).map((account) => ({ v: 1, c: 100, a: account, w: {} }));
    const cases: (readonly [string, string, string])[] = [
      ["a record whose proof no longer reaches the root, then null", json([changed, null]), json([alice])],
      [
        "a record with a nested field it does not read",
        `[${json(changed)},${json(bob).replace(/\}$/, `,"x":${nestedLists(100_000)}}`)}]`,
        json([alice]),
      ],
      [
        "a nested value beside the reader's weeks",
        `[${json(alice).replace('"w":{', `"w":{"x":${nestedLists(100_000)},`)},${json(bob)}]`,
        written,
      ],
      [`${others.length} records`, json(others), json([alice, ...others.slice(0, CLAIM_CACHE_LIMIT - 1)])],
      ["a text that does not parse", "{", json([alice])],
      ["a text that is not a list", '"not-a-list"', json([alice])],
    ];
    /** What a read did to a storage that held `text`: its result, the writes that reached storage, the text kept. */
    const outcome = (result: ClaimReadResult, storage: ReturnType<typeof countingStorage>, text: string) => ({
      result: result.ok ? "ok" : result.error,
      writes: storage.writes,
      kept: storage.items.get(CLAIM_CACHE_KEY) === text,
    });
    const outcomes: { name: string; failed: object; stopped: object; next: boolean }[] = [];
    for (const [name, text, stored] of cases) {
      const storage = countingStorage(text);
      const failed = setup(100, entries, { session: { storage } });
      failStatus(failed.answers);
      const failedRead = outcome(await readClaims(failed.session, failed.config, 100, ALICE), storage, text);
      const next = setup(100, entries, { session: { storage } });
      await view(readClaims(next.session, next.config, 100, ALICE));

      const other = countingStorage(text);
      const stopped = setup(100, entries, { session: { storage: other } });
      const stoppedRead = readClaims(stopped.session, stopped.config, 100, ALICE);
      // The account is gone while the read is in flight: the read is stopped.
      await readClaims(stopped.session, stopped.config, 100, undefined);
      outcomes.push({
        name,
        failed: failedRead,
        stopped: outcome(await stoppedRead, other, text),
        next: storage.items.get(CLAIM_CACHE_KEY) === stored,
      });
    }
    expect(outcomes).toEqual(
      cases.map(([name]) => ({
        name,
        failed: { result: "read-failed", writes: 0, kept: true },
        stopped: { result: "superseded", writes: 0, kept: true },
        next: true,
      })),
    );
  });
});

describe("cache bounds (C7, T09#5)", () => {
  const entries = [PORTED.A, PORTED.B, PORTED.C];

  /** Reads each account in a session of its own over `storage`; returns the file requests of each read. */
  const readEach = async (storage: ClaimStorage, accounts: readonly Hex[]) => {
    const requests: number[] = [];
    for (const account of accounts) {
      const t = setup(100, entries, { status: { [account]: [] }, session: { storage } });
      expect(states(await view(readClaims(t.session, t.config, 100, account)))).toEqual(["absent", "absent", "absent"]);
      requests.push(t.served.requests.length);
    }
    return requests;
  };

  it(`keeps at most ${CLAIM_CACHE_LIMIT} well-formed records when the stored list is over-long, partly malformed or deeply nested`, async () => {
    const others = accountsFor(CLAIM_CACHE_LIMIT + 4);
    const nested = nestedLists(10_000);
    const items = [
      "null",
      `{"v":2,"c":100,"a":"${others[0]}","w":{}}`,
      `{"v":1,"c":100,"a":"${others[1]}","w":{"toJSON":0,"x":${nested}}}`,
      `{"v":1,"c":100,"a":"${others[2]}","w":{"0":${nested}}}`,
      `{"v":1,"c":100,"a":"${others[3]}","w":{},"x":${nested}}`,
      `{"v":1,"c":100,"a":"${others[3]}","w":{}}`,
      ...others.slice(4).map((account, i) => `{"v":1,"c":100,"a":"${account}","w":{"x":${i === 0 ? nested : 1}}}`),
    ];
    const storage = memoryStorage({ [CLAIM_CACHE_KEY]: `[${items.join(",")}]` });
    const bob = getAddress(BOB);
    // The views and records of the two readers on a storage that starts empty.
    const clean = memoryStorage();
    const expected = new Map<string, ClaimView>();
    for (const account of [ALICE, bob]) {
      const t = setup(100, entries, { status: { [account]: [] }, session: { storage: clean } });
      expected.set(account, await view(readClaims(t.session, t.config, 100, account)));
    }
    const record = (account: string) => storedRecord(clean, 100, account);
    const empty = (account: string) => ({ v: 1, c: 100, a: account, w: {} });
    for (const [reader, requests, list] of [
      [ALICE, 3, [record(ALICE), ...others.slice(1, 8).map(empty)]],
      [bob, 3, [record(bob), record(ALICE), ...others.slice(1, 7).map(empty)]],
      [ALICE, 0, [record(ALICE), record(bob), ...others.slice(1, 7).map(empty)]],
    ] as const) {
      const t = setup(100, entries, { status: { [reader]: [] }, session: { storage } });
      expect(await view(readClaims(t.session, t.config, 100, reader))).toEqual(expected.get(reader));
      expect(t.served.requests).toHaveLength(requests);
      expect(storedList(storage)).toEqual(list);
    }
  });

  it(`uses at most ${CLAIM_CACHE_LIMIT} stored records: the reader's own record past them is not used, and its files are fetched`, async () => {
    const clean = memoryStorage();
    const cold = setup(100, entries, { session: { storage: clean } });
    const expected = await view(readClaims(cold.session, cold.config, 100, ALICE));
    const alice = storedRecord(clean, 100, ALICE);
    // Used, this record would name every week absent under its file's own root.
    const past = {
      v: 1,
      c: 100,
      a: ALICE,
      w: Object.fromEntries(entries.map((entry) => [entry, { r: rootOf(entry) }])),
    };
    const others = accountsFor(CLAIM_CACHE_LIMIT).map((account) => ({ v: 1, c: 100, a: account, w: {} }));
    const storage = memoryStorage({ [CLAIM_CACHE_KEY]: JSON.stringify([...others, past]) });
    const t = setup(100, entries, { session: { storage } });
    expect(await view(readClaims(t.session, t.config, 100, ALICE))).toEqual(expected);
    expect(t.served.requests).toHaveLength(entries.length);
    expect(storage.items.get(CLAIM_CACHE_KEY)).toBe(JSON.stringify([alice, ...others.slice(0, CLAIM_CACHE_LIMIT - 1)]));
  });

  it(`keeps at most ${CLAIM_CACHE_LIMIT} records when storage reads throw and writes land, and never throws`, async () => {
    const accounts = accountsFor(CLAIM_CACHE_LIMIT + 4);
    const items = new Map<string, string>();
    const blind: ClaimStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: (key, value) => void items.set(key, value),
      removeItem: (key) => void items.delete(key),
    };
    await readEach(blind, accounts);
    expect(recordsIn(items, accounts).length).toBeLessThanOrEqual(CLAIM_CACHE_LIMIT);
  });

  it("keeps the record of the account in use: a read served from storage puts it first, so one other account's read never drops it", async () => {
    const storage = memoryStorage();
    const accounts = accountsFor(CLAIM_CACHE_LIMIT + 1);
    const [first, second] = accounts as [Hex, Hex];
    const last = accounts[CLAIM_CACHE_LIMIT] as Hex;
    expect(await readEach(storage, accounts.slice(0, CLAIM_CACHE_LIMIT))).toEqual(Array(CLAIM_CACHE_LIMIT).fill(3));
    expect(await readEach(storage, [first])).toEqual([0]);
    expect(await readEach(storage, [last])).toEqual([3]);
    expect(await readEach(storage, [first])).toEqual([0]);
    // The least recently used record (the second account's) was the one dropped.
    expect(await readEach(storage, [second])).toEqual([3]);
  });

  it(`keeps at most ${CLAIM_CACHE_LIMIT} records in the session's memory, the least recently used dropped first`, async () => {
    const accounts = accountsFor(CLAIM_CACHE_LIMIT + 1);
    const [first, second] = accounts as [Hex, Hex];
    const last = accounts[CLAIM_CACHE_LIMIT] as Hex;
    const t = setup(100, entries, { status: Object.fromEntries(accounts.map((account) => [account, []])) });
    const requests = async (account: Hex) => {
      const before = t.served.requests.length;
      await view(readClaims(t.session, t.config, 100, account));
      return t.served.requests.length - before;
    };
    for (const account of accounts.slice(0, CLAIM_CACHE_LIMIT)) expect(await requests(account)).toBe(3);
    expect(await requests(first)).toBe(0);
    expect(await requests(last)).toBe(3);
    expect(t.session.state.memory.size).toBe(CLAIM_CACHE_LIMIT);
    expect(await requests(first)).toBe(0);
    expect(await requests(second)).toBe(3);
    expect(t.session.state.memory.size).toBe(CLAIM_CACHE_LIMIT);
  });

  it(`counts the files a failed read holds unverified toward the same ${CLAIM_CACHE_LIMIT} records in memory`, async () => {
    const accounts = accountsFor(CLAIM_CACHE_LIMIT + 1);
    const t = setup(100, entries, { status: Object.fromEntries(accounts.map((account) => [account, []])) });
    failStatus(t.answers);
    for (const account of accounts)
      expect(await readClaims(t.session, t.config, 100, account)).toMatchObject({ ok: false, error: "read-failed" });
    expect(t.session.state.memory.size).toBe(CLAIM_CACHE_LIMIT);
  });
});

describe("accounts (C11, T29#0)", () => {
  const entries = [PORTED.A, PORTED.B, PORTED.C];

  it("finds the entry under the EIP-55 account whatever the input's letter case", async () => {
    for (const input of [ALICE.toLowerCase(), `0x${ALICE.slice(2).toUpperCase()}`, ALICE]) {
      const storage = memoryStorage();
      const t = setup(100, entries, { session: { storage } });
      const v = await view(readClaims(t.session, t.config, 100, input));
      expect(v.account).toBe(ALICE);
      expect(states(v)).toEqual(["unclaimed", "absent", "unclaimed"]);
      expect(storedRecord(storage, 100, ALICE)).toBeDefined();
    }
  });

  it("reads nothing without an account, for the zero address, an invalid one or another chain", async () => {
    const t = setup(100, entries);
    for (const [chainId, account, error] of [
      [100, undefined, "no-account"],
      [100, "", "no-account"],
      [100, "0x0000000000000000000000000000000000000000", "no-account"],
      [100, "0x1234", "invalid-account"],
      [100, 42, "invalid-account"],
      [10200, ALICE, "unsupported-chain"],
      [11155111, ALICE, "unsupported-chain"],
      ["100", ALICE, "unsupported-chain"],
    ] as const)
      expect(await readClaims(t.session, t.config, chainId, account)).toEqual({ ok: false, error });
    expect(t.calls).toEqual([]);
    expect(t.served.requests).toEqual([]);
  });

  it("returns a late answer for a previous account as superseded, never paired with the new account's data", async () => {
    let releaseA: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const t = setup(100, entries, { status: { [ALICE]: [], [BOB]: [true] } });
    let first = true;
    const session = createClaimSession({
      manifest: { 100: entries },
      fetch: async (url, init) => {
        if (url.endsWith(PORTED.A) && first) {
          first = false;
          await held;
        }
        return t.served.fetch(url, init);
      },
    });
    const alice = readClaims(session, t.config, 100, ALICE);
    // The first account's file is in flight (held) when the second account is read.
    await vi.waitFor(() => expect(first).toBe(false));
    const bob = await view(readClaims(session, t.config, 100, BOB));
    releaseA();
    expect(await alice).toEqual({ ok: false, error: "superseded", chainId: 100, account: ALICE });
    expect(bob.account).toBe(getAddress(BOB));
    expect(states(bob)).toEqual(["claimed", "unclaimed", "absent"]);
    expect(bob.weeks[0]?.amount).toBe(valueOf(PORTED.A, getAddress(BOB)));

    const again = await view(readClaims(session, t.config, 100, ALICE));
    expect(states(again)).toEqual(["unclaimed", "absent", "unclaimed"]);
  });

  it("returns a pending answer as superseded once the chain changes or the account is gone", async () => {
    for (const next of [
      { chainId: 1, account: ALICE },
      { chainId: 100, account: undefined },
    ]) {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const t = setup(100, entries);
      const session = createClaimSession({
        manifest: { 1: [], 100: entries },
        fetch: async (url, init) => {
          await held;
          return t.served.fetch(url, init);
        },
      });
      const pending = readClaims(session, t.config, 100, ALICE);
      await readClaims(session, t.config, next.chainId, next.account);
      release();
      expect(await pending).toEqual({ ok: false, error: "superseded", chainId: 100, account: ALICE });
    }
  });

  it("shares one load between two reads of the same account at once", async () => {
    const t = setup(100, entries);
    const [first, second] = await Promise.all([
      readClaims(t.session, t.config, 100, ALICE),
      readClaims(t.session, t.config, 100, ALICE.toLowerCase()),
    ]);
    expect(second).toEqual(first);
    expect(t.served.requests).toHaveLength(3);
    expect(t.calls.filter(({ method }) => method === "eth_blockNumber")).toHaveLength(1);
  });

  it("frees the file slots of a superseded read at once: its queued files never start and its files in flight are abandoned", async () => {
    const many = Array.from({ length: 2 * CLAIM_FETCH_CONCURRENCY }, (_, i) => `QmSlot${i}/xdai-snapshot-2025-01.json`);
    const files = Object.fromEntries(many.map((entry) => [entry, FILES[PORTED.B]]));
    const t = setup(100, many, {
      files,
      roots: many.map(() => rootOf(PORTED.B)),
      status: { [ALICE]: [], [BOB]: [] },
    });
    const signals: AbortSignal[] = [];
    let hang = true;
    const session = createClaimSession({
      manifest: { 100: many },
      // No time limit ever passes: a file leaves its slot only when it answers or is abandoned.
      clock: {
        sleep: (_ms, signal) => new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve())),
      },
      fetch: async (url, init) => {
        signals.push(init.signal);
        if (hang)
          await new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
        return t.served.fetch(url, init);
      },
    });
    const alice = readClaims(session, t.config, 100, ALICE);
    await vi.waitFor(() => expect(signals).toHaveLength(CLAIM_FETCH_CONCURRENCY));
    hang = false;
    const bob = readClaims(session, t.config, 100, BOB);
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(CLAIM_FETCH_CONCURRENCY));
    expect(signals.slice(0, CLAIM_FETCH_CONCURRENCY).every((signal) => signal.aborted)).toBe(true);
    expect(await alice).toEqual({ ok: false, error: "superseded", chainId: 100, account: ALICE });
    expect(states(await view(bob))).toEqual(many.map(() => "unclaimed"));
    expect(signals).toHaveLength(CLAIM_FETCH_CONCURRENCY + many.length);
  });

  it("lets a second read of the same chain and account share the read in flight, stopping none of its files", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = setup(100, entries);
    const signals: AbortSignal[] = [];
    const session = createClaimSession({
      manifest: { 100: entries },
      fetch: async (url, init) => {
        signals.push(init.signal);
        await held;
        return t.served.fetch(url, init);
      },
    });
    const first = readClaims(session, t.config, 100, ALICE);
    await vi.waitFor(() => expect(signals).toHaveLength(3));
    const second = readClaims(session, t.config, 100, ALICE.toLowerCase());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false, false]);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(b).toEqual(a);
    expect(states(await view(a))).toEqual(["unclaimed", "absent", "unclaimed"]);
    expect(t.served.requests).toHaveLength(3);
  });

  it("answers superseded to a read another account's read stopped, also once its account is current again", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = setup(100, entries, { status: { [ALICE]: [], [BOB]: [] } });
    const session = createClaimSession({
      manifest: { 100: entries },
      fetch: async (url, init) => {
        await held;
        return t.served.fetch(url, init);
      },
    });
    const first = readClaims(session, t.config, 100, ALICE);
    const bob = readClaims(session, t.config, 100, BOB);
    const again = readClaims(session, t.config, 100, ALICE);
    release();
    expect(await first).toEqual({ ok: false, error: "superseded", chainId: 100, account: ALICE });
    expect(await bob).toEqual({ ok: false, error: "superseded", chainId: 100, account: getAddress(BOB) });
    const v = await view(again);
    expect(states(v)).toEqual(["unclaimed", "absent", "unclaimed"]);
    expect(v.incomplete).toBe(false);
  });
});

describe("predicates (C12, A4)", () => {
  it("shows the Claim PNK button for an account with an entry in a week, claimed or not", async () => {
    const entries = [PORTED.A, PORTED.B, PORTED.C];
    const claimedOnly = setup(100, entries, { status: { [ALICE]: [true, false, true] } });
    const result = await readClaims(claimedOnly.session, claimedOnly.config, 100, ALICE);
    expect(showClaimButton(result)).toBe(true);
    const v = await view(result);
    expect([v.totalRewarded, v.unclaimed, v.canClaim]).toEqual([3n * E18, 0n, false]);

    const nobody = "0x00000000000000000000000000000000000000c0";
    const none = setup(100, entries, { status: { [nobody]: [] } });
    expect(showClaimButton(await readClaims(none.session, none.config, 100, nobody))).toBe(false);

    const unread = setup(100, entries, {
      files: { ...FILES, [PORTED.A]: "network error", [PORTED.C]: "network error" },
    });
    expect(showClaimButton(await readClaims(unread.session, unread.config, 100, ALICE))).toBe(false);
  });

  it("shows the Claim PNK button when the account's only entries cannot be claimed (named in the window)", async () => {
    const t = setup(100, [PORTED.A, PORTED.B, PORTED.C], { roots: [ZERO_ROOT, rootOf(PORTED.B), ZERO_ROOT] });
    const result = await readClaims(t.session, t.config, 100, ALICE);
    expect(showClaimButton(result)).toBe(true);
    const v = await view(result);
    expect(v.weeks.map(({ state, reason }) => [state, reason])).toEqual([
      ["unclaimable", "unseeded"],
      ["absent", undefined],
      ["unclaimable", "unseeded"],
    ]);
    expect([v.totalRewarded, v.unclaimed, v.canClaim]).toEqual([3n * E18, 0n, false]);
  });

  it("shows no button for any other result, and never throws", () => {
    for (const result of [
      { ok: false, error: "no-account" },
      { ok: false, error: "superseded", chainId: 1, account: ALICE },
      { ok: false, error: "read-failed", chainId: 1, account: ALICE, hasEntries: false },
      null,
      {},
    ])
      expect(showClaimButton(result as ClaimReadResult)).toBe(false);
  });

  it(`enables Claim from exactly ${CLAIM_MINIMUM} wei unclaimed (0.5 PNK)`, async () => {
    for (const threshold of claimsOracle.thresholds) {
      if (!("entry" in threshold)) continue;
      const wei = BigInt(threshold.wei);
      const t = setup(1, [threshold.entry]);
      const v = await view(readClaims(t.session, t.config, 1, ALICE));
      expect([wei, v.weeks[0]?.state, v.unclaimed, v.canClaim]).toEqual([wei, "unclaimed", wei, wei >= CLAIM_MINIMUM]);
    }
  });
});

describe("files (C8)", () => {
  const entries = [PORTED.A, PORTED.B, PORTED.C];

  it("asks `<gateway>/ipfs/<entry>` for each week, with an abort signal", async () => {
    const t = setup(100, entries);
    await view(readClaims(t.session, t.config, 100, ALICE));
    expect(t.served.requests.sort()).toEqual(entries.map((entry) => `${TEST_GATEWAY}/ipfs/${entry}`).sort());
    expect(t.served.signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  it("leaves a week unchecked for a non-2xx answer, a body that is not JSON, or no gateway", async () => {
    const statuses = setup(100, entries, { files: { ...FILES, [PORTED.A]: { status: 404 }, [PORTED.C]: "not json" } });
    const v = await view(readClaims(statuses.session, statuses.config, 100, ALICE));
    expect(v.weeks.map(({ state, reason }) => [state, reason])).toEqual([
      ["unchecked", "unavailable"],
      ["absent", undefined],
      ["unchecked", "invalid-file"],
    ]);
    const t = setup(100, entries);
    const withoutGateway = { ...t.config, ipfsGateway: undefined };
    const none = await view(readClaims(t.session, withoutGateway, 100, ALICE));
    expect(states(none)).toEqual(["unchecked", "unchecked", "unchecked"]);
    expect(t.served.requests).toEqual([]);
  });

  it("uses 30 s and 6 files in flight unless told otherwise, and ignores options it cannot use", () => {
    expect([CLAIM_FETCH_TIMEOUT_MS, CLAIM_FETCH_CONCURRENCY]).toEqual([30_000, 6]);
    const plain = createClaimSession();
    expect([plain.timeoutMs, plain.concurrency]).toEqual([30_000, 6]);
    const odd = createClaimSession({ timeoutMs: -1, concurrency: 1.5, clock: {} as never, fetch: 7 as never });
    expect([odd.timeoutMs, odd.concurrency, typeof odd.fetch]).toEqual([30_000, 6, "function"]);
    const throwing = createClaimSession(
      new Proxy({} as ClaimSessionOptions, {
        get: () => {
          throw new Error("no");
        },
      }),
    );
    expect(throwing.timeoutMs).toBe(30_000);
  });
});
